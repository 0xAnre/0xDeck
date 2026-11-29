/**
 * Pure adapter from the existing 0xDeck market feeds to the 3D Liquidations
 * scene (Issue #284).
 *
 * What this module owns, and what it deliberately does not:
 *
 * - **Candles** are the real Binance USD-M `BTCUSDT` klines the BTC Perp chart
 *   already loads (`/api/market/binance/usdm/btcusdt/klines` + `/klines/history`
 *   and the shared `binance.usdm.btcusdt.kline.{interval}` relay). REST times are
 *   unix **seconds**; the scene works in epoch **milliseconds**, so this is the
 *   one place that converts (`* 1000`).
 * - **Balls** are the existing normalized liquidation relay events (the same
 *   parser the Aggregated Liquidations pane uses). One event becomes exactly one
 *   ball: the stable relay `id` is the identity, `notional` is the USD size and
 *   `price` is the real forced-order execution price. Events are bucketed to a
 *   candle by UTC floor of their execution time (`liquidationBucketTime`), which
 *   is the same helper the backend buckets with.
 * - Nothing here invents an event, a price path or a candle. A bucket with no
 *   events simply has no balls.
 */
import { candleIntervalDurationSeconds } from './candleIntervalDuration.ts'
import {
  liquidationBucketTime,
  type AggregatedLiquidationEvent,
} from './aggregatedLiquidations.ts'
import type { CandleInterval, MarketCandle } from './types.ts'
import type {
  Liq3dBall,
  Liq3dCandle,
  Liq3dSide,
  Liq3dTimeframe,
} from './liquidations3dTypes.ts'

/** Candles loaded on mount / timeframe change (8 are on screen at a time). */
export const LIQ3D_INITIAL_CANDLES = 200
/** Candles per scroll-back page. */
export const LIQ3D_HISTORY_PAGE_CANDLES = 60
/** Start loading the next page when the view is this close to the loaded edge. */
export const LIQ3D_PREFETCH_CANDLES = 30
/**
 * Most history pages one revealed window may request before yielding. A zoom-out
 * that uncovers more past keeps asking on later view changes; this bound only stops
 * a single gesture from fanning out without limit.
 */
export const LIQ3D_OLDER_HISTORY_MAX_PAGES = 8
/**
 * Bounded retention for the merged event buffer.
 *
 * This is a **hard ceiling, not a promise that every loaded event is kept**: past
 * 20,000 events the oldest are evicted and reported (`mergeLiq3dBalls().droppedBalls`),
 * so the panel can show a cumulative eviction count instead of claiming a complete
 * buffer. History itself is read through the shared 12-page × 1000-event walk.
 */
export const LIQ3D_MAX_RETAINED_BALLS = 20_000

export function liq3dInterval(tf: Liq3dTimeframe): CandleInterval {
  return tf
}

export function liq3dTimeframeMs(tf: Liq3dTimeframe): number {
  return candleIntervalDurationSeconds(liq3dInterval(tf)) * 1000
}

/** UTC candle open (epoch ms) that contains `timeMs`. */
export function liq3dBucketOpenMs(timeMs: number, tf: Liq3dTimeframe): number {
  return liquidationBucketTime(timeMs, liq3dInterval(tf)) * 1000
}

/**
 * REST candle → scene candle. `MarketCandle.time` is the candle open in unix
 * seconds; everything the scene draws is epoch milliseconds.
 */
export function liq3dCandleFromMarketCandle(candle: MarketCandle): Liq3dCandle {
  const openTime = Math.trunc(candle.time) * 1000
  const durationMs = candleIntervalDurationSeconds(candle.interval) * 1000
  return {
    openTime,
    closeTime: openTime + durationMs - 1,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }
}

/**
 * One normalized liquidation event → one ball.
 *
 * `notionalUsd` is the event's own positive USD notional: it is never
 * recomputed as `price × notional`, and the price is never moved into the
 * candle's high/low range (an imported row can legitimately fall outside it).
 */
