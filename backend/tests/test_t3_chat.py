"""Tests for the single-conversation T3 Code chat bridge.

Every test injects a fake MCP transport or a fake HTTP opener, so nothing here
opens a socket, needs a T3 environment, or depends on a live conversation. The
fixtures use obviously fake ids; no real conversation id or credential appears
in this file.
"""

from __future__ import annotations

import json
from typing import Any, Mapping

import pytest
from fastapi.testclient import TestClient

from app.main import app as fastapi_app
from app.t3_chat import config as t3_config
from app.t3_chat import routes as t3_routes
from app.t3_chat.bridge import MESSAGE_LIMIT, T3ChatBridge
from app.t3_chat.mcp import (
    HttpMcpTransport,
    McpToolError,
    McpTransportError,
)

FAKE_TOKEN = "fake-bearer-token-for-tests"
FAKE_CONVERSATION_ID = "test-conversation-0000"


class FakeTransport:
    """Records calls and replays scripted MCP tool results."""

    def __init__(self, responses: Mapping[str, list[Any]]) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self._responses = {name: list(values) for name, values in responses.items()}

    def call_tool(self, name: str, arguments: Mapping[str, Any]) -> Mapping[str, Any]:
        self.calls.append((name, dict(arguments)))
        queue = self._responses.get(name) or []
        if not queue:
            raise AssertionError(f"unexpected MCP tool call: {name}")
        result = queue.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    def calls_for(self, name: str) -> list[dict[str, Any]]:
        return [arguments for called, arguments in self.calls if called == name]


def thread(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "threadId": FAKE_CONVERSATION_ID,
        "title": "Bridge smoke conversation",
        "status": "idle",
        "activeRunId": None,
        "latestRunId": None,
        "pendingRequestCount": 0,
        "itemCount": 2,
    }
    base.update(overrides)
    return base


def item(position: int, item_type: str, text: str, **overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "position": position,
        "itemId": f"item-{position}",
        "type": item_type,
        "status": "completed",
        "text": text,
        "textTruncated": False,
        "updatedAt": "2026-12-05T09:00:00.000Z",
        "visibility": "local",
    }
    base.update(overrides)
    return base


def read_page(
    *,
    thread_detail: dict[str, Any],
    items: list[dict[str, Any]],
    has_more: bool = False,
    next_position: int | None = None,
) -> dict[str, Any]:
    return {
        "thread": thread_detail,
        "recentRuns": [],
        "items": items,
        "nextPosition": next_position,
        "hasMore": has_more,
    }


@pytest.fixture()
def client() -> TestClient:
    return TestClient(fastapi_app)


def use_transport(monkeypatch: pytest.MonkeyPatch, transport: FakeTransport) -> T3ChatBridge:
    """Point the routes at a bridge backed by the fake transport."""

    bridge = T3ChatBridge(transport, FAKE_CONVERSATION_ID)
    monkeypatch.setattr(t3_routes, "resolve_bridge", lambda: bridge)
    return bridge


# -- configuration --------------------------------------------------------


def test_config_reports_every_missing_setting() -> None:
    with pytest.raises(t3_config.T3ChatConfigMissing) as excinfo:
        t3_config.resolve_config({})

    assert excinfo.value.missing == (
        t3_config.MCP_URL_ENV,
        t3_config.CONVERSATION_ENV,
        t3_config.TOKEN_FILE_ENV,
        t3_config.TOKEN_ENV,
    )
    assert t3_config.MCP_URL_ENV in str(excinfo.value)


def test_config_reads_token_from_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    token_file = tmp_path / "token"
    token_file.write_text(f"{FAKE_TOKEN}\n", encoding="utf-8")

    config = t3_config.resolve_config(
        {
            t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
            t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
            t3_config.TOKEN_FILE_ENV: str(token_file),
        }
    )

    assert config.token == FAKE_TOKEN
    assert config.conversation_id == FAKE_CONVERSATION_ID
    assert config.timeout_seconds == t3_config.DEFAULT_TIMEOUT_SECONDS
    assert FAKE_TOKEN not in repr(config)


def test_config_prefers_token_file_over_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    token_file = tmp_path / "token"
    token_file.write_text("file-token\n", encoding="utf-8")

    config = t3_config.resolve_config(
        {
            t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
            t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
            t3_config.TOKEN_FILE_ENV: str(token_file),
            t3_config.TOKEN_ENV: "env-token",
        }
    )

    assert config.token == "file-token"


