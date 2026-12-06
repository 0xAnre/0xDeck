"""Minimal MCP (JSON-RPC over HTTP) client for the T3 Code bridge.

T3 Code exposes an OAuth-protected MCP endpoint at ``https://<environment>/mcp``.
The bridge needs four methods of the protocol: ``initialize``,
``notifications/initialized`` and ``tools/call`` (plus SSE or JSON framing).
Everything that knows about HTTP and JSON-RPC lives here behind
:class:`McpTransport`, a one-method interface, so the bridge logic and its
tests never open a socket.

MCP sessions expire. A relay that no longer knows the ``Mcp-Session-Id`` we
cached rejects every request until the client handshakes again, so
:meth:`HttpMcpTransport.call_tool` recovers from a session-level rejection with
one re-``initialize`` (shared by concurrent callers) and one retry. Recovery is
bounded by construction: no loops, no backoff, no background retries.

The OAuth bearer token is stored in a private attribute, is redacted from
``repr``, and is scrubbed from any upstream text before it can reach a log line
or an HTTP response.
"""

from __future__ import annotations

import json
import logging
import threading
import urllib.error
import urllib.request
from typing import Any, Callable, Mapping, Protocol

JSONRPC_VERSION = "2.0"
MCP_PROTOCOL_VERSION = "2025-06-18"
CLIENT_NAME = "0xdeck-t3-chat-bridge"
CLIENT_VERSION = "1.0.0"

REDACTED = "<redacted>"
MAX_DETAIL_CHARS = 400

TOOL_CALL = "tools/call"

# Requests that carry an unknown or expired MCP session are rejected at the
# session level. Observed against the live T3 relay (2026-12-06) from a
# short-lived probe that completed a real handshake and then sent a stale
# ``Mcp-Session-Id``: the reply was HTTP 404 with no content type and an empty
# body. The same request without the header answered HTTP 400 with a JSON-RPC
# ``-32600`` error, "MCP-Session-Id header is required; send initialize to start
# a session". Neither reply names the endpoint, so a non-handshake request that
# gets one of these statuses lost its session; the transport re-initializes once
# before it may report anything about the configured URL.
SESSION_REJECTION_STATUSES = frozenset({401, 403, 404})

logger = logging.getLogger(__name__)


class McpTransportError(Exception):
    """The endpoint could not be reached or answered with something unusable."""


class McpSessionError(McpTransportError):
    """The relay rejected the cached MCP session; a fresh handshake may recover it.

    ``signal`` describes the rejection without any secret (an HTTP status or a
    JSON-RPC code); it is the only part of a session rejection that reaches the
    recovery log line or the final error copy.
    """

    def __init__(self, signal: str) -> None:
        self.signal = signal
        super().__init__(f"T3 MCP endpoint rejected the MCP session ({signal}).")


