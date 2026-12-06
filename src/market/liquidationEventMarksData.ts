/**
 * History and live-event plumbing for the Liquidation Event Marks overlay
 * (Issue #292).
 *
 * Individual Binance USD-M liquidation executions already live in the backend
 * `liquidation_events` store and are served newest-first by the paged history
 * endpoint (`before` / `before_id`, `limit ≤ 1000`). This module owns the
 * documented page budget and the two pure operations the panel needs:
 *
 * - `loadLiquidationEventMarksWindow` reads the loaded candle window
 *   newest-to-oldest within `LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES`, so a
 *   long-running database can never hang the chart and a truncated window is
 *   reported instead of silently drawing an empty range;
 * - `mergeLiquidationEventMarkEvents` appends live/relay events into the same
 *   id-deduplicated buffer (the existing event merger: identity is the relay
 *   event id, so a page and a live message contribute once).
 *
 * Settings are deliberately absent from every signature here: changing the
 * threshold, the side toggles or the label threshold never changes what is
 * fetched, only what is drawn.
 */
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import {
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES,
  AGGREGATED_LIQUIDATIONS_RETENTION_MAX_EVENTS,
  fetchAggregatedLiquidationsHistoryShared,
  mergeAggregatedLiquidationEvents,
  type AggregatedLiquidationsHistory,
  type FetchAggregatedLiquidationsHistoryParams,
} from './aggregatedLiquidationsHistory.ts'
import { formatAggregatedLiquidationsCoverageTime } from './aggregatedLiquidationsBuckets.ts'
import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import type { LiquidationsWalkCoverage } from './liquidationsCoverage.ts'
import type { CandleInterval } from './types.ts'

/** Keyset page size used by the marks walk (the endpoint's documented maximum). */
export const LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT =
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT

/**
 * Page budget of one loaded-window walk.
 *
 * This is the bound the backend's newest-first event store is read with: 12
 * pages × 1 000 events = the newest 12 000 events. A window that stores more
 * events than that cannot be covered; the marks then start at the oldest event
 * inside the budget and the panel shows the coverage notice below (it never
 * fabricates or silently truncates a mark).
 */
export const LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES =
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES

export const LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_BUDGET_EVENTS =
  LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES *
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT

/** Retained marks buffer bound, matching the shared liquidation event buffer. */
export const LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS =
  AGGREGATED_LIQUIDATIONS_RETENTION_MAX_EVENTS

export type LiquidationEventMarksWindow = {
  events: AggregatedLiquidationEvent[]
  /** Pages actually read (≤ the page budget). */
  pages: number
  /** True when the page budget, not the store, stopped the walk. */
  truncated: boolean
  /** Oldest candle-time the walk asked for, epoch milliseconds. */
  oldestTimeMs: number
}

export type LoadLiquidationEventMarksWindowParams = {
  /** Loaded candle open times (unix seconds), any order. */
  candleTimes: readonly number[]
  interval: CandleInterval
  signal?: AbortSignal
  limit?: number
  maxPages?: number
  /** Injected walk (unit tests); production uses the shared walk. */
  loadHistory?: (
    params: FetchAggregatedLiquidationsHistoryParams,
  ) => Promise<AggregatedLiquidationsHistory>
}

