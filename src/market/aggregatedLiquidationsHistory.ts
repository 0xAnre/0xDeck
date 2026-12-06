/**
 * Browser → 0xDeck backend client for persisted Binance liquidation history.
 *
 * The backend stores normalized `forceOrder` events in SQLite while it runs.
 * This module validates that history payload with the same strict event parser
 * used for live WebSocket messages, then merges history + live events into one
 * id-deduplicated, time-ordered buffer.
 *
 * There is no upstream backfill: history starts when the backend starts
 * collecting. A long-running database is read through a bounded number of
 * pages so the chart panel can never hang on it.
 */
import { API_BASE } from '../api/apiBase.ts'
import { createRequestCache } from '../lib/requestCache.ts'
import {
  AGGREGATED_LIQUIDATIONS_EXCHANGE,
  AGGREGATED_LIQUIDATIONS_SYMBOL,
  parseAggregatedLiquidationEvent,
  type AggregatedLiquidationEvent,
} from './aggregatedLiquidations.ts'
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import type { CandleInterval } from './types.ts'

export const AGGREGATED_LIQUIDATIONS_HISTORY_PATH =
  '/market/binance/usdm/btcusdt/liquidations/history'

export const AGGREGATED_LIQUIDATIONS_HISTORY_DEFAULT_LIMIT = 500
export const AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT = 1000
/** Hard cap for history pagination; a long-running DB must not hang the panel. */
export const AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES = 12

/**
 * Historical pages shared by every walk of the same cursor.
 *
 * A walk is requested once per loaded candle-window change (initial load, an
 * older-history page, a VWAP merge). Each walk restarts at the newest cursor, so
 * without sharing, the identical `(before, before_id)` pages were re-requested
 * for the whole 12-page cap — Issue #238 measured 38 `liquidations/history`
 * requests for one page load with two pans. Rows below a keyset cursor are
 * immutable (the collector only appends newer events), so a reused page is
 * exact, not approximate. The uncursored newest page keeps a zero window: it is
 * the live-edge gap fill and must always be read fresh.
 *
 * The 30 s window is a sharing window, not a promise that a cursor page is
 * requested once in a session: a walk that starts more than 30 s after a page
 * settled reads that page again (the rows are still exact — it is one more
 * request, not stale data).
 */
const AGGREGATED_LIQUIDATIONS_PAGE_CACHE_TTL_MS = 30_000
const liquidationHistoryPageCache = createRequestCache()

/**
 * A completed walk is shared by every panel that asks for the same range.
 *
 * The walk is range-derived (no cursor), so two panels on one symbol and
 * interval ask the identical question at load. Sharing the answer keeps a
 * four-panel page at one walk instead of four (Issue #238). Short window: the
 * walk result is a snapshot, and the live socket covers everything after it.
 */
export const AGGREGATED_LIQUIDATIONS_WALK_CACHE_TTL_MS = 15_000
const liquidationWalkCache = createRequestCache()
/**
 * Bounded retention for the merged buffer. Events are first scoped to the
 * loaded candle range, so interval changes can rebucket everything the chart
 * can currently draw without keeping an unbounded process-lifetime buffer.
 */
export const AGGREGATED_LIQUIDATIONS_RETENTION_MAX_EVENTS = 20_000

export type AggregatedLiquidationsHistoryPage = {
  exchange: typeof AGGREGATED_LIQUIDATIONS_EXCHANGE
  symbol: typeof AGGREGATED_LIQUIDATIONS_SYMBOL
  /** Newest-first, exactly as the backend paginates them. */
  events: AggregatedLiquidationEvent[]
  hasMore: boolean
  nextBefore: number | null
  /** Keyset half of the cursor; see `fetchAggregatedLiquidationsHistory`. */
  nextBeforeId: string | null
}

export type AggregatedLiquidationsHistory = {
  events: AggregatedLiquidationEvent[]
  pages: number
  /** True when the page cap (not the database) stopped the walk. */
  truncated: boolean
}

export class AggregatedLiquidationsHistoryClientError extends Error {
  status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'AggregatedLiquidationsHistoryClientError'
    this.status = status
  }
}

function readPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return null
  }
  return value
}

export function aggregatedLiquidationsHistoryPath(params?: {
  before?: number | null
  beforeId?: string | null
  limit?: number
  /**
   * USD notional floor sent as `min_notional`. The backend filters the stream
   * before the page limit, so `has_more` and the next cursor describe the
   * filtered stream. Omitted/``null`` keeps the unfiltered route untouched.
   */
  minNotionalUsd?: number | null
}): string {
  const search = new URLSearchParams()
  if (params?.before !== undefined && params?.before !== null) {
    search.set('before', String(Math.trunc(params.before)))
  }
  if (params?.beforeId !== undefined && params?.beforeId !== null) {
    search.set('before_id', params.beforeId)
  }
  if (params?.limit !== undefined) {
    search.set('limit', String(Math.trunc(params.limit)))
  }
  if (
    params?.minNotionalUsd !== undefined &&
    params?.minNotionalUsd !== null &&
    Number.isFinite(params.minNotionalUsd) &&
    params.minNotionalUsd > 0
  ) {
    search.set('min_notional', String(params.minNotionalUsd))
  }
  const suffix = search.toString()
  return suffix
    ? `${AGGREGATED_LIQUIDATIONS_HISTORY_PATH}?${suffix}`
    : AGGREGATED_LIQUIDATIONS_HISTORY_PATH
}

/**
 * Parse one history response. Malformed event objects are rejected (omitted)
 * instead of reaching the chart as `NaN`; the page-level shape must still be
 * valid so clients never silently render an empty chart on a broken payload.
 */
export function parseAggregatedLiquidationsHistoryPage(
  payload: unknown,
): AggregatedLiquidationsHistoryPage {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AggregatedLiquidationsHistoryClientError(
      'Liquidation history response must be an object',
    )
  }
  const record = payload as Record<string, unknown>

  if (record.exchange !== AGGREGATED_LIQUIDATIONS_EXCHANGE) {
    throw new AggregatedLiquidationsHistoryClientError(
      `Liquidation history response exchange must be ${AGGREGATED_LIQUIDATIONS_EXCHANGE}`,
    )
  }
  if (record.symbol !== AGGREGATED_LIQUIDATIONS_SYMBOL) {
    throw new AggregatedLiquidationsHistoryClientError(
      `Liquidation history response symbol must be ${AGGREGATED_LIQUIDATIONS_SYMBOL}`,
    )
  }
  if (!Array.isArray(record.events)) {
    throw new AggregatedLiquidationsHistoryClientError(
      'Liquidation history response events must be an array',
    )
  }
  if (typeof record.has_more !== 'boolean') {
    throw new AggregatedLiquidationsHistoryClientError(
      'Liquidation history response has_more must be boolean',
    )
  }

  let nextBefore: number | null = null
  if (record.next_before !== undefined && record.next_before !== null) {
    nextBefore = readPositiveInteger(record.next_before)
    if (nextBefore === null) {
      throw new AggregatedLiquidationsHistoryClientError(
        'Liquidation history response next_before is invalid',
      )
    }
  }
  if (record.has_more && nextBefore === null) {
    throw new AggregatedLiquidationsHistoryClientError(
      'Liquidation history response has_more requires next_before',
    )
  }

  let nextBeforeId: string | null = null
  if (record.next_before_id !== undefined && record.next_before_id !== null) {
    if (
      typeof record.next_before_id !== 'string' ||
      record.next_before_id === ''
    ) {
      throw new AggregatedLiquidationsHistoryClientError(
        'Liquidation history response next_before_id is invalid',
      )
    }
    nextBeforeId = record.next_before_id
  }

  const events: AggregatedLiquidationEvent[] = []
  for (const raw of record.events) {
    const event = parseAggregatedLiquidationEvent(raw)
    if (event !== null) events.push(event)
  }

  return {
    exchange: AGGREGATED_LIQUIDATIONS_EXCHANGE,
    symbol: AGGREGATED_LIQUIDATIONS_SYMBOL,
    events,
    hasMore: record.has_more,
    nextBefore,
    nextBeforeId,
  }
}