class McpToolError(Exception):
    """The MCP server ran the tool and reported a failure."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(f"{code}: {message}")


class McpTransport(Protocol):
    """The narrow seam the bridge depends on; tests inject a fake."""

    def call_tool(self, name: str, arguments: Mapping[str, Any]) -> Mapping[str, Any]:
        """Call one MCP tool and return its ``structuredContent`` object."""


def is_session_error(code: Any, message: str) -> bool:
    """Narrow session-level JSON-RPC detection.

    Evidence-based on the shape the live relay answers for a missing session:
    ``-32600`` (invalid request) plus explicit "session" wording. Only the
    JSON-RPC invalid-request/server-error codes qualify, so an unrelated tool or
    configuration failure is never reclassified as a lost session.
    """

    if "session" not in message.casefold():
        return False
    return isinstance(code, int) and -32600 <= code <= -32000


class HttpMcpTransport:
    """JSON-RPC over HTTP transport for one MCP endpoint and one credential."""

    def __init__(
        self,
        endpoint: str,
        token: str,
        *,
        timeout_seconds: float = 20.0,
        opener: Callable[..., Any] | None = None,
    ) -> None:
        self._endpoint = endpoint
        self._token = token
        self._timeout_seconds = timeout_seconds
        self._opener = opener or urllib.request.urlopen
        self._request_id = 0
        self._session_id: str | None = None
        self._protocol_version = MCP_PROTOCOL_VERSION
        self._initialized = False
        # Bumped on every successful handshake. A caller that lost its session
        # remembers the generation it used; a later recovery only handshakes if
        # no other caller already replaced that generation.
        self._generation = 0
        # FastAPI runs the sync endpoints in a thread pool, so two requests can
        # share this transport. One handshake must happen, and request ids must
        # not collide.
        self._init_lock = threading.Lock()
        self._request_id_lock = threading.Lock()

    def __repr__(self) -> str:
        return (
            f"HttpMcpTransport(endpoint={self._endpoint!r}, token={REDACTED}, "
            f"initialized={self._initialized!r})"
        )

    __str__ = __repr__

    def call_tool(self, name: str, arguments: Mapping[str, Any]) -> Mapping[str, Any]:
        """Call one tool, recovering from exactly one lost session.

        A session-level rejection clears the cached session, re-initializes once
        and retries the same call once. The retry keeps the JSON-RPC id of the
        logical call, so the sequence for a recovered call is
        ``initialize``, ``notifications/initialized``, ``tools/call`` and the
        same three requests again. A second session-level rejection is surfaced
        instead of retried, and a credential or endpoint rejection during the
        handshake is never retried at all.
        """

        generation = self._ensure_initialized()

        payload = {
            "jsonrpc": JSONRPC_VERSION,
            "id": self._next_request_id(),
            "method": TOOL_CALL,
            "params": {"name": name, "arguments": dict(arguments)},
        }
        try:
            return self._call_once(payload)
        except McpSessionError as failure:
            self._reestablish_session(generation, failure)

        try:
            return self._call_once(payload)
        except McpSessionError as retried:
            # Bounded: one re-initialize and one retry already happened, so this
            # is a real failure. Only here is the configured URL worth naming.
            raise McpTransportError(
                "T3 MCP endpoint rejected the call after the bridge re-established "
                f"the MCP session ({retried.signal}); the call still failed. "
                "Check OXDECK_T3_MCP_URL."
            ) from None

    # -- protocol ---------------------------------------------------------

    def _call_once(self, payload: Mapping[str, Any]) -> Mapping[str, Any]:
        response = self._post(payload)
        result = response.get("result")
        if not isinstance(result, Mapping):
            raise McpTransportError("T3 MCP endpoint returned an unusable tool result.")
        if result.get("isError") is True:
            raise self._tool_failure(result)
        structured = result.get("structuredContent")
        if not isinstance(structured, Mapping):
            raise McpTransportError("T3 MCP endpoint returned a tool result without structured content.")
        return structured

    def _ensure_initialized(self) -> int:
        """Run the handshake once, even when several threads race on first use.

        Returns the session generation this caller is about to use, so a later
        session loss can be recovered once per generation instead of once per
        waiting request.
        """

        if self._initialized:
            return self._generation
        with self._init_lock:
            if not self._initialized:
                self._initialize()
            return self._generation

    def _reestablish_session(self, failed_generation: int, failure: McpSessionError) -> None:
        """Replace a rejected session with one handshake shared by all callers.

        Callers that failed on the same generation queue on ``_init_lock``; the
        first one re-initializes, the rest find a newer generation and reuse it.
        A handshake that fails leaves the transport uninitialized so the next
        call tries again instead of caching the failure.
        """

        with self._init_lock:
            if self._generation != failed_generation and self._initialized:
                return
            self._initialized = False
            self._session_id = None
            self._protocol_version = MCP_PROTOCOL_VERSION
            self._initialize()
        # One bounded line per re-established session: the signal only, never
        # the token, the session id or the endpoint.
        logger.info(
            "T3 MCP session re-established after a session-level rejection (%s)",
            failure.signal,
        )

    def _initialize(self) -> None:
        """Caller holds ``_init_lock``; sets ``_initialized`` only on success."""

        response, headers = self._post(
            {
                "jsonrpc": JSONRPC_VERSION,
                "id": self._next_request_id(),
                "method": "initialize",
                "params": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": CLIENT_NAME, "version": CLIENT_VERSION},
                },
            },
            return_headers=True,
            handshake=True,
        )
        result = response.get("result")
        negotiated = result.get("protocolVersion") if isinstance(result, Mapping) else None
        if isinstance(negotiated, str) and negotiated:
            self._protocol_version = negotiated
        session_id = headers.get("mcp-session-id")
        if isinstance(session_id, str) and session_id:
            self._session_id = session_id
        self._post(
            {"jsonrpc": JSONRPC_VERSION, "method": "notifications/initialized", "params": {}},
            expect_response=False,
            handshake=True,
        )
        self._initialized = True
        self._generation += 1

    def _next_request_id(self) -> int:
        with self._request_id_lock:
            self._request_id += 1
            return self._request_id

    def _headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {self._token}",
            "MCP-Protocol-Version": self._protocol_version,
            "User-Agent": f"{CLIENT_NAME}/{CLIENT_VERSION}",
        }
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        return headers

    def _post(
        self,
        payload: Mapping[str, Any],
        *,
        expect_response: bool = True,
        return_headers: bool = False,
        handshake: bool = False,
    ) -> Any:
        """POST one JSON-RPC message.

        ``handshake`` marks the two handshake requests: a 401/403 there is a
        credential rejection and a 404 is a wrong endpoint, neither of which may
        be retried as a session loss.
        """

        body = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            self._endpoint,
            data=body,
            headers=self._headers(),
            method="POST",
        )
        try:
            with self._opener(request, timeout=self._timeout_seconds) as response:
                headers = {key.lower(): value for key, value in response.headers.items()}
                if not expect_response:
                    response.read()
                    return ({}, headers) if return_headers else {}
                content_type = headers.get("content-type", "")
                if "text/event-stream" in content_type:
                    message = self._read_sse(response)
                else:
                    message = self._decode_json(response.read())
        except urllib.error.HTTPError as exc:
            raise self._http_failure(exc, handshake=handshake) from None
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", exc)
            raise McpTransportError(
                f"T3 MCP endpoint is unreachable ({self._redact(str(reason))})."
            ) from None
        except (TimeoutError, OSError) as exc:
            raise McpTransportError(
                f"T3 MCP endpoint did not answer ({type(exc).__name__}: {self._redact(str(exc))})."
            ) from None

        if not isinstance(message, Mapping):
            raise McpTransportError("T3 MCP endpoint returned a malformed JSON-RPC message.")
        error = message.get("error")
        if isinstance(error, Mapping):
            code = error.get("code")
            text = str(error.get("message") or "no message")
            if not handshake and is_session_error(code, text):
                raise McpSessionError(f"JSON-RPC {code}")
            raise McpTransportError(
                f"T3 MCP endpoint rejected the request ({code}): {self._redact(text)}"
            )
        return (message, headers) if return_headers else message

    def _read_sse(self, response: Any) -> Mapping[str, Any] | None:
        """Return the first JSON-RPC object carrying an ``id`` from an SSE stream."""

        data_lines: list[str] = []

        def collect() -> Mapping[str, Any] | None:
            if not data_lines:
                return None
            decoded = self._decode_json("\n".join(data_lines).encode("utf-8"))
            data_lines.clear()
            if isinstance(decoded, Mapping) and "id" in decoded:
                return decoded
            return None

        for raw_line in response:
            line = raw_line.decode("utf-8", "replace").rstrip("\r\n")
            if not line:
                found = collect()
                if found is not None:
                    return found
                continue
            if line.startswith(":"):
                continue
            if line.startswith("data:"):
                data_lines.append(line[len("data:") :].lstrip())
        return collect()

    @staticmethod
    def _decode_json(raw: bytes) -> Any:
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise McpTransportError(f"T3 MCP endpoint returned invalid JSON ({type(exc).__name__}).") from None

    def _http_failure(self, exc: urllib.error.HTTPError, *, handshake: bool) -> McpTransportError:
        """Classify one HTTP failure into a session loss or a real endpoint error."""

        status = exc.code
        try:
            raw = exc.read()
        except OSError:
            raw = b""
        if not handshake:
            if status in SESSION_REJECTION_STATUSES:
                return McpSessionError(f"HTTP {status}")
            rpc_error = _jsonrpc_error(raw)
            if rpc_error is not None and is_session_error(
                rpc_error.get("code"), str(rpc_error.get("message") or "")
            ):
                return McpSessionError(f"JSON-RPC {rpc_error.get('code')}")
        if status in (401, 403):
            return McpTransportError(
                f"T3 MCP endpoint rejected the bridge credential (HTTP {status}). "
                "Issue a fresh OAuth token and update the credential file."
            )
        if status == 404:
            return McpTransportError("T3 MCP endpoint not found (HTTP 404). Check OXDECK_T3_MCP_URL.")
        detail = self._redact(" ".join(raw[:MAX_DETAIL_CHARS].decode("utf-8", "replace").split()))
        suffix = f": {detail}" if detail else ""
        return McpTransportError(f"T3 MCP endpoint returned HTTP {status}{suffix}")

    def _tool_failure(self, result: Mapping[str, Any]) -> McpToolError:
        text = ""
        content = result.get("content")
        if isinstance(content, list):
            for part in content:
                if isinstance(part, Mapping) and isinstance(part.get("text"), str):
                    text = part["text"]
                    break
        code = "tool_error"
        message = text or "The T3 tool call failed."
        try:
            parsed = json.loads(text)
        except (TypeError, ValueError):
            parsed = None
        if isinstance(parsed, Mapping):
            candidate_code = parsed.get("code") or parsed.get("_tag")
            if isinstance(candidate_code, str) and candidate_code:
                code = candidate_code
            candidate_message = parsed.get("message")
            if isinstance(candidate_message, str) and candidate_message:
                message = candidate_message
        return McpToolError(code, self._redact(message))

    def _redact(self, value: str) -> str:
        text = value.replace(self._token, REDACTED) if self._token else value
        text = " ".join(text.split())
        return text[:MAX_DETAIL_CHARS]


def _jsonrpc_error(raw: bytes) -> Mapping[str, Any] | None:
    """The ``error`` object of an HTTP failure body, when it is JSON-RPC."""

    try:
        decoded = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(decoded, Mapping):
        return None
    error = decoded.get("error")
    return error if isinstance(error, Mapping) else None
