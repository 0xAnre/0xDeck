/**
 * Browser → 0xDeck backend client for pre-aggregated liquidation history.
 *
 * Every chart interval reads **one** `buckets` response for the loaded candle
 * range: the backend runs a single SQL `GROUP BY` over the stored events and
 * returns `{time, long, short}` objects, exactly the shape
 * `aggregatedLiquidationsChartSeries` renders. The pane draws one bar per
 * candle either way, so there is no second (event-paging) path — the paged
 * `liquidations/history` walk only reached the newest ~12k events and silently
 * truncated long ranges (Issue #300).
 *
 * Nothing in this module changes the shared bucketing contract: the backend
 * mirrors `liquidationBucketTime` from `aggregatedLiquidations.ts`.
 */
import { API_BASE } from '../api/apiBase.ts'
import { createRequestCache } from '../lib/requestCache.ts'
import {
  AGGREGATED_LIQUIDATIONS_EXCHANGE,
  AGGREGATED_LIQUIDATIONS_SYMBOL,
  type AggregatedLiquidationBucket,
  type AggregatedLiquidationEvent,
} from './aggregatedLiquidations.ts'
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import type { CandleInterval, MarketExchange } from './types.ts'

export const AGGREGATED_LIQUIDATIONS_BUCKETS_PATH =
  '/market/binance/usdm/btcusdt/liquidations/buckets'

/**
 * Fan-out guard shared with the backend
 * (`MAX_BUCKET_COUNT` in `backend/app/market/liquidation_store.py`). The
 * client keeps its request at or below this many bucket slots; a wider loaded
 * range is narrowed to its newest slots and surfaced as a notice.
 */
export const AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS = 20_000

/** Refresh period for the live-edge bucket window while the pane is enabled. */
export const AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS = 5_000

/**
 * How long a settled bucket window is reused, in ms.
 *
 * Deliberately a fraction of `AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS`
 * and never equal to it: `createRequestCache` measures its window from the
 * moment a response **settles** (tick + latency), so a TTL equal to the refresh
 * period makes the very next tick a hit
 * (`tick - settledAt = period - latency < period`) and the pane quietly refreshes
 * once per two periods. Measured before that fix: 29 297 / 30 000 ms between
 * requests instead of ~15 000 ms. The share TTL stays far below the 5 s period,
 * so the next tick is always a miss and the live cadence stays exactly one
 * period, while panels whose ticks land inside one share window (ticks are
 * wall-clock aligned, `nextLiveRefreshDelayMs`) still pay for a single request.
 */
export const AGGREGATED_LIQUIDATIONS_BUCKETS_SHARE_TTL_MS = 1_000

/**
 * One bucket window is one request, however many panels ask for it.
 *
 * The live refresh intentionally re-reads the same `[from, to)` window every
 * `AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS`, so with two panels on the
 * same range the page paid two identical requests per period (Issue #238
 * measured 14 identical bucket URLs in 60 s and 3685 in two days). In-flight
 * reads always join; a settled window is reused for
 * `AGGREGATED_LIQUIDATIONS_BUCKETS_SHARE_TTL_MS` — a fraction of the period, so
 * reuse can never swallow the next tick. Query results are replaced wholesale,
 * never mutated in place.
 */
const liquidationBucketsCache = createRequestCache()

/** Monday 1970-01-05T00:00:00Z; mirrors `MONDAY_EPOCH_OFFSET_MS` on the backend. */
const MONDAY_EPOCH_OFFSET_MS = 4 * 86_400_000

export type AggregatedLiquidationsBuckets = {
  exchange: typeof AGGREGATED_LIQUIDATIONS_EXCHANGE
  symbol: typeof AGGREGATED_LIQUIDATIONS_SYMBOL
  interval: CandleInterval
  /** Ascending by `time`; empty buckets are omitted. */
  buckets: AggregatedLiquidationBucket[]
  /** True when the backend could not return the whole requested range. */
  truncated: boolean
}

