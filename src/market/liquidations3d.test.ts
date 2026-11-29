import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  parseAggregatedLiquidationEvent,
  type AggregatedLiquidationEvent,
} from './aggregatedLiquidations.ts'
import type { MarketCandle } from './types.ts'
import {
  LIQ3D_MAX_RETAINED_BALLS,
  liq3dBallFromEvent,
  liq3dBallPriceExtents,
  liq3dBallRadiusPx,
  liq3dBallsOutsideCandleRange,
  liq3dCandleFromMarketCandle,
  liq3dBucketOpenMs,
  liq3dLegend,
  liq3dNewestCandleMs,
  liq3dOldestCandleMs,
  liq3dProviderHorizonNotice,
  liq3dTimeframeMs,
  mergeLiq3dBalls,
  mergeLiq3dCandles,
} from './liquidations3d.ts'

/** Monday 2026-01-05 12:00:00 UTC — aligned with every timeframe the widget supports. */
const BASE_MS = Date.UTC(2026, 0, 5, 12, 0, 0)
const MINUTE = 60_000

function event(
  id: string,
  tradeTime: number,
  overrides: Record<string, unknown> = {},
): AggregatedLiquidationEvent {
  const parsed = parseAggregatedLiquidationEvent({
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: 'long',
    price: 80_000,
    quantity: 0.5,
    notional: 40_000,
    time: tradeTime + 40,
    trade_time: tradeTime,
    id,
    ...overrides,
  })
  assert.ok(parsed, `event ${id} should parse`)
  return parsed
}

function candle(
  openTime: number,
  overrides: Partial<MarketCandle> = {},
): MarketCandle {
  return {
    symbol: 'BTCUSDT',
    interval: '5m',
    // MarketCandle.time is unix seconds.
    time: openTime / 1000,
    open: 80_000,
    high: 80_500,
    low: 79_500,
    close: 80_200,
    volume: 12,
    closed: true,
    ...overrides,
  }
}

describe('liq3dTimeframeMs', () => {
  it('matches each supported timeframe in milliseconds', () => {
    assert.equal(liq3dTimeframeMs('1m'), MINUTE)
    assert.equal(liq3dTimeframeMs('5m'), 5 * MINUTE)
    assert.equal(liq3dTimeframeMs('15m'), 15 * MINUTE)
    assert.equal(liq3dTimeframeMs('1h'), 60 * MINUTE)
    assert.equal(liq3dTimeframeMs('4h'), 240 * MINUTE)
  })
})

describe('liq3dBucketOpenMs (UTC candle buckets)', () => {
  it('floors a trade time to the candle open of every timeframe', () => {
    const time = BASE_MS + 7 * MINUTE + 13_000
    assert.equal(liq3dBucketOpenMs(time, '5m'), BASE_MS + 5 * MINUTE)
    assert.equal(liq3dBucketOpenMs(time, '15m'), BASE_MS)
    assert.equal(liq3dBucketOpenMs(time, '1h'), BASE_MS)
    assert.equal(liq3dBucketOpenMs(BASE_MS + 61 * MINUTE, '4h'), BASE_MS)
  })

  it('floors exact UTC minute boundaries for 1m (59.999 stays, 00.000 moves)', () => {
    // The 1m bucket is the whole point of the extension: an event at 12:00:59.999
    // belongs to the 12:00 candle, one millisecond later it belongs to 12:01.
    assert.equal(liq3dBucketOpenMs(BASE_MS + MINUTE - 1, '1m'), BASE_MS)
    assert.equal(liq3dBucketOpenMs(BASE_MS + MINUTE, '1m'), BASE_MS + MINUTE)
    assert.equal(liq3dBucketOpenMs(BASE_MS + 90_000, '1m'), BASE_MS + MINUTE)
    // A 1m bucket never collapses into the 5m bucket of the same minute.
    assert.equal(liq3dBucketOpenMs(BASE_MS + MINUTE, '5m'), BASE_MS)
  })

  it('never returns a second-precision timestamp', () => {
    const bucket = liq3dBucketOpenMs(BASE_MS + 1_234, '1h')
    assert.equal(bucket % 1000, 0)
    assert.equal(bucket, BASE_MS)
  })
})

