"""Minimal MCP (JSON-RPC over HTTP) client for the T3 Code bridge.

T3 Code exposes an OAuth-protected MCP endpoint at ``https://<environment>/mcp``.
The bridge needs four methods of the protocol: ``initialize``,
``notifications/initialized`` and ``tools/call`` (plus SSE or JSON framing).
Everything that knows about HTTP and JSON-RPC lives here behind
:class:`McpTransport`, a one-method interface, so the bridge logic and its
tests never open a socket.

The OAuth bearer token is stored in a private attribute, is redacted from
``repr``, and is scrubbed from any upstream text before it can reach a log line
or an HTTP response.
"""

from __future__ import annotations

import json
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


class McpTransportError(Exception):
    """The endpoint could not be reached or answered with something unusable."""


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
        self._ensure_initialized()

        response = self._post(
            {
                "jsonrpc": JSONRPC_VERSION,
                "id": self._next_request_id(),
                "method": TOOL_CALL,
                "params": {"name": name, "arguments": dict(arguments)},
            }
        )
        result = response.get("result")
        if not isinstance(result, Mapping):
            raise McpTransportError("T3 MCP endpoint returned an unusable tool result.")
        if result.get("isError") is True:
            raise self._tool_failure(result)
        structured = result.get("structuredContent")
        if not isinstance(structured, Mapping):
            raise McpTransportError("T3 MCP endpoint returned a tool result without structured content.")
        return structured

    # -- protocol ---------------------------------------------------------

    def _ensure_initialized(self) -> None:
        """Run the handshake once, even when several threads race on first use."""

        if self._initialized:
            return
        with self._init_lock:
            if not self._initialized:
                self._initialize()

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
        )
        self._initialized = True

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
    ) -> Any:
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
            raise McpTransportError(self._http_failure_message(exc)) from None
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
            text = error.get("message")
            raise McpTransportError(
                f"T3 MCP endpoint rejected the request ({code}): {self._redact(str(text or 'no message'))}"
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

    def _http_failure_message(self, exc: urllib.error.HTTPError) -> str:
        status = exc.code
        if status in (401, 403):
            return (
                f"T3 MCP endpoint rejected the bridge credential (HTTP {status}). "
                "Issue a fresh OAuth token and update the credential file."
            )
        if status == 404:
            return "T3 MCP endpoint not found (HTTP 404). Check OXDECK_T3_MCP_URL."
        try:
            snippet = exc.read()[:MAX_DETAIL_CHARS].decode("utf-8", "replace")
        except OSError:
            snippet = ""
        detail = self._redact(" ".join(snippet.split()))
        suffix = f": {detail}" if detail else ""
        return f"T3 MCP endpoint returned HTTP {status}{suffix}"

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