export type AggregatedLiquidationsBucketRequest = {
  /** Epoch milliseconds, inclusive. */
  from: number
  /** Epoch milliseconds, exclusive. */
  to: number
  /** True when the loaded range was narrowed to the newest bucket slots. */
  truncated: boolean
}

/** Everything a loaded bucket array belongs to. */
export type AggregatedLiquidationsBucketQuery = {
  exchange: MarketExchange
  interval: CandleInterval
  /** Epoch milliseconds, inclusive. */
  from: number
  /** Epoch milliseconds, exclusive. */
  to: number
}

/** The last successfully loaded bucket array, stamped with its request. */
export type AggregatedLiquidationsBucketsState =
  AggregatedLiquidationsBucketQuery & {
    buckets: AggregatedLiquidationBucket[]
    /**
     * Wall-clock time (ms) this array applied, or `null` when no response for
     * this query has succeeded yet. Presentation only: it feeds the pane label's
     * `LIVE` / `STALE` age, never the request, the window or the bar data.
     */
    loadedAt: number | null
  }

export class AggregatedLiquidationsBucketsClientError extends Error {
  status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'AggregatedLiquidationsBucketsClientError'
    this.status = status
  }
}

export function aggregatedLiquidationsBucketsPath(params: {
  interval: CandleInterval
  from: number
  to: number
}): string {
  const search = new URLSearchParams({
    interval: params.interval,
    from: String(Math.trunc(params.from)),
    to: String(Math.trunc(params.to)),
  })
  return `${AGGREGATED_LIQUIDATIONS_BUCKETS_PATH}?${search.toString()}`
}

function readPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return null
  }
  return value
}

function readNonNegativeFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null
  }
  return value
}

/**
 * Parse one buckets response. Unlike the events parser (which drops malformed
 * rows), a malformed bucket is a contract error: dropping it would silently
 * blank one candle on the pane.
 */
export function parseAggregatedLiquidationsBuckets(
  payload: unknown,
  expectedInterval: CandleInterval,
): AggregatedLiquidationsBuckets {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AggregatedLiquidationsBucketsClientError(
      'Liquidation buckets response must be an object',
    )
  }
  const record = payload as Record<string, unknown>

  if (record.exchange !== AGGREGATED_LIQUIDATIONS_EXCHANGE) {
    throw new AggregatedLiquidationsBucketsClientError(
      `Liquidation buckets response exchange must be ${AGGREGATED_LIQUIDATIONS_EXCHANGE}`,
    )
  }
  if (record.symbol !== AGGREGATED_LIQUIDATIONS_SYMBOL) {
    throw new AggregatedLiquidationsBucketsClientError(
      `Liquidation buckets response symbol must be ${AGGREGATED_LIQUIDATIONS_SYMBOL}`,
    )
  }
  if (record.interval !== expectedInterval) {
    throw new AggregatedLiquidationsBucketsClientError(
      `Liquidation buckets response interval must be ${expectedInterval}`,
    )
  }
  if (typeof record.truncated !== 'boolean') {
    throw new AggregatedLiquidationsBucketsClientError(
      'Liquidation buckets response truncated must be boolean',
    )
  }
  if (!Array.isArray(record.buckets)) {
    throw new AggregatedLiquidationsBucketsClientError(
      'Liquidation buckets response buckets must be an array',
    )
  }

  const buckets: AggregatedLiquidationBucket[] = []
  for (const raw of record.buckets) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AggregatedLiquidationsBucketsClientError(
        'Liquidation bucket must be an object',
      )
    }
    const entry = raw as Record<string, unknown>
    const time = readPositiveInteger(entry.time)
    const long = readNonNegativeFiniteNumber(entry.long)
    const short = readNonNegativeFiniteNumber(entry.short)
    if (time === null || long === null || short === null) {
      throw new AggregatedLiquidationsBucketsClientError(
        'Liquidation bucket fields are invalid',
      )
    }
    if (long <= 0 && short <= 0) {
      throw new AggregatedLiquidationsBucketsClientError(
        'Liquidation bucket must carry a positive long or short notional',
      )
    }
    const previous = buckets[buckets.length - 1]
    if (previous && time <= previous.time) {
      throw new AggregatedLiquidationsBucketsClientError(
        'Liquidation buckets must be strictly ascending by time',
      )
    }
    buckets.push({ time, long, short })
  }

  return {
    exchange: AGGREGATED_LIQUIDATIONS_EXCHANGE,
    symbol: AGGREGATED_LIQUIDATIONS_SYMBOL,
    interval: expectedInterval,
    buckets,
    truncated: record.truncated,
  }
}