describe('liq3dCandleFromMarketCandle', () => {
  it('converts the REST seconds timestamp to epoch milliseconds', () => {
    const converted = liq3dCandleFromMarketCandle(candle(BASE_MS))
    assert.equal(converted.openTime, BASE_MS)
    assert.equal(converted.closeTime, BASE_MS + 5 * MINUTE - 1)
    assert.deepEqual(
      {
        open: converted.open,
        high: converted.high,
        low: converted.low,
        close: converted.close,
      },
      { open: 80_000, high: 80_500, low: 79_500, close: 80_200 },
    )
  })

  it('uses the candle interval for closeTime, not a fixed duration', () => {
    const converted = liq3dCandleFromMarketCandle(
      candle(BASE_MS, { interval: '4h' }),
    )
    assert.equal(converted.closeTime, BASE_MS + 4 * 60 * MINUTE - 1)
  })
})

describe('liq3dBallFromEvent (one real event = one ball)', () => {
  it('keeps the relay id, side, real price and source notional', () => {
    const ball = liq3dBallFromEvent(
      event('e-1', BASE_MS + MINUTE, {
        side: 'short',
        price: 81_234.5,
        quantity: 1.5,
        notional: 162_469,
      }),
      '5m',
    )
    assert.equal(ball.id, 'e-1')
    assert.equal(ball.side, 'short')
    assert.equal(ball.price, 81_234.5)
    assert.equal(ball.notionalUsd, 162_469)
    // Notional is the source value; price × quantity is not multiplied in again.
    assert.notEqual(ball.notionalUsd, ball.price * 1.5)
    assert.equal(ball.candleOpen, BASE_MS)
    assert.equal(ball.timeMs, BASE_MS + MINUTE)
  })

  it('maps SELL→long and BUY→short liquidation sides through the normalized event', () => {
    // The relay already converted the raw order side; the widget must not re-derive it.
    const longBall = liq3dBallFromEvent(event('e-long', BASE_MS, { side: 'long' }), '5m')
    const shortBall = liq3dBallFromEvent(event('e-short', BASE_MS, { side: 'short' }), '5m')
    assert.equal(longBall.side, 'long')
    assert.equal(shortBall.side, 'short')
  })

  it('flags the event-time fallback without claiming the row is imported', () => {
    const sameTime = liq3dBallFromEvent(
      event('e-same', BASE_MS, { time: BASE_MS, trade_time: BASE_MS }),
      '5m',
    )
    const distinct = liq3dBallFromEvent(event('e-distinct', BASE_MS), '5m')
    assert.equal(sameTime.eventTimeFallback, true)
    assert.equal(distinct.eventTimeFallback, false)
  })

  it('keeps a price outside the candle range untouched (no clamping)', () => {
    const ball = liq3dBallFromEvent(
      event('e-outlier', BASE_MS + 2 * MINUTE, { price: 91_000 }),
      '5m',
    )
    assert.equal(ball.price, 91_000)
  })
})

describe('mergeLiq3dCandles', () => {
  it('dedupes by open time, keeps the newest OHLC and sorts ascending', () => {
    const first = liq3dCandleFromMarketCandle(candle(BASE_MS + 5 * MINUTE))
    const second = liq3dCandleFromMarketCandle(candle(BASE_MS))
    const updated = liq3dCandleFromMarketCandle(
      candle(BASE_MS, { close: 80_900, high: 81_000 }),
    )
    const merged = mergeLiq3dCandles([first, second], [updated])
    assert.deepEqual(
      merged.map((entry) => entry.openTime),
      [BASE_MS, BASE_MS + 5 * MINUTE],
    )
    assert.equal(merged[0].close, 80_900)
    assert.equal(merged[0].high, 81_000)
  })

  it('returns the current candles when a page is empty', () => {
    const entries = [liq3dCandleFromMarketCandle(candle(BASE_MS))]
    const merged = mergeLiq3dCandles(entries, [])
    assert.deepEqual(merged, entries)
    assert.notEqual(merged, entries)
  })
})

