import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES,
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_BUDGET_EVENTS,
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT,
  LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS,
  describeLiquidationEventMarksCoverage,
  liquidationEventMarksIntervalSeconds,
  loadLiquidationEventMarksWindow,
  mergeLiquidationEventMarkEvents,
  oldestCandleTimeMs,
  resolveLiquidationEventMarksWalkCoverage,
} from './liquidationEventMarksData.ts'
import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import type { AggregatedLiquidationsHistory } from './aggregatedLiquidationsHistory.ts'
import {
  shouldStartLiquidationsWalk,
  type LiquidationsWalkCoverage,
} from './liquidationsCoverage.ts'

const T0 = 1_700_000_000
const MINUTE = 60

let sequence = 0

function event(
  notional: number,
  tradeTimeSeconds: number,
  id = `event-${(sequence += 1)}`,
): AggregatedLiquidationEvent {
  return {
    id,
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: 'long',
    price: 50_000,
    quantity: notional / 50_000,
    notional,
    time: (tradeTimeSeconds + 1) * 1000,
    tradeTime: tradeTimeSeconds * 1000,
  }
}

function history(
  events: AggregatedLiquidationEvent[],
  pages = 1,
  truncated = false,
): AggregatedLiquidationsHistory {
  return { events, pages, truncated }
}

describe('liquidation event marks window paging', () => {
  it('documents a 1 000-event page cap and a 12-page window budget', () => {
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT, 1_000)
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES, 12)
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_BUDGET_EVENTS, 12_000)
    assert.equal(LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS, 20_000)
    assert.equal(liquidationEventMarksIntervalSeconds('1m'), 60)
    assert.equal(liquidationEventMarksIntervalSeconds('1h'), 3_600)
  })

  it('reads newest-first only as far back as the oldest loaded candle', async () => {
    const oldest = event(500_000, T0 + 60, 'oldest-in-window')
    const calls: unknown[] = []
    const window = await loadLiquidationEventMarksWindow({
      candleTimes: [T0 + 600, T0, T0 + 120, T0 + 60],
      interval: '1m',
      loadHistory: async (params) => {
        calls.push(params)
        return history([oldest], 3, false)
      },
    })

    assert.equal(calls.length, 1)
    const params = calls[0] as {
      oldestTimeMs: number
      limit: number
      maxPages: number
      signal?: AbortSignal
    }
    assert.equal(params.oldestTimeMs, T0 * 1000)
    assert.equal(params.limit, 1_000)
    assert.equal(params.maxPages, 12)
    assert.deepEqual(window.events, [oldest])
    assert.equal(window.pages, 3)
    assert.equal(window.truncated, false)
    assert.equal(window.oldestTimeMs, T0 * 1000)
  })

  it('forwards an explicit limit, page budget and abort signal', async () => {
    const controller = new AbortController()
    const calls: unknown[] = []
    await loadLiquidationEventMarksWindow({
      candleTimes: [T0],
      interval: '5m',
      limit: 250,
      maxPages: 4,
      signal: controller.signal,
      loadHistory: async (params) => {
        calls.push(params)
        return history([], 0, false)
      },
    })
    const params = calls[0] as {
      oldestTimeMs: number
      limit: number
      maxPages: number
      signal?: AbortSignal
    }
    assert.equal(params.limit, 250)
    assert.equal(params.maxPages, 4)
    assert.equal(params.signal, controller.signal)
  })

  it('makes no request for an empty candle window', async () => {
    let calls = 0
    const window = await loadLiquidationEventMarksWindow({
      candleTimes: [],
      interval: '1m',
      loadHistory: async () => {
        calls += 1
        return history([], 0, false)
      },
    })
    assert.equal(calls, 0)
    assert.deepEqual(window, {
      events: [],
      pages: 0,
      truncated: false,
      oldestTimeMs: 0,
    })
  })

  it('reports a page-capped walk instead of pretending complete coverage', async () => {
    const window = await loadLiquidationEventMarksWindow({
      candleTimes: [T0, T0 + MINUTE],
      interval: '1m',
      loadHistory: async () =>
        history([event(900_000, T0 + 30)], 12, true),
    })
    assert.equal(window.truncated, true)
    assert.equal(window.pages, 12)
    assert.equal(
      describeLiquidationEventMarksCoverage(window.events, window.truncated),
      'Liquidation marks cover 2023-11-14 22:13 UTC to 2023-11-14 22:13 UTC;' +
        ' older candles in the loaded range show no marks' +
        ' (12-page history limit (up to 12,000 events)).',
    )
  })

  it('issues no walk for a pan at or inside a page-capped walk’s reached range', async () => {
    const candleTimes = Array.from(
      { length: 240 },
      (_, index) => T0 + index * 5 * MINUTE,
    )
    const oldestReturned = event(900_000, T0 + 60 * 5 * MINUTE, 'oldest-returned')
    const newestReturned = event(900_000, T0 + 239 * 5 * MINUTE, 'newest-returned')
    let requests = 0
    let coverage: LiquidationsWalkCoverage | null = null

    // The panel's walk effect, panel-free: decide, then walk only if needed.
    const pan = async (
      times: readonly number[],
      interval: '5m' | '15m' = '5m',
    ) => {
      const requestedOldestTimeMs = oldestCandleTimeMs(times)
      assert.ok(requestedOldestTimeMs !== null)
      if (
        !shouldStartLiquidationsWalk({
          coverage,
          interval,
          requestedOldestTimeMs,
        })
      ) {
        return
      }
      requests += 1
      const window = await loadLiquidationEventMarksWindow({
        candleTimes: times,
        interval,
        loadHistory: async () =>
          history([newestReturned, oldestReturned], 12, true),
      })
      coverage = resolveLiquidationEventMarksWalkCoverage({
        interval,
        requestedOldestTimeMs,
        events: window.events,
        truncated: window.truncated,
      })
    }

    await pan(candleTimes)
    assert.equal(requests, 1)
    // The record keeps the range the walk actually reached, not the request.
    assert.deepEqual(coverage, {
      interval: '5m',
      oldestTimeMs: oldestReturned.tradeTime,
      truncated: true,
    })

    // Every pan the old code re-walked 12 pages for: a newer window, the same
    // window, a window that still starts inside the reached coverage, and a
    // window that reaches older than it.
    await pan(candleTimes.slice(200))
    await pan(candleTimes)
    await pan(candleTimes.slice(80))
    await pan([T0 - 60 * MINUTE, ...candleTimes])
    assert.equal(requests, 1)

    // The budget is per interval, so an interval change still walks once.
    await pan(candleTimes, '15m')
    assert.equal(requests, 2)
  })

  it('computes the oldest candle time in epoch milliseconds', () => {
    assert.equal(oldestCandleTimeMs([]), null)
    assert.equal(oldestCandleTimeMs([Number.NaN]), null)
    assert.equal(oldestCandleTimeMs([T0 + 120, T0, T0 + 60]), T0 * 1000)
  })
})

