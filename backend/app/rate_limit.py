"""Per-client request limit for the public liquidation routes.

These two routes are served without a login, so one script could otherwise keep
the shared host busy. Each client gets a token bucket: it may send `burst`
requests at once and earns them back evenly over a minute.

The client is `request.client.host`. Uvicorn takes it from Caddy's
`X-Forwarded-For`, which Caddy overwrites, so a caller cannot choose it.
Loopback is exempt: the login-protected app arrives through a second local
proxy hop and always looks like loopback.
"""
from __future__ import annotations

import ipaddress
import math
import time
from collections.abc import Callable

from fastapi import HTTPException, Request

# An indicator can page through about 40 responses in one go, and a chart whose
# live socket is down reads twice every 5 s. Both fit with room for more panels.
LIQUIDATION_REQUESTS_PER_MINUTE = 120
MAX_TRACKED_CLIENTS = 10_000


def client_key(host: str | None) -> str | None:
    """Key to count a client under, or None when it is exempt."""
    try:
        address = ipaddress.ip_address(host or "")
    except ValueError:
        return host or "unknown"
    if address.is_loopback:
        return None
    if address.version == 6:
        # One subscriber usually owns a whole /64.
        return str(ipaddress.ip_network((address, 64), strict=False))
    return str(address)


class RateLimiter:
    """Used only on the event loop, so it needs no lock."""

    def __init__(
        self,
        per_minute: int,
        *,
        max_clients: int = MAX_TRACKED_CLIENTS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._burst = float(per_minute)
        self._per_second = per_minute / 60
        self._max_clients = max_clients
        self._clock = clock
        # Least recently seen client first: (tokens left, time of last request).
        self._clients: dict[str, tuple[float, float]] = {}

    def retry_after(self, key: str) -> int:
        """Counts one request. Returns 0 if allowed, else seconds to wait."""
        now = self._clock()
        tokens, seen = self._clients.pop(key, (self._burst, now))
        tokens = min(self._burst, tokens + (now - seen) * self._per_second)
        allowed = tokens >= 1
        if allowed:
            tokens -= 1
        self._clients[key] = (tokens, now)
        if len(self._clients) > self._max_clients:
            del self._clients[next(iter(self._clients))]
        return 0 if allowed else math.ceil((1 - tokens) / self._per_second)

    def reset(self) -> None:
        self._clients.clear()


liquidation_limiter = RateLimiter(LIQUIDATION_REQUESTS_PER_MINUTE)


async def limit_liquidation_requests(request: Request) -> None:
    key = client_key(request.client.host if request.client else None)
    if key is None:
        return
    wait = liquidation_limiter.retry_after(key)
    if wait:
        raise HTTPException(
            status_code=429,
            detail="Too many requests",
            # no-store: a shared cache must not hand this answer to others.
            headers={"Retry-After": str(wait), "Cache-Control": "no-store"},
        )
