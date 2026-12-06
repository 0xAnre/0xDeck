"""Tests for the single-conversation T3 Code chat bridge.

Plain ``unittest`` on purpose: CI runs ``python -m unittest discover -s tests``
with only ``backend/requirements.txt`` installed, so no pytest-only construct
may appear in this file. Every test injects a fake MCP transport or a fake HTTP
opener, so nothing here opens a socket, needs a T3 environment or depends on a
live conversation. The fixtures use obviously fake ids; no real conversation id
or credential appears in this file.
"""

from __future__ import annotations

import io
import json
import tempfile
import threading
import time
import unittest
import urllib.error
from pathlib import Path
from typing import Any, Callable, Mapping
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import app as fastapi_app
from app.t3_chat import config as t3_config
from app.t3_chat import routes as t3_routes
from app.t3_chat.bridge import MESSAGE_LIMIT, T3ChatBridge
from app.t3_chat.mcp import HttpMcpTransport, McpToolError, McpTransportError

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


class FakeHttpResponse:
    """Minimal ``urlopen`` result: JSON body or a server-sent-event stream."""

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


def initialize_response(session_id: str | None = "session-1") -> FakeHttpResponse:
    """A successful handshake reply, optionally establishing a session id."""

    headers = {"Content-Type": "application/json"}
    if session_id is not None:
        headers["Mcp-Session-Id"] = session_id
    return FakeHttpResponse(
        {"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18", "capabilities": {}}},
        headers=headers,
    )


def tool_response(payload: Mapping[str, Any], request_id: int = 2) -> FakeHttpResponse:
    """A ``tools/call`` reply carrying ``payload`` as its structured content."""

    return FakeHttpResponse(
        {"jsonrpc": "2.0", "id": request_id, "result": {"structuredContent": dict(payload)}}
    )


def http_failure(status: int, body: bytes = b"", content_type: str | None = None) -> urllib.error.HTTPError:
    """A scripted ``urlopen`` HTTPError with an optional JSON-RPC body."""

    headers = {"Content-Type": content_type} if content_type else {}
    return urllib.error.HTTPError(
        "https://t3.example.test/mcp", status, "scripted failure", headers, io.BytesIO(body)
    )


class ScriptedOpener:
    """Pops one scripted response (or raises one scripted exception) per request."""

    def __init__(self, script: list[Any]) -> None:
        self._script = list(script)
        self.requests: list[Any] = []
        self._lock = threading.Lock()

    def __call__(self, request: Any, timeout: float = 0.0) -> Any:
        with self._lock:
            if not self._script:
                raise AssertionError("scripted opener ran out of responses")
            self.requests.append(request)
            item = self._script.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    @property
    def methods(self) -> list[str]:
        return [json.loads(request.data)["method"] for request in self.requests]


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


class T3ChatTestCase(unittest.TestCase):
    """Shared fixtures: an HTTP client, a temp dir and a replaceable resolver."""

    def setUp(self) -> None:
        self.client = TestClient(fastapi_app)
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.temp_path = Path(self.temp_dir.name)

    def patch_resolver(self, resolver: Callable[[], T3ChatBridge]) -> None:
        """Point the routes at ``resolver`` for the duration of the test."""

        patcher = patch.object(t3_routes, "resolve_bridge", resolver)
        patcher.start()
        self.addCleanup(patcher.stop)

    def use_transport(self, transport: FakeTransport, **bridge_options: Any) -> T3ChatBridge:
        """Back the routes with a bridge that talks to the fake transport."""

        bridge = T3ChatBridge(transport, FAKE_CONVERSATION_ID, **bridge_options)
        self.patch_resolver(lambda: bridge)
        return bridge

    def use_missing_config(self, *missing: str) -> None:
        def resolver() -> T3ChatBridge:
            raise t3_config.T3ChatConfigMissing(tuple(missing))

        self.patch_resolver(resolver)


# -- configuration --------------------------------------------------------


