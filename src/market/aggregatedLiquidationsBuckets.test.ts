import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS,
  AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS,
  AGGREGATED_LIQUIDATIONS_BUCKETS_SHARE_TTL_MS,
  aggregatedLiquidationsBucketsPath,
  AggregatedLiquidationsBucketsClientError,
  buildAggregatedLiquidationsBucketRequest,
  describeAggregatedLiquidationsBucketNotice,
  describeAggregatedLiquidationsEventNotice,
  fetchAggregatedLiquidationsBuckets,
  formatAggregatedLiquidationsCoverageTime,
  describeAggregatedLiquidationsBucketError,
  nextAggregatedLiquidationsBucketsAfterError,
  parseAggregatedLiquidationsBuckets,
  type AggregatedLiquidationsBucketsState,
} from './aggregatedLiquidationsBuckets.ts'
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import { parseAggregatedLiquidationEvent, type AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import type { CandleInterval } from './types.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const BASE_SECONDS = 1_800_000_000 // divisible by 1m…1d
const BASE_TIME_MS = BASE_SECONDS * 1000
// 2026-11-23T00:00:00Z, a Monday, the weekly bucket origin used by the chart.
const MONDAY_SECONDS = 1_795_392_000

/** `count` contiguous bar opens, ascending, one per interval slot. */
function barTimes(
  interval: CandleInterval,
  count: number,
  startSeconds = BASE_SECONDS,
): number[] {
  const step = candleIntervalDurationSeconds(interval)
  return Array.from({ length: count }, (_, index) => startSeconds + index * step)
}

function event(id: string, tradeTime: number, notional = 40_000): AggregatedLiquidationEvent {
  const parsed = parseAggregatedLiquidationEvent({
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: 'long',
    price: 80_000,
    quantity: notional / 80_000,
    notional,
    time: tradeTime,
    trade_time: tradeTime,
    id,
  })
  assert.ok(parsed)
  return parsed
}

function bucketPayload(overrides: Record<string, unknown> = {}) {
  return {
    exchange: 'binance',
    symbol: 'BTCUSDT',
    interval: '1h',
    buckets: [{ time: BASE_SECONDS, long: 40_000, short: 12_500 }],
    truncated: false,
    ...overrides,
  }
}

describe('aggregatedLiquidationsBucketsPath', () => {
  it('builds the documented path and query', () => {
    assert.equal(
      aggregatedLiquidationsBucketsPath({
        interval: '1h',
        from: BASE_TIME_MS,
        to: BASE_TIME_MS + HOUR,
      }),
      '/market/binance/usdm/btcusdt/liquidations/buckets?interval=1h&from=1800000000000&to=1800003600000',
    )
  })
})

describe('parseAggregatedLiquidationsBuckets', () => {
  it('accepts a valid payload and keeps the bucket shape', () => {
    const parsed = parseAggregatedLiquidationsBuckets(bucketPayload(), '1h')
    assert.equal(parsed.exchange, 'binance')
    assert.equal(parsed.symbol, 'BTCUSDT')
    assert.equal(parsed.interval, '1h')
    assert.equal(parsed.truncated, false)
    assert.deepEqual(parsed.buckets, [
      { time: BASE_SECONDS, long: 40_000, short: 12_500 },
    ])
  })

  it('rejects a response bucketed for another interval', () => {
    assert.throws(
      () => parseAggregatedLiquidationsBuckets(bucketPayload(), '4h'),
      AggregatedLiquidationsBucketsClientError,
    )
  })

  it('rejects malformed payloads instead of dropping buckets silently', () => {
    const invalid: unknown[] = [
      null,
      [],
      bucketPayload({ exchange: 'hyperliquid' }),
      bucketPayload({ symbol: 'BTC' }),
      bucketPayload({ truncated: 'no' }),
      bucketPayload({ buckets: {} }),
      bucketPayload({ buckets: [{ time: 0, long: 1, short: 0 }] }),
      bucketPayload({ buckets: [{ time: BASE_SECONDS, long: -1, short: 0 }] }),
      bucketPayload({ buckets: [{ time: BASE_SECONDS, long: 1, short: Number.NaN }] }),
      bucketPayload({ buckets: [{ time: BASE_SECONDS, long: 0, short: 0 }] }),
      // Not strictly ascending: the chart series requires ordered data.
      bucketPayload({
        buckets: [
          { time: BASE_SECONDS + 3600, long: 1, short: 0 },
          { time: BASE_SECONDS, long: 1, short: 0 },
        ],
      }),
    ]
    for (const payload of invalid) {
      assert.throws(
        () => parseAggregatedLiquidationsBuckets(payload, '1h'),
        AggregatedLiquidationsBucketsClientError,
        JSON.stringify(payload),
      )
    }
  })
})

describe('fetchAggregatedLiquidationsBuckets', () => {
  it('requests the range and returns parsed buckets', async () => {
    let requested = ''
    const result = await fetchAggregatedLiquidationsBuckets({
      interval: '1h',
      from: BASE_TIME_MS,
      to: BASE_TIME_MS + HOUR,
      fetchImpl: async (input) => {
        requested = String(input)
        return new Response(JSON.stringify(bucketPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    assert.equal(
      requested,
      '/api/market/binance/usdm/btcusdt/liquidations/buckets?interval=1h&from=1800000000000&to=1800003600000',
    )
    assert.deepEqual(result.buckets, [
      { time: BASE_SECONDS, long: 40_000, short: 12_500 },
    ])
  })

  it('surfaces the backend detail for a rejected range', async () => {
    await assert.rejects(
      fetchAggregatedLiquidationsBuckets({
        interval: '1h',
        from: BASE_TIME_MS,
        to: BASE_TIME_MS + HOUR,
        fetchImpl: async () =>
          new Response(JSON.stringify({ detail: 'Query parameter \'to\' must be greater than \'from\'' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      }),
      (error: unknown) => {
        assert.ok(error instanceof AggregatedLiquidationsBucketsClientError)
        assert.equal(error.status, 400)
        assert.match(error.message, /greater than/)
        return true
      },
    )
  })
})

describe('buildAggregatedLiquidationsBucketRequest', () => {
  it('covers the loaded candle range with a half-open end', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      [BASE_SECONDS, BASE_SECONDS + 3600],
      '1h',
    )
    assert.deepEqual(request, {
      from: BASE_TIME_MS,
      to: (BASE_SECONDS + 7200) * 1000,
      truncated: false,
    })
  })

  it('returns null for an empty candle range', () => {
    assert.equal(buildAggregatedLiquidationsBucketRequest([], '1h'), null)
  })

  it('aligns weekly requests to the Monday bucket origin', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      [MONDAY_SECONDS, MONDAY_SECONDS + 604_800],
      '1w',
    )
    assert.deepEqual(request, {
      from: MONDAY_SECONDS * 1000,
      to: (MONDAY_SECONDS + 2 * 604_800) * 1000,
      truncated: false,
    })
  })

  // Every interval reads buckets now (Issue #300): the three intervals that
  // used to page individual events are requested exactly like the rest.
  for (const interval of ['1m', '5m', '15m'] as const) {
    it(`covers a 750-bar ${interval} window without narrowing`, () => {
      const step = candleIntervalDurationSeconds(interval)
      const request = buildAggregatedLiquidationsBucketRequest(
        barTimes(interval, 750),
        interval,
      )
      assert.deepEqual(request, {
        from: BASE_TIME_MS,
        to: (BASE_SECONDS + 750 * step) * 1000,
        truncated: false,
      })
    })
  }

  it('is not narrowed at exactly the bucket cap', () => {
    const times = barTimes('1m', AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS)
    const request = buildAggregatedLiquidationsBucketRequest(times, '1m')
    assert.ok(request)
    assert.equal(request.truncated, false)
    assert.equal(request.from, BASE_TIME_MS)
    assert.equal(request.to, BASE_TIME_MS + times.length * MINUTE)
  })

  it('narrows one bucket past the cap to the newest slots and flags it', () => {
    const times = barTimes('1m', AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS + 1)
    const request = buildAggregatedLiquidationsBucketRequest(times, '1m')
    assert.ok(request)
    assert.equal(request.truncated, true)
    // The oldest loaded bar is dropped; the newest `cap` slots stay.
    assert.equal(request.from, BASE_TIME_MS + MINUTE)
    assert.equal(request.to, BASE_TIME_MS + times.length * MINUTE)
  })

  it('narrows a small explicit cap to the newest slots', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      [BASE_SECONDS, BASE_SECONDS + 1800 * 5],
      '30m',
      3,
    )
    assert.ok(request)
    assert.equal(request.truncated, true)
    // Newest three 30m slots: the 4th, 5th and 6th loaded candle.
    assert.equal(request.from, (BASE_SECONDS + 3 * 1800) * 1000)
    assert.equal(request.to, (BASE_SECONDS + 6 * 1800) * 1000)
  })

  it('handles a 10 000-candle array', () => {
    const times = barTimes('5m', 10_000)
    const request = buildAggregatedLiquidationsBucketRequest(times, '5m')
    assert.deepEqual(request, {
      from: BASE_TIME_MS,
      to: (BASE_SECONDS + 10_000 * 300) * 1000,
      truncated: false,
    })
  })

  it('handles arrays past the argument-spread limit without a RangeError', () => {
    // The former `Math.min(...candleTimes)` / `Math.max(...candleTimes)` threw
    // `RangeError` once the array passed the engine's argument limit. 150 000
    // 1m bars (~104 days) is a reachable bucket-path window.
    const times = barTimes('1m', 150_000)
    const request = buildAggregatedLiquidationsBucketRequest(times, '1m')
    assert.ok(request)
    assert.equal(request.truncated, true)
    assert.equal(
      request.from,
      BASE_TIME_MS + (times.length - AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS) * MINUTE,
    )
    assert.equal(request.to, BASE_TIME_MS + times.length * MINUTE)
  })
})

describe('aggregated liquidation coverage notices', () => {
  it('stays silent when the bucket response covers the whole range', () => {
    const request = buildAggregatedLiquidationsBucketRequest([BASE_SECONDS], '1h')
    assert.ok(request)
    assert.equal(
      describeAggregatedLiquidationsBucketNotice(request, { truncated: false }),
      null,
    )
  })

  it('stays silent at exactly the bucket cap', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      barTimes('1m', AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS),
      '1m',
    )
    assert.ok(request)
    assert.equal(request.truncated, false)
    assert.equal(
      describeAggregatedLiquidationsBucketNotice(request, { truncated: false }),
      null,
    )
  })

  it('states the covered bucket range when the request was narrowed', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      [BASE_SECONDS, BASE_SECONDS + 3600 * 5],
      '1h',
      2,
    )
    assert.ok(request)
    const notice = describeAggregatedLiquidationsBucketNotice(request, {
      truncated: false,
    })
    assert.ok(notice)
    assert.match(notice, /bucket limit/)
    assert.match(
      notice,
      new RegExp(formatAggregatedLiquidationsCoverageTime(request.from)),
    )
    assert.match(
      notice,
      new RegExp(formatAggregatedLiquidationsCoverageTime(request.to)),
    )
  })

  it('reports the client-narrowed range past the cap', () => {
    const request = buildAggregatedLiquidationsBucketRequest(
      barTimes('1m', AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS + 1),
      '1m',
    )
    assert.ok(request)
    const notice = describeAggregatedLiquidationsBucketNotice(request, {
      truncated: false,
    })
    assert.ok(notice)
    assert.match(
      notice,
      new RegExp(formatAggregatedLiquidationsCoverageTime(request.from)),
    )
  })

  it('states the covered range when only the response was truncated', () => {
    const request = buildAggregatedLiquidationsBucketRequest([BASE_SECONDS], '1h')
    assert.ok(request)
    const notice = describeAggregatedLiquidationsBucketNotice(request, {
      truncated: true,
    })
    assert.ok(notice)
    assert.match(notice, /bucket limit/)
  })

  // Retained for the event-marks work (PR #296) that still formats the range a
  // page-capped event walk covered.
  it('states the covered event range when the event walk hit the page cap', () => {
    const events = [
      event('a', BASE_TIME_MS),
      event('b', BASE_TIME_MS + 2 * MINUTE),
    ]
    assert.equal(describeAggregatedLiquidationsEventNotice(events, false), null)
    const notice = describeAggregatedLiquidationsEventNotice(events, true)
    assert.ok(notice)
    assert.match(notice, /page limit/)
    assert.match(
      notice,
      new RegExp(formatAggregatedLiquidationsCoverageTime(BASE_TIME_MS)),
    )
    assert.match(
      notice,
      new RegExp(
        formatAggregatedLiquidationsCoverageTime(BASE_TIME_MS + 2 * MINUTE),
      ),
    )
  })

  it('states the truncation even when no event could be loaded', () => {
    const notice = describeAggregatedLiquidationsEventNotice([], true)
    assert.ok(notice)
    assert.match(notice, /truncated/)
  })
})