export type MergeAggregatedLiquidationEventsOptions = {
  /** Maximum retained events after scoping to the candle range. */
  maxEvents?: number
  /** Loaded candle open times (unix seconds). Empty keeps every event. */
  candleTimes?: readonly number[]
  /** Chart interval, used to include the whole last loaded candle. */
  interval?: CandleInterval
}

/**
 * Merge history and live events without double counting.
 *
 * Identity is the relay event `id`, so an event that arrives in both the
 * history page and the live socket contributes once. The result is ascending by
 * trade time (the bucket functions do not require input order, but stable order
 * makes the buffer deterministic), scoped to the loaded candle range, then
 * capped to the newest `maxEvents` entries.
 */
export function mergeAggregatedLiquidationEvents(
  current: readonly AggregatedLiquidationEvent[],
  incoming: readonly AggregatedLiquidationEvent[],
  options: MergeAggregatedLiquidationEventsOptions = {},
): AggregatedLiquidationEvent[] {
  const seen = new Set<string>()
  const merged: AggregatedLiquidationEvent[] = []
  for (const event of [...current, ...incoming]) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    merged.push(event)
  }
  merged.sort(
    (a, b) => a.tradeTime - b.tradeTime || a.id.localeCompare(b.id),
  )

  let retained = merged
  const candleTimes = options.candleTimes
  if (candleTimes && candleTimes.length > 0 && options.interval) {
    // A loop, not `Math.min(...candleTimes)` / `Math.max(...candleTimes)`: a
    // spread passes one argument per element, so it throws `RangeError:
    // Maximum call stack size exceeded` past the engine's argument limit. That
    // limit is engine-version dependent and well above the old 65 535 `apply`
    // bound — V8 in Node 22.23.4 accepted 125 000 arguments and threw at
    // 130 000 when measured — and a full 1m window can be larger. Non-finite
    // times are skipped, matching `oldestCandleTimeMs`.
    let oldestSeconds: number | null = null
    let newestSeconds: number | null = null
    for (const time of candleTimes) {
      if (!Number.isFinite(time)) continue
      if (oldestSeconds === null || time < oldestSeconds) oldestSeconds = time
      if (newestSeconds === null || time > newestSeconds) newestSeconds = time
    }
    if (oldestSeconds !== null && newestSeconds !== null) {
      const startMs = oldestSeconds * 1000
      const endMs =
        (newestSeconds + candleIntervalDurationSeconds(options.interval)) * 1000
      retained = merged.filter(
        (event) => event.tradeTime >= startMs && event.tradeTime < endMs,
      )
    }
  }

  const maxEvents = Math.max(
    1,
    Math.trunc(options.maxEvents ?? AGGREGATED_LIQUIDATIONS_RETENTION_MAX_EVENTS),
  )
  if (retained.length > maxEvents) {
    retained = retained.slice(retained.length - maxEvents)
  }
  return retained
}

export type FetchAggregatedLiquidationsHistoryPageParams = {
  before?: number | null
  beforeId?: string | null
  limit?: number
  /** USD notional floor applied by the backend before the page limit. */
  minNotionalUsd?: number | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  /**
   * Use the module-level 30 s page cache. The liquidation event marks own a
   * separate 600 s page cache and pass `false` so the two windows cannot share
   * each other's (different) reuse policy.
   */
  cache?: boolean
}