class ConfigTests(T3ChatTestCase):
    def test_reports_every_missing_setting(self) -> None:
        with self.assertRaises(t3_config.T3ChatConfigMissing) as ctx:
            t3_config.resolve_config({})

        self.assertEqual(
            ctx.exception.missing,
            (
                t3_config.MCP_URL_ENV,
                t3_config.CONVERSATION_ENV,
                t3_config.TOKEN_FILE_ENV,
                t3_config.TOKEN_ENV,
            ),
        )
        self.assertIn(t3_config.MCP_URL_ENV, str(ctx.exception))

    def test_reads_the_token_from_a_file(self) -> None:
        token_file = self.temp_path / "token"
        token_file.write_text(f"{FAKE_TOKEN}\n", encoding="utf-8")

        config = t3_config.resolve_config(
            {
                t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
                t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                t3_config.TOKEN_FILE_ENV: str(token_file),
            }
        )

        self.assertEqual(config.token, FAKE_TOKEN)
        self.assertEqual(config.conversation_id, FAKE_CONVERSATION_ID)
        self.assertEqual(config.timeout_seconds, t3_config.DEFAULT_TIMEOUT_SECONDS)
        self.assertNotIn(FAKE_TOKEN, repr(config))

    def test_prefers_the_token_file_over_the_environment(self) -> None:
        token_file = self.temp_path / "token"
        token_file.write_text("file-token\n", encoding="utf-8")

        config = t3_config.resolve_config(
            {
                t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
                t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                t3_config.TOKEN_FILE_ENV: str(token_file),
                t3_config.TOKEN_ENV: "env-token",
            }
        )

        self.assertEqual(config.token, "file-token")

    def test_rejects_an_unusable_mcp_url(self) -> None:
        for url in (
            "t3.example.test/mcp",
            "http://t3.example.test/mcp",
            "https://t3.example.test",
            "ftp://t3.example.test/mcp",
        ):
            with self.subTest(url=url):
                with self.assertRaises(t3_config.T3ChatConfigError):
                    t3_config.resolve_config(
                        {
                            t3_config.MCP_URL_ENV: url,
                            t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                            t3_config.TOKEN_ENV: FAKE_TOKEN,
                        }
                    )

    def test_accepts_loopback_http_and_clamps_the_timeout(self) -> None:
        config = t3_config.resolve_config(
            {
                t3_config.MCP_URL_ENV: "http://127.0.0.1:3773/mcp",
                t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                t3_config.TOKEN_ENV: FAKE_TOKEN,
                t3_config.TIMEOUT_ENV: "900",
            }
        )

        self.assertEqual(config.timeout_seconds, t3_config.MAX_TIMEOUT_SECONDS)

    def test_never_echoes_the_credential_in_a_config_error(self) -> None:
        with self.assertRaises(t3_config.T3ChatConfigError) as ctx:
            t3_config.resolve_config(
                {
                    t3_config.MCP_URL_ENV: "https://t3.example.test/mcp",
                    t3_config.CONVERSATION_ENV: FAKE_CONVERSATION_ID,
                    t3_config.TOKEN_FILE_ENV: "/nonexistent/secret-token-file",
                }
            )

        self.assertNotIn("/nonexistent", str(ctx.exception))


# -- read endpoint --------------------------------------------------------