describe('nextAggregatedLiquidationsBucketsAfterError', () => {
  const query = {
    exchange: 'binance' as const,
    interval: '1h' as const,
    from: BASE_TIME_MS,
    to: BASE_TIME_MS + 6 * HOUR,
  }
  const loaded: AggregatedLiquidationsBucketsState = {
    ...query,
    buckets: [{ time: BASE_SECONDS, long: 40_000, short: 0 }],
    loadedAt: BASE_TIME_MS,
  }

  it('keeps the last buckets when the same request fails again', () => {
    // The 5 s live refresh re-issues the same request; a transient failure
    // must not blank the pane.
    const next = nextAggregatedLiquidationsBucketsAfterError(loaded, {
      ...query,
    })

    assert.equal(next, loaded)
    assert.deepEqual(next.buckets, loaded.buckets)
  })

  it('clears when the interval changed', () => {
    const next = nextAggregatedLiquidationsBucketsAfterError(loaded, {
      ...query,
      interval: '4h',
    })

    assert.deepEqual(next.buckets, [])
    assert.equal(next.interval, '4h')
  })

  it('clears when the exchange changed', () => {
    const next = nextAggregatedLiquidationsBucketsAfterError(loaded, {
      ...query,
      exchange: 'hyperliquid',
    })

    assert.deepEqual(next.buckets, [])
    assert.equal(next.exchange, 'hyperliquid')
  })

  it('clears when the loaded range changed', () => {
    for (const changed of [
      { ...query, from: query.from + HOUR },
      { ...query, to: query.to + HOUR },
    ]) {
      const next = nextAggregatedLiquidationsBucketsAfterError(loaded, changed)
      assert.deepEqual(next.buckets, [], JSON.stringify(changed))
      assert.equal(next.from, changed.from)
      assert.equal(next.to, changed.to)
    }
  })

  it('starts empty when nothing was loaded yet', () => {
    const next = nextAggregatedLiquidationsBucketsAfterError(null, query)

    assert.deepEqual(next, { ...query, buckets: [], loadedAt: null })
  })

  it('keeps the buckets and still explains a transient failure', () => {
    // Both halves of the behaviour: the previously rendered array survives and
    // the pane still gets a notice saying the refresh failed.
    const next = nextAggregatedLiquidationsBucketsAfterError(loaded, {
      ...query,
    })
    const notice = describeAggregatedLiquidationsBucketError(
      new AggregatedLiquidationsBucketsClientError('HTTP 503', 503),
    )

    assert.equal(next.buckets.length, 1)
    assert.match(notice, /Could not load Aggregated Liquidations history/)
    assert.match(notice, /HTTP 503/)
  })

  it('describes a non-Error failure without leaking undefined', () => {
    const notice = describeAggregatedLiquidationsBucketError('boom')

    assert.equal(
      notice,
      'Could not load Aggregated Liquidations history for the loaded chart range',
    )
  })
})