export type MergeLiquidationEventMarkEventsOptions = {
  /** Loaded candle open times (unix seconds); scopes retained events. */
  candleTimes?: readonly number[]
  interval?: CandleInterval
  maxEvents?: number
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

/**
 * Merge history and live events into the marks buffer.
 *
 * Same identity rule as the Aggregated Liquidations pane (the relay event id),
 * same ascending time order and the same loaded-candle scoping, so a live event
 * and a later page can never draw the same mark twice.
 */
export function mergeLiquidationEventMarkEvents(
  current: readonly AggregatedLiquidationEvent[],
  incoming: readonly AggregatedLiquidationEvent[],
  options: MergeLiquidationEventMarkEventsOptions = {},
): AggregatedLiquidationEvent[] {
  return mergeAggregatedLiquidationEvents(current, incoming, {
    maxEvents: options.maxEvents ?? LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS,
    candleTimes: options.candleTimes,
    interval: options.interval,
  })
}

/**
 * Read the events of the loaded candle window within the page budget.
 *
 * Uses the shared walk by default, so several panels on the same window read
 * the same pages (and the per-cursor page cache still applies). A truncated
 * result is returned with `truncated: true`; the caller must surface it.
 */
export async function loadLiquidationEventMarksWindow(
  params: LoadLiquidationEventMarksWindowParams,
): Promise<LiquidationEventMarksWindow> {
  const oldestTimeMs = oldestCandleTimeMs(params.candleTimes)
  if (oldestTimeMs === null) {
    return { events: [], pages: 0, truncated: false, oldestTimeMs: 0 }
  }
  const loadHistory = params.loadHistory ?? fetchAggregatedLiquidationsHistoryShared
  const history = await loadHistory({
    oldestTimeMs,
    limit: params.limit ?? LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT,
    maxPages: params.maxPages ?? LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES,
    signal: params.signal,
  })
  return {
    events: history.events,
    pages: history.pages,
    truncated: history.truncated,
    oldestTimeMs,
  }
}

/**
 * Coverage record left by a marks walk, complete or page-capped.
 *
 * A complete walk covered the requested window, so it records the requested
 * oldest candle. A page-capped walk can only claim what it reached: the oldest
 * **returned** event, with `truncated: true`. `shouldStartLiquidationsWalk`
 * treats that record as terminal for the interval (see the
 * `liquidationsCoverage.ts` module comment), so a pan inside the reached range
 * or further back issues no new walk. A truncated walk that returned nothing
 * keeps the requested time as a defensive value; the record is still terminal.
 */
export function resolveLiquidationEventMarksWalkCoverage(params: {
  interval: CandleInterval
  /** Oldest candle time the walk asked for, epoch milliseconds. */
  requestedOldestTimeMs: number
  events: readonly AggregatedLiquidationEvent[]
  truncated: boolean
}): LiquidationsWalkCoverage {
  const { interval, requestedOldestTimeMs, events, truncated } = params
  if (!truncated) return { interval, oldestTimeMs: requestedOldestTimeMs }
  let oldest: number | null = null
  for (const event of events) {
    if (!Number.isFinite(event.tradeTime)) continue
    if (oldest === null || event.tradeTime < oldest) oldest = event.tradeTime
  }
  return {
    interval,
    oldestTimeMs: oldest ?? requestedOldestTimeMs,
    truncated: true,
  }
}

/** Interval duration in seconds for the containing-candle lookup. */
export function liquidationEventMarksIntervalSeconds(interval: CandleInterval): number {
  return candleIntervalDurationSeconds(interval)
}

/**
 * Honest coverage notice for a page-capped walk: `null` means full coverage and
 * the panel shows nothing. The wording always names the budget, because a range
 * with no marks above the budget must not look like a range with no liquidations.
 */
export function describeLiquidationEventMarksCoverage(
  events: readonly AggregatedLiquidationEvent[],
  truncated: boolean,
): string | null {
  if (!truncated) return null
  const budget =
    `${LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES}-page history limit` +
    ` (up to ${LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_BUDGET_EVENTS.toLocaleString('en-US')} events)`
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

/**
 * Page-budget sentence for the settings dialog, so the limit is visible before
 * a user wonders why an old candle has no marks.
 */
export const LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY =
  `History is read newest-first for the loaded window: at most ` +
  `${LIQUIDATION_EVENT_MARKS_HISTORY_MAX_PAGES} pages of ` +
  `${LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT} events ` +
  `(${LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_BUDGET_EVENTS.toLocaleString('en-US')} events). ` +
  `Older candles beyond that budget show no marks and the panel says so.`
