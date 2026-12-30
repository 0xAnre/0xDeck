from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import LIQUIDATIONS_BUCKETS_PATH, LIQUIDATIONS_HISTORY_PATH, app
from app.market.liquidation_store import LIQUIDATIONS_DB_ENV
from app.rate_limit import (
    LIQUIDATION_REQUESTS_PER_MINUTE,
    RateLimiter,
    client_key,
    liquidation_limiter,
)


class RateLimiterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.now = 0.0

    def limiter(self, per_minute: int, **options: int) -> RateLimiter:
        return RateLimiter(per_minute, clock=lambda: self.now, **options)

    def test_burst_then_wait_then_refill(self) -> None:
        limiter = self.limiter(6)
        self.assertEqual([limiter.retry_after("a") for _ in range(7)], [0] * 6 + [10])
        self.now = 9.0
        self.assertEqual(limiter.retry_after("a"), 1)
        self.now = 10.0
        self.assertEqual(limiter.retry_after("a"), 0)
        self.assertEqual(limiter.retry_after("a"), 10)

    def test_clients_are_counted_apart(self) -> None:
        limiter = self.limiter(1)
        self.assertEqual(limiter.retry_after("a"), 0)
        self.assertGreater(limiter.retry_after("a"), 0)
        self.assertEqual(limiter.retry_after("b"), 0)

    def test_memory_is_bounded_and_drops_the_least_recent_client(self) -> None:
        limiter = self.limiter(1, max_clients=2)
        limiter.retry_after("a")
        limiter.retry_after("b")
        limiter.retry_after("a")
        limiter.retry_after("c")
        self.assertEqual(list(limiter._clients), ["a", "c"])

    def test_client_key(self) -> None:
        self.assertIsNone(client_key("127.0.0.1"))
        self.assertIsNone(client_key("::1"))
        self.assertEqual(client_key("203.0.113.7"), "203.0.113.7")
        self.assertEqual(client_key("2001:db8::1"), client_key("2001:db8::2"))
        self.assertEqual(client_key(None), "unknown")


class LiquidationRouteLimitTests(unittest.TestCase):
    def setUp(self) -> None:
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        env = patch.dict(
            os.environ,
            {
                LIQUIDATIONS_DB_ENV: str(Path(temp_dir.name) / "l.sqlite3"),
                "OXDECK_DISABLE_LIQUIDATION_COLLECTOR": "1",
            },
        )
        env.start()
        self.addCleanup(env.stop)
        liquidation_limiter.reset()
        self.addCleanup(liquidation_limiter.reset)

    def test_both_routes_share_one_limit_and_others_are_unaffected(self) -> None:
        client = TestClient(app, client=("203.0.113.7", 1))
        with patch.object(
            liquidation_limiter, "_clock", return_value=0.0
        ):
            for _ in range(LIQUIDATION_REQUESTS_PER_MINUTE):
                self.assertEqual(client.get(LIQUIDATIONS_HISTORY_PATH).status_code, 200)
            blocked = client.get(
                LIQUIDATIONS_BUCKETS_PATH,
                params={"interval": "1h", "from": 3_600_000, "to": 7_200_000},
            )
            self.assertEqual(blocked.status_code, 429)
            self.assertEqual(blocked.headers["retry-after"], "1")
            self.assertEqual(blocked.headers["cache-control"], "no-store")
            self.assertEqual(client.get("/api/health").status_code, 200)
            other = TestClient(app, client=("203.0.113.8", 1))
            self.assertEqual(other.get(LIQUIDATIONS_HISTORY_PATH).status_code, 200)

    def test_loopback_is_exempt(self) -> None:
        client = TestClient(app, client=("127.0.0.1", 1))
        for _ in range(LIQUIDATION_REQUESTS_PER_MINUTE + 1):
            self.assertEqual(client.get(LIQUIDATIONS_HISTORY_PATH).status_code, 200)


if __name__ == "__main__":
    unittest.main()
