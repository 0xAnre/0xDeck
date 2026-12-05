"""HTTP surface of the T3 chat bridge: one conversation, read and send.

Two endpoints, both mounted under ``/api/t3/chat`` and therefore behind the same
Caddy ``forward_auth`` password gate as every other ``/api/*`` route:

``GET  /api/t3/chat``
    Read the configured conversation's text history, its ``pending`` state and
    an optional bounded wait for the in-flight reply. An unconfigured bridge is
    reported as ``{"configured": false, "missing": [...]}`` with ``200`` so the
    widget can explain the deployment state instead of rendering an error.

``POST /api/t3/chat/messages``
    Post one message to that same conversation (``mode: "queue"``) and return
    the run that will produce the reply. An optional ``clientRequestId`` is
    forwarded to T3, which treats a retry with the same key as one operation, so
    a lost response cannot queue the same message twice.

The OAuth token, the MCP endpoint and the conversation id are resolved here and
never appear in a response body.
"""

from __future__ import annotations

import hashlib
import logging
import re
import threading
import uuid

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from .bridge import MAX_MESSAGE_CHARS, BridgeResponseError, T3ChatBridge
from .config import T3ChatConfig, T3ChatConfigError, T3ChatConfigMissing, resolve_config
from .mcp import HttpMcpTransport, McpToolError, McpTransportError

logger = logging.getLogger(__name__)

MAX_WAIT_MS = 20_000
MAX_DETAIL_CHARS = 400
MAX_CLIENT_REQUEST_ID_CHARS = 256

# A wait that equals the transport timeout would let the socket time out at the
# boundary, turning a completed reply into a 502. Keep this much room for the
# HTTP round trip and the JSON response.
WAIT_HEADROOM_SECONDS = 2.0

router = APIRouter(prefix="/api/t3/chat", tags=["t3-chat"])

_bridges: dict[tuple[str, str, str], T3ChatBridge] = {}
# FastAPI runs these sync endpoints in a thread pool, so two first requests can
# arrive together; the lock keeps one transport initialisation and one cache
# insert instead of two racing ones.
_bridges_lock = threading.Lock()

TOOL_FAILURE_DETAILS = {
    "thread_not_found": (
        "The configured T3 conversation was not found. Check OXDECK_T3_CONVERSATION_ID."
    ),
    "thread_not_sendable": (
        "T3 refused the message: this conversation cannot accept a new turn right now."
    ),
    "thread_credential_required": (
        "T3 requires a credential for this conversation before the bridge can read it."
    ),
    "capability_denied": (
        "The T3 OAuth client is not allowed to do this. Approve a wider access level in "
        "T3 Code Settings -> Sharing & access."
    ),
    # Observed live from this bridge's own preview: the conversation runs in a
    # broader mode than the bridge session was granted, so T3 refuses the turn.
    "runtime_mode_escalation_denied": (
        "T3 refused the message: this conversation runs in a broader runtime mode than the "
        "bridge's OAuth access allows. Approve a wider access level in T3 Code "
        "Settings -> Sharing & access, or narrow the conversation's runtime mode."
    ),
    "interaction_mode_escalation_denied": (
        "T3 refused the message: this conversation runs in a broader interaction mode than "
        "the bridge's OAuth access allows. Approve a wider access level in T3 Code "
        "Settings -> Sharing & access, or narrow the conversation's interaction mode."
    ),
    "invalid_request": "T3 rejected the request as invalid.",
}


class ChatMessageBody(BaseModel):
    text: str = Field(default="")
    clientRequestId: str | None = None


def _credential_fingerprint(token: str) -> str:
    """Cache key component that never stores the token itself."""

    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:16]


def _wait_budget_ms(config: T3ChatConfig) -> int:
    """Longest wait one request can hold without exhausting the MCP timeout."""

    budget = (config.timeout_seconds - WAIT_HEADROOM_SECONDS) * 1000
    return max(0, min(MAX_WAIT_MS, int(budget)))


def resolve_bridge() -> T3ChatBridge:
    """Build (or reuse) the bridge for the current backend configuration."""

    config = resolve_config()
    key = (config.mcp_url, config.conversation_id, _credential_fingerprint(config.token))
    with _bridges_lock:
        bridge = _bridges.get(key)
        if bridge is None:
            transport = HttpMcpTransport(
                config.mcp_url,
                config.token,
                timeout_seconds=config.timeout_seconds,
            )
            bridge = T3ChatBridge(
                transport,
                config.conversation_id,
                wait_budget_ms=_wait_budget_ms(config),
            )
            # One configured conversation per backend; a rotated token or a new
            # conversation id replaces the previous transport entirely.
            _bridges.clear()
            _bridges[key] = bridge
    return bridge


