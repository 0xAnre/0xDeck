"""Single-conversation bridge: read history, send a message, wait for the reply.

The bridge speaks three documented T3 MCP tools and nothing else:

``t3_thread_read``
    ``{threadId, view: "messages", limit, runLimit, afterPosition?}`` returns
    ``{thread, recentRuns, items, nextPosition, hasMore}``. The panel wants the
    newest messages, so the first read only asks for one item to learn
    ``thread.itemCount`` and the following pages start near the end.

``t3_thread_send``
    ``{threadId, message, mode: "queue"}`` returns
    ``{threadId, messageId, runId, status, delivery}``. ``queue`` is the
    documented "a busy thread gets it as its next turn" mode; nothing is
    interrupted.

``t3_thread_wait``
    ``{threadId, runId?, timeoutMs?}`` returns ``{threadId, runId, status,
    timedOut}`` and is the bridge's only blocking call.

No thread list, no creation, no tabs, no streaming: exactly one configured
conversation, read and written through these three calls.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

from .mcp import McpTransport

PENDING_RUN_STATUSES = frozenset({"preparing", "queued", "starting", "running", "waiting"})
FAILED_RUN_STATUS = "failed"

ROLE_BY_ITEM_TYPE = {
    "user_message": "user",
    "assistant_message": "assistant",
    "error": "system",
}

MAX_MESSAGE_CHARS = 8000
MESSAGE_LIMIT = 100
RUN_LIMIT = 5
MAX_READ_PAGES = 3


@dataclass(frozen=True)
class ChatMessage:
    id: str
    role: str
    text: str
    status: str
    created_at: str
    truncated: bool

    def to_json(self) -> dict[str, object]:
        return {
            "id": self.id,
            "role": self.role,
            "text": self.text,
            "status": self.status,
            "createdAt": self.created_at,
            "truncated": self.truncated,
        }


@dataclass(frozen=True)
class Conversation:
    title: str
    status: str
    pending: bool
    pending_requests: int
    failed: bool
    failure_reason: str | None
    active_run_id: str | None
    messages: tuple[ChatMessage, ...]

    def to_json(self) -> dict[str, object]:
        return {
            "title": self.title,
            "status": self.status,
            "pending": self.pending,
            "pendingRequests": self.pending_requests,
            "failed": self.failed,
            "failureReason": self.failure_reason,
        }


@dataclass(frozen=True)
class SendReceipt:
    run_id: str | None
    delivery: str
    status: str

    def to_json(self) -> dict[str, object]:
        return {"runId": self.run_id, "delivery": self.delivery, "status": self.status}


@dataclass(frozen=True)
class WaitOutcome:
    run_id: str | None
    status: str
    timed_out: bool


class T3ChatBridge:
    """Bind one transport to one conversation id."""

    def __init__(
        self,
        transport: McpTransport,
        conversation_id: str,
        *,
        message_limit: int = MESSAGE_LIMIT,
        run_limit: int = RUN_LIMIT,
        max_read_pages: int = MAX_READ_PAGES,
    ) -> None:
        if not conversation_id.strip():
            raise ValueError("conversation_id must not be empty")
        self._transport = transport
        self._conversation_id = conversation_id
        self._message_limit = max(1, min(100, message_limit))
        self._run_limit = max(1, min(50, run_limit))
        self._max_read_pages = max(1, max_read_pages)

    def __repr__(self) -> str:
        return f"T3ChatBridge(transport={self._transport!r}, conversation_id=<configured>)"

    __str__ = __repr__

    def read_conversation(self) -> Conversation:
        thread, items = self._read_latest_items()
        messages = tuple(_map_item(item) for item in items if _is_visible_message(item))
        status = _text(thread.get("status")) or "unknown"
        failed = status == FAILED_RUN_STATUS
        failure_reason = None
        if failed:
            failure_reason = next(
                (message.text for message in reversed(messages) if message.role == "system"),
                None,
            )
        pending_requests = thread.get("pendingRequestCount")
        return Conversation(
            title=_text(thread.get("title")) or "T3 conversation",
            status=status,
            pending=status in PENDING_RUN_STATUSES,
            pending_requests=pending_requests if isinstance(pending_requests, int) else 0,
            failed=failed,
            failure_reason=failure_reason,
            active_run_id=_text(thread.get("activeRunId")),
            messages=messages,
        )

    def send_message(self, text: str) -> SendReceipt:
        message = text.strip()
        if not message:
            raise ValueError("message must not be empty")
        if len(message) > MAX_MESSAGE_CHARS:
            raise ValueError(f"message must be at most {MAX_MESSAGE_CHARS} characters")
        result = self._transport.call_tool(
            "t3_thread_send",
            {
                "threadId": self._conversation_id,
                "message": message,
                "mode": "queue",
            },
        )
        return SendReceipt(
            run_id=_text(result.get("runId")),
            delivery=_text(result.get("delivery")) or "queued",
            status=_text(result.get("status")) or "pending",
        )

    def wait_for_reply(self, run_id: str | None, timeout_ms: int) -> WaitOutcome:
        arguments: dict[str, Any] = {
            "threadId": self._conversation_id,
            "timeoutMs": max(0, int(timeout_ms)),
        }
        if run_id:
            arguments["runId"] = run_id
        result = self._transport.call_tool("t3_thread_wait", arguments)
        return WaitOutcome(
            run_id=_text(result.get("runId")) or run_id,
            status=_text(result.get("status")) or "unknown",
            timed_out=bool(result.get("timedOut")),
        )

    # -- internals --------------------------------------------------------

    def _read_page(self, after_position: int | None, limit: int) -> Mapping[str, Any]:
        arguments: dict[str, Any] = {
            "threadId": self._conversation_id,
            "view": "messages",
            "limit": max(1, limit),
            "runLimit": self._run_limit,
        }
        if after_position is not None:
            arguments["afterPosition"] = after_position
        return self._transport.call_tool("t3_thread_read", arguments)

    def _read_latest_items(self) -> tuple[Mapping[str, Any], list[Mapping[str, Any]]]:
        head = self._read_page(None, 1)
        thread = head.get("thread")
        if not isinstance(thread, Mapping):
            raise ValueError("t3_thread_read returned no thread")

        item_count = thread.get("itemCount")
        count = item_count if isinstance(item_count, int) and item_count > 0 else 0

        # Positions are dense, so a window of `message_limit + 1` items normally
        # covers the tail. The timeline also holds activity items, so a thread
        # whose tail is all tool calls would yield no messages from that window;
        # widen once to ~4x and finally start from the beginning. The first
        # attempt that produces a message wins, keeping the usual poll at one
        # page while making an unusual thread degrade to old-but-real history
        # instead of an empty panel.
        windows = [self._message_limit + 1, (self._message_limit + 1) * 4, count + 1]
        for window in windows:
            start = max(0, count - window)
            collected = self._read_window(start if start > 0 else None)
            ordered = sorted(collected.values(), key=_position)
            if any(_is_visible_message(item) for item in ordered):
                return thread, ordered
            if start == 0:
                return thread, ordered
        return thread, []

    def _read_window(self, after_position: int | None) -> dict[str, Mapping[str, Any]]:
        """Collect up to ``max_read_pages`` pages of 100 items from a position."""

        collected: dict[str, Mapping[str, Any]] = {}
        position = after_position
        for _ in range(self._max_read_pages):
            page = self._read_page(position, self._message_limit)
            for item in _items(page):
                item_id = _text(item.get("itemId"))
                if item_id is not None:
                    collected[item_id] = item
            next_position = page.get("nextPosition")
            if page.get("hasMore") is not True or not isinstance(next_position, int):
                break
            position = next_position
        return collected


def _items(page: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    raw = page.get("items")
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, Mapping)]


def _position(item: Mapping[str, Any]) -> int:
    value = item.get("position")
    return value if isinstance(value, int) else 0


def _is_visible_message(item: Mapping[str, Any]) -> bool:
    if item.get("visibility") == "inherited":
        return False
    item_type = item.get("type")
    if not isinstance(item_type, str) or item_type not in ROLE_BY_ITEM_TYPE:
        return False
    text = item.get("text")
    return isinstance(text, str) and text.strip() != ""


def _map_item(item: Mapping[str, Any]) -> ChatMessage:
    item_type = _text(item.get("type")) or ""
    return ChatMessage(
        id=_text(item.get("itemId")) or f"item-{_position(item)}",
        role=ROLE_BY_ITEM_TYPE.get(item_type, "system"),
        text=_text(item.get("text")) or "",
        status=_text(item.get("status")) or "completed",
        created_at=_text(item.get("updatedAt")) or "",
        truncated=item.get("textTruncated") is True,
    )


def _text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed or None