describe('mergeLiq3dBalls', () => {
  it('dedupes by event id across history and live', () => {
    const history = event('e-1', BASE_MS + MINUTE)
    const merged = mergeLiq3dBalls(
      [liq3dBallFromEvent(history, '5m')],
      [liq3dBallFromEvent(history, '5m')],
    )
    assert.equal(merged.balls.length, 1)
    assert.equal(merged.added, 0)
    assert.equal(merged.dropped, 0)
  })

  it('keeps two different events that share a price and a timestamp', () => {
    const a = liq3dBallFromEvent(event('e-a', BASE_MS, { price: 80_000 }), '5m')
    const b = liq3dBallFromEvent(event('e-b', BASE_MS, { price: 80_000 }), '5m')
    const merged = mergeLiq3dBalls([a], [b])
    assert.deepEqual(
      merged.balls.map((ball) => ball.id),
      ['e-a', 'e-b'],
    )
  })

  it('inserts a late out-of-order event in time order', () => {
    const late = liq3dBallFromEvent(event('e-late', BASE_MS + 4 * MINUTE), '5m')
    const early = liq3dBallFromEvent(event('e-early', BASE_MS + 1 * MINUTE), '5m')
    const merged = mergeLiq3dBalls([late], [early])
    assert.deepEqual(
      merged.balls.map((ball) => ball.id),
      ['e-early', 'e-late'],
    )
    assert.equal(merged.added, 1)
  })

  it('bounds the buffer, reports and returns the evicted oldest events', () => {
    const balls = [0, 1, 2, 3].map((index) =>
      liq3dBallFromEvent(event(`e-${index}`, BASE_MS + index * MINUTE), '5m'),
    )
    const merged = mergeLiq3dBalls([], balls, 2)
    assert.deepEqual(
      merged.balls.map((ball) => ball.id),
      ['e-2', 'e-3'],
    )
    // The evicted events are named, oldest first, so the scene can forget them and
    // the UI can report an honest cumulative count instead of claiming all are kept.
    assert.deepEqual(
      merged.droppedBalls.map((ball) => ball.id),
      ['e-0', 'e-1'],
    )
    assert.equal(merged.dropped, merged.droppedBalls.length)
    assert.ok(LIQ3D_MAX_RETAINED_BALLS >= 2)
  })

  it('keeps every valid side and notional: no intentional filter beyond parsing', () => {
    // 1 USD and 50M USD, both sides: a deliberate filter would hide small or
    // one-sided events. The only rejections are the parser's malformed/non-positive
    // fields (see aggregatedLiquidations.ts).
    const tiny = liq3dBallFromEvent(
      event('e-tiny', BASE_MS, { notional: 1, quantity: 0.00001 }),
      '5m',
    )
    const huge = liq3dBallFromEvent(
      event('e-huge', BASE_MS, {
        notional: 50_000_000,
        price: 100_000,
        quantity: 500,
        side: 'short',
      }),
      '5m',
    )
    const merged = mergeLiq3dBalls([], [tiny, huge])
    // Same execution time, ordered by event id (the stable tie-break).
    assert.deepEqual(
      merged.balls.map((ball) => [ball.id, ball.side, ball.notionalUsd]),
      [
        ['e-huge', 'short', 50_000_000],
        ['e-tiny', 'long', 1],
      ],
    )
  })
})

describe('liq3dBallRadiusPx (volume ∝ USD notional)', () => {
  it('grows with the cube root of the notional', () => {
    const small = liq3dBallRadiusPx(1_000, 1, 0.1, 1000)
    const large = liq3dBallRadiusPx(8_000, 1, 0.1, 1000)
    assert.ok(Math.abs(large / small - 2) < 1e-9)
  })

  it('clamps to the pool radius bounds and rejects non-positive input', () => {
    assert.equal(liq3dBallRadiusPx(1e12, 1, 1.5, 4), 4)
    assert.equal(liq3dBallRadiusPx(0.000001, 1, 1.5, 4), 1.5)
    assert.equal(liq3dBallRadiusPx(Number.NaN, 1, 1.5, 4), 1.5)
    assert.equal(liq3dBallRadiusPx(500, 0, 1.5, 4), 1.5)
  })
})

