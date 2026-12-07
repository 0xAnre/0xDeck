/**
 * History and live-event plumbing for the Liquidation Event Marks overlay
 * (Issues #292 and #299).
 *
 * Individual Binance USD-M liquidation executions live in the backend
 * `liquidation_events` store and are served newest-first by the paged history
 * endpoint (`before` / `before_id`, `min_notional`, `limit ≤ 1 000`). This
 * module owns the overlay's **progressive** walk:
 *
 * - The walk starts at the newest page and only reads an older page when the
 *   loaded candle window reaches past the range already covered. The cursor is
 *   kept between window changes, so a pan never restarts at the head.
 * - History is requested with the persisted minimum-notional threshold as
 *   `min_notional`. Raising the threshold never refetches; lowering it resets
 *   the walk and re-reads the range below the previous threshold.
 * - Pages are cached by `(before, before_id, limit, min_notional)` for a bounded
 *   time and count, so panning inside loaded data (and returning to a page)
 *   issues no request.
 * - The merged buffer has its own 40 000-event bound and evicts events
 *   farthest from the loaded candle window first, not simply the oldest.
 * - One in-flight request per panel; a page that fails is retried once and then
 *   reported without clearing the marks already drawn.
 *
 * Live events still append into the same id-deduplicated buffer; a pending
 * older page never touches them.
 */
import {
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES,
  fetchAggregatedLiquidationsHistoryPage,
  liquidationHistoryCursorAdvances,
  type AggregatedLiquidationsHistoryPage,
  type AggregatedLiquidationsHistoryCursor,
} from './aggregatedLiquidationsHistory.ts'
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import { formatAggregatedLiquidationsCoverageTime } from './aggregatedLiquidationsBuckets.ts'
import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import type { CandleInterval } from './types.ts'

/** Keyset page size used by the marks walk (the endpoint's documented maximum). */
export const LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT =
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT

/**
 * How long a completed page stays reusable. Rows below a keyset cursor are
 * immutable (the collector only appends newer events), so a re-import or an
 * interval change cannot make a cached page wrong. Ten minutes is long enough
 * that panning back and forth never re-reads a page, and short enough that a
 * future re-import heals without a reload.
 */
export const LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS = 600_000

/** Hard bound on cached pages (oldest inserted is evicted first). */
export const LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_MAX_PAGES = 64

/**
 * The marks buffer is decoupled from the Aggregated Liquidations pane's
 * 20 000-event buffer. At the default `$100 000` filter the filtered stream is
 * small enough that this bound covers the whole retained store; when it is
 * reached, events farthest from the loaded candle window are evicted first and
 * the panel reports the truncated range instead of silently dropping marks.
 */
export const LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS = 40_000

/** One retry after a failed page, then the non-blocking notice. */
export const LIQUIDATION_EVENT_MARKS_HISTORY_RETRY_COUNT = 1

/**
 * Minimum spacing between page requests of one panel. A candle-window change
 * is the only trigger; this throttle only stops a burst of window changes from
 * starting pages back-to-back. It is not a polling timer.
 */
export const LIQUIDATION_EVENT_MARKS_HISTORY_MIN_REQUEST_INTERVAL_MS = 250

export type LiquidationEventMarksHistoryCursor = AggregatedLiquidationsHistoryCursor

export type LiquidationEventMarksHistoryState = {
  /**
   * Lowest threshold history was fetched with. Raising the setting keeps this
   * value (and the buffer) unchanged; lowering it starts a new walk.
   */
  lowestFetchedMinNotionalUsd: number
  /** Threshold currently requested by the settings record. */
  minNotionalUsd: number
  /** At least one page has been requested. */
  started: boolean
  /** The store returned no older page. */
  exhausted: boolean
  /** The retention bound stopped coverage before the requested candle. */
  truncated: boolean
  /** The last page failed after its one retry. */
  failed: boolean
  /** Pages requested at the current threshold. Diagnostics only. */
  pages: number
  /** Next older page cursor, or `null` before the first page / after exhaustion. */
  cursor: LiquidationEventMarksHistoryCursor | null
  /**
   * Oldest time the loaded pages cover, epoch milliseconds. `null` before the
   * first page and `Number.NEGATIVE_INFINITY` once the store is exhausted.
   */
  coveredOldestTimeMs: number | null
}

