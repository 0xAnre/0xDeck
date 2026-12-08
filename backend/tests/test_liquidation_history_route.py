from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import LIQUIDATIONS_HISTORY_PATH, app
from app.market import binance_usdm_liquidations
from app.market.liquidation_store import (
    LIQUIDATIONS_DB_ENV,
    get_liquidation_store,
)

BASE_TIME_MS = 1_792_000_000_000


def _event(
    event_id: str,
    trade_time: int,
    *,
    notional: float = 40_000.0,
) -> dict[str, object]:
    return {
        "exchange": "binance",
        "symbol": "BTCUSDT",
        "side": "long" if trade_time % 2 == 0 else "short",
        "price": notional,
        "quantity": 1.0,
        "notional": notional,
        "time": trade_time + 25,
        "trade_time": trade_time,
        "id": event_id,
    }


class LiquidationHistoryRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "liquidations.sqlite3"
        self.env_patch = patch.dict(
            os.environ,
            {
                LIQUIDATIONS_DB_ENV: str(self.db_path),
                "OXDECK_DISABLE_LIQUIDATION_COLLECTOR": "1",
            },
        )
        self.env_patch.start()
        self.store = get_liquidation_store()
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.env_patch.stop()
        self.temp_dir.cleanup()

    def test_empty_database_returns_an_empty_page(self) -> None:
        response = self.client.get(LIQUIDATIONS_HISTORY_PATH)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["exchange"], "binance")
        self.assertEqual(body["symbol"], "BTCUSDT")
        self.assertEqual(body["events"], [])
        self.assertFalse(body["has_more"])
        self.assertIsNone(body["next_before"])

    def test_returns_the_same_normalized_event_shape_the_ws_sends(self) -> None:
        event = _event("event-1", BASE_TIME_MS)
        self.store.insert_event(event)

        response = self.client.get(LIQUIDATIONS_HISTORY_PATH)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["events"], [event])
        self.assertEqual(
            set(body["events"][0]),
            {
                "exchange",
                "symbol",
                "side",
                "price",
                "quantity",
                "notional",
                "time",
                "trade_time",
                "id",
            },
        )
        self.assertFalse(body["has_more"])
        self.assertIsNone(body["next_before"])

    def test_paginates_newest_first_with_before_and_limit(self) -> None:
        for index in range(5):
            self.store.insert_event(
                _event(f"event-{index}", BASE_TIME_MS + index * 1_000)
            )

        first = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"limit": 2},
        )
        self.assertEqual(first.status_code, 200)
        body = first.json()
        self.assertEqual(
            [event["id"] for event in body["events"]],
            ["event-4", "event-3"],
        )
        self.assertTrue(body["has_more"])
        self.assertEqual(body["next_before"], BASE_TIME_MS + 3_000)

        second = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"before": body["next_before"], "limit": 10},
        )
        self.assertEqual(second.status_code, 200)
        second_body = second.json()
        self.assertEqual(
            [event["id"] for event in second_body["events"]],
            ["event-2", "event-1", "event-0"],
        )
        self.assertFalse(second_body["has_more"])
        self.assertIsNone(second_body["next_before"])

    def test_limit_defaults_to_500_and_accepts_the_documented_range(self) -> None:
        for index in range(3):
            self.store.insert_event(
                _event(f"event-{index}", BASE_TIME_MS + index * 1_000)
            )

        for limit in (1, 1000):
            response = self.client.get(
                LIQUIDATIONS_HISTORY_PATH,
                params={"limit": limit},
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertLessEqual(len(response.json()["events"]), limit)

        # No `limit` supplied: the response is not capped below 3 rows, which
        # proves the default is not accidentally 1/2.
        default_response = self.client.get(LIQUIDATIONS_HISTORY_PATH)
        self.assertEqual(len(default_response.json()["events"]), 3)

    def test_next_before_id_is_returned_only_when_more_pages_exist(self) -> None:
        for index in range(3):
            self.store.insert_event(
                _event(f"event-{index}", BASE_TIME_MS + index * 1_000)
            )

        first = self.client.get(
            LIQUIDATIONS_HISTORY_PATH, params={"limit": 2}
        ).json()
        self.assertTrue(first["has_more"])
        self.assertEqual(first["next_before_id"], "event-1")

        second = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={
                "before": first["next_before"],
                "before_id": first["next_before_id"],
                "limit": 2,
            },
        ).json()
        self.assertFalse(second["has_more"])
        self.assertIsNone(second["next_before"])
        self.assertIsNone(second["next_before_id"])
        self.assertEqual(
            [event["id"] for event in second["events"]], ["event-0"]
        )

    def test_before_only_paging_is_unchanged_for_existing_callers(self) -> None:
        for index in range(3):
            self.store.insert_event(
                _event(f"event-{index}", BASE_TIME_MS + index * 1_000)
            )

        legacy = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"before": BASE_TIME_MS + 2_000, "limit": 10},
        ).json()

        self.assertEqual(
            [event["id"] for event in legacy["events"]],
            ["event-1", "event-0"],
        )

    def test_pages_a_same_trade_time_group_without_losing_its_tail(self) -> None:
        # All five events share one trade_time, split across pages at limit 1
        # and 2. Without `before_id` the cursor cannot move inside the group.
        for index, suffix in enumerate(("a", "b", "c", "d", "e")):
            self.store.insert_event(
                _event(f"tie-{suffix}", BASE_TIME_MS)
            )

        for limit, expected_pages in ((1, 5), (2, 3)):
            seen: list[str] = []
            page = self.client.get(
                LIQUIDATIONS_HISTORY_PATH, params={"limit": limit}
            ).json()
            pages = 1
            while page["has_more"]:
                seen.extend(event["id"] for event in page["events"])
                page = self.client.get(
                    LIQUIDATIONS_HISTORY_PATH,
                    params={
                        "before": page["next_before"],
                        "before_id": page["next_before_id"],
                        "limit": limit,
                    },
                ).json()
                pages += 1
            seen.extend(event["id"] for event in page["events"])

            self.assertEqual(pages, expected_pages, f"limit={limit}")
            self.assertEqual(len(seen), 5, f"limit={limit}")
            self.assertEqual(sorted(seen), [f"tie-{s}" for s in "abcde"])

    def test_before_id_requires_before(self) -> None:
        response = self.client.get(
            LIQUIDATIONS_HISTORY_PATH, params={"before_id": "x"}
        )
        self.assertEqual(response.status_code, 400, response.text)

        empty = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"before": BASE_TIME_MS, "before_id": ""},
        )
        self.assertEqual(empty.status_code, 400, empty.text)


    def test_lifespan_gate_keeps_testclient_from_reaching_upstream(self) -> None:
        relay = binance_usdm_liquidations.binance_liquidations_relay
        with patch.object(
            relay,
            "start_collection",
            new=AsyncMock(),
        ) as start, patch.object(
            relay,
            "shutdown",
            new=AsyncMock(),
        ) as shutdown:
            with TestClient(app) as client:
                self.assertEqual(client.get(LIQUIDATIONS_HISTORY_PATH).status_code, 200)
            start.assert_not_called()
            shutdown.assert_awaited_once()

    def test_lifespan_starts_collection_when_not_disabled(self) -> None:
        relay = binance_usdm_liquidations.binance_liquidations_relay
        env = {
            LIQUIDATIONS_DB_ENV: str(self.db_path),
        }
        with patch.dict(os.environ, env, clear=False), patch.dict(
            os.environ,
            {"OXDECK_DISABLE_LIQUIDATION_COLLECTOR": ""},
        ), patch.object(
            relay,
            "start_collection",
            new=AsyncMock(),
        ) as start, patch.object(
            relay,
            "shutdown",
            new=AsyncMock(),
        ) as shutdown:
            with TestClient(app):
                pass
        start.assert_awaited_once()
        shutdown.assert_awaited_once()

    def test_rejects_invalid_params(self) -> None:
        for params in (
            {"limit": 0},
            {"limit": -1},
            {"limit": 1001},
            {"before": 0},
            {"before": -1},
        ):
            response = self.client.get(LIQUIDATIONS_HISTORY_PATH, params=params)
            self.assertEqual(response.status_code, 400, params)

        for params in ({"limit": "not-a-number"}, {"before": "soon"}):
            response = self.client.get(LIQUIDATIONS_HISTORY_PATH, params=params)
            self.assertEqual(response.status_code, 422, params)

    def test_min_notional_filters_and_keeps_the_response_shape(self) -> None:
        for event_id, trade_time, notional in (
            ("below", BASE_TIME_MS, 99_999.0),
            ("equal", BASE_TIME_MS + 1_000, 100_000.0),
            ("above", BASE_TIME_MS + 2_000, 150_000.0),
        ):
            self.store.insert_event(
                _event(event_id, trade_time, notional=notional)
            )

        response = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"min_notional": 100_000},
        )

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(
            set(body),
            {
                "exchange",
                "symbol",
                "events",
                "has_more",
                "next_before",
                "next_before_id",
            },
        )
        self.assertEqual(
            [event["id"] for event in body["events"]], ["above", "equal"]
        )
        self.assertFalse(body["has_more"])
        self.assertIsNone(body["next_before"])
        self.assertIsNone(body["next_before_id"])

    def test_min_notional_keyset_paging_keeps_every_filtered_row(self) -> None:
        rows = (
            ("t0-low", BASE_TIME_MS, 10_000.0),
            ("t1-high", BASE_TIME_MS + 1_000, 120_000.0),
            ("t2-low", BASE_TIME_MS + 2_000, 99_999.0),
            ("t2-equal", BASE_TIME_MS + 2_000, 100_000.0),
            ("t3-high-a", BASE_TIME_MS + 3_000, 150_000.0),
            ("t3-low", BASE_TIME_MS + 3_000, 50_000.0),
            ("t3-high-b", BASE_TIME_MS + 3_000, 200_000.0),
        )
        for event_id, trade_time, notional in rows:
            self.store.insert_event(
                _event(event_id, trade_time, notional=notional)
            )

        expected = ["t3-high-b", "t3-high-a", "t2-equal", "t1-high"]
        for limit, expected_pages in ((1, 4), (2, 2)):
            seen: list[str] = []
            page = self.client.get(
                LIQUIDATIONS_HISTORY_PATH,
                params={"min_notional": 100_000, "limit": limit},
            ).json()
            pages = 1
            while page["has_more"]:
                seen.extend(event["id"] for event in page["events"])
                page = self.client.get(
                    LIQUIDATIONS_HISTORY_PATH,
                    params={
                        "before": page["next_before"],
                        "before_id": page["next_before_id"],
                        "min_notional": 100_000,
                        "limit": limit,
                    },
                ).json()
                pages += 1
            seen.extend(event["id"] for event in page["events"])

            self.assertEqual(seen, expected, f"limit={limit}")
            self.assertEqual(len(seen), len(set(seen)), f"limit={limit}")
            self.assertEqual(pages, expected_pages, f"limit={limit}")

    def test_min_notional_above_every_row_returns_an_empty_200_page(self) -> None:
        self.store.insert_event(_event("only", BASE_TIME_MS))

        response = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"min_notional": 1_000_000},
        )

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["events"], [])
        self.assertFalse(body["has_more"])
        self.assertIsNone(body["next_before"])
        self.assertIsNone(body["next_before_id"])

    def test_omitting_min_notional_keeps_todays_page_contract(self) -> None:
        for index in range(5):
            self.store.insert_event(
                _event(f"event-{index}", BASE_TIME_MS + index * 1_000)
            )

        omitted = self.client.get(
            LIQUIDATIONS_HISTORY_PATH, params={"limit": 2}
        )
        zero = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"limit": 2, "min_notional": 0},
        )

        self.assertEqual(omitted.status_code, 200, omitted.text)
        self.assertEqual(zero.status_code, 200, zero.text)
        body = omitted.json()
        self.assertEqual(
            [event["id"] for event in body["events"]], ["event-4", "event-3"]
        )
        self.assertTrue(body["has_more"])
        self.assertEqual(body["next_before"], BASE_TIME_MS + 3_000)
        self.assertEqual(body["next_before_id"], "event-3")
        self.assertEqual(zero.json(), body)

    def test_rejects_negative_and_non_finite_min_notional(self) -> None:
        for value in (-1, -0.01, "nan", "inf", "-inf"):
            response = self.client.get(
                LIQUIDATIONS_HISTORY_PATH, params={"min_notional": value}
            )
            self.assertEqual(response.status_code, 400, value)
            self.assertIn("min_notional", response.json()["detail"])

        response = self.client.get(
            LIQUIDATIONS_HISTORY_PATH,
            params={"min_notional": "not-a-number"},
        )
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