class ReadRouteTests(T3ChatTestCase):
    def test_reports_not_configured(self) -> None:
        self.use_missing_config(t3_config.MCP_URL_ENV)

        response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIs(payload["configured"], False)
        self.assertEqual(payload["missing"], [t3_config.MCP_URL_ENV])
        self.assertEqual(payload["messages"], [])
        self.assertIsNone(payload["conversation"])

    def test_maps_history_roles_order_and_text(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(itemCount=6), items=[item(1, "user_message", "ignored head")]),
                    read_page(
                        thread_detail=thread(itemCount=6),
                        items=[
                            item(4, "assistant_message", "Second reply"),
                            item(2, "user_message", "First question"),
                            item(3, "proposed_plan", "Plan: read the file first"),
                            item(5, "tool_call", "[filtered]"),
                            item(6, "assistant_message", "   "),
                        ],
                    ),
                ]
            }
        )
        self.use_transport(transport)

        response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIs(payload["configured"], True)
        self.assertEqual(
            [message["role"] for message in payload["messages"]],
            ["user", "plan", "assistant"],
        )
        self.assertEqual(
            [message["text"] for message in payload["messages"]],
            ["First question", "Plan: read the file first", "Second reply"],
        )
        self.assertEqual(payload["messages"][0]["createdAt"], "2026-12-05T09:00:00.000Z")
        self.assertEqual(payload["conversation"]["title"], "Bridge smoke conversation")
        self.assertIs(payload["conversation"]["pending"], False)
        self.assertEqual(payload["limits"]["maxMessageChars"], t3_routes.MAX_MESSAGE_CHARS)
        self.assertEqual(payload["limits"]["maxWaitMs"], 18_000)

    def test_never_exposes_the_conversation_id_or_the_token(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(itemCount=1), items=[]),
                    read_page(thread_detail=thread(itemCount=1), items=[item(1, "user_message", "hi")]),
                ]
            }
        )
        self.use_transport(transport)

        response = self.client.get("/api/t3/chat")

        self.assertNotIn(FAKE_CONVERSATION_ID, response.text)
        self.assertNotIn(FAKE_TOKEN, response.text)

    def test_reports_a_pending_run(self) -> None:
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
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        self.assertIs(payload["conversation"]["pending"], True)
        self.assertEqual(payload["conversation"]["status"], "running")
        self.assertIs(payload["conversation"]["failed"], False)

    def test_reports_the_failed_run_reason_from_the_activity_view(self) -> None:
        """``error`` items are not in the messages view, so the reason is read from activity."""

        failed_thread = thread(status="failed", latestRunId="run-2", itemCount=3)
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=failed_thread, items=[]),
                    read_page(
                        thread_detail=failed_thread,
                        items=[
                            item(1, "user_message", "Do the thing", runId="run-2"),
                            item(2, "assistant_message", "Working on it", runId="run-2"),
                        ],
                    ),
                    read_page(
                        thread_detail=failed_thread,
                        items=[
                            item(2, "assistant_message", "Working on it", runId="run-2"),
                            item(3, "error", "Provider rejected the model request", runId="run-2"),
                        ],
                    ),
                ]
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        reads = transport.calls_for("t3_thread_read")
        self.assertEqual([read["view"] for read in reads], ["messages", "messages", "activity"])
        self.assertIs(payload["conversation"]["failed"], True)
        self.assertEqual(
            payload["conversation"]["failureReason"],
            "Provider rejected the model request",
        )
        # The error text is also not part of the message list.
        self.assertEqual([message["role"] for message in payload["messages"]], ["user", "assistant"])

    def test_ignores_a_failure_reason_from_another_run(self) -> None:
        failed_thread = thread(status="failed", latestRunId="run-2", itemCount=2)
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=failed_thread, items=[]),
                    read_page(thread_detail=failed_thread, items=[item(1, "user_message", "Retry", runId="run-2")]),
                    read_page(
                        thread_detail=failed_thread,
                        items=[item(2, "error", "Old failure from the previous run", runId="run-1")],
                    ),
                ]
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        self.assertIs(payload["conversation"]["failed"], True)
        self.assertIsNone(payload["conversation"]["failureReason"])

    def test_ignores_an_inherited_failure_reason(self) -> None:
        failed_thread = thread(status="failed", latestRunId="run-2", itemCount=2)
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=failed_thread, items=[]),
                    read_page(thread_detail=failed_thread, items=[item(1, "user_message", "Retry", runId="run-2")]),
                    read_page(
                        thread_detail=failed_thread,
                        items=[
                            item(
                                2,
                                "error",
                                "Parent thread failed",
                                runId="run-2",
                                visibility="inherited",
                            )
                        ],
                    ),
                ]
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        self.assertIsNone(payload["conversation"]["failureReason"])

    def test_maps_an_unusable_thread_result_to_502(self) -> None:
        transport = FakeTransport(
            {"t3_thread_read": [{"items": [], "hasMore": False, "nextPosition": None}]}
        )
        self.use_transport(transport)

        with self.assertLogs(t3_routes.logger, level="WARNING"):
            response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 502)
        self.assertIn("cannot read", response.json()["detail"])

    def test_clamps_the_wait_below_the_transport_timeout(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                    read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                ],
                "t3_thread_wait": [
                    {
                        "threadId": FAKE_CONVERSATION_ID,
                        "runId": "run-7",
                        "status": "running",
                        "timedOut": True,
                    }
                ],
            }
        )
        self.use_transport(transport, wait_budget_ms=3000)

        payload = self.client.get("/api/t3/chat", params={"wait_ms": 20000}).json()

        self.assertEqual(
            transport.calls_for("t3_thread_wait"),
            [{"threadId": FAKE_CONVERSATION_ID, "runId": "run-7", "timeoutMs": 3000}],
        )
        self.assertEqual(payload["limits"]["maxWaitMs"], 3000)

    def test_wait_budget_leaves_headroom_under_the_mcp_timeout(self) -> None:
        def budget(timeout_seconds: float) -> int:
            config = t3_config.T3ChatConfig(
                mcp_url="https://t3.example.test/mcp",
                conversation_id=FAKE_CONVERSATION_ID,
                token=FAKE_TOKEN,
                timeout_seconds=timeout_seconds,
            )
            return t3_routes._wait_budget_ms(config)

        self.assertEqual(budget(t3_config.DEFAULT_TIMEOUT_SECONDS), 18_000)
        self.assertEqual(budget(t3_config.MAX_TIMEOUT_SECONDS), t3_routes.MAX_WAIT_MS)
        self.assertEqual(budget(t3_config.MIN_TIMEOUT_SECONDS), 0)

    def test_waits_for_the_active_run_and_returns_the_completed_reply(self) -> None:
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
                "t3_thread_wait": [
                    {
                        "threadId": FAKE_CONVERSATION_ID,
                        "runId": "run-7",
                        "status": "completed",
                        "timedOut": False,
                    }
                ],
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat", params={"wait_ms": 5000}).json()

        self.assertEqual(
            transport.calls_for("t3_thread_wait"),
            [{"threadId": FAKE_CONVERSATION_ID, "runId": "run-7", "timeoutMs": 5000}],
        )
        self.assertIs(payload["conversation"]["pending"], False)
        self.assertEqual(payload["messages"][-1]["text"], "Done.")

    def test_keeps_pending_when_the_wait_times_out(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                    read_page(thread_detail=thread(status="running", activeRunId="run-7", itemCount=1), items=[]),
                ],
                "t3_thread_wait": [
                    {
                        "threadId": FAKE_CONVERSATION_ID,
                        "runId": "run-7",
                        "status": "running",
                        "timedOut": True,
                    }
                ],
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat", params={"wait_ms": 1500}).json()

        self.assertIs(payload["conversation"]["pending"], True)
        self.assertEqual(len(transport.calls_for("t3_thread_read")), 2)

    def test_pages_from_the_tail_of_a_long_conversation(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(itemCount=900), items=[]),
                    read_page(
                        thread_detail=thread(itemCount=900),
                        items=[
                            item(890, "assistant_message", "old"),
                            item(899, "assistant_message", "newest"),
                        ],
                    ),
                ]
            }
        )
        self.use_transport(transport)

        self.client.get("/api/t3/chat")

        pages = transport.calls_for("t3_thread_read")
        self.assertEqual(pages[0]["limit"], 1)
        self.assertEqual(pages[1]["afterPosition"], 900 - MESSAGE_LIMIT - 1)

    def test_widens_the_window_when_the_tail_holds_no_messages(self) -> None:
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
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        pages = transport.calls_for("t3_thread_read")
        self.assertEqual(pages[1]["afterPosition"], 900 - (MESSAGE_LIMIT + 1))
        self.assertEqual(pages[2]["afterPosition"], 900 - (MESSAGE_LIMIT + 1) * 4)
        self.assertEqual([message["text"] for message in payload["messages"]], ["older but real"])

    def test_returns_an_empty_history_when_every_window_is_empty(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    read_page(thread_detail=thread(itemCount=3), items=[]),
                    read_page(thread_detail=thread(itemCount=3), items=[]),
                    read_page(thread_detail=thread(itemCount=3), items=[]),
                ]
            }
        )
        self.use_transport(transport)

        payload = self.client.get("/api/t3/chat").json()

        self.assertEqual(payload["messages"], [])
        self.assertIs(payload["conversation"]["pending"], False)

    def test_rejects_an_out_of_range_wait(self) -> None:
        response = self.client.get("/api/t3/chat", params={"wait_ms": 600000})

        self.assertEqual(response.status_code, 422)

    def test_maps_a_transport_failure_to_502(self) -> None:
        transport = FakeTransport(
            {"t3_thread_read": [McpTransportError("T3 MCP endpoint is unreachable (refused).")]}
        )
        self.use_transport(transport)

        response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 502)
        self.assertIn("unavailable", response.json()["detail"].lower())

    def test_maps_a_tool_failure_and_hides_the_credential_from_body_and_log(self) -> None:
        """A tool error that echoes the credential reaches neither browser nor log."""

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
        self.patch_resolver(lambda: T3ChatBridge(transport, FAKE_CONVERSATION_ID))

        with self.assertLogs(t3_routes.logger, level="INFO") as captured:
            response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 502)
        self.assertNotIn(FAKE_TOKEN, response.text)
        self.assertNotIn(FAKE_TOKEN, "\n".join(captured.output))
        self.assertIn("conversation was not found", response.json()["detail"])

    def test_strips_bearer_like_text_from_unmapped_tool_errors(self) -> None:
        transport = FakeTransport(
            {
                "t3_thread_read": [
                    McpToolError("orchestration_error", "upstream said Bearer abc123 is not valid")
                ]
            }
        )
        self.use_transport(transport)

        response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 502)
        self.assertNotIn("abc123", response.text)
        self.assertIn("<redacted>", response.json()["detail"])

    def test_serves_the_conversation_after_a_transparent_session_recovery(self) -> None:
        """A recovered session surfaces no error, only one bounded log line."""

        head_page = read_page(thread_detail=thread(itemCount=1), items=[])
        tail_page = read_page(
            thread_detail=thread(itemCount=1),
            items=[item(1, "user_message", "hello after recovery")],
        )
        opener = ScriptedOpener(
            [
                initialize_response("session-1"),
                FakeHttpResponse({}),
                http_failure(404),
                initialize_response("session-2"),
                FakeHttpResponse({}),
                tool_response(head_page, 2),
                tool_response(tail_page, 2),
            ]
        )
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)
        self.patch_resolver(lambda: T3ChatBridge(transport, FAKE_CONVERSATION_ID))

        with self.assertLogs("app.t3_chat.mcp", level="INFO") as captured:
            response = self.client.get("/api/t3/chat")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIs(payload["configured"], True)
        self.assertEqual([message["text"] for message in payload["messages"]], ["hello after recovery"])
        self.assertEqual(opener.methods.count("initialize"), 2)
        self.assertEqual(opener.methods.count("tools/call"), 3)
        self.assertNotIn(FAKE_TOKEN, response.text)
        self.assertEqual(len(captured.output), 1)
        log_text = "\n".join(captured.output)
        self.assertNotIn(FAKE_TOKEN, log_text)
        self.assertNotIn("session-1", log_text)
        self.assertNotIn("session-2", log_text)


