/**
 * Display filters for the 3D Liquidations widget (Issue #284 filter scope).
 *
 * The filter is **presentation only**: it decides which real events become balls.
 * Candles, the backend, the raw history response, the retained buffer and event
 * identity are never filtered — lowering the threshold or widening the side restores
 * the already-retained bubbles immediately, with no API call and no refetch.
 *
 * Threshold semantics: an event is eligible when its normalized source USD notional
 * is **strictly greater** than the entered minimum (`100000` excludes exactly
 * `100000`). An empty/zero minimum with `both` keeps every valid positive event,
 * because the shared parser never emits a non-positive notional.
 *
 * Side semantics follow the liquidation side, not the colour: `long` = forced SELL
 * (normally red), `short` = forced BUY (normally green). A custom ball colour never
 * changes filtering.
 */
import type { Liq3dBall, Liq3dSide } from './liquidations3dTypes.ts'

export const LIQ3D_SIDE_FILTERS = ['both', 'long', 'short'] as const

export type Liq3dSideFilter = (typeof LIQ3D_SIDE_FILTERS)[number]

export type Liq3dDisplayFilter = {
  /** Minimum source USD notional; an event must be strictly greater to show. */
  minNotionalUsd: number
  side: Liq3dSideFilter
}

export const LIQ3D_DISPLAY_FILTER_DEFAULT: Liq3dDisplayFilter = {
  minNotionalUsd: 0,
  side: 'both',
}

export const LIQ3D_MIN_NOTIONAL_INPUT_ID = 'liq3d-min-notional'

/**
 * Parse the text of the minimum-USD input.
 *
 * Empty text means "no minimum" (0). Anything non-finite, negative or not a number
 * falls back to 0 — the safe default that shows every valid event — instead of
 * inventing a threshold or an error state. Fractional USD is accepted (`.5`, `1234.56`)
 * and the value is never capped at an arbitrary maximum.
 */
export function parseLiq3dMinNotionalInput(raw: string): number {
  const text = raw.trim().replace(/,/g, '')
  if (text === '') return 0
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return 0
  return value
}

/** Clamp/repair a stored filter value; unknown sides fall back to `both`. */
export function normalizeLiq3dDisplayFilter(
  raw: Partial<Liq3dDisplayFilter> | null | undefined,
): Liq3dDisplayFilter {
  const side = raw?.side
  return {
    minNotionalUsd:
      typeof raw?.minNotionalUsd === 'number' &&
      Number.isFinite(raw.minNotionalUsd) &&
      raw.minNotionalUsd > 0
        ? raw.minNotionalUsd
        : 0,
    side:
      typeof side === 'string' && (LIQ3D_SIDE_FILTERS as readonly string[]).includes(side)
        ? (side as Liq3dSideFilter)
        : 'both',
  }
}

/** True when a real event is allowed to become a ball. */
export function isLiq3dEventEligible(
  ball: Pick<Liq3dBall, 'notionalUsd' | 'side'>,
  filter: Liq3dDisplayFilter,
): boolean {
  if (!Number.isFinite(ball.notionalUsd) || ball.notionalUsd <= 0) return false
  if (ball.notionalUsd <= filter.minNotionalUsd) return false
  if (filter.side !== 'both' && ball.side !== filter.side) return false
  return true
}

export type Liq3dSideCounts = {
  retainedEvents: number
  eligibleEvents: number
  filteredEvents: number
  eligibleLong: number
  eligibleShort: number
  eligibleLongNotionalUsd: number
  eligibleShortNotionalUsd: number
  filteredLong: number
  filteredShort: number
}

/**
 * Eligibility counts over the **retained** buffer (never mutating it), used by the
 * legend and the counts line: what is displayed vs what the filter hides.
 */
export function liq3dFilterCounts(
  balls: readonly Pick<Liq3dBall, 'notionalUsd' | 'side'>[],
  filter: Liq3dDisplayFilter,
): Liq3dSideCounts {
  const counts: Liq3dSideCounts = {
    retainedEvents: balls.length,
    eligibleEvents: 0,
    filteredEvents: 0,
    eligibleLong: 0,
    eligibleShort: 0,
    eligibleLongNotionalUsd: 0,
    eligibleShortNotionalUsd: 0,
    filteredLong: 0,
    filteredShort: 0,
  }
  for (const ball of balls) {
    const side: Liq3dSide = ball.side
    if (isLiq3dEventEligible(ball, filter)) {
      counts.eligibleEvents += 1
      if (side === 'long') {
        counts.eligibleLong += 1
        counts.eligibleLongNotionalUsd += ball.notionalUsd
      } else {
        counts.eligibleShort += 1
        counts.eligibleShortNotionalUsd += ball.notionalUsd
      }
    } else {
      counts.filteredEvents += 1
      if (side === 'long') counts.filteredLong += 1
      else counts.filteredShort += 1
    }
  }
  return counts
}

/**
 * The events a candle's pool may hold: eligible, replay-time bounded, ordered by
 * execution time, then capped **after** filtering.
 *
 * The draw cap is applied to this eligible list, so filtered-out low-notional or
 * opposite-side events can never occupy the 96 slots and hide an eligible large one.
 */
export function liq3dPoolEvents(
  balls: Iterable<Liq3dBall>,
  filter: Liq3dDisplayFilter,
  untilMs: number,
  capacity: number,
): Liq3dBall[] {
  const selected: Liq3dBall[] = []
  for (const ball of balls) {
    if (ball.timeMs > untilMs) continue
    if (!isLiq3dEventEligible(ball, filter)) continue
    selected.push(ball)
  }
  selected.sort((a, b) => a.timeMs - b.timeMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const cap = Math.max(0, Math.trunc(capacity))
  return selected.length > cap ? selected.slice(0, cap) : selected
}

/**
 * Feed one candle's pool from the retained events.
 *
 * The display filter and the replay time bound select **first**, then the pool's own
 * capacity applies the per-candle draw cap: `BallPool` keeps the oldest 96 and counts
 * every other distinct event in `cappedCount`, so the panel can report `held` instead
 * of dropping overflow silently. Passing a pre-capped list here would make the pool's
 * counter structurally unreachable (the 97th event would never reach it).
 *
 * Feeding the same id again is a duplicate upsert, so a repeated feed (a re-render, a
 * stop-replay refeed or a filter rebuild into a fresh pool) never double-counts held
 * events.
 */
export function liq3dFeedPool(
  pool: { upsert(ball: Liq3dBall): unknown },
  balls: Iterable<Liq3dBall>,
  filter: Liq3dDisplayFilter,
  untilMs: number,
): void {
  for (const ball of liq3dPoolEvents(balls, filter, untilMs, Number.POSITIVE_INFINITY)) {
    pool.upsert(ball)
  }
}

/** Notice for a filter that hides every retained event; null when something shows. */
export function liq3dNoMatchingEventsNotice(
  counts: Pick<Liq3dSideCounts, 'retainedEvents' | 'eligibleEvents'>,
  filter: Liq3dDisplayFilter,
): string | null {
  if (counts.retainedEvents === 0 || counts.eligibleEvents > 0) return null
  const min = filter.minNotionalUsd > 0 ? ` above $${filter.minNotionalUsd.toLocaleString('en-US')}` : ''
  const side = filter.side === 'both' ? '' : ` on the ${filter.side} side`
  return `No retained events match the display filter${min}${side}; candles and retained events are unaffected.`
}