describe('liq3dLegend', () => {
  it('sums events and notional per liquidation side', () => {
    const legend = liq3dLegend([
      liq3dBallFromEvent(event('l-1', BASE_MS, { side: 'long', notional: 10_000 }), '5m'),
      liq3dBallFromEvent(event('l-2', BASE_MS, { side: 'long', notional: 5_000 }), '5m'),
      liq3dBallFromEvent(event('s-1', BASE_MS, { side: 'short', notional: 7_500 }), '5m'),
    ])
    assert.equal(legend.long.events, 2)
    assert.equal(legend.long.notionalUsd, 15_000)
    assert.equal(legend.short.events, 1)
    assert.equal(legend.short.notionalUsd, 7_500)
    assert.equal(legend.events, 3)
    assert.equal(legend.notionalUsd, 22_500)
  })
})

describe('liq3dBallPriceExtents / liq3dBallsOutsideCandleRange', () => {
  const loaded = [liq3dCandleFromMarketCandle(candle(BASE_MS))]

  it('fits the vertical scale to real event prices', () => {
    const extents = liq3dBallPriceExtents([
      liq3dBallFromEvent(event('a', BASE_MS, { price: 78_000 }), '5m'),
      liq3dBallFromEvent(event('b', BASE_MS, { price: 82_000 }), '5m'),
      liq3dBallFromEvent(event('c', BASE_MS + 5 * MINUTE), '5m'),
    ])
    assert.deepEqual(extents.get(BASE_MS), { min: 78_000, max: 82_000, count: 2 })
    assert.deepEqual(extents.get(BASE_MS + 5 * MINUTE), {
      min: 80_000,
      max: 80_000,
      count: 1,
    })
  })

  it('counts events outside the candle high/low instead of hiding them', () => {
    const outside = liq3dBallsOutsideCandleRange(loaded, [
      liq3dBallFromEvent(event('in', BASE_MS, { price: 80_100 }), '5m'),
      liq3dBallFromEvent(event('above', BASE_MS, { price: 81_500 }), '5m'),
      liq3dBallFromEvent(event('below', BASE_MS, { price: 78_900 }), '5m'),
    ])
    assert.deepEqual(outside, { events: 2, candles: 1 })
  })

  it('ignores events whose candle is not loaded', () => {
    const outside = liq3dBallsOutsideCandleRange(loaded, [
      liq3dBallFromEvent(event('other', BASE_MS + 60 * MINUTE, { price: 1 }), '5m'),
    ])
    assert.deepEqual(outside, { events: 0, candles: 0 })
  })
})

describe('candle range helpers', () => {
  it('finds the oldest and newest loaded candle', () => {
    const candles = [
      liq3dCandleFromMarketCandle(candle(BASE_MS + 5 * MINUTE)),
      liq3dCandleFromMarketCandle(candle(BASE_MS)),
    ]
    assert.equal(liq3dOldestCandleMs(candles), BASE_MS)
    assert.equal(liq3dNewestCandleMs(candles), BASE_MS + 5 * MINUTE)
    assert.equal(liq3dOldestCandleMs([]), null)
    assert.equal(liq3dNewestCandleMs([]), null)
  })
})

describe('liq3dProviderHorizonNotice', () => {
  it('reports the provider history floor in UTC', () => {
    const notice = liq3dProviderHorizonNotice({
      available_from: Date.UTC(2024, 0, 1, 0, 0) / 1000,
    })
    assert.match(notice ?? '', /2024-01-01 00:00 UTC/)
  })

  it('reports a provider that refuses older history', () => {
    assert.match(
      liq3dProviderHorizonNotice({ history_unavailable: true }) ?? '',
      /no older binance candles/i,
    )
    assert.equal(liq3dProviderHorizonNotice({}), null)
  })
})
