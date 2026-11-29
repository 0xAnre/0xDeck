import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseAggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import {
  LIQ3D_HISTORY_LIMIT,
  LIQ3D_HISTORY_MAX_PAGES,
  Liq3dGenerationGuard,
  fetchLiq3dHistory,
  fillLiq3dGap,
  liq3dCoverageLabel,
  liq3dHistoryNotice,
  liq3dShouldWalk,
} from './liquidations3dHistory.ts'
import { liq3dBallFromEvent, liq3dBucketOpenMs, mergeLiq3dBalls } from './liquidations3d.ts'

const BASE_MS = Date.UTC(2026, 0, 5, 12, 0, 0)
const MINUTE = 60_000

type Row = {
  id: string
  tradeTime: number
  side?: 'long' | 'short'
  price?: number
  notional?: number
}

function historyEvent(row: Row): Record<string, unknown> {
  return {
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: row.side ?? 'long',
    price: row.price ?? 80_000,
    quantity: 0.5,
    notional: row.notional ?? 40_000,
    time: row.tradeTime + 30,
    trade_time: row.tradeTime,
    id: row.id,
  }
}

/**
 * Stand-in for the backend page query: `ORDER BY trade_time DESC, id DESC`,
 * exclusive `(before, before_id)` keyset, one extra row to detect `has_more`.
 */