describe('liquidation event marks merge and dedupe', () => {
  it('dedupes by event id across history and live messages', () => {
    const shared = event(500_000, T0 + 10, 'same-id')
    const merged = mergeLiquidationEventMarkEvents(
      [shared],
      [event(500_000, T0 + 10, 'same-id'), event(500_000, T0 + 20, 'new-id')],
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['same-id', 'new-id'],
    )
  })

  it('keeps the buffer ascending by trade time', () => {
    const merged = mergeLiquidationEventMarkEvents(
      [event(100_000, T0 + 30, 'c')],
      [event(100_000, T0 + 10, 'a'), event(100_000, T0 + 20, 'b')],
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['a', 'b', 'c'],
    )
  })

  it('appends a live event without rewriting earlier marks', () => {
    const earlier = event(500_000, T0 + 10, 'earlier')
    const later = event(900_000, T0 + 70, 'later')
    const merged = mergeLiquidationEventMarkEvents([earlier], [later])
    assert.equal(merged.length, 2)
    assert.equal(merged[0], earlier)
    assert.equal(merged[1], later)
  })

  it('scopes retained events to the loaded candle window, including the last candle', () => {
    const candles = [T0, T0 + MINUTE]
    const merged = mergeLiquidationEventMarkEvents(
      [
        event(100_000, T0 + 30, 'inside-first'),
        event(100_000, T0 + MINUTE + 30, 'inside-last'),
        event(100_000, T0 + 2 * MINUTE, 'after-last'),
        event(100_000, T0 - 1, 'before-first'),
      ],
      [],
      { candleTimes: candles, interval: '1m' },
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['inside-first', 'inside-last'],
    )
  })

  it('keeps the newest events when the retention bound is reached', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      event(100_000, T0 + index, `e${index}`),
    )
    const merged = mergeLiquidationEventMarkEvents([], events, { maxEvents: 3 })
    assert.deepEqual(
      merged.map((item) => item.id),
      ['e7', 'e8', 'e9'],
    )
  })

  it('never mutates the input buffers', () => {
    const current = [event(100_000, T0 + 10, 'a')]
    const incoming = [event(100_000, T0 + 20, 'b')]
    mergeLiquidationEventMarkEvents(current, incoming)
    assert.equal(current.length, 1)
    assert.equal(incoming.length, 1)
  })
})

describe('liquidation event marks coverage notice', () => {
  it('says nothing when the walk covered the whole window', () => {
    assert.equal(describeLiquidationEventMarksCoverage([event(100_000, T0)], false), null)
  })

  it('names the budget and the real covered range when truncated', () => {
    const notice = describeLiquidationEventMarksCoverage(
      [event(100_000, T0), event(100_000, T0 + 120)],
      true,
    )
    assert.ok(notice)
    assert.match(notice, /12-page history limit \(up to 12,000 events\)/)
    assert.match(notice, /2023-11-14 22:13 UTC to 2023-11-14 22:15 UTC/)
    assert.match(notice, /older candles in the loaded range show no marks/)
  })

  it('distinguishes an empty truncated window from a complete empty one', () => {
    const notice = describeLiquidationEventMarksCoverage([], true)
    assert.ok(notice)
    assert.match(notice, /no events were loaded for this window/)
  })
})