/** Oldest loaded candle time in epoch milliseconds, or `null` for no candles. */
export function oldestCandleTimeMs(candleTimes: readonly number[]): number | null {
  let oldest: number | null = null
  for (const time of candleTimes) {
    if (!Number.isFinite(time)) continue
    if (oldest === null || time < oldest) oldest = time
  }
  return oldest === null ? null : oldest * 1000
}

/** Interval duration in seconds for the containing-candle lookup. */
export function liquidationEventMarksIntervalSeconds(interval: CandleInterval): number {
  return candleIntervalDurationSeconds(interval)
}

/** Oldest trade time in a buffer, or `null` for an empty buffer. */
export function oldestLiquidationEventMarkTimeMs(
  events: readonly AggregatedLiquidationEvent[],
): number | null {
  let oldest: number | null = null
  for (const event of events) {
    if (!Number.isFinite(event.tradeTime)) continue
    if (oldest === null || event.tradeTime < oldest) oldest = event.tradeTime
  }
  return oldest
}

export function createLiquidationEventMarksHistoryState(
  minNotionalUsd: number,
): LiquidationEventMarksHistoryState {
  const threshold = normalizeThreshold(minNotionalUsd)
  return {
    lowestFetchedMinNotionalUsd: threshold,
    minNotionalUsd: threshold,
    started: false,
    exhausted: false,
    truncated: false,
    failed: false,
    pages: 0,
    cursor: null,
    coveredOldestTimeMs: null,
  }
}