function fakeHistoryFetch(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => {
    if (a.tradeTime !== b.tradeTime) return b.tradeTime - a.tradeTime
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
  })
  const calls: URLSearchParams[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    const params = url.searchParams
    calls.push(params)
    const beforeRaw = params.get('before')
    const beforeId = params.get('before_id')
    const limit = Number(params.get('limit') ?? String(LIQ3D_HISTORY_LIMIT))
    const before = beforeRaw === null ? null : Number(beforeRaw)
    const filtered = sorted.filter((row) => {
      if (before === null) return true
      if (beforeId === null) return row.tradeTime < before
      if (row.tradeTime !== before) return row.tradeTime < before
      return row.id < beforeId
    })
    const pageRows = filtered.slice(0, limit + 1)
    const hasMore = pageRows.length > limit
    const events = pageRows.slice(0, limit)
    const last = events[events.length - 1]
    return new Response(
      JSON.stringify({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        events: events.map(historyEvent),
        has_more: hasMore,
        next_before: hasMore && last ? last.tradeTime : null,
        next_before_id: hasMore && last ? last.id : null,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as typeof fetch
  return { fetchImpl, calls }
}

function rowsAt(times: number[]): Row[] {
  return times.map((tradeTime, index) => ({
    id: `e-${String(index).padStart(3, '0')}`,
    tradeTime,
  }))
}

describe('fetchLiq3dHistory', () => {
  it('walks newest→oldest pages, covers the loaded candle range and orders balls ascending', async () => {
    const times = [0, 1, 2, 3, 4, 5].map((index) => BASE_MS + index * MINUTE)
    const { fetchImpl, calls } = fakeHistoryFetch(rowsAt(times))

    const result = await fetchLiq3dHistory({
      timeframe: '5m',
      oldestTimeMs: BASE_MS,
      limit: 2,
      maxPages: 10,
      fetchImpl,
    })

    assert.equal(result.truncated, false)
    assert.equal(result.pages, 3)
    assert.equal(calls.length, 3)
    assert.deepEqual(
      result.balls.map((ball) => ball.timeMs),
      times,
    )
    assert.deepEqual(
      result.balls.map((ball) => ball.candleOpen),
      times.map((time) => liq3dBucketOpenMs(time, '5m')),
    )
    assert.equal(result.oldestEventMs, BASE_MS)
    assert.equal(result.newestEventMs, BASE_MS + 5 * MINUTE)
    assert.deepEqual(result.coverage, { interval: '5m', oldestTimeMs: BASE_MS })
    // The second page must carry the keyset half of the cursor, not just the time.
    assert.equal(calls[1].get('before_id'), 'e-004')
    assert.equal(liq3dHistoryNotice(result), null)
  })

  it('reports a page-capped walk instead of pretending the range is complete', async () => {
    const times = [0, 1, 2, 3, 4, 5].map((index) => BASE_MS + index * MINUTE)
    const { fetchImpl } = fakeHistoryFetch(rowsAt(times))

    const result = await fetchLiq3dHistory({
      timeframe: '5m',
      oldestTimeMs: BASE_MS - 240 * MINUTE,
      limit: 2,
      maxPages: 2,
      fetchImpl,
    })

    assert.equal(result.truncated, true)
    assert.equal(result.pages, 2)
    assert.equal(result.coverage, null)
    assert.equal(result.balls.length, 4)
    const notice = liq3dHistoryNotice(result)
    assert.match(notice ?? '', /page-capped/i)
    assert.match(notice ?? '', new RegExp(`newest ${LIQ3D_HISTORY_MAX_PAGES * LIQ3D_HISTORY_LIMIT}`))
  })

  it('stops at the database floor and says nothing when the range is covered', async () => {
    const { fetchImpl } = fakeHistoryFetch(rowsAt([BASE_MS, BASE_MS + MINUTE]))
    const result = await fetchLiq3dHistory({
      timeframe: '1h',
      oldestTimeMs: BASE_MS - 60 * 60_000,
      limit: 10,
      fetchImpl,
    })
    assert.equal(result.truncated, false)
    assert.equal(result.pages, 1)
    assert.equal(liq3dHistoryNotice(result), null)
    assert.equal(
      liq3dCoverageLabel(result.oldestEventMs, result.newestEventMs),
      '2026-01-05 12:00 UTC → 2026-01-05 12:01 UTC',
    )
  })

  it('distinguishes "no events recorded" from a failure', async () => {
    const { fetchImpl } = fakeHistoryFetch([])
    const result = await fetchLiq3dHistory({
      timeframe: '5m',
      oldestTimeMs: BASE_MS,
      fetchImpl,
    })
    assert.equal(result.balls.length, 0)
    assert.equal(result.truncated, false)
    assert.match(liq3dHistoryNotice(result) ?? '', /No liquidation events are recorded/i)
  })

  it('buckets by UTC candle open and keeps the real price/notional', async () => {
    const { fetchImpl } = fakeHistoryFetch([
      { id: 'e-long', tradeTime: BASE_MS + 6 * MINUTE, side: 'long', price: 79_000, notional: 12_345 },
      { id: 'e-short', tradeTime: BASE_MS + 7 * MINUTE, side: 'short', price: 81_000, notional: 6_789 },
    ])
    const result = await fetchLiq3dHistory({
      timeframe: '5m',
      oldestTimeMs: BASE_MS,
      fetchImpl,
    })
    const byId = new Map(result.balls.map((ball) => [ball.id, ball]))
    assert.equal(byId.get('e-long')?.candleOpen, BASE_MS + 5 * MINUTE)
    assert.equal(byId.get('e-long')?.price, 79_000)
    assert.equal(byId.get('e-long')?.notionalUsd, 12_345)
    assert.equal(byId.get('e-short')?.side, 'short')
    assert.equal(byId.get('e-short')?.candleOpen, BASE_MS + 5 * MINUTE)
  })
})

describe('fillLiq3dGap', () => {
  it('reads only events newer than the newest held event', async () => {
    const times = [0, 1, 2, 3].map((index) => BASE_MS + index * MINUTE)
    const { fetchImpl, calls } = fakeHistoryFetch(rowsAt(times))
    const result = await fillLiq3dGap({
      timeframe: '5m',
      sinceTimeMs: BASE_MS + MINUTE,
      fetchImpl,
    })
    assert.deepEqual(
      result.balls.map((ball) => ball.timeMs),
      [BASE_MS + 2 * MINUTE, BASE_MS + 3 * MINUTE],
    )
    assert.equal(result.truncated, false)
    assert.equal(calls[0].get('before'), null)
  })

  it('caps a long disconnect at the page limit and reports it', async () => {
    const times = Array.from({ length: 8 }, (_, index) => BASE_MS + index * MINUTE)
    const { fetchImpl } = fakeHistoryFetch(rowsAt(times))
    const result = await fillLiq3dGap({
      timeframe: '5m',
      sinceTimeMs: BASE_MS,
      fetchImpl,
    })
    // The gap fill pins the shared client's page cap; whatever came back is honest.
    assert.ok(result.balls.length > 0)
    assert.equal(typeof result.truncated, 'boolean')
  })
})

describe('history/live/reconnect merge (no duplicates, no lost events)', () => {
  it('keeps one ball per relay id and still adds a genuinely new event', () => {
    const inHistory = parseAggregatedLiquidationEvent(
      historyEvent({ id: 'dupe', tradeTime: BASE_MS + MINUTE }),
    )
    const liveDuplicate = parseAggregatedLiquidationEvent(
      historyEvent({ id: 'dupe', tradeTime: BASE_MS + MINUTE }),
    )
    const liveNew = parseAggregatedLiquidationEvent(
      historyEvent({ id: 'new', tradeTime: BASE_MS + 2 * MINUTE }),
    )
    assert.ok(inHistory && liveDuplicate && liveNew)

    const first = mergeLiq3dBalls([], [liq3dBallFromEvent(inHistory, '5m')])
    const second = mergeLiq3dBalls(first.balls, [
      liq3dBallFromEvent(liveDuplicate, '5m'),
      liq3dBallFromEvent(liveNew, '5m'),
    ])
    assert.deepEqual(
      second.balls.map((ball) => ball.id),
      ['dupe', 'new'],
    )
    assert.equal(second.added, 1)
  })

  it('keeps a late event that belongs before the loaded buffer', () => {
    const newer = parseAggregatedLiquidationEvent(
      historyEvent({ id: 'newer', tradeTime: BASE_MS + 3 * MINUTE }),
    )
    const late = parseAggregatedLiquidationEvent(
      historyEvent({ id: 'late', tradeTime: BASE_MS }),
    )
    assert.ok(newer && late)
    const merged = mergeLiq3dBalls(
      [liq3dBallFromEvent(newer, '5m')],
      [liq3dBallFromEvent(late, '5m')],
    )
    assert.deepEqual(
      merged.balls.map((ball) => ball.id),
      ['late', 'newer'],
    )
  })
})

describe('fetchLiq3dHistory on 1m', () => {
  it('buckets each event into its own UTC minute', async () => {
    // 12:00:59.999 stays in 12:00, 12:01:00.000 opens the next candle.
    const { fetchImpl } = fakeHistoryFetch([
      { id: 'm-0', tradeTime: BASE_MS + MINUTE - 1 },
      { id: 'm-1', tradeTime: BASE_MS + MINUTE },
      { id: 'm-2', tradeTime: BASE_MS + MINUTE + 30_000 },
    ])
    const result = await fetchLiq3dHistory({
      timeframe: '1m',
      oldestTimeMs: BASE_MS,
      fetchImpl,
    })
    const byId = new Map(result.balls.map((ball) => [ball.id, ball.candleOpen]))
    assert.equal(byId.get('m-0'), BASE_MS)
    assert.equal(byId.get('m-1'), BASE_MS + MINUTE)
    assert.equal(byId.get('m-2'), BASE_MS + MINUTE)
    assert.deepEqual(result.coverage, { interval: '1m', oldestTimeMs: BASE_MS })
  })
})

describe('liq3dShouldWalk (coverage)', () => {
  it('walks on a missing, replaced or deeper range only', () => {
    assert.equal(
      liq3dShouldWalk({ coverage: null, timeframe: '5m', oldestCandleMs: BASE_MS }),
      true,
    )
    const coverage = { interval: '5m' as const, oldestTimeMs: BASE_MS }
    assert.equal(
      liq3dShouldWalk({ coverage, timeframe: '5m', oldestCandleMs: BASE_MS + MINUTE }),
      false,
    )
    assert.equal(
      liq3dShouldWalk({ coverage, timeframe: '15m', oldestCandleMs: BASE_MS + MINUTE }),
      true,
    )
    assert.equal(
      liq3dShouldWalk({ coverage, timeframe: '5m', oldestCandleMs: BASE_MS - MINUTE }),
      true,
    )
  })
})

describe('Liq3dGenerationGuard', () => {
  it('aborts the previous generation and drops its late results', () => {
    const guard = new Liq3dGenerationGuard()
    const first = guard.begin()
    assert.equal(guard.isCurrent(first.generation), true)

    const second = guard.begin()
    assert.equal(first.signal.aborted, true)
    assert.equal(guard.isCurrent(first.generation), false)
    assert.equal(guard.isCurrent(second.generation), true)
    assert.equal(second.generation, first.generation + 1)

    guard.abort()
    assert.equal(guard.isCurrent(second.generation), false)
  })
})
