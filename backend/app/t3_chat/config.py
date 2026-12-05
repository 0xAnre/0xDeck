"""Backend-only configuration for the T3 Code chat bridge.

Four settings, all read from the process environment:

``OXDECK_T3_MCP_URL``
    Full MCP endpoint of the T3 environment, for example
    ``https://<environment-address>/mcp``. Plain ``http://`` is accepted only
    for a loopback host, because T3's OAuth flow requires ``https://`` or
    ``localhost``.

``OXDECK_T3_CONVERSATION_ID``
    The one conversation (T3 thread id) this widget is bound to.

``OXDECK_T3_MCP_TOKEN_FILE`` / ``OXDECK_T3_MCP_TOKEN``
    OAuth bearer token for that endpoint. The file form is preferred: it keeps
    the credential out of ``systemd`` unit text and process listings. When both
    are set the file wins.

``OXDECK_T3_MCP_TIMEOUT_SECONDS``
    Optional per-request timeout, clamped to a safe range.

Nothing here is ever sent to the browser. A missing setting is reported as a
configuration *state* naming the variables, never its value, and an invalid
value raises :class:`T3ChatConfigError` naming the variable only.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit

MCP_URL_ENV = "OXDECK_T3_MCP_URL"
CONVERSATION_ENV = "OXDECK_T3_CONVERSATION_ID"
TOKEN_FILE_ENV = "OXDECK_T3_MCP_TOKEN_FILE"
TOKEN_ENV = "OXDECK_T3_MCP_TOKEN"
TIMEOUT_ENV = "OXDECK_T3_MCP_TIMEOUT_SECONDS"

REQUIRED_SETTINGS = (MCP_URL_ENV, CONVERSATION_ENV)
CREDENTIAL_SETTINGS = (TOKEN_FILE_ENV, TOKEN_ENV)

DEFAULT_TIMEOUT_SECONDS = 20.0
MIN_TIMEOUT_SECONDS = 2.0
MAX_TIMEOUT_SECONDS = 60.0

MAX_CONVERSATION_ID_CHARS = 200

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "[::1]"})


class T3ChatConfigError(Exception):
    """The bridge is configured, but one value is unusable.

    Messages name the environment variable and the reason; they never echo the
    configured value, the token or the credential file path.
    """


class T3ChatConfigMissing(T3ChatConfigError):
    """The bridge is not configured; ``missing`` names the unset variables."""

    def __init__(self, missing: tuple[str, ...]) -> None:
        self.missing = tuple(missing)
        listed = ", ".join(self.missing)
        super().__init__(f"T3 chat bridge is not configured: set {listed}.")


@dataclass(frozen=True)
class T3ChatConfig:
    """Resolved bridge configuration. ``token`` never appears in ``repr``."""

    mcp_url: str
    conversation_id: str
    token: str = field(repr=False, compare=False)
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def _read_token_file(path: str) -> str:
    try:
        content = Path(path).expanduser().read_text(encoding="utf-8")
    except OSError as exc:
        raise T3ChatConfigError(
            f"{TOKEN_FILE_ENV} points at a file the backend cannot read ({type(exc).__name__})."
        ) from None
    match = _clean(content.splitlines()[0] if content else None)
    if match is None:
        raise T3ChatConfigError(f"{TOKEN_FILE_ENV} is empty.")
    return match


def _validate_mcp_url(raw: str) -> str:
    parts = urlsplit(raw)
    if not parts.scheme or not parts.netloc:
        raise T3ChatConfigError(
            f"{MCP_URL_ENV} must be an absolute URL such as https://<environment-address>/mcp."
        )
    if parts.scheme not in {"http", "https"}:
        raise T3ChatConfigError(f"{MCP_URL_ENV} must use https:// (or http:// on a loopback host).")
    if parts.scheme == "http" and parts.hostname not in LOOPBACK_HOSTS:
        raise T3ChatConfigError(
            f"{MCP_URL_ENV} must use https:// for a non-loopback host; T3 OAuth does not complete over plain http."
        )
    if not parts.path or parts.path == "/":
        raise T3ChatConfigError(
            f"{MCP_URL_ENV} must include the MCP path, for example https://<environment-address>/mcp."
        )
    return raw


def _validate_conversation_id(raw: str) -> str:
    if len(raw) > MAX_CONVERSATION_ID_CHARS or any(char.isspace() for char in raw):
        raise T3ChatConfigError(
            f"{CONVERSATION_ENV} must be a single id of at most {MAX_CONVERSATION_ID_CHARS} characters without whitespace."
        )
    return raw


def _resolve_timeout(raw: str | None) -> float:
    if raw is None:
        return DEFAULT_TIMEOUT_SECONDS
    try:
        value = float(raw)
    except ValueError:
        raise T3ChatConfigError(f"{TIMEOUT_ENV} must be a number of seconds.") from None
    if value != value or value in (float("inf"), float("-inf")):
        raise T3ChatConfigError(f"{TIMEOUT_ENV} must be a finite number of seconds.")
    return min(MAX_TIMEOUT_SECONDS, max(MIN_TIMEOUT_SECONDS, value))


def resolve_config(environ: Mapping[str, str] | None = None) -> T3ChatConfig:
    """Resolve the bridge configuration or raise a configuration error.

    ``T3ChatConfigMissing`` lists the unset variables in a stable order so the
    widget can show a readable "not configured" state instead of an error.
    """

    env = os.environ if environ is None else environ

    mcp_url = _clean(env.get(MCP_URL_ENV))
    conversation_id = _clean(env.get(CONVERSATION_ENV))
    token_file = _clean(env.get(TOKEN_FILE_ENV))
    token_value = _clean(env.get(TOKEN_ENV))

    missing: list[str] = []
    if mcp_url is None:
        missing.append(MCP_URL_ENV)
    if conversation_id is None:
        missing.append(CONVERSATION_ENV)
    if token_file is None and token_value is None:
        missing.extend(CREDENTIAL_SETTINGS)
    if missing:
        raise T3ChatConfigMissing(tuple(missing))

    assert mcp_url is not None and conversation_id is not None

    token = _read_token_file(token_file) if token_file is not None else token_value
    assert token is not None

    return T3ChatConfig(
        mcp_url=_validate_mcp_url(mcp_url),
        conversation_id=_validate_conversation_id(conversation_id),
        token=token,
        timeout_seconds=_resolve_timeout(_clean(env.get(TIMEOUT_ENV))),
    )