# -- send endpoint --------------------------------------------------------


class SendRouteTests(T3ChatTestCase):
    def test_posts_to_the_configured_conversation(self) -> None:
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
        self.use_transport(transport)

        response = self.client.post(
            "/api/t3/chat/messages",
            json={"text": "  hello bridge  ", "clientRequestId": "  send-1  "},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "configured": True,
                "sent": {
                    "runId": "run-9",
                    "delivery": "queued",
                    "status": "queued",
                    "clientRequestId": "send-1",
                },
            },
        )
        self.assertEqual(
            transport.calls_for("t3_thread_send"),
            [
                {
                    "threadId": FAKE_CONVERSATION_ID,
                    "message": "hello bridge",
                    "mode": "queue",
                    "clientRequestId": "send-1",
                }
            ],
        )
        self.assertNotIn(FAKE_CONVERSATION_ID, response.text)

    def test_generates_an_idempotency_key_when_the_caller_omits_one(self) -> None:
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
        self.use_transport(transport)

        response = self.client.post("/api/t3/chat/messages", json={"text": "hello"})

        self.assertEqual(response.status_code, 200)
        sent = response.json()["sent"]
        self.assertRegex(sent["clientRequestId"], r"^[0-9a-f]{32}$")
        self.assertEqual(
            transport.calls_for("t3_thread_send")[0]["clientRequestId"],
            sent["clientRequestId"],
        )

    def test_rejects_an_unusable_client_request_id(self) -> None:
        transport = FakeTransport({})
        self.use_transport(transport)

        for payload in (
            {"text": "hello", "clientRequestId": "   "},
            {"text": "hello", "clientRequestId": "x" * 257},
        ):
            with self.subTest(payload=payload):
                response = self.client.post("/api/t3/chat/messages", json=payload)

                self.assertEqual(response.status_code, 400)
        self.assertEqual(transport.calls, [])

        # A lone surrogate cannot be encoded by an HTTP client at all, so it is
        # rejected where it would arrive: T3 requires valid paired surrogates.
        with self.assertRaises(HTTPException) as ctx:
            t3_routes._client_request_id("bad-\ud800-id")

        self.assertEqual(ctx.exception.status_code, 400)

    def test_rejects_an_empty_message(self) -> None:
        for text in ("", "   "):
            with self.subTest(text=text):
                transport = FakeTransport({})
                self.use_transport(transport)

                response = self.client.post("/api/t3/chat/messages", json={"text": text})

                self.assertEqual(response.status_code, 400)
                self.assertEqual(transport.calls, [])

    def test_rejects_an_oversized_message(self) -> None:
        transport = FakeTransport({})
        self.use_transport(transport)

        response = self.client.post(
            "/api/t3/chat/messages",
            json={"text": "x" * (t3_routes.MAX_MESSAGE_CHARS + 1)},
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(transport.calls, [])

    def test_reports_not_configured(self) -> None:
        self.use_missing_config(t3_config.CONVERSATION_ENV)

        response = self.client.post("/api/t3/chat/messages", json={"text": "hello"})

        self.assertEqual(response.status_code, 503)
        self.assertIn(t3_config.CONVERSATION_ENV, response.json()["detail"])

    def test_maps_a_not_sendable_tool_failure(self) -> None:
        transport = FakeTransport(
            {"t3_thread_send": [McpToolError("thread_not_sendable", "thread is archived")]}
        )
        self.use_transport(transport)

        response = self.client.post("/api/t3/chat/messages", json={"text": "hello"})

        self.assertEqual(response.status_code, 502)
        self.assertIn("cannot accept a new turn", response.json()["detail"])

    def test_explains_a_runtime_mode_escalation_refusal(self) -> None:
        """The code this bridge's own preview hit once a real T3 access level existed."""

        transport = FakeTransport(
            {
                "t3_thread_send": [
                    McpToolError(
                        "runtime_mode_escalation_denied",
                        "Thread 123 now runs in full-access/auto mode, above this thread's access.",
                    )
                ]
            }
        )
        self.use_transport(transport)

        response = self.client.post("/api/t3/chat/messages", json={"text": "hello"})

        self.assertEqual(response.status_code, 502)
        detail = response.json()["detail"]
        self.assertIn("broader runtime mode", detail)
        self.assertIn("Sharing & access", detail)
        self.assertNotIn("Thread 123", detail)


# -- JSON-RPC transport ---------------------------------------------------


class TransportTests(unittest.TestCase):
    def test_initializes_then_calls_the_tool(self) -> None:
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

        self.assertEqual(result, {"thread": {"title": "T"}, "items": []})
        self.assertEqual([request.get_method() for request, _ in requests], ["POST", "POST", "POST"])
        bodies = [json.loads(request.data) for request, _ in requests]
        self.assertEqual(bodies[0]["method"], "initialize")
        self.assertEqual(bodies[1]["method"], "notifications/initialized")
        self.assertIsNone(bodies[1].get("id"))
        self.assertEqual(bodies[2]["method"], "tools/call")
        self.assertEqual(
            bodies[2]["params"],
            {"name": "t3_thread_read", "arguments": {"threadId": FAKE_CONVERSATION_ID}},
        )
        self.assertEqual(requests[2][0].headers["Authorization"], f"Bearer {FAKE_TOKEN}")
        self.assertEqual(requests[2][0].headers["Mcp-session-id"], "session-1")
        self.assertNotIn(FAKE_TOKEN, repr(transport))

    def test_parses_a_server_sent_event_response(self) -> None:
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

        self.assertEqual(transport.call_tool("t3_thread_read", {}), {"ok": True})

    def test_surfaces_a_tool_error_without_the_credential(self) -> None:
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
                                    {"code": "thread_not_found", "message": f"token {FAKE_TOKEN} rejected"}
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

        with self.assertRaises(McpToolError) as ctx:
            transport.call_tool("t3_thread_read", {})

        self.assertEqual(ctx.exception.code, "thread_not_found")
        self.assertNotIn(FAKE_TOKEN, str(ctx.exception))

    def test_rejects_a_result_without_structured_content(self) -> None:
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

        with self.assertRaises(McpTransportError):
            transport.call_tool("t3_thread_read", {})

    def test_initializes_once_under_concurrent_first_calls(self) -> None:
        lock = threading.Lock()
        methods: list[str] = []
        responses = [
            FakeHttpResponse({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18"}}),
            FakeHttpResponse({}),
            FakeHttpResponse(
                {"jsonrpc": "2.0", "id": 2, "result": {"structuredContent": {"ok": True}}}
            ),
            FakeHttpResponse(
                {"jsonrpc": "2.0", "id": 3, "result": {"structuredContent": {"ok": True}}}
            ),
        ]

        def opener(request: Any, timeout: float = 0.0) -> FakeHttpResponse:
            body = json.loads(request.data)
            with lock:
                methods.append(body["method"])
                response = responses.pop(0)
            if body["method"] == "initialize":
                # Widen the window a second concurrent caller would race into.
                time.sleep(0.05)
            return response

        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)
        results: list[Mapping[str, Any]] = []

        def call() -> None:
            results.append(transport.call_tool("t3_thread_read", {}))

        threads = [threading.Thread(target=call) for _ in range(2)]
        for worker in threads:
            worker.start()
        for worker in threads:
            worker.join()

        self.assertEqual(methods.count("initialize"), 1)
        self.assertEqual(methods.count("notifications/initialized"), 1)
        self.assertEqual(methods.count("tools/call"), 2)
        self.assertEqual(results, [{"ok": True}, {"ok": True}])

    def test_recovers_from_an_expired_session_with_one_reinitialize(self) -> None:
        """The live relay's expiry shape: HTTP 404, no body, unknown session id."""

        opener = ScriptedOpener(
            [
                initialize_response("session-1"),
                FakeHttpResponse({}),
                http_failure(404),
                initialize_response("session-2"),
                FakeHttpResponse({}),
                tool_response({"ok": True}),
            ]
        )
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        with self.assertLogs("app.t3_chat.mcp", level="INFO") as captured:
            result = transport.call_tool("t3_thread_read", {"threadId": FAKE_CONVERSATION_ID})

        self.assertEqual(result, {"ok": True})
        self.assertEqual(
            opener.methods,
            [
                "initialize",
                "notifications/initialized",
                "tools/call",
                "initialize",
                "notifications/initialized",
                "tools/call",
            ],
        )
        # The retry is the same logical call: same JSON-RPC id, new session.
        self.assertEqual(
            json.loads(opener.requests[2].data)["id"],
            json.loads(opener.requests[5].data)["id"],
        )
        self.assertEqual(opener.requests[2].headers["Mcp-session-id"], "session-1")
        self.assertEqual(opener.requests[5].headers["Mcp-session-id"], "session-2")
        # Transparent to the caller: one bounded log line, no secret in it.
        self.assertEqual(len(captured.output), 1)
        log_text = "\n".join(captured.output)
        self.assertIn("re-established", log_text)
        self.assertNotIn(FAKE_TOKEN, log_text)
        self.assertNotIn("session-1", log_text)
        self.assertNotIn("session-2", log_text)

    def test_surfaces_a_session_loss_that_repeats_after_one_retry(self) -> None:
        opener = ScriptedOpener(
            [
                initialize_response("session-1"),
                FakeHttpResponse({}),
                http_failure(404),
                initialize_response("session-2"),
                FakeHttpResponse({}),
                http_failure(404),
            ]
        )
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        with self.assertRaises(McpTransportError) as ctx:
            transport.call_tool("t3_thread_read", {})

        message = str(ctx.exception)
        # A real failure, not the internal session signal that triggers recovery.
        self.assertIs(type(ctx.exception), McpTransportError)
        self.assertIn("re-established", message)
        self.assertIn("still failed", message)
        self.assertIn("Check OXDECK_T3_MCP_URL", message)
        self.assertIn("HTTP 404", message)
        self.assertNotIn(FAKE_TOKEN, message)
        self.assertNotIn("session-1", message)
        self.assertNotIn("session-2", message)
        # Bounded: handshake, one re-initialize and exactly one retry, no third.
        self.assertEqual(
            opener.methods,
            [
                "initialize",
                "notifications/initialized",
                "tools/call",
                "initialize",
                "notifications/initialized",
                "tools/call",
            ],
        )

    def test_a_healthy_session_is_never_reinitialized(self) -> None:
        opener = ScriptedOpener(
            [
                initialize_response("session-1"),
                FakeHttpResponse({}),
                tool_response({"ok": True}),
                tool_response({"ok": True}),
            ]
        )
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        self.assertEqual(transport.call_tool("t3_thread_read", {}), {"ok": True})
        self.assertEqual(transport.call_tool("t3_thread_read", {}), {"ok": True})

        self.assertEqual(
            opener.methods,
            ["initialize", "notifications/initialized", "tools/call", "tools/call"],
        )
        self.assertEqual(opener.requests[3].headers["Mcp-session-id"], "session-1")

    def test_concurrent_calls_share_one_rehandshake(self) -> None:
        """Two callers that lost the same session run one handshake between them."""

        barrier = threading.Barrier(2)
        lock = threading.Lock()
        methods: list[str] = []
        responses = [
            http_failure(404),
            http_failure(404),
            initialize_response("session-2"),
            FakeHttpResponse({}),
            tool_response({"ok": True}),
            tool_response({"ok": True}),
        ]
        # The first handshake happens up front so both threads fail on the same
        # cached session instead of racing to create it.
        cold = ScriptedOpener([initialize_response("session-1"), FakeHttpResponse({})])

        def opener(request: Any, timeout: float = 0.0) -> Any:
            body = json.loads(request.data)
            with lock:
                methods.append(body["method"])
                call_index = methods.count("tools/call")
                response = responses.pop(0)
            if body["method"] == "tools/call" and call_index <= 2:
                # Both calls must be rejected before either can recover.
                barrier.wait(timeout=5)
            if isinstance(response, BaseException):
                raise response
            if body["method"] == "initialize":
                # Widen the window a second caller could handshake into.
                time.sleep(0.05)
            return response

        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=cold)
        transport._ensure_initialized()
        transport._opener = opener

        results: list[Mapping[str, Any]] = []

        def call() -> None:
            results.append(transport.call_tool("t3_thread_read", {}))

        threads = [threading.Thread(target=call) for _ in range(2)]
        for worker in threads:
            worker.start()
        for worker in threads:
            worker.join()

        self.assertEqual(results, [{"ok": True}, {"ok": True}])
        # Both rejected calls shared one re-handshake, then each retried once.
        self.assertEqual(methods.count("initialize"), 1)
        self.assertEqual(methods.count("notifications/initialized"), 1)
        self.assertEqual(methods.count("tools/call"), 4)
        self.assertEqual(responses, [])

    def test_a_credential_rejection_during_initialize_is_not_retried(self) -> None:
        opener = ScriptedOpener([http_failure(401)])
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        with self.assertRaises(McpTransportError) as ctx:
            transport.call_tool("t3_thread_read", {})

        message = str(ctx.exception)
        self.assertIn("rejected the bridge credential", message)
        self.assertIn("HTTP 401", message)
        # A genuine credential problem must never suggest the URL is wrong.
        self.assertNotIn("OXDECK_T3_MCP_URL", message)
        self.assertNotIn(FAKE_TOKEN, message)
        self.assertEqual(opener.methods, ["initialize"])

    def test_a_404_during_initialize_is_a_wrong_endpoint_not_a_session_loss(self) -> None:
        opener = ScriptedOpener([http_failure(404)])
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        with self.assertRaises(McpTransportError) as ctx:
            transport.call_tool("t3_thread_read", {})

        message = str(ctx.exception)
        self.assertIn("not found (HTTP 404)", message)
        self.assertIn("OXDECK_T3_MCP_URL", message)
        self.assertNotIn(FAKE_TOKEN, message)
        self.assertEqual(opener.methods, ["initialize"])

    def test_recovers_from_a_json_rpc_session_error(self) -> None:
        """The other observed shape: a JSON-RPC session error, not a bare status."""

        observed_body = json.dumps(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "error": {
                    "code": -32600,
                    "message": "MCP-Session-Id header is required; send initialize to start a session",
                    "_tag": "InvalidRequest",
                },
            }
        ).encode("utf-8")
        failures: dict[str, Any] = {
            "the relay's HTTP 400 -32600 body": http_failure(400, observed_body, "application/json"),
            "an HTTP 200 -32001 session error": FakeHttpResponse(
                {"jsonrpc": "2.0", "id": 2, "error": {"code": -32001, "message": "Session not found"}}
            ),
        }

        for label, failure in failures.items():
            with self.subTest(label):
                opener = ScriptedOpener(
                    [
                        initialize_response("session-1"),
                        FakeHttpResponse({}),
                        failure,
                        initialize_response("session-2"),
                        FakeHttpResponse({}),
                        tool_response({"ok": True}),
                    ]
                )
                transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

                with self.assertLogs("app.t3_chat.mcp", level="INFO"):
                    result = transport.call_tool("t3_thread_read", {})

                self.assertEqual(result, {"ok": True})
                self.assertEqual(opener.methods.count("initialize"), 2)
                self.assertEqual(opener.methods.count("tools/call"), 2)

    def test_does_not_reclassify_an_unrelated_session_wording_error(self) -> None:
        """A non-session JSON-RPC code is surfaced, not retried as a lost session."""

        opener = ScriptedOpener(
            [
                initialize_response("session-1"),
                FakeHttpResponse({}),
                FakeHttpResponse(
                    {
                        "jsonrpc": "2.0",
                        "id": 2,
                        "error": {"code": 400, "message": "unsupported session-scoped parameter set"},
                    }
                ),
            ]
        )
        transport = HttpMcpTransport("https://t3.example.test/mcp", FAKE_TOKEN, opener=opener)

        with self.assertRaises(McpTransportError) as ctx:
            transport.call_tool("t3_thread_read", {})

        message = str(ctx.exception)
        self.assertIn("unsupported session-scoped parameter set", message)
        self.assertNotIn("OXDECK_T3_MCP_URL", message)
        self.assertNotIn(FAKE_TOKEN, message)
        self.assertEqual(
            opener.methods,
            ["initialize", "notifications/initialized", "tools/call"],
        )


# -- bridge unit coverage -------------------------------------------------


class BridgeTests(unittest.TestCase):
    def test_rejects_an_empty_conversation_id(self) -> None:
        with self.assertRaises(ValueError):
            T3ChatBridge(FakeTransport({}), "   ")

    def test_filters_inherited_and_empty_items(self) -> None:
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

        self.assertEqual([message.text for message in conversation.messages], ["kept"])


if __name__ == "__main__":
    unittest.main()