@pytest.mark.parametrize(
    "url",
    [
        "t3.example.test/mcp",
        "http://t3.example.test/mcp",
        "https://t3.example.test",
        "ftp://t3.example.test/mcp",
    ],
)
def test_config_rejects_unusable_mcp_url(url: str) -> None:
    with pytest.raises(t3_config.T3ChatConfigError):
        t3_config.resolve_config(
            {
                t3_config.MCP_URL_ENV: url,
                t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                t3_config.TOKEN_ENV: FAKE_TOKEN,
            }
        )


def test_config_accepts_loopback_http_and_clamps_timeout() -> None:
    config = t3_config.resolve_config(
        {
            t3_config.MCP_URL_ENV: "http://127.0.0.1:3773/mcp",
            t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
            t3_config.TOKEN_ENV: FAKE_TOKEN,
            t3_config.TIMEOUT_ENV: "900",
        }
    )

    assert config.timeout_seconds == t3_config.MAX_TIMEOUT_SECONDS


def test_config_error_never_echoes_the_credential() -> None:
    with pytest.raises(t3_config.T3ChatConfigError) as excinfo:
        t3_config.resolve_config(
            {
                t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
                t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                t3_config.TOKEN_FILE_ENV: "/nonexistent/secret-token-file",
            }
        )

    assert "/nonexistent" not in str(excinfo.value)


# -- read endpoint --------------------------------------------------------


def test_read_reports_not_configured(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    def missing() -> T3ChatBridge:
        raise t3_config.T3ChatConfigMissing((t3_config.MCP_URL_ENV,))

    monkeypatch.setattr(t3_routes, "resolve_bridge", missing)

    response = client.get("/api/t3/chat")

    assert response.status_code == 200
    payload = response.json()
    assert payload["configured"] is False
    assert payload["missing"] == [t3_config.MCP_URL_ENV]
    assert payload["messages"] == []
    assert payload["conversation"] is None


def test_read_maps_history_roles_order_and_text(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=4), items=[item(1, "user_message", "ignored head")]),
                read_page(
                    thread_detail=thread(itemCount=4),
                    items=[
                        item(3, "assistant_message", "Second reply"),
                        item(2, "user_message", "First question"),
                        item(4, "error", "Provider failed"),
                        item(5, "tool_call", "[filtered]"),
                        item(6, "assistant_message", "   "),
                    ],
                ),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    response = client.get("/api/t3/chat")

    assert response.status_code == 200
    payload = response.json()
    assert payload["configured"] is True
    assert [message["role"] for message in payload["messages"]] == ["user", "assistant", "system"]
    assert [message["text"] for message in payload["messages"]] == [
        "First question",
        "Second reply",
        "Provider failed",
    ]
    assert payload["messages"][0]["createdAt"] == "2026-12-05T09:00:00.000Z"
    assert payload["conversation"]["title"] == "Bridge smoke conversation"
    assert payload["conversation"]["pending"] is False
    assert payload["limits"]["maxMessageChars"] == t3_routes.MAX_MESSAGE_CHARS


def test_read_never_exposes_the_conversation_id(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=1), items=[]),
                read_page(thread_detail=thread(itemCount=1), items=[item(1, "user_message", "hi")]),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    response = client.get("/api/t3/chat")

    assert FAKE_CONVERSATION_ID not in response.text
    assert FAKE_TOKEN not in response.text


def test_read_reports_pending_run(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(status="running", activeRunId="run-1", itemCount=1), items=[]),
                read_page(
                    thread_detail=thread(status="running", activeRunId="run-1", itemCount=1),
                    items=[item(1, "user_message", "Do the thing")],
                ),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat").json()

    assert payload["conversation"]["pending"] is True
    assert payload["conversation"]["status"] == "running"
    assert payload["conversation"]["failed"] is False


def test_read_reports_failed_run_reason(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(status="failed", itemCount=2), items=[]),
                read_page(
                    thread_detail=thread(status="failed", itemCount=2),
                    items=[
                        item(1, "user_message", "Do the thing"),
                        item(2, "error", "Provider rejected the model request"),
                    ],
                ),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat").json()

    assert payload["conversation"]["failed"] is True
    assert payload["conversation"]["failureReason"] == "Provider rejected the model request"