def _bridge_or_http_error() -> T3ChatBridge:
    try:
        return resolve_bridge()
    except T3ChatConfigMissing as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except T3ChatConfigError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


BEARER_PATTERN = re.compile(r"bearer\s+[^\s,;]+", re.IGNORECASE)


def _tool_failure_detail(exc: McpToolError) -> str:
    known = TOOL_FAILURE_DETAILS.get(exc.code)
    if known is not None:
        return known
    # The transport already redacts its own credential; strip anything that
    # still looks like a bearer token before it can reach a browser.
    message = BEARER_PATTERN.sub("bearer <redacted>", exc.message)
    return f"T3 rejected the request ({exc.code}): {message}"[:MAX_DETAIL_CHARS]


def _transport_failure_detail(exc: McpTransportError) -> str:
    return f"T3 MCP bridge is unavailable. {exc}"[:MAX_DETAIL_CHARS]


def _client_request_id(raw: str | None) -> str:
    """T3's idempotency key for one send; a caller may retry with the same id."""

    if raw is None:
        return uuid.uuid4().hex
    value = raw.strip()
    if not value:
        raise HTTPException(
            status_code=400,
            detail="clientRequestId must not be empty when it is provided.",
        )
    if len(value) > MAX_CLIENT_REQUEST_ID_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"clientRequestId must be at most {MAX_CLIENT_REQUEST_ID_CHARS} characters.",
        )
    if any(0xD800 <= ord(char) <= 0xDFFF for char in value):
        raise HTTPException(
            status_code=400,
            detail="clientRequestId must be valid Unicode text.",
        )
    return value


@router.get("")
def read_chat(wait_ms: int = Query(0, ge=0, le=MAX_WAIT_MS)) -> dict[str, object]:
    """Read the configured conversation; optionally wait for its active reply."""

    try:
        bridge = resolve_bridge()
    except T3ChatConfigMissing as exc:
        return {
            "configured": False,
            "missing": list(exc.missing),
            "limits": {"maxMessageChars": MAX_MESSAGE_CHARS, "maxWaitMs": 0},
            "conversation": None,
            "messages": [],
        }
    except T3ChatConfigError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    # The endpoint accepts up to MAX_WAIT_MS, but the wait can never outlast the
    # MCP transport timeout, so the effective wait is clamped instead of
    # letting the socket time out and report a 502 for a completed reply.
    effective_wait_ms = min(wait_ms, bridge.max_wait_ms)

    try:
        conversation = bridge.read_conversation()
        if effective_wait_ms > 0 and conversation.pending and conversation.active_run_id:
            outcome = bridge.wait_for_reply(conversation.active_run_id, effective_wait_ms)
            if not outcome.timed_out:
                conversation = bridge.read_conversation()
    except McpToolError as exc:
        # Only the failure code is logged: upstream free text may echo request
        # details, and this line must be safe by construction, not by trust.
        logger.warning("t3 chat read failed (%s)", exc.code)
        raise HTTPException(status_code=502, detail=_tool_failure_detail(exc)) from exc
    except McpTransportError as exc:
        logger.warning("t3 chat read failed: %s", exc)
        raise HTTPException(status_code=502, detail=_transport_failure_detail(exc)) from exc
    except BridgeResponseError as exc:
        logger.warning("t3 chat read failed: unusable tool result")
        raise HTTPException(
            status_code=502,
            detail=f"T3 returned a conversation the bridge cannot read. {exc}"[:MAX_DETAIL_CHARS],
        ) from exc

    return {
        "configured": True,
        "missing": [],
        "limits": {"maxMessageChars": MAX_MESSAGE_CHARS, "maxWaitMs": bridge.max_wait_ms},
        "conversation": conversation.to_json(),
        "messages": [message.to_json() for message in conversation.messages],
    }


@router.post("/messages")
def send_chat_message(body: ChatMessageBody) -> dict[str, object]:
    """Post one message to the configured conversation."""

    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Message must not be empty.")
    if len(text) > MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"Message must be at most {MAX_MESSAGE_CHARS} characters.",
        )

    bridge = _bridge_or_http_error()
    client_request_id = _client_request_id(body.clientRequestId)
    try:
        receipt = bridge.send_message(text, client_request_id=client_request_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except McpToolError as exc:
        logger.warning("t3 chat send failed (%s)", exc.code)
        raise HTTPException(status_code=502, detail=_tool_failure_detail(exc)) from exc
    except McpTransportError as exc:
        logger.warning("t3 chat send failed: %s", exc)
        raise HTTPException(status_code=502, detail=_transport_failure_detail(exc)) from exc

    return {"configured": True, "sent": receipt.to_json()}
