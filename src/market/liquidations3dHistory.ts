/**
 * Liquidation-history reads for the 3D Liquidations widget (Issue #284).
 *
 * The widget does not own a collector, a database or a new endpoint: it reuses
 * the existing raw-event history client (`aggregatedLiquidationsHistory.ts`) and
 * the same shared request caches, then converts the normalized events into
 * balls. What this module adds is the plumbing the scene needs:
 *
 * - a **candle-range-bounded** walk (`oldestTimeMs` = the oldest loaded candle),
 * - an honest description of what the walk actually covered (page-capped vs.
 *   recorded range vs. no events),
 * - a reconnect **gap fill** bounded by the newest event already held,
 * - an abort/generation guard so a timeframe switch or unmount can never let a
 *   late page resurrect an old generation's events.
 */
import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import {
  fillAggregatedLiquidationsGap,
  fetchAggregatedLiquidationsHistoryShared,
  type AggregatedLiquidationsHistory,
} from './aggregatedLiquidationsHistory.ts'
import { formatAggregatedLiquidationsCoverageTime } from './aggregatedLiquidationsBuckets.ts'
import type { LiquidationsWalkCoverage } from './liquidationsCoverage.ts'
import { liq3dBallFromEvent } from './liquidations3d.ts'
import type { Liq3dBall, Liq3dTimeframe } from './liquidations3dTypes.ts'

/** One page of stored events (the backend's maximum). */
export const LIQ3D_HISTORY_LIMIT = 1000
/**
 * Page cap for one walk. Matches the Aggregated Liquidations pane: a
 * long-running database is read through a bounded number of pages so the widget
 * can never hang on it, and hitting the cap is reported instead of hidden.
 */
export const LIQ3D_HISTORY_MAX_PAGES = 12

export type Liq3dHistoryResult = {
  events: AggregatedLiquidationEvent[]
  balls: Liq3dBall[]
  pages: number
  /** The walk stopped at the page cap, not at the database floor. */
  truncated: boolean
  /** Range coverage for `shouldStartLiquidationsWalk`; null when truncated. */
  coverage: LiquidationsWalkCoverage | null
  oldestEventMs: number | null
  newestEventMs: number | null
}