def test_read_waits_for_the_active_run_and_returns_the_completed_reply(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                read_page(
                    thread_detail=thread(status="running", activeRunId="run-7", itemCount=1),
                    items=[item(1, "user_message", "Do the thing")],
                ),
                read_page(thread_detail=thread(status="completed", itemCount=2), items=[]),
                read_page(
                    thread_detail=thread(status="completed", itemCount=2),
                    items=[
                        item(1, "user_message", "Do the thing"),
                        item(2, "assistant_message", "Done."),
                    ],
                ),
            ],
            "t3_thread_wait": [{"threadId": FAKE_CONVERSATION_ID, "runId": "run-7", "status": "completed", "timedOut": False}],
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat", params={"wait_ms": 5000}).json()

    assert transport.calls_for("t3_thread_wait") == [
        {"threadId": FAKE_CONVERSATION_ID, "runId": "run-7", "timeoutMs": 5000}
    ]
    assert payload["conversation"]["pending"] is False
    assert payload["messages"][-1]["text"] == "Done."


def test_read_keeps_pending_when_the_wait_times_out(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
            ],
            "t3_thread_wait": [{"threadId": FAKE_CONVERSATION_ID, "runId": "run-7", "status": "running", "timedOut": True}],
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat", params={"wait_ms": 1500}).json()

    assert payload["conversation"]["pending"] is True
    assert len(transport.calls_for("t3_thread_read")) == 2


def test_read_pages_from_the_tail_of_a_long_conversation(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=900), items=[]),
                read_page(
                    thread_detail=thread(itemCount=900),
                    items=[item(890, "assistant_message", "old"), item(899, "assistant_message", "newest")],
                ),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    client.get("/api/t3/chat")

    pages = transport.calls_for("t3_thread_read")
    assert pages[0]["limit"] == 1
    assert pages[1]["afterPosition"] == 900 - MESSAGE_LIMIT - 1


def test_read_widens_the_window_when_the_tail_holds_no_messages(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=900), items=[]),
                read_page(
                    thread_detail=thread(itemCount=900),
                    items=[item(880, "tool_call", "activity only")],
                ),
                read_page(
                    thread_detail=thread(itemCount=900),
                    items=[item(400, "assistant_message", "older but real")],
                ),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat").json()

    pages = transport.calls_for("t3_thread_read")
    assert pages[1]["afterPosition"] == 900 - (MESSAGE_LIMIT + 1)
    assert pages[2]["afterPosition"] == 900 - (MESSAGE_LIMIT + 1) * 4
    assert [message["text"] for message in payload["messages"]] == ["older but real"]


def test_read_returns_an_empty_history_when_every_window_is_empty(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=3), items=[]),
                read_page(thread_detail=thread(itemCount=3), items=[]),
                read_page(thread_detail=thread(itemCount=3), items=[]),
            ]
        }
    )
    use_transport(monkeypatch, transport)

    payload = client.get("/api/t3/chat").json()

    assert payload["messages"] == []
    assert payload["conversation"]["pending"] is False


def test_read_rejects_out_of_range_wait(client: TestClient) -> None:
    response = client.get("/api/t3/chat", params={"wait_ms": 600000})

    assert response.status_code == 422


def test_read_maps_transport_failure_to_502(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport({"t3_thread_read": [McpTransportError("T3 MCP endpoint is unreachable (refused).")]})
    use_transport(monkeypatch, transport)

    response = client.get("/api/t3/chat")

    assert response.status_code == 502
    assert "unavailable" in response.json()["detail"].lower()


def test_read_maps_tool_failure_and_hides_the_credential(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    """A tool error that echoes the credential still reaches neither browser nor log."""

    caplog.set_level("INFO")
    responses = [
        FakeHttpResponse({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18"}}),
        FakeHttpResponse({}),
        FakeHttpResponse(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "result": {
                    "isError": True,
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {"code": "thread_not_found", "message": f"no such thread {FAKE_TOKEN}"}
                            ),
                        }
                    ],
                },
            }
        ),
    ]
    transport = HttpMcpTransport(
        "https://t3.example.test/mcp",
        FAKE_TOKEN,
        opener=lambda *_args, **_kwargs: responses.pop(0),
    )
    monkeypatch.setattr(
        t3_routes,
        "resolve_bridge",
        lambda: T3ChatBridge(transport, FAKE_CONVERSATION_ID),
    )

    response = client.get("/api/t3/chat")

    assert response.status_code == 502
    assert FAKE_TOKEN not in response.text
    assert FAKE_TOKEN not in caplog.text
    assert "conversation was not found" in response.json()["detail"]