export type FetchAggregatedLiquidationsBucketsParams = {
  interval: CandleInterval
  from: number
  to: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export async function fetchAggregatedLiquidationsBuckets(
  params: FetchAggregatedLiquidationsBucketsParams,
): Promise<AggregatedLiquidationsBuckets> {
  const { interval, from, to, signal, fetchImpl = fetch } = params
  const path = aggregatedLiquidationsBucketsPath({ interval, from, to })
  // The shared value is the parsed window, never the `Response`: a body can be
  // read once, so a second caller reusing a cached `Response` would throw
  // "Body has already been read" — sharing the request would have broken the
  // second panel instead of serving it.
  const readWindow = (requestSignal: AbortSignal | undefined) => async () => {
    const response = await fetchImpl(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: requestSignal,
    })
    if (!response.ok) {
      let detail = response.statusText
      try {
        const errorBody = (await response.json()) as { detail?: string }
        if (errorBody.detail) detail = errorBody.detail
      } catch {
        // ignore parse errors
      }
      throw new AggregatedLiquidationsBucketsClientError(detail, response.status)
    }
    const json = (await response.json()) as unknown
    return parseAggregatedLiquidationsBuckets(json, interval)
  }
  // A shared window is signal-free: one panel changing range must not reject
  // the window another panel is waiting for. Callers drop a late response
  // through their own abort/generation guard.
  return fetchImpl === fetch
    ? await liquidationBucketsCache.share(
        path,
        AGGREGATED_LIQUIDATIONS_BUCKETS_SHARE_TTL_MS,
        readWindow(undefined),
      )
    : await readWindow(signal)()
}

/**
 * Build the half-open `[from, to)` request for the loaded candle range.
 *
 * `to` is the end of the newest loaded candle so its still-open bucket is
 * included. When the range spans more than `maxBuckets` slots the request is
 * narrowed to the newest slots and `truncated` is set, which the panel turns
 * into a coverage notice instead of a silent gap.
 */
export function buildAggregatedLiquidationsBucketRequest(
  candleTimes: readonly number[],
  interval: CandleInterval,
  maxBuckets: number = AGGREGATED_LIQUIDATIONS_BUCKETS_MAX_BUCKETS,
): AggregatedLiquidationsBucketRequest | null {
  if (candleTimes.length === 0) return null

  const durationSeconds = candleIntervalDurationSeconds(interval)
  const durationMs = durationSeconds * 1000
  const offsetMs = interval === '1w' ? MONDAY_EPOCH_OFFSET_MS : 0
  // A loop, not `Math.min(...candleTimes)`: a spread throws `RangeError` once
  // the array outgrows the engine's argument limit, which is engine-version
  // dependent (V8 in Node 22.23.4 accepted 125 000 and threw at 130 000 when
  // measured), and a full 1m/5m window can legitimately reach that size.
  let oldestSeconds = candleTimes[0]
  let newestSeconds = candleTimes[0]
  for (const time of candleTimes) {
    if (time < oldestSeconds) oldestSeconds = time
    if (time > newestSeconds) newestSeconds = time
  }
  let oldestMs = oldestSeconds * 1000
  const to = newestSeconds * 1000 + durationMs
  const cappedMax = Math.max(1, Math.trunc(maxBuckets))

  const lastSlot = Math.floor((to - 1 - offsetMs) / durationMs)
  const firstSlot = Math.floor((oldestMs - offsetMs) / durationMs)
  const slots = lastSlot - firstSlot + 1
  let truncated = false
  if (slots > cappedMax) {
    truncated = true
    // Retain the newest `cappedMax` bucket slots. Rounding down is safe: the
    // oldest retained bucket may start before the loaded range's first candle
    // and is filtered out by `filterAggregatedLiquidationBucketsToCandles`.
    oldestMs = Math.max(
      oldestMs,
      offsetMs + (lastSlot - cappedMax + 1) * durationMs,
    )
  }

  return { from: oldestMs, to, truncated }
}