function normalizeThreshold(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * Apply a settings threshold to the walk state.
 *
 * - Raising the threshold is free: the already-loaded buffer is a superset of
 *   what the narrower filter needs, so the cursor and coverage are kept.
 * - Lowering it starts a new walk at the head, because pages fetched with the
 *   higher filter skipped every event between the two thresholds.
 * - `null` (first run) starts a fresh walk.
 */
export function prepareLiquidationEventMarksHistoryState(
  state: LiquidationEventMarksHistoryState | null,
  minNotionalUsd: number,
): LiquidationEventMarksHistoryState {
  const threshold = normalizeThreshold(minNotionalUsd)
  if (state === null) return createLiquidationEventMarksHistoryState(threshold)
  if (threshold < state.lowestFetchedMinNotionalUsd) {
    return createLiquidationEventMarksHistoryState(threshold)
  }
  return { ...state, minNotionalUsd: threshold }
}

/**
 * True when the loaded pages do not yet cover the loaded candle window.
 *
 * The comparison is against the cursor boundary, not the oldest returned event:
 * a page covers everything down to `next_before` even when its oldest event is
 * newer. `<=` keeps a tie group at the boundary in the next page, matching the
 * endpoint's `(before, before_id)` keyset.
 */
export function shouldLoadLiquidationEventMarksHistory(
  state: LiquidationEventMarksHistoryState,
  requestedOldestTimeMs: number,
): boolean {
  if (state.exhausted || state.truncated) return false
  if (!state.started || state.coveredOldestTimeMs === null) return true
  return requestedOldestTimeMs <= state.coveredOldestTimeMs
}

function exhaustedState(
  state: LiquidationEventMarksHistoryState,
  pages: number,
): LiquidationEventMarksHistoryState {
  return {
    ...state,
    pages,
    started: true,
    exhausted: true,
    failed: false,
    cursor: null,
    coveredOldestTimeMs: Number.NEGATIVE_INFINITY,
  }
}

/** Advance one page. A non-advancing cursor is treated as exhaustion. */
export function advanceLiquidationEventMarksHistoryState(
  state: LiquidationEventMarksHistoryState,
  page: AggregatedLiquidationsHistoryPage,
  requestedCursor: LiquidationEventMarksHistoryCursor | null,
): LiquidationEventMarksHistoryState {
  const pages = state.pages + 1
  if (!page.hasMore || page.nextBefore === null) {
    return exhaustedState(state, pages)
  }
  const next: LiquidationEventMarksHistoryCursor = {
    before: page.nextBefore,
    beforeId: page.nextBeforeId,
  }
  if (!liquidationHistoryCursorAdvances(requestedCursor, next)) {
    return exhaustedState(state, pages)
  }
  return {
    ...state,
    pages,
    started: true,
    failed: false,
    cursor: next,
    coveredOldestTimeMs: page.nextBefore,
  }
}

export type MergeLiquidationEventMarkEventsOptions = {
  /** Loaded candle open times (unix seconds); scopes the eviction priority. */
  candleTimes?: readonly number[]
  /** Chart interval, used to include the whole last loaded candle. */
  interval?: CandleInterval
  maxEvents?: number
  /**
   * Drop **incoming** events below this threshold. Existing buffer entries are
   * kept, so raising the setting never mutates marks already loaded; it only
   * stops new sub-threshold live events from entering.
   */
  minNotionalUsd?: number
}

/**
 * Merge history and live events into the marks buffer.
 *
 * Same identity rule as the Aggregated Liquidations pane (the relay event id),
 * ascending by trade time. The retention bound is the marks' own 40 000
 * events and, when the loaded candle window is known, it removes events
 * **farthest** from that window first. Events inside the window are therefore
 * the last to go, so a pan inside the loaded range does not evict what the user
 * is looking at. Ties inside the window keep the newest events.
 */
export function mergeLiquidationEventMarkEvents(
  current: readonly AggregatedLiquidationEvent[],
  incoming: readonly AggregatedLiquidationEvent[],
  options: MergeLiquidationEventMarkEventsOptions = {},
): AggregatedLiquidationEvent[] {
  const minNotional =
    options.minNotionalUsd !== undefined &&
    Number.isFinite(options.minNotionalUsd) &&
    options.minNotionalUsd > 0
      ? options.minNotionalUsd
      : null
  const seen = new Set<string>()
  const merged: AggregatedLiquidationEvent[] = []
  for (const event of current) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    merged.push(event)
  }
  for (const event of incoming) {
    if (minNotional !== null && event.notional < minNotional) continue
    if (seen.has(event.id)) continue
    seen.add(event.id)
    merged.push(event)
  }
  merged.sort((a, b) => a.tradeTime - b.tradeTime || a.id.localeCompare(b.id))

  const maxEvents = Math.max(
    1,
    Math.trunc(options.maxEvents ?? LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS),
  )
  if (merged.length <= maxEvents) return merged

  const candleTimes = options.candleTimes
  if (!candleTimes || candleTimes.length === 0 || !options.interval) {
    return merged.slice(merged.length - maxEvents)
  }

  // A loop, not `Math.min(...candleTimes)`: a spread throws `RangeError` once
  // the loaded array passes the engine's argument limit (70 000 already does on
  // some Node builds; a full 1m window can be larger).
  let oldestSeconds: number | null = null
  let newestSeconds: number | null = null
  for (const time of candleTimes) {
    if (!Number.isFinite(time)) continue
    if (oldestSeconds === null || time < oldestSeconds) oldestSeconds = time
    if (newestSeconds === null || time > newestSeconds) newestSeconds = time
  }
  if (oldestSeconds === null || newestSeconds === null) {
    return merged.slice(merged.length - maxEvents)
  }
  const windowStartMs = oldestSeconds * 1000
  const windowEndMs =
    (newestSeconds + candleIntervalDurationSeconds(options.interval)) * 1000

  const ranked = merged.map((event, index) => ({
    event,
    index,
    distance:
      event.tradeTime < windowStartMs
        ? windowStartMs - event.tradeTime
        : event.tradeTime >= windowEndMs
          ? event.tradeTime - windowEndMs
          : 0,
  }))
  ranked.sort(
    (a, b) =>
      a.distance - b.distance ||
      b.event.tradeTime - a.event.tradeTime ||
      a.event.id.localeCompare(b.event.id),
  )
  const retained = ranked.slice(0, maxEvents)
  retained.sort((a, b) => a.index - b.index)
  return retained.map((entry) => entry.event)
}