def test_read_strips_bearer_like_text_from_unmapped_tool_errors(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    transport = FakeTransport(
        {"t3_thread_read": [McpToolError("orchestration_error", "upstream said Bearer abc123 is not valid")]}
    )
    use_transport(monkeypatch, transport)

    response = client.get("/api/t3/chat")

    assert response.status_code == 502
    assert "abc123" not in response.text
    assert "<redacted>" in response.json()["detail"]


# -- send endpoint --------------------------------------------------------


def test_send_posts_to_the_configured_conversation(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {
            "t3_thread_send": [
                {
                    "threadId": FAKE_CONVERSATION_ID,
                    "messageId": "message-1",
                    "runId": "run-9",
                    "status": "queued",
                    "delivery": "queued",
                }
            ]
        }
    )
    use_transport(monkeypatch, transport)

    response = client.post("/api/t3/chat/messages", json={"text": "  hello bridge  "})

    assert response.status_code == 200
    assert response.json() == {
        "configured": True,
        "sent": {"runId": "run-9", "delivery": "queued", "status": "queued"},
    }
    assert transport.calls_for("t3_thread_send") == [
        {"threadId": FAKE_CONVERSATION_ID, "message": "hello bridge", "mode": "queue"}
    ]
    assert FAKE_CONVERSATION_ID not in response.text


@pytest.mark.parametrize("text", ["", "   "])
def test_send_rejects_an_empty_message(monkeypatch: pytest.MonkeyPatch, client: TestClient, text: str) -> None:
    transport = FakeTransport({})
    use_transport(monkeypatch, transport)

    response = client.post("/api/t3/chat/messages", json={"text": text})

    assert response.status_code == 400
    assert transport.calls == []


def test_send_rejects_an_oversized_message(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport({})
    use_transport(monkeypatch, transport)

    response = client.post("/api/t3/chat/messages", json={"text": "x" * (t3_routes.MAX_MESSAGE_CHARS + 1)})

    assert response.status_code == 400
    assert transport.calls == []


def test_send_reports_not_configured(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    def missing() -> T3ChatBridge:
        raise t3_config.T3ChatConfigMissing((t3_config.CONVERSATION_ENV,))

    monkeypatch.setattr(t3_routes, "resolve_bridge", missing)

    response = client.post("/api/t3/chat/messages", json={"text": "hello"})

    assert response.status_code == 503
    assert t3_config.CONVERSATION_ENV in response.json()["detail"]


def test_send_maps_not_sendable_tool_failure(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    transport = FakeTransport(
        {"t3_thread_send": [McpToolError("thread_not_sendable", "thread is archived")]}
    )
    use_transport(monkeypatch, transport)

    response = client.post("/api/t3/chat/messages", json={"text": "hello"})

    assert response.status_code == 502
    assert "cannot accept a new turn" in response.json()["detail"]


# -- JSON-RPC transport ---------------------------------------------------


class FakeHttpResponse:
    def __init__(self, payload: Any, *, headers: Mapping[str, str] | None = None, sse: bool = False) -> None:
        self._body = json.dumps(payload).encode("utf-8") if not sse else payload
        self.headers = dict(headers or {"Content-Type": "application/json"})
        if sse:
            self.headers["Content-Type"] = "text/event-stream"

    def read(self) -> bytes:
        return self._body

    def __iter__(self):
        return iter(self._body.splitlines(keepends=True))

    def __enter__(self) -> "FakeHttpResponse":
        return self

    def __exit__(self, *_exc: object) -> None:
        return None


def test_transport_initializes_then_calls_the_tool() -> None:
    requests: list[Any] = []
    responses = [
        FakeHttpResponse(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "result": {"protocolVersion": "2025-06-18", "capabilities": {}},
            },
            headers={"Content-Type": "application/json", "Mcp-Session-Id": "session-1"},
        ),
        FakeHttpResponse({}, headers={"Content-Type": "application/json"}),
        FakeHttpResponse(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "result": {"isError": False, "structuredContent": {"thread": {"title": "T"}, "items": []}},
            }
        ),
    ]

    def opener(request: Any, timeout: float = 0.0) -> FakeHttpResponse:
        requests.append((request, timeout))
        return responses.pop(0)

    transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)
    result = transport.call_tool("t3_thread_read", {"threadId": FAKE_CONVERSATION_ID})

    assert result == {"thread": {"title": "T"}, "items": []}
    assert [request.get_method() for request, _ in requests] == ["POST", "POST", "POST"]
    bodies = [json.loads(request.data) for request, _ in requests]
    assert bodies[0]["method"] == "initialize"
    assert bodies[1]["method"] == "notifications/initialized"
    assert bodies[1].get("id") is None
    assert bodies[2]["method"] == "tools/call"
    assert bodies[2]["params"] == {
        "name": "t3_thread_read",
        "arguments": {"threadId": FAKE_CONVERSATION_ID},
    }
    assert requests[2][0].headers["Authorization"] == f"Bearer {FAKE_TOKEN}"
    assert requests[2][0].headers["Mcp-session-id"] == "session-1"
    assert FAKE_TOKEN not in repr(transport)


def test_transport_parses_a_server_sent_event_response() -> None:
    sse_body = (
        b'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}\n\n'
        b'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"ok":true}}}\n\n'
    )
    responses = [
        FakeHttpResponse(sse_body, sse=True),
        FakeHttpResponse(b"", sse=True),
        FakeHttpResponse(
            b'event: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"structuredContent":{"ok":true}}}\n\n',
            sse=True,
        ),
    ]

    transport = HttpMcpTransport(
        "https://t3.example.test/mcp",
        FAKE_TOKEN,
        opener=lambda *_args, **_kwargs: responses.pop(0),
    )

    assert transport.call_tool("t3_thread_read", {}) == {"ok": True}


def test_transport_surfaces_a_tool_error_without_the_credential() -> None:
    responses = [
        FakeHttpResponse({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18"}}),
        FakeHttpResponse({}),
        FakeHttpResponse(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": json.dumps({"code": "thread_not_found", "message": f"token {FAKE_TOKEN} rejected"})}],
                },
            }
        ),
    ]
    transport = HttpMcpTransport(
        "https://t3.example.test/mcp",
        FAKE_TOKEN,
        opener=lambda *_args, **_kwargs: responses.pop(0),
    )

    with pytest.raises(McpToolError) as excinfo:
        transport.call_tool("t3_thread_read", {})

    assert excinfo.value.code == "thread_not_found"
    assert FAKE_TOKEN not in str(excinfo.value)


def test_transport_rejects_a_result_without_structured_content() -> None:
    responses = [
        FakeHttpResponse({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18"}}),
        FakeHttpResponse({}),
        FakeHttpResponse({"jsonrpc": "2.0", "id": 2, "result": {"content": []}}),
    ]
    transport = HttpMcpTransport(
        "https://t3.example.test/mcp",
        FAKE_TOKEN,
        opener=lambda *_args, **_kwargs: responses.pop(0),
    )

    with pytest.raises(McpTransportError):
        transport.call_tool("t3_thread_read", {})


# -- bridge unit coverage -------------------------------------------------


def test_bridge_rejects_an_empty_conversation_id() -> None:
    with pytest.raises(ValueError):
        T3ChatBridge(FakeTransport({}), "   ")


def test_bridge_filters_inherited_and_empty_items() -> None:
    transport = FakeTransport(
        {
            "t3_thread_read": [
                read_page(thread_detail=thread(itemCount=3), items=[]),
                read_page(
                    thread_detail=thread(itemCount=3),
                    items=[
                        item(1, "user_message", "kept"),
                        item(2, "assistant_message", "inherited", visibility="inherited"),
                        item(3, "assistant_message", "  "),
                    ],
                ),
            ]
        }
    )

    conversation = T3ChatBridge(transport, FAKE_CONVERSATION_ID).read_conversation()

    assert [message.text for message in conversation.messages] == ["kept"]