export function liq3dBallFromEvent(
  event: AggregatedLiquidationEvent,
  tf: Liq3dTimeframe,
): Liq3dBall {
  return {
    candleOpen: liq3dBucketOpenMs(event.tradeTime, tf),
    id: event.id,
    side: event.side,
    notionalUsd: event.notional,
    price: event.price,
    timeMs: event.tradeTime,
    eventTimeFallback: event.tradeTime === event.time,
  }
}

/** Merge candle pages without duplicating an open time; ascending order. */
export function mergeLiq3dCandles(
  current: readonly Liq3dCandle[],
  incoming: readonly Liq3dCandle[],
): Liq3dCandle[] {
  if (incoming.length === 0) return [...current]
  const byOpen = new Map<number, Liq3dCandle>()
  for (const candle of current) byOpen.set(candle.openTime, candle)
  // A re-sent candle (live forming candle, or an overlapping page) wins: the
  // scene keys views by open time, so the latest OHLC is the honest one.
  for (const candle of incoming) byOpen.set(candle.openTime, candle)
  return [...byOpen.values()].sort((a, b) => a.openTime - b.openTime)
}

export type Liq3dBallMerge = {
  balls: Liq3dBall[]
  /** Ids that were not in the buffer before. */
  added: number
  /** Oldest-first events evicted by the retention cap (empty when under the cap). */
  droppedBalls: Liq3dBall[]
  /** `droppedBalls.length`, kept for readable call sites. */
  dropped: number
}

/**
 * Merge history, live and replayed events into one id-deduplicated buffer.
 *
 * Identity is the relay event `id`, so an event that arrives both in a history
 * page and on the live socket contributes exactly one ball, a reconnect cannot
 * duplicate events, and two different events that share a price and a timestamp
 * both survive. Order is ascending by execution time (then id) so a late,
 * out-of-order event is inserted where it belongs instead of appending.
 */
export function mergeLiq3dBalls(
  current: readonly Liq3dBall[],
  incoming: readonly Liq3dBall[],
  maxBalls: number = LIQ3D_MAX_RETAINED_BALLS,
): Liq3dBallMerge {
  const byId = new Map<string, Liq3dBall>()
  for (const ball of current) byId.set(ball.id, ball)
  let added = 0
  for (const ball of incoming) {
    if (!byId.has(ball.id)) added += 1
    byId.set(ball.id, ball)
  }
  const cap = Math.max(1, Math.trunc(maxBalls))
  const sorted = [...byId.values()].sort(compareLiq3dBalls)
  const droppedCount = Math.max(0, sorted.length - cap)
  const droppedBalls = droppedCount > 0 ? sorted.slice(0, droppedCount) : []
  return {
    balls: droppedCount > 0 ? sorted.slice(droppedCount) : sorted,
    added,
    droppedBalls,
    dropped: droppedCount,
  }
}