export type FetchLiq3dHistoryParams = {
  timeframe: Liq3dTimeframe
  /** Oldest candle open time the desktop needs covered, epoch milliseconds. */
  oldestTimeMs: number
  limit?: number
  maxPages?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

function eventTimeRange(events: readonly AggregatedLiquidationEvent[]): {
  oldest: number | null
  newest: number | null
} {
  let oldest: number | null = null
  let newest: number | null = null
  for (const event of events) {
    if (oldest === null || event.tradeTime < oldest) oldest = event.tradeTime
    if (newest === null || event.tradeTime > newest) newest = event.tradeTime
  }
  return { oldest, newest }
}

/**
 * Walk newest→oldest raw event pages until the loaded candle range is covered,
 * the database is exhausted, or the page cap is reached.
 */
export async function fetchLiq3dHistory(
  params: FetchLiq3dHistoryParams,
): Promise<Liq3dHistoryResult> {
  const {
    timeframe,
    oldestTimeMs,
    limit = LIQ3D_HISTORY_LIMIT,
    maxPages = LIQ3D_HISTORY_MAX_PAGES,
    signal,
    fetchImpl,
  } = params

  const history: AggregatedLiquidationsHistory =
    await fetchAggregatedLiquidationsHistoryShared({
      oldestTimeMs,
      limit,
      maxPages,
      signal,
      fetchImpl,
    })
  const range = eventTimeRange(history.events)
  return {
    events: history.events,
    balls: history.events.map((event) => liq3dBallFromEvent(event, timeframe)),
    pages: history.pages,
    truncated: history.truncated,
    coverage: history.truncated
      ? null
      : { interval: timeframe, oldestTimeMs },
    oldestEventMs: range.oldest,
    newestEventMs: range.newest,
  }
}

export type Liq3dGapParams = {
  timeframe: Liq3dTimeframe
  /** Newest event already held, epoch milliseconds (`null` when the buffer is empty). */
  sinceTimeMs?: number | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export type Liq3dGapResult = {
  events: AggregatedLiquidationEvent[]
  balls: Liq3dBall[]
  /** The fill stopped at the page cap before reaching the newest held event. */
  truncated: boolean
}

/**
 * Fill the range a closed live socket missed. Bounded by the newest held event,
 * so it reads only what is missing and never re-reads the loaded range.
 */
export async function fillLiq3dGap(
  params: Liq3dGapParams,
): Promise<Liq3dGapResult> {
  const { timeframe, sinceTimeMs = null, signal, fetchImpl } = params
  const fill = await fillAggregatedLiquidationsGap({
    sinceTradeTimeMs: sinceTimeMs,
    limit: LIQ3D_HISTORY_LIMIT,
    signal,
    fetchImpl,
  })
  // A page can carry rows older than the cursor it stopped on; those are already
  // held, so a gap fill returns only what is genuinely newer than the held edge.
  const events =
    sinceTimeMs === null
      ? fill.events
      : fill.events.filter((event) => event.tradeTime > sinceTimeMs)
  return {
    events,
    balls: events.map((event) => liq3dBallFromEvent(event, timeframe)),
    truncated: fill.truncated,
  }
}

/**
 * What the panel may claim about the loaded history. `null` means "nothing to
 * report"; the widget never renders an empty pane as if it were complete.
 */
export function liq3dHistoryNotice(
  result: Pick<
    Liq3dHistoryResult,
    'balls' | 'truncated' | 'oldestEventMs' | 'newestEventMs'
  >,
): string | null {
  if (result.truncated) {
    const from =
      result.oldestEventMs === null
        ? 'no events were loaded'
        : `events older than ${formatAggregatedLiquidationsCoverageTime(
            result.oldestEventMs,
          )} are not loaded`
    return `Liquidation history is page-capped at the newest ${LIQ3D_HISTORY_MAX_PAGES * LIQ3D_HISTORY_LIMIT} recorded events: ${from}.`
  }
  if (result.balls.length === 0) {
    return 'No liquidation events are recorded for the loaded candles yet.'
  }
  return null
}

/** Ascending coverage line for the footer, e.g. `12:00 → 15:30 UTC`. */
export function liq3dCoverageLabel(
  oldestEventMs: number | null,
  newestEventMs: number | null,
): string | null {
  if (oldestEventMs === null || newestEventMs === null) return null
  if (oldestEventMs === newestEventMs) {
    return formatAggregatedLiquidationsCoverageTime(newestEventMs)
  }
  return `${formatAggregatedLiquidationsCoverageTime(
    oldestEventMs,
  )} → ${formatAggregatedLiquidationsCoverageTime(newestEventMs)}`
}

/** True when a candle-window change needs another history walk. */
export function liq3dShouldWalk(params: {
  coverage: LiquidationsWalkCoverage | null
  timeframe: Liq3dTimeframe
  oldestCandleMs: number
}): boolean {
  const { coverage, timeframe, oldestCandleMs } = params
  if (!coverage) return true
  if (coverage.interval !== timeframe) return true
  return oldestCandleMs < coverage.oldestTimeMs
}

export type Liq3dLoad = {
  generation: number
  signal: AbortSignal
}

/**
 * One in-flight load generation per widget instance.
 *
 * `begin()` aborts the previous generation and returns its own signal; the
 * caller compares `isCurrent(generation)` after every await, so a late history
 * page, live frame or gap fill from a replaced timeframe can never merge into
 * the current buffer.
 */
export class Liq3dGenerationGuard {
  private generation = 0
  private controller = new AbortController()

  get current(): number {
    return this.generation
  }

  begin(): Liq3dLoad {
    this.controller.abort()
    this.controller = new AbortController()
    this.generation += 1
    return { generation: this.generation, signal: this.controller.signal }
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation && !this.controller.signal.aborted
  }

  abort(): void {
    this.controller.abort()
  }
}
