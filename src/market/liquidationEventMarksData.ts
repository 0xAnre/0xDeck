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
 *   `min_notional`. Raising the threshold never refetches. Lowering it below the
 *   threshold the covered pages were actually fetched with resets the walk and
 *   re-reads the range at the new threshold; lowering it to a value at or above
 *   that threshold is free, because the covered band is already present.
 * - Pages are cached by `(before, before_id, limit, min_notional)` for a bounded
 *   time and count, so panning inside loaded data (and returning to a page)
 *   issues no request. The head key is the exception: it has no keyset below it,
 *   so only its in-flight request is shared and a settled head page is never
 *   reused.
 * - The merged buffer has its own 40 000-event bound and evicts events
 *   farthest from the loaded candle window first, not simply the oldest. A
 *   truncation is terminal for the walk until the threshold is lowered.
 * - One in-flight request per panel; a page that fails is retried once and then
 *   reported without clearing the marks already drawn. The shared page run is
 *   signal-free, so one panel's window change never rejects a page another
 *   panel awaits.
 *
 * Live events still append into the same id-deduplicated buffer; a pending
 * older page never touches them.
 */
import {
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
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
 * How long a completed **cursor** page stays reusable. Rows below a keyset
 * cursor are immutable (the collector only appends newer events), so a re-import
 * or an interval change cannot make a cached page wrong. Ten minutes is long
 * enough that panning back and forth never re-reads a page, and short enough that
 * a future re-import heals without a reload. The head page (no cursor) keeps no
 * settled entry at all: only its in-flight request is shared.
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
 * Minimum spacing between the page requests of **one walk** on one panel. A
 * candle-window change is the only trigger; this spacing only stops a burst of
 * window changes from starting pages back-to-back. It is not a polling timer and
 * not a global request rate: two panels, or two walks of the same panel, are
 * not spaced against each other.
 */
export const LIQUIDATION_EVENT_MARKS_HISTORY_MIN_REQUEST_INTERVAL_MS = 250

export type LiquidationEventMarksHistoryCursor = AggregatedLiquidationsHistoryCursor

export type LiquidationEventMarksHistoryState = {
  /**
   * Highest `min_notional` used by any page in the current coverage chain.
   *
   * It only moves when a page is actually read at a raised threshold, so a
   * raise that requests nothing keeps the covered band's real filter. Lowering
   * below it starts a new walk (the covered pages skipped that band); lowering
   * to a value at or above it keeps the cursor and coverage, because those
   * pages already contain every event the narrower filter needs.
   */
  coverageMinNotionalUsd: number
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
    coverageMinNotionalUsd: threshold,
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
 * The comparison is against `coverageMinNotionalUsd` — the threshold the
 * **covered pages were actually fetched with** — never against a historical
 * minimum. That distinction is the contract:
 *
 * - raising: coverage and cursor are kept; **0** history requests;
 * - lowering to a value **at or above** the coverage threshold: also kept, and
 *   **0** requests, because the covered pages already contain that band;
 * - lowering **below** the coverage threshold: a fresh walk from the head at
 *   the new `min_notional`, because the covered pages skipped the band between
 *   the two thresholds. The caller keeps the existing buffer.
 * - `null` (first run) starts a fresh walk.
 */
export function prepareLiquidationEventMarksHistoryState(
  state: LiquidationEventMarksHistoryState | null,
  minNotionalUsd: number,
): LiquidationEventMarksHistoryState {
  const threshold = normalizeThreshold(minNotionalUsd)
  if (state === null) return createLiquidationEventMarksHistoryState(threshold)
  if (threshold < state.coverageMinNotionalUsd) {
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
 *
 * `truncated` is **terminal**: once the retention bound stopped a walk, another
 * page would only evict the events it fetched. Only lowering the minimum
 * notional (which starts a fresh walk) resumes history loading, so the panel
 * never claims to be backfilling a range it has given up on.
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
  // This page was read with the threshold `prepare…` put on the state, so it
  // now belongs to the coverage chain. A walk that mixes a raise with older
  // pages must compare later lowers against the highest threshold used.
  const fetched: LiquidationEventMarksHistoryState = {
    ...state,
    coverageMinNotionalUsd: Math.max(
      state.coverageMinNotionalUsd,
      state.minNotionalUsd,
    ),
  }
  if (!page.hasMore || page.nextBefore === null) {
    return exhaustedState(fetched, pages)
  }
  const next: LiquidationEventMarksHistoryCursor = {
    before: page.nextBefore,
    beforeId: page.nextBeforeId,
  }
  if (!liquidationHistoryCursorAdvances(requestedCursor, next)) {
    return exhaustedState(fetched, pages)
  }
  return {
    ...fetched,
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
 *
 * This merge never filters by the notional threshold: the buffer is a superset
 * and the paint pass hides sub-threshold marks. That keeps a live event inside
 * a raised band when the threshold is lowered again.
 */
export function mergeLiquidationEventMarkEvents(
  current: readonly AggregatedLiquidationEvent[],
  incoming: readonly AggregatedLiquidationEvent[],
  options: MergeLiquidationEventMarkEventsOptions = {},
): AggregatedLiquidationEvent[] {
  const seen = new Set<string>()
  const merged: AggregatedLiquidationEvent[] = []
  for (const event of current) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    merged.push(event)
  }
  for (const event of incoming) {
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
  /**
   * Share a page by its exact `(before, before_id, limit, min_notional)` key.
   * `ttlMs` overrides the cache TTL for this key; `0` shares only the in-flight
   * request, so a settled page is never reused.
   */
  share(
    key: string,
    run: () => Promise<AggregatedLiquidationsHistoryPage>,
    ttlMs?: number,
  ): Promise<AggregatedLiquidationsHistoryPage>
  size(): number
  clear(): void
}

type PageCacheEntry = {
  promise: Promise<AggregatedLiquidationsHistoryPage>
  settledAt: number | null
  /** Effective TTL of this key; `0` keeps no settled entry. */
  ttlMs: number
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
    entry.settledAt === null || (entry.ttlMs > 0 && at - entry.settledAt < entry.ttlMs)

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
    share(key, run, ttlOverride) {
      const at = now()
      const existing = entries.get(key)
      if (existing && isFresh(existing, at)) return existing.promise
      if (existing) entries.delete(key)

      prune(key, at)

      const entry: PageCacheEntry = {
        promise: Promise.resolve() as unknown as Promise<AggregatedLiquidationsHistoryPage>,
        settledAt: null,
        ttlMs: Math.max(0, ttlOverride ?? ttlMs),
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
  cache?: LiquidationEventMarksPageCache
  loadPage?: (
    params: FetchLiquidationEventMarksHistoryPageParams,
  ) => Promise<AggregatedLiquidationsHistoryPage>
  retryCount?: number
}

export type FetchLiquidationEventMarksHistoryPageResult = {
  page: AggregatedLiquidationsHistoryPage
  /**
   * `true` when **this** call issued the page request; `false` when it joined a
   * cache hit or a page another caller already had in flight.
   */
  requested: boolean
}

export async function fetchLiquidationEventMarksHistoryPage(
  params: FetchLiquidationEventMarksHistoryPageParams,
): Promise<FetchLiquidationEventMarksHistoryPageResult> {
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
  // The head page is the live edge: it is the only key whose rows can still
  // change, so it keeps no settled cache entry. Its in-flight request is still
  // shared, so two panels cold-loading together issue one request.
  const isHead = params.before === undefined || params.before === null
  let requested = false

  const page = await cache.share(
    key,
    async () => {
      requested = true
      let lastError: unknown = null
      for (let attempt = 0; attempt <= retryCount; attempt += 1) {
        try {
          if (params.loadPage) return await params.loadPage({ ...params, limit })
          return await fetchAggregatedLiquidationsHistoryPage({
            before: params.before,
            beforeId: params.beforeId,
            limit,
            minNotionalUsd: params.minNotionalUsd,
            // Signal-free on purpose, retry included: the page is shared by
            // every panel on this cursor, so one panel's window change must not
            // reject a page another panel is waiting for. Each caller checks its
            // own signal before applying the page instead.
            signal: undefined,
            // The marks own the cache above; the history module's 30 s cache
            // would otherwise make the two reuse policies collide.
            cache: false,
          })
        } catch (error) {
          lastError = error
        }
      }
      throw lastError
    },
    isHead ? 0 : undefined,
  )
  return { page, requested }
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
  /**
   * Cooperative cancellation for **this** caller's walk loop: it is checked
   * before each page and around the caller's own await, so a panel whose candle
   * window or settings generation is gone stops issuing pages and drops the
   * result. It deliberately never cancels the shared page request —
   * `fetchLiquidationEventMarksHistoryPage` runs that with `signal: undefined`,
   * because another panel may be awaiting the same page. Page-level
   * cancellation is therefore not promised by this type.
   */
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
  /**
   * Pages **this** call read from the page source — a page count, not an HTTP
   * attempt count. A cache hit, a page already in flight for another caller,
   * and a page whose only attempt(s) failed (that one is reported through
   * `failed`) are not counted; a page that succeeded on its retry counts once.
   */
  pagesRead: number
  /** The second failure of a page, or `null`. Marks are never cleared. */
  failed: unknown | null
  /** `state.truncated`, copied for convenience. */
  truncated: boolean
  /**
   * The retention bound this walk used (`params.maxEvents`). A truncation notice
   * names this value, never the module default, so an injected bound reports
   * itself.
   */
  retentionMaxEvents: number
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
 * shared read; after the second failure the state is marked `failed` and the
 * caller reports it, leaving every already-loaded mark on screen. The next
 * window/settings trigger retries from the same cursor.
 *
 * The caller's `signal` is checked here, around its own await — never inside the
 * shared page run — so aborting this call cannot reject a page another panel is
 * waiting for.
 */
export async function loadLiquidationEventMarksHistory(
  params: LoadLiquidationEventMarksHistoryParams,
): Promise<LoadLiquidationEventMarksHistoryResult> {
  const threshold = normalizeThreshold(params.minNotionalUsd)
  let state = prepareLiquidationEventMarksHistoryState(params.state, threshold)
  let events = params.events as AggregatedLiquidationEvent[]
  let pagesRead = 0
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
    if (pagesRead > 0 && intervalMs > 0) await wait(intervalMs)
    if (params.signal?.aborted) break

    const requestedCursor = state.cursor
    let page: AggregatedLiquidationsHistoryPage
    try {
      const fetched = await fetchLiquidationEventMarksHistoryPage({
        before: requestedCursor?.before ?? null,
        beforeId: requestedCursor?.beforeId ?? null,
        limit: params.limit,
        minNotionalUsd: threshold,
        cache: params.cache,
        loadPage: params.loadPage,
        retryCount: params.retryCount,
      })
      page = fetched.page
      // Count the page, not the application: this call did read a page even
      // when it is about to discard it because its own signal fired.
      if (fetched.requested) pagesRead += 1
    } catch (error) {
      if (params.signal?.aborted) {
        return {
          events,
          state,
          pagesRead,
          failed: null,
          truncated: state.truncated,
          retentionMaxEvents: maxEvents,
        }
      }
      state = { ...state, failed: true }
      return {
        events,
        state,
        pagesRead,
        failed: error,
        truncated: state.truncated,
        retentionMaxEvents: maxEvents,
      }
    }

    if (params.signal?.aborted) break
    state = advanceLiquidationEventMarksHistoryState(state, page, requestedCursor)

    const fresh = page.events.filter((event) => event.notional >= threshold)
    if (fresh.length > 0) {
      events = mergeLiquidationEventMarkEvents(events, fresh, {
        candleTimes: params.candleTimes,
        interval: params.interval,
        maxEvents,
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
    pagesRead,
    failed: null,
    truncated: state.truncated,
    retentionMaxEvents: maxEvents,
  }
}

/* --------------------------------------------------------------- notices */

export type LiquidationEventMarksCoverageNoticeParams = {
  events: readonly AggregatedLiquidationEvent[]
  /** `state.truncated` of the walk that produced `events`. */
  truncated: boolean
  /** The retention bound the walk used (`result.retentionMaxEvents`). */
  retentionMaxEvents?: number
  /**
   * Oldest candle time of the loaded window, epoch milliseconds. The notice is
   * shown only while the loaded window still reaches **older** than the oldest
   * retained event; a window the retained events already cover gets no notice
   * even though the walk state stays truncated.
   */
  requestedOldestTimeMs?: number
}

/**
 * Honest coverage notice: `null` means the loaded window is covered and the
 * panel shows nothing. The wording always names the real covered range and the
 * retention bound that actually stopped the walk, because a range with no marks
 * above the bound must not look like a range with no liquidations.
 *
 * Truncation is terminal for the walk (`shouldLoadLiquidationEventMarksHistory`),
 * so this notice describes the range that will stay uncovered until the minimum
 * notional is lowered.
 */
export function describeLiquidationEventMarksCoverage(
  params: LiquidationEventMarksCoverageNoticeParams,
): string | null {
  const { events, truncated } = params
  if (!truncated) return null
  const maxEvents = Math.max(
    1,
    Math.trunc(params.retentionMaxEvents ?? LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS),
  )
  const budget = `${maxEvents.toLocaleString('en-US')}-event retention limit`
  if (events.length === 0) {
    return `Liquidation marks are truncated by the ${budget}; no events were loaded for this window.`
  }
  let oldest = events[0].tradeTime
  let newest = events[0].tradeTime
  for (const event of events) {
    if (event.tradeTime < oldest) oldest = event.tradeTime
    if (event.tradeTime > newest) newest = event.tradeTime
  }
  const requestedOldestTimeMs = params.requestedOldestTimeMs
  if (requestedOldestTimeMs !== undefined && oldest <= requestedOldestTimeMs) {
    // The retained events reach the oldest candle in the loaded window: there is
    // no gap left to report, whatever the terminal truncation flag says.
    return null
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
  `${LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT} events, cursor pages cached for ` +
  `${Math.round(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS / 60_000)} minutes, ` +
  `up to ${LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS.toLocaleString('en-US')} retained events. ` +
  `The history request uses the minimum notional as a backend filter: raising it never refetches, ` +
  `lowering it below what the covered pages used re-reads the covered range, and lowering it ` +
  `within that band is free.`