describe('live refresh cadence', () => {
  it('refreshes the live bucket window every 5 s', () => {
    assert.equal(AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS, 5_000)
  })

  // Regression guard for the Issue #239 review: a share TTL equal to the
  // refresh period made every second tick a cache hit, so the pane refreshed
  // every other period instead (measured 29 297 / 30 000 ms between requests
  // on 30m). Four ticks must therefore be four reads, not two.
  it('reads one bucket window once per live refresh period', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 })
    const period = AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS
    const from = BASE_TIME_MS + 6 * HOUR
    const to = BASE_TIME_MS + 7 * HOUR
    const reads: number[] = []
    const realFetch = globalThis.fetch
    const latencyMs = 250
    globalThis.fetch = (async () => {
      reads.push(Date.now())
      // Model a network round trip: the cache window starts when the response
      // settles, not when the tick fired. That offset is what a period-sized TTL
      // turned into a free hit on the next tick.
      t.mock.timers.setTime(Date.now() + latencyMs)
      return new Response(JSON.stringify(bucketPayload({ interval: '1h' })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    const readWindow = () =>
      fetchAggregatedLiquidationsBuckets({ interval: '1h', from, to })

    try {
      // One wall-clock tick per period, each followed 100 ms later by a second
      // panel's read of the same window: the shared read must collapse, the next
      // tick must not.
      for (let tick = 0; tick < 4; tick += 1) {
        t.mock.timers.setTime(tick * period)
        await readWindow()
        t.mock.timers.setTime(tick * period + 100)
        await readWindow()
      }
    } finally {
      globalThis.fetch = realFetch
    }

    assert.equal(reads.length, 4, `requests at ${JSON.stringify(reads)}`)
    assert.deepEqual(
      reads.map((at, index) => (index === 0 ? 0 : at - reads[index - 1])),
      [0, period, period, period],
    )
  })

  it('shares a settled window for strictly less than one live refresh period', () => {
    // `requestCache` starts its window when the response settles, so a TTL that
    // reaches the period turns every second tick into a cache hit.
    assert.ok(
      AGGREGATED_LIQUIDATIONS_BUCKETS_SHARE_TTL_MS <
        AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS,
    )
  })
})