/* ------------------------------------------------------------------ pages */

export type LiquidationEventMarksPageCache = {
  /** Share a page by its exact `(before, before_id, limit, min_notional)` key. */
  share(key: string, run: () => Promise<AggregatedLiquidationsHistoryPage>): Promise<AggregatedLiquidationsHistoryPage>
  size(): number
  clear(): void
}

type PageCacheEntry = {
  promise: Promise<AggregatedLiquidationsHistoryPage>
  settledAt: number | null
}

export type LiquidationEventMarksPageCacheOptions = {
  ttlMs?: number
  maxPages?: number
  now?: () => number
}

/**
 * Bounded page cache with oldest-inserted eviction.
 *
 * The page being shared is never evicted: `share` protects the current key
 * while it makes room for the new one. A rejected page is removed immediately,
 * so the retry (and a later window change) never replays a failure.
 */
export function createLiquidationEventMarksPageCache(
  options: LiquidationEventMarksPageCacheOptions = {},
): LiquidationEventMarksPageCache {
  const ttlMs = Math.max(0, options.ttlMs ?? LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS)
  const maxPages = Math.max(
    2,
    Math.trunc(options.maxPages ?? LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_MAX_PAGES),
  )
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, PageCacheEntry>()

  const isFresh = (entry: PageCacheEntry, at: number): boolean =>
    entry.settledAt === null || (ttlMs > 0 && at - entry.settledAt < ttlMs)

  const prune = (protectedKey: string, at: number): void => {
    for (const [key, entry] of entries) {
      if (key === protectedKey) continue
      if (entry.settledAt !== null && !isFresh(entry, at)) entries.delete(key)
    }
    while (entries.size >= maxPages) {
      let evicted = false
      for (const key of entries.keys()) {
        if (key === protectedKey) continue
        entries.delete(key)
        evicted = true
        break
      }
      if (!evicted) return
    }
  }

  return {
    share(key, run) {
      const at = now()
      const existing = entries.get(key)
      if (existing && isFresh(existing, at)) return existing.promise
      if (existing) entries.delete(key)

      prune(key, at)

      const entry: PageCacheEntry = {
        promise: Promise.resolve() as unknown as Promise<AggregatedLiquidationsHistoryPage>,
        settledAt: null,
      }
      const promise = run()
      entry.promise = promise
      entries.set(key, entry)
      promise.then(
        () => {
          entry.settledAt = now()
        },
        () => {
          if (entries.get(key) === entry) entries.delete(key)
        },
      )
      return promise
    },
    size() {
      return entries.size
    },
    clear() {
      entries.clear()
    },
  }
}

const sharedLiquidationEventMarksPageCache = createLiquidationEventMarksPageCache()

export function liquidationEventMarksPageCacheKey(params: {
  before?: number | null
  beforeId?: string | null
  limit?: number
  minNotionalUsd?: number | null
}): string {
  return [
    params.before ?? 'head',
    params.beforeId ?? '',
    params.limit ?? LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT,
    params.minNotionalUsd ?? 'all',
  ].join('|')
}

export type FetchLiquidationEventMarksHistoryPageParams = {
  before?: number | null
  beforeId?: string | null
  limit?: number
  minNotionalUsd?: number | null
  signal?: AbortSignal
  cache?: LiquidationEventMarksPageCache
  loadPage?: (
    params: FetchLiquidationEventMarksHistoryPageParams,
  ) => Promise<AggregatedLiquidationsHistoryPage>
  retryCount?: number
}