export async function fetchAggregatedLiquidationsHistoryPage(
  params: FetchAggregatedLiquidationsHistoryPageParams = {},
): Promise<AggregatedLiquidationsHistoryPage> {
  const {
    before = null,
    beforeId = null,
    limit = AGGREGATED_LIQUIDATIONS_HISTORY_DEFAULT_LIMIT,
    minNotionalUsd = null,
    signal,
    fetchImpl = fetch,
    cache = true,
  } = params

  const safeLimit = Math.max(
    1,
    Math.min(
      Math.trunc(limit),
      AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
    ),
  )
  const path = aggregatedLiquidationsHistoryPath({
    before,
    beforeId,
    limit: safeLimit,
    minNotionalUsd,
  })
  // The shared value is the parsed page, never the `Response`: a body can be
  // read once, so a second walk reusing a cached `Response` would throw "Body
  // has already been read" and silently lose its history.
  const readPage = (requestSignal: AbortSignal | undefined) => async () => {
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
      throw new AggregatedLiquidationsHistoryClientError(detail, response.status)
    }
    const json = (await response.json()) as unknown
    return parseAggregatedLiquidationsHistoryPage(json)
  }
  // Injected fetches (unit tests) bypass the shared cache and keep the caller's
  // signal. The shared read is signal-free on purpose: one walk aborting must
  // not reject a page another walk is waiting for; `fetchAggregatedLiquidationsHistory`
  // stops between pages instead. The live-edge page (no cursor) is always read
  // fresh and only deduped while in flight.
  return fetchImpl === fetch && cache
    ? await liquidationHistoryPageCache.share(
        path,
        before === null ? 0 : AGGREGATED_LIQUIDATIONS_PAGE_CACHE_TTL_MS,
        readPage(undefined),
      )
    : await readPage(signal)()
}

