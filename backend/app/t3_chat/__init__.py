"""Server-side bridge between one 0xDeck widget and one T3 Code conversation.

The widget talks to ``/api/t3/chat`` only. Everything that identifies or
authenticates the T3 environment (MCP endpoint, OAuth bearer token,
conversation id) is resolved on the backend and never serialized to a browser
response, a log line or an error message.
"""

from __future__ import annotations

from .bridge import (
    MAX_MESSAGE_CHARS,
    ChatMessage,
    Conversation,
    SendReceipt,
    T3ChatBridge,
    WaitOutcome,
)
from .config import (
    CONVERSATION_ENV,
    MCP_URL_ENV,
    TIMEOUT_ENV,
    TOKEN_ENV,
    TOKEN_FILE_ENV,
    T3ChatConfig,
    T3ChatConfigError,
    T3ChatConfigMissing,
    resolve_config,
)
from .mcp import HttpMcpTransport, McpSessionError, McpToolError, McpTransport, McpTransportError

__all__ = [
    "CONVERSATION_ENV",
    "MAX_MESSAGE_CHARS",
    "MCP_URL_ENV",
    "TIMEOUT_ENV",
    "TOKEN_ENV",
    "TOKEN_FILE_ENV",
    "ChatMessage",
    "Conversation",
    "HttpMcpTransport",
    "McpSessionError",
    "McpToolError",
    "McpTransport",
    "McpTransportError",
    "SendReceipt",
    "T3ChatBridge",
    "T3ChatConfig",
    "T3ChatConfigError",
    "T3ChatConfigMissing",
    "WaitOutcome",
    "resolve_config",
]