export function compareLiq3dBalls(a: Liq3dBall, b: Liq3dBall): number {
  if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

export type Liq3dPriceExtent = {
  min: number
  max: number
  count: number
}

/**
 * Real price envelope of each candle's events.
 *
 * The scene fits its vertical scale to the candles **and** these extents, so an
 * event whose price sits outside the candle's high/low (possible for imported
 * rows whose time falls back to the event time) is drawn at its true price
 * instead of being clamped into the body or silently dropped.
 */
export function liq3dBallPriceExtents(
  balls: readonly Liq3dBall[],
): Map<number, Liq3dPriceExtent> {
  const extents = new Map<number, Liq3dPriceExtent>()
  for (const ball of balls) {
    if (!Number.isFinite(ball.price)) continue
    const extent = extents.get(ball.candleOpen)
    if (!extent) {
      extents.set(ball.candleOpen, { min: ball.price, max: ball.price, count: 1 })
      continue
    }
    if (ball.price < extent.min) extent.min = ball.price
    if (ball.price > extent.max) extent.max = ball.price
    extent.count += 1
  }
  return extents
}

/**
 * Ball radius in px for a real USD notional: **volume ∝ notional**, so
 * `r = scale · ∛notional` (a ball's visible size is its volume, not its
 * diameter). `scale` is per candle and normalises the candle's own pool, so
 * sizes are comparable inside a candle; the legend and docs say so.
 */
export function liq3dBallRadiusPx(
  notionalUsd: number,
  scale: number,
  minR: number,
  maxR: number,
): number {
  const ceiling = Math.max(minR, maxR)
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return minR
  if (!Number.isFinite(scale) || scale <= 0) return minR
  const radius = scale * Math.cbrt(notionalUsd)
  if (!Number.isFinite(radius)) return minR
  return Math.min(Math.max(radius, minR), ceiling)
}

export type Liq3dLegendEntry = {
  side: Liq3dSide
  events: number
  notionalUsd: number
}

export type Liq3dLegend = {
  long: Liq3dLegendEntry
  short: Liq3dLegendEntry
  events: number
  notionalUsd: number
}

export function liq3dLegend(balls: readonly Liq3dBall[]): Liq3dLegend {
  const long: Liq3dLegendEntry = { side: 'long', events: 0, notionalUsd: 0 }
  const short: Liq3dLegendEntry = { side: 'short', events: 0, notionalUsd: 0 }
  for (const ball of balls) {
    const entry = ball.side === 'long' ? long : short
    entry.events += 1
    if (Number.isFinite(ball.notionalUsd) && ball.notionalUsd > 0) {
      entry.notionalUsd += ball.notionalUsd
    }
  }
  return {
    long,
    short,
    events: long.events + short.events,
    notionalUsd: long.notionalUsd + short.notionalUsd,
  }
}

export type Liq3dOutsideRange = {
  /** Events whose real price is outside their own candle's high/low. */
  events: number
  /** How many loaded candles that affects. */
  candles: number
}

/**
 * Count events priced outside their candle's real OHLC range.
 *
 * The widget renders those balls at their real price and reports this count; it
 * never moves the price into the candle or hides the event.
 */
export function liq3dBallsOutsideCandleRange(
  candles: readonly Liq3dCandle[],
  balls: readonly Liq3dBall[],
): Liq3dOutsideRange {
  if (candles.length === 0 || balls.length === 0) return { events: 0, candles: 0 }
  const byOpen = new Map<number, Liq3dCandle>()
  for (const candle of candles) byOpen.set(candle.openTime, candle)
  let events = 0
  const affected = new Set<number>()
  for (const ball of balls) {
    const candle = byOpen.get(ball.candleOpen)
    if (!candle) continue
    if (ball.price < candle.low || ball.price > candle.high) {
      events += 1
      affected.add(ball.candleOpen)
    }
  }
  return { events, candles: affected.size }
}

export function liq3dOldestCandleMs(
  candles: readonly Liq3dCandle[],
): number | null {
  let oldest: number | null = null
  for (const candle of candles) {
    if (oldest === null || candle.openTime < oldest) oldest = candle.openTime
  }
  return oldest
}

export function liq3dNewestCandleMs(
  candles: readonly Liq3dCandle[],
): number | null {
  let newest: number | null = null
  for (const candle of candles) {
    if (newest === null || candle.openTime > newest) newest = candle.openTime
  }
  return newest
}

/** Detail text for a provider history limit (`available_from` is unix seconds). */
export function liq3dProviderHorizonNotice(response: {
  available_from?: number | null
  history_unavailable?: boolean
}): string | null {
  if (response.history_unavailable === true) {
    return 'No older Binance candles are available before the provider history limit.'
  }
  if (typeof response.available_from === 'number' && response.available_from > 0) {
    const iso = new Date(response.available_from * 1000).toISOString()
    return `Binance candle history starts ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC.`
  }
  return null
}