export async function fetchLiquidationEventMarksHistoryPage(
  params: FetchLiquidationEventMarksHistoryPageParams,
): Promise<AggregatedLiquidationsHistoryPage> {
  const limit = Math.max(
    1,
    Math.min(
      Math.trunc(params.limit ?? LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT),
      AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
    ),
  )
  const key = liquidationEventMarksPageCacheKey({
    before: params.before,
    beforeId: params.beforeId,
    limit,
    minNotionalUsd: params.minNotionalUsd,
  })
  const cache = params.cache ?? sharedLiquidationEventMarksPageCache
  const retryCount = Math.max(
    0,
    Math.trunc(params.retryCount ?? LIQUIDATION_EVENT_MARKS_HISTORY_RETRY_COUNT),
  )

  return cache.share(key, async () => {
    let lastError: unknown = null
    for (let attempt = 0; attempt <= retryCount; attempt += 1) {
      if (params.signal?.aborted) throw abortError()
      try {
        if (params.loadPage) return await params.loadPage({ ...params, limit })
        return await fetchAggregatedLiquidationsHistoryPage({
          before: params.before,
          beforeId: params.beforeId,
          limit,
          minNotionalUsd: params.minNotionalUsd,
          // Signal-free on purpose: the page is shared by every panel on this
          // cursor, so one panel's window change must not reject a page another
          // panel is waiting for. The caller checks its own signal before
          // applying the result.
          signal: undefined,
          // The marks own the 600 s cache above; the history module's 30 s
          // cache would otherwise make the two reuse policies collide.
          cache: false,
        })
      } catch (error) {
        lastError = error
        if (params.signal?.aborted) throw error
      }
    }
    throw lastError
  })
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

export type LoadLiquidationEventMarksHistoryParams = {
  state: LiquidationEventMarksHistoryState | null
  events: readonly AggregatedLiquidationEvent[]
  /** Loaded candle open times (unix seconds), any order. */
  candleTimes: readonly number[]
  interval: CandleInterval
  minNotionalUsd: number
  /** Oldest loaded candle time the marks must cover, epoch milliseconds. */
  requestedOldestTimeMs: number
  limit?: number
  maxEvents?: number
  signal?: AbortSignal
  cache?: LiquidationEventMarksPageCache
  loadPage?: FetchLiquidationEventMarksHistoryPageParams['loadPage']
  /** Injected throttle for unit tests; production waits a short fixed period. */
  wait?: (ms: number) => Promise<void>
  minRequestIntervalMs?: number
  retryCount?: number
}

export type LoadLiquidationEventMarksHistoryResult = {
  events: AggregatedLiquidationEvent[]
  state: LiquidationEventMarksHistoryState
  /** Pages requested by this call (cache hits excluded). */
  requests: number
  /** The second failure of a page, or `null`. Marks are never cleared. */
  failed: unknown | null
  /** `state.truncated`, copied for convenience. */
  truncated: boolean
}

const waitMs = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * Extend the buffer backwards until the loaded candle window is covered, the
 * store is exhausted, or the retention bound stops the walk.
 *
 * One page is in flight at a time. A page failure is retried once *inside* the
 * cached read; after the second failure the state is marked `failed` and the
 * caller reports it, leaving every already-loaded mark on screen. The next
 * window/settings trigger retries from the same cursor.
 */
export async function loadLiquidationEventMarksHistory(
  params: LoadLiquidationEventMarksHistoryParams,
): Promise<LoadLiquidationEventMarksHistoryResult> {
  const threshold = normalizeThreshold(params.minNotionalUsd)
  let state = prepareLiquidationEventMarksHistoryState(params.state, threshold)
  let events = params.events as AggregatedLiquidationEvent[]
  let requests = 0
  const maxEvents = Math.max(
    1,
    Math.trunc(params.maxEvents ?? LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS),
  )
  const intervalMs = Math.max(
    0,
    Math.trunc(
      params.minRequestIntervalMs ?? LIQUIDATION_EVENT_MARKS_HISTORY_MIN_REQUEST_INTERVAL_MS,
    ),
  )
  const wait = params.wait ?? waitMs

  while (
    shouldLoadLiquidationEventMarksHistory(state, params.requestedOldestTimeMs)
  ) {
    if (params.signal?.aborted) break
    if (requests > 0 && intervalMs > 0) await wait(intervalMs)
    if (params.signal?.aborted) break

    const requestedCursor = state.cursor
    let page: AggregatedLiquidationsHistoryPage
    try {
      page = await fetchLiquidationEventMarksHistoryPage({
        before: requestedCursor?.before ?? null,
        beforeId: requestedCursor?.beforeId ?? null,
        limit: params.limit,
        minNotionalUsd: threshold,
        signal: params.signal,
        cache: params.cache,
        loadPage: params.loadPage,
        retryCount: params.retryCount,
      })
    } catch (error) {
      if (params.signal?.aborted) {
        return {
          events,
          state,
          requests,
          failed: null,
          truncated: state.truncated,
        }
      }
      state = { ...state, failed: true }
      return {
        events,
        state,
        requests,
        failed: error,
        truncated: state.truncated,
      }
    }

    if (params.signal?.aborted) break
    requests += 1
    state = advanceLiquidationEventMarksHistoryState(state, page, requestedCursor)

    const fresh = page.events.filter((event) => event.notional >= threshold)
    if (fresh.length > 0) {
      events = mergeLiquidationEventMarkEvents(events, fresh, {
        candleTimes: params.candleTimes,
        interval: params.interval,
        maxEvents,
        minNotionalUsd: threshold,
      })
      const oldest = oldestLiquidationEventMarkTimeMs(events)
      if (
        events.length >= maxEvents &&
        oldest !== null &&
        oldest > params.requestedOldestTimeMs
      ) {
        state = { ...state, truncated: true, exhausted: true }
        break
      }
    }
  }

  return {
    events,
    state,
    requests,
    failed: null,
    truncated: state.truncated,
  }
}

/* --------------------------------------------------------------- notices */

export type LiquidationEventMarksTruncationReason =
  | 'retention'
  | 'gap-page-limit'

/**
 * Honest coverage notice: `null` means full coverage and the panel shows
 * nothing. The wording always names the real covered range, because a range
 * with no marks above the bound must not look like a range with no
 * liquidations.
 */
export function describeLiquidationEventMarksCoverage(
  events: readonly AggregatedLiquidationEvent[],
  truncated: boolean,
  reason: LiquidationEventMarksTruncationReason = 'retention',
): string | null {
  if (!truncated) return null
  const budget =
    reason === 'gap-page-limit'
      ? `${AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES}-page history limit` +
        ` (up to ${(AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES * LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT).toLocaleString('en-US')} events)`
      : `${LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS.toLocaleString('en-US')}-event retention limit`
  if (events.length === 0) {
    return `Liquidation marks are truncated by the ${budget}; no events were loaded for this window.`
  }
  let oldest = events[0].tradeTime
  let newest = events[0].tradeTime
  for (const event of events) {
    if (event.tradeTime < oldest) oldest = event.tradeTime
    if (event.tradeTime > newest) newest = event.tradeTime
  }
  return (
    `Liquidation marks cover ${formatAggregatedLiquidationsCoverageTime(oldest)}` +
    ` to ${formatAggregatedLiquidationsCoverageTime(newest)};` +
    ` older candles in the loaded range show no marks (${budget}).`
  )
}

/** Non-blocking notice after a page failed twice. Marks already drawn stay. */
export const LIQUIDATION_EVENT_MARKS_HISTORY_FAILURE_NOTICE =
  'Older liquidation marks could not be loaded; the marks already on the chart are unchanged.'

/**
 * Settings-dialog sentence for the progressive walk, the page cache and the
 * retention bound, so the limits are visible before a user wonders why an old
 * candle has no marks.
 */
export const LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY =
  `History loads newest-first as the chart's loaded range grows: pages of ` +
  `${LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT} events, cached for ` +
  `${Math.round(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS / 60_000)} minutes, ` +
  `up to ${LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS.toLocaleString('en-US')} retained events. ` +
  `The history request uses the minimum notional as a backend filter, so lowering it re-reads ` +
  `the covered range and raising it never refetches.`
