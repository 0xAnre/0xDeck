from __future__ import annotations

import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from app.market.liquidation_store import LiquidationStore, _history_query

BASE_TIME_MS = 1_792_000_000_000


def _event(
    *,
    event_id: str,
    trade_time: int = BASE_TIME_MS,
    side: str = "long",
    price: float = 80_000.0,
    quantity: float = 0.5,
) -> dict[str, object]:
    return {
        "exchange": "binance",
        "symbol": "BTCUSDT",
        "side": side,
        "price": price,
        "quantity": quantity,
        "notional": price * quantity,
        "time": trade_time + 25,
        "trade_time": trade_time,
        "id": event_id,
    }


class LiquidationStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "liquidations.sqlite3"
        self.store = LiquidationStore(self.db_path)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_insert_returns_normalized_event_and_is_idempotent(self) -> None:
        event = _event(event_id="one")
        self.assertTrue(self.store.insert_event(event))
        self.assertFalse(self.store.insert_event(event))

        page = self.store.read_history(limit=10)
        self.assertEqual(len(page.events), 1)
        self.assertFalse(page.has_more)
        self.assertIsNone(page.next_before)
        self.assertEqual(page.events[0], event)

    def test_same_id_with_different_fields_does_not_replace_the_row(self) -> None:
        self.store.insert_event(_event(event_id="same", price=80_000.0))
        self.store.insert_event(_event(event_id="same", price=99_999.0))

        page = self.store.read_history(limit=10)
        self.assertEqual(len(page.events), 1)
        self.assertEqual(page.events[0]["price"], 80_000.0)

    def test_reads_newest_first_and_paginates_with_an_exclusive_before(self) -> None:
        for index in range(5):
            self.store.insert_event(
                _event(
                    event_id=f"event-{index}",
                    trade_time=BASE_TIME_MS + index * 1_000,
                )
            )

        first = self.store.read_history(limit=2)
        self.assertEqual(
            [event["id"] for event in first.events],
            ["event-4", "event-3"],
        )
        self.assertTrue(first.has_more)
        self.assertEqual(first.next_before, BASE_TIME_MS + 3_000)

        second = self.store.read_history(before=first.next_before, limit=2)
        self.assertEqual(
            [event["id"] for event in second.events],
            ["event-2", "event-1"],
        )
        self.assertTrue(second.has_more)
        self.assertEqual(second.next_before, BASE_TIME_MS + 1_000)

        third = self.store.read_history(before=second.next_before, limit=2)
        self.assertEqual([event["id"] for event in third.events], ["event-0"])
        self.assertFalse(third.has_more)
        self.assertIsNone(third.next_before)

        empty = self.store.read_history(before=BASE_TIME_MS, limit=2)
        self.assertEqual(empty.events, [])
        self.assertFalse(empty.has_more)

    def test_orders_ties_by_id_descending(self) -> None:
        for event_id in ("a", "c", "b"):
            self.store.insert_event(
                _event(event_id=event_id, trade_time=BASE_TIME_MS)
            )

        page = self.store.read_history(limit=10)
        self.assertEqual([event["id"] for event in page.events], ["c", "b", "a"])

    def test_before_id_walks_a_same_trade_time_group_without_loss(self) -> None:
        for event_id in ("a", "b", "c"):
            self.store.insert_event(
                _event(event_id=event_id, trade_time=BASE_TIME_MS)
            )

        first = self.store.read_history(limit=1)
        self.assertEqual([event["id"] for event in first.events], ["c"])
        self.assertEqual(first.next_before, BASE_TIME_MS)
        self.assertEqual(first.next_before_id, "c")

        second = self.store.read_history(
            before=first.next_before,
            before_id=first.next_before_id,
            limit=1,
        )
        self.assertEqual([event["id"] for event in second.events], ["b"])
        self.assertEqual(second.next_before_id, "b")

        third = self.store.read_history(
            before=second.next_before,
            before_id=second.next_before_id,
            limit=1,
        )
        self.assertEqual([event["id"] for event in third.events], ["a"])
        self.assertFalse(third.has_more)
        self.assertIsNone(third.next_before)
        self.assertIsNone(third.next_before_id)

    def test_before_only_keeps_the_historical_timestamp_cursor(self) -> None:
        for event_id in ("a", "b", "c"):
            self.store.insert_event(
                _event(event_id=event_id, trade_time=BASE_TIME_MS)
            )

        # Documented legacy behaviour: a timestamp-only cursor cannot page
        # inside one group, which is exactly why `before_id` exists.
        page = self.store.read_history(before=BASE_TIME_MS, limit=10)
        self.assertEqual(page.events, [])

    def test_next_before_id_is_none_without_a_further_page(self) -> None:
        self.store.insert_event(_event(event_id="only"))

        page = self.store.read_history(limit=10)

        self.assertFalse(page.has_more)
        self.assertIsNone(page.next_before)
        self.assertIsNone(page.next_before_id)

    def test_reopening_the_database_file_keeps_rows(self) -> None:
        self.store.insert_event(
            _event(event_id="persisted", trade_time=BASE_TIME_MS + 123)
        )
        del self.store

        reopened = LiquidationStore(self.db_path)
        page = reopened.read_history(limit=10)
        self.assertEqual(len(page.events), 1)
        self.assertEqual(page.events[0]["id"], "persisted")
        self.assertEqual(page.events[0]["trade_time"], BASE_TIME_MS + 123)

    def test_schema_matches_the_normalized_event_columns(self) -> None:
        with closing(sqlite3.connect(self.db_path)) as connection:
            columns = {
                row[1]
                for row in connection.execute(
                    "PRAGMA table_info(liquidation_events)"
                ).fetchall()
            }
        self.assertEqual(
            columns,
            {
                "id",
                "trade_time",
                "event_time",
                "side",
                "price",
                "quantity",
                "notional",
                "exchange",
                "symbol",
                "created_at",
                "source",
                "order_price",
            },
        )

    def test_live_rows_default_to_the_live_source(self) -> None:
        self.store.insert_event(_event(event_id="live-row"))

        with closing(sqlite3.connect(self.db_path)) as connection:
            row = connection.execute(
                "SELECT source, order_price FROM liquidation_events"
            ).fetchone()
        self.assertEqual(tuple(row), ("live", None))

    def test_min_notional_includes_the_threshold_and_excludes_below(self) -> None:
        for event_id, trade_time, notional in (
            ("below", BASE_TIME_MS + 1_000, 99_999.0),
            ("equal", BASE_TIME_MS + 2_000, 100_000.0),
            ("above", BASE_TIME_MS + 3_000, 100_001.0),
        ):
            self.store.insert_event(
                _event(
                    event_id=event_id,
                    trade_time=trade_time,
                    price=notional,
                    quantity=1.0,
                )
            )

        page = self.store.read_history(min_notional=100_000.0, limit=10)

        self.assertEqual(
            [event["id"] for event in page.events], ["above", "equal"]
        )

    def test_min_notional_keyset_paging_crosses_a_threshold_boundary(self) -> None:
        # The threshold cuts through two timestamp groups: t3 has two
        # qualifying rows around a filtered one, t2 sits exactly on the
        # boundary. A keyset page therefore has to survive both a shared
        # `trade_time` and a filter gap.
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
                _event(
                    event_id=event_id,
                    trade_time=trade_time,
                    price=notional,
                    quantity=1.0,
                )
            )

        expected = ["t3-high-b", "t3-high-a", "t2-equal", "t1-high"]
        for limit, expected_pages in ((1, 4), (2, 2), (10, 1)):
            seen: list[str] = []
            page = self.store.read_history(min_notional=100_000.0, limit=limit)
            pages = 1
            while page.has_more:
                seen.extend(event["id"] for event in page.events)
                page = self.store.read_history(
                    before=page.next_before,
                    before_id=page.next_before_id,
                    min_notional=100_000.0,
                    limit=limit,
                )
                pages += 1
            seen.extend(event["id"] for event in page.events)

            self.assertEqual(seen, expected, f"limit={limit}")
            self.assertEqual(len(seen), len(set(seen)), f"limit={limit}")
            self.assertEqual(pages, expected_pages, f"limit={limit}")

        # The filter also applies to the plain timestamp-only cursor form.
        legacy = self.store.read_history(
            before=BASE_TIME_MS + 3_000,
            min_notional=100_000.0,
            limit=10,
        )
        self.assertEqual(
            [event["id"] for event in legacy.events], ["t2-equal", "t1-high"]
        )

    def test_min_notional_above_every_row_returns_an_empty_page(self) -> None:
        self.store.insert_event(
            _event(event_id="only", price=40_000.0, quantity=1.0)
        )

        page = self.store.read_history(min_notional=1_000_000.0, limit=10)

        self.assertEqual(page.events, [])
        self.assertFalse(page.has_more)
        self.assertIsNone(page.next_before)
        self.assertIsNone(page.next_before_id)

    def test_omitting_min_notional_keeps_todays_page_contract(self) -> None:
        for index in range(5):
            self.store.insert_event(
                _event(
                    event_id=f"event-{index}",
                    trade_time=BASE_TIME_MS + index * 1_000,
                )
            )

        page = self.store.read_history(limit=2)

        self.assertEqual(
            [event["id"] for event in page.events], ["event-4", "event-3"]
        )
        self.assertTrue(page.has_more)
        self.assertEqual(page.next_before, BASE_TIME_MS + 3_000)
        self.assertEqual(page.next_before_id, "event-3")

        # A zero threshold is the documented no-filter case: identical page.
        self.assertEqual(self.store.read_history(min_notional=0.0, limit=2), page)

    def _seed_plan_rows(self) -> None:
        # Enough rows (and a real filter mix) that the planner has a choice.
        self.store.insert_events(
            [
                _event(
                    event_id=f"plan-{index:04d}",
                    trade_time=BASE_TIME_MS + index * 1_000,
                    price=150_000.0 if index % 2 else 50_000.0,
                    quantity=1.0,
                )
                for index in range(600)
            ]
        )

    def _explain(self, sql: str, params: list[object]) -> list[str]:
        with closing(sqlite3.connect(self.db_path)) as connection:
            return [
                str(row[3])
                for row in connection.execute(
                    "EXPLAIN QUERY PLAN " + sql, params
                ).fetchall()
            ]

    def test_keyset_query_plan_searches_the_index(self) -> None:
        self._seed_plan_rows()
        sql, params = _history_query(
            before=BASE_TIME_MS + 500_000,
            before_id="plan-0500",
            limit=250,
        )

        plan = self._explain(sql, params)

        self.assertTrue(any("SEARCH" in step for step in plan), plan)
        self.assertFalse(any("SCAN" in step for step in plan), plan)

    def test_filtered_keyset_query_plan_searches_the_index(self) -> None:
        self._seed_plan_rows()
        sql, params = _history_query(
            before=BASE_TIME_MS + 500_000,
            before_id="plan-0500",
            min_notional=100_000.0,
            limit=250,
        )

        plan = self._explain(sql, params)

        self.assertTrue(any("SEARCH" in step for step in plan), plan)
        self.assertFalse(any("SCAN" in step for step in plan), plan)


if __name__ == "__main__":
    unittest.main()