export type FetchAggregatedLiquidationsHistoryParams = {
  /** Stop paging once the next cursor is at/before this event time. */
  oldestTimeMs?: number | null
  limit?: number
  maxPages?: number
  /** USD notional floor applied by the backend before the page limit. */
  minNotionalUsd?: number | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export type AggregatedLiquidationsHistoryCursor = {
  before: number
  beforeId: string | null
}

/**
 * True when `next` is strictly older than `previous`.
 *
 * The cursor is a keyset on `(trade_time, id)`, so a page can end on the same
 * `trade_time` as the previous one and still advance (through the id). Treating
 * an equal timestamp as "not advancing" would truncate any group of events that
 * shares one timestamp, which is exactly what this cursor exists to prevent.
 */
export function liquidationHistoryCursorAdvances(
  previous: AggregatedLiquidationsHistoryCursor | null,
  next: AggregatedLiquidationsHistoryCursor,
): boolean {
  if (previous === null) return true
  if (next.before !== previous.before) return next.before < previous.before
  if (previous.beforeId === null || next.beforeId === null) return false
  return next.beforeId < previous.beforeId
}

/**
 * Walk newest-first pages until the loaded candle range is covered, the
 * database is exhausted, or the hard page cap is reached.
 *
 * Each page is requested with the full `(before, before_id)` cursor the server
 * returned, so rows sharing one `trade_time` are never skipped at a boundary.
 */
export async function fetchAggregatedLiquidationsHistory(
  params: FetchAggregatedLiquidationsHistoryParams = {},
): Promise<AggregatedLiquidationsHistory> {
  const {
    oldestTimeMs = null,
    limit = AGGREGATED_LIQUIDATIONS_HISTORY_DEFAULT_LIMIT,
    maxPages = AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES,
    minNotionalUsd = null,
    signal,
    fetchImpl,
  } = params
  const pageCap = Math.max(1, Math.trunc(maxPages))

  let cursor: AggregatedLiquidationsHistoryCursor | null = null
  let pages = 0
  let truncated = false
  const collected: AggregatedLiquidationEvent[] = []

  while (pages < pageCap) {
    // A cancelled walk stops before starting another page: pages are requested
    // without the caller's signal so concurrent walks can share them.
    if (signal?.aborted) break
    const page = await fetchAggregatedLiquidationsHistoryPage({
      before: cursor?.before ?? null,
      beforeId: cursor?.beforeId ?? null,
      limit,
      minNotionalUsd,
      signal,
      fetchImpl,
    })
    pages += 1
    if (signal?.aborted) break
    collected.push(...page.events)

    if (!page.hasMore || page.nextBefore === null) break
    // `<` (not `<=`): rows at exactly this trade time can still be pending
    // behind the keyset cursor.
    if (oldestTimeMs !== null && page.nextBefore < oldestTimeMs) break

    const nextCursor: AggregatedLiquidationsHistoryCursor = {
      before: page.nextBefore,
      beforeId: page.nextBeforeId,
    }
    if (!liquidationHistoryCursorAdvances(cursor, nextCursor)) break

    cursor = nextCursor
    if (pages >= pageCap) {
      truncated = true
    }
  }

  return {
    events: mergeAggregatedLiquidationEvents([], collected),
    pages,
    truncated,
  }
}

export type FillAggregatedLiquidationsGapParams = {
  /**
   * Newest event the caller already holds, in epoch milliseconds: the walk stops
   * as soon as it has reached it. `null` when the buffer is empty.
   */
  sinceTradeTimeMs?: number | null
  limit?: number
  /** USD notional floor applied by the backend before the page limit. */
  minNotionalUsd?: number | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/**
 * Fill the range a live socket missed while it was closed.
 *
 * The walk is bounded by the newest buffered event, so it reads only what is
 * missing and never re-reads the loaded candle range. It is still a *walk*: a
 * disconnect that spans a liquidation cascade stores far more than one page, and
 * stopping after the newest page left the middle of the pane permanently empty
 * (Issue #239 review, MINOR-A). `AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES` is
 * the bound the pre-Issue-#238 socket-open walk already had, so a long
 * disconnect is covered exactly as it was before.
 *
 * An empty buffer has no gap to bridge, so it reads one newest page: the
 * candle-window walk owns the full range there, and a cold page load must not
 * pay for a 12-page walk. The newest page is always read fresh (never from the
 * walk cache), so a gap fill sees events another panel's walk just settled on.
 */
export async function fillAggregatedLiquidationsGap(
  params: FillAggregatedLiquidationsGapParams = {},
): Promise<AggregatedLiquidationsHistory> {
  const {
    sinceTradeTimeMs = null,
    limit = AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
    minNotionalUsd = null,
    signal,
    fetchImpl,
  } = params
  const fill = await fetchAggregatedLiquidationsHistory({
    oldestTimeMs: sinceTradeTimeMs,
    limit,
    minNotionalUsd,
    // No buffered edge means no gap: one page is enough and keeps a cold page
    // load at one request.
    maxPages:
      sinceTradeTimeMs === null ? 1 : AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES,
    signal,
    fetchImpl,
  })
  // `truncated` describes the *gap*: the deliberate single page of an empty
  // buffer has nothing behind it to leave incomplete, so it never reports one.
  // The caller drops its coverage record only for a real, page-capped gap.
  return sinceTradeTimeMs === null ? { ...fill, truncated: false } : fill
}

/**
 * Same walk, shared by every caller with the same request signature.
 *
 * Used by the chart's candle-window walk. A caller that must see the newest
 * stored events (the live-socket gap fill) calls
 * `fillAggregatedLiquidationsGap` instead, which never goes through the walk
 * cache.
 */
export async function fetchAggregatedLiquidationsHistoryShared(
  params: FetchAggregatedLiquidationsHistoryParams = {},
): Promise<AggregatedLiquidationsHistory> {
  const {
    oldestTimeMs = null,
    limit = AGGREGATED_LIQUIDATIONS_HISTORY_DEFAULT_LIMIT,
    maxPages = AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES,
    minNotionalUsd = null,
    fetchImpl,
  } = params

  // Injected fetches (unit tests) never touch the shared cache.
  if (fetchImpl) return fetchAggregatedLiquidationsHistory(params)

  const key = [
    oldestTimeMs ?? 'newest',
    limit,
    Math.max(1, Math.trunc(maxPages)),
    minNotionalUsd ?? 'all',
  ].join('|')
  return liquidationWalkCache.share(
    key,
    AGGREGATED_LIQUIDATIONS_WALK_CACHE_TTL_MS,
    // Shared across panels, so no caller's AbortSignal may cancel it; the
    // panel drops a late result through its own generation guard.
    () => fetchAggregatedLiquidationsHistory({ ...params, signal: undefined }),
  ) as Promise<AggregatedLiquidationsHistory>
}