/**
 * State after a failed bucket request.
 *
 * A transient failure (same exchange, interval and range) keeps the last array,
 * so the pane is not blanked for up to one live-refresh period
 * (`AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS`) while the error notice
 * explains what happened. Anything else means the chart moved: those buckets
 * describe another interval/exchange/range and must not be drawn, so the state
 * is cleared and the next successful response repopulates it.
 */
export function nextAggregatedLiquidationsBucketsAfterError(
  current: AggregatedLiquidationsBucketsState | null,
  query: AggregatedLiquidationsBucketQuery,
): AggregatedLiquidationsBucketsState {
  if (
    current &&
    current.exchange === query.exchange &&
    current.interval === query.interval &&
    current.from === query.from &&
    current.to === query.to
  ) {
    return current
  }
  return { ...query, buckets: [], loadedAt: null }
}

/**
 * The pane's notice for a failed bucket request. Kept next to the retention
 * rule so "keep the old buckets" and "show why" stay one behaviour.
 */
export function describeAggregatedLiquidationsBucketError(
  error: unknown,
): string {
  return error instanceof Error
    ? `Could not load Aggregated Liquidations history: ${error.message}`
    : 'Could not load Aggregated Liquidations history for the loaded chart range'
}

/** Deterministic UTC label (`2026-10-01 00:00 UTC`) for coverage notices. */
export function formatAggregatedLiquidationsCoverageTime(epochMs: number): string {
  const iso = new Date(epochMs).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

/**
 * Notice for a bucket response that does not cover the loaded chart range.
 * `null` means full coverage and the pane shows no notice.
 */
export function describeAggregatedLiquidationsBucketNotice(
  request: AggregatedLiquidationsBucketRequest | null,
  response: Pick<AggregatedLiquidationsBuckets, 'truncated'> | null,
): string | null {
  if (!request) return null
  if (!request.truncated && !response?.truncated) return null
  return (
    `Aggregated Liquidations buckets cover ${formatAggregatedLiquidationsCoverageTime(request.from)}` +
    ` to ${formatAggregatedLiquidationsCoverageTime(request.to)};` +
    ` older bars in the loaded chart range are not shown (bucket limit).`
  )
}

/**
 * Notice for the paged events path when the page cap stopped the walk.
 * `null` means the whole requested range was read.
 */
export function describeAggregatedLiquidationsEventNotice(
  events: readonly AggregatedLiquidationEvent[],
  truncated: boolean,
): string | null {
  if (!truncated) return null
  if (events.length === 0) {
    return 'Aggregated Liquidations history is truncated by the page limit; no events were loaded.'
  }
  let oldest = events[0].tradeTime
  let newest = events[0].tradeTime
  for (const event of events) {
    if (event.tradeTime < oldest) oldest = event.tradeTime
    if (event.tradeTime > newest) newest = event.tradeTime
  }
  return (
    `Aggregated Liquidations events cover ${formatAggregatedLiquidationsCoverageTime(oldest)}` +
    ` to ${formatAggregatedLiquidationsCoverageTime(newest)};` +
    ` older bars in the loaded chart range are not shown (history page limit).`
  )
}
