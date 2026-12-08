/**
 * Pure geometry and scale mapping for the Liquidation Event Marks overlay
 * (Issue #292).
 *
 * Every real Binance USD-M liquidation execution is drawn as **one horizontal
 * mark at its raw execution price in the column of the candle that contains it**.
 * Nothing is aggregated, merged or stacked: two events in one candle produce two
 * marks.
 *
 * The price is never clamped, scaled or rebased to the chart's candles (Issue
 * #301). The marks are Binance data on whichever candle exchange the chart shows:
 * on a Binance chart the execution price lies inside its own candle's
 * `low…high` band by construction, while on a Hyperliquid chart the two venues'
 * basis can put a mark just outside the candle band. Drawing it as-is is the
 * agreed behaviour ("option 1 — draw as-is"); a clamped mark would silently
 * report a price that never traded.
 *
 * The three visual channels encode the event's USD notional on a fixed log
 * scale anchored at the persisted filter threshold — never at the visible
 * window — so panning and zooming cannot change a mark's geometry:
 *
 * | channel   | mapping                                                     | range            |
 * |-----------|-------------------------------------------------------------|------------------|
 * | length    | `candleWidth × (0.25 + 1.25 × min(1, log10(usd / threshold) / 2))` | ×0.25 → ×1.5 |
 * | thickness | `2 + 2 × min(2, log10(usd / threshold))` px                  | 2 → 6 px        |
 * | opacity   | `0.55 + 0.22 × log10(usd / threshold)`, clamped to 1         | 55 % → 99 %      |
 *
 * The Issue's thickness row states the formula and then a "2–7 px" descriptive
 * range; the explicit formula is authoritative and reaches 6 px at and above
 * 100× the threshold (the cap of the shared 2-decade scale). Opacity reaches
 * 99 % at 100× and only clamps to 100 % far above it. Both resolved ranges are
 * asserted by `liquidationEventMarks.test.ts` and documented in
 * `docs/CHART-OBJECT-STANDARD.md`.
 *
 * Pure functions only: no chart, DOM or storage access, so the same code is
 * unit tested here and painted by
 * `liquidationEventMarksSeriesPrimitive.ts`.
 */
import type {
  AggregatedLiquidationEvent,
  LiquidationSide,
} from './aggregatedLiquidations.ts'
import {
  LIQUIDATION_LONG_COLOR,
  LIQUIDATION_SHORT_COLOR,
} from './aggregatedLiquidationsColors.ts'
import {
  liquidationEventMarkSideVisible,
  type LiquidationEventMarksSettings,
} from './liquidationEventMarksSettings.ts'

/** Log decades the shared scale spans: 1× (the anchor) to 100× the threshold. */
export const LIQUIDATION_EVENT_MARK_LOG_DECADES = 2

export const LIQUIDATION_EVENT_MARK_MIN_LENGTH_FACTOR = 0.25
export const LIQUIDATION_EVENT_MARK_LENGTH_GAIN = 1.25
export const LIQUIDATION_EVENT_MARK_MIN_THICKNESS_PX = 2
export const LIQUIDATION_EVENT_MARK_THICKNESS_GAIN_PX = 2
export const LIQUIDATION_EVENT_MARK_BASE_OPACITY = 0.55
export const LIQUIDATION_EVENT_MARK_OPACITY_GAIN = 0.22

/** Label typography. Width is estimated for collision only, never for layout. */
export const LIQUIDATION_EVENT_MARK_LABEL_FONT_PX = 10
export const LIQUIDATION_EVENT_MARK_LABEL_LINE_HEIGHT_PX = 11
export const LIQUIDATION_EVENT_MARK_LABEL_CHAR_WIDTH_PX = 6
export const LIQUIDATION_EVENT_MARK_LABEL_GAP_PX = 3
/**
 * Below this bar spacing a 10 px label is wider than the candles it would sit
 * on, so persistent labels are suppressed instead of covering the chart. Marks
 * and their hover readout are unaffected — this is a legibility rule, not a
 * data rule, and it is documented in the chart-object standard.
 */
export const LIQUIDATION_EVENT_MARK_MIN_LABEL_BAR_SPACING_PX = 6
/** Pointer tolerance of the hover hit test, in CSS pixels around a mark. */
export const LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX = 2
/**
 * Pointer hit target of one mark, in CSS pixels, for its **shorter** dimension.
 *
 * Painted geometry is the data encoding, not the pointer contract: at the
 * default 1 m zoom a mark is a sub-pixel tick (`lengthPx` ≈ 0.2 px, thickness
 * ≈ 2.4 px), so a hit test bound to the painted rect only answers within ~2 px
 * of its centre and the readout is practically unreachable. The target is
 * therefore decoupled from the paint and never smaller than this square, while
 * the visible mark stays exactly as encoded.
 */
export const LIQUIDATION_EVENT_MARK_HIT_TARGET_PX = 10
/**
 * Candles of slack the crosshair pre-filter keeps before the pointer's candle.
 *
 * Candle counts, not seconds: the pre-filter window is built in candle time and
 * then widened by the pointer reach in bars, so every term is scaled by the
 * active candle interval.
 */
export const LIQUIDATION_EVENT_MARK_PREFILTER_CANDLES_BEFORE = 2
/** Candles of slack the crosshair pre-filter keeps after the pointer's candle. */
export const LIQUIDATION_EVENT_MARK_PREFILTER_CANDLES_AFTER = 3

/** Fixed semantic side colours: long liquidations red, short green. */
export function liquidationEventMarkColor(side: LiquidationSide): string {
  return side === 'long' ? LIQUIDATION_LONG_COLOR : LIQUIDATION_SHORT_COLOR
}

/**
 * Log10 of `usd / threshold`, clamped to `[0, ∞)`.
 *
 * Sub-threshold events are never drawn, so the clamp only keeps the mapping
 * well defined for a threshold of zero/NaN or an event below the anchor.
 */
export function liquidationEventMarkLogDecades(
  notionalUsd: number,
  thresholdUsd: number,
): number {
  if (
    !Number.isFinite(notionalUsd) ||
    !Number.isFinite(thresholdUsd) ||
    notionalUsd <= 0 ||
    thresholdUsd <= 0
  ) {
    return 0
  }
  const decades = Math.log10(notionalUsd / thresholdUsd)
  return Number.isFinite(decades) && decades > 0 ? decades : 0
}

/** Mark length as a multiple of the candle (bar) width: ×0.25 → ×1.5. */
export function liquidationEventMarkLengthFactor(
  notionalUsd: number,
  thresholdUsd: number,
): number {
  const decades = liquidationEventMarkLogDecades(notionalUsd, thresholdUsd)
  return (
    LIQUIDATION_EVENT_MARK_MIN_LENGTH_FACTOR +
    LIQUIDATION_EVENT_MARK_LENGTH_GAIN *
      Math.min(1, decades / LIQUIDATION_EVENT_MARK_LOG_DECADES)
  )
}

/** Mark thickness in CSS pixels: 2 px at the anchor, 6 px at ≥100×. */
export function liquidationEventMarkThicknessPx(
  notionalUsd: number,
  thresholdUsd: number,
): number {
  const decades = liquidationEventMarkLogDecades(notionalUsd, thresholdUsd)
  return (
    LIQUIDATION_EVENT_MARK_MIN_THICKNESS_PX +
    LIQUIDATION_EVENT_MARK_THICKNESS_GAIN_PX *
      Math.min(LIQUIDATION_EVENT_MARK_LOG_DECADES, decades)
  )
}

/** Mark opacity in `[0.55, 1]`; the clamp above the anchor caps at 1. */
export function liquidationEventMarkOpacity(
  notionalUsd: number,
  thresholdUsd: number,
): number {
  const decades = liquidationEventMarkLogDecades(notionalUsd, thresholdUsd)
  return Math.min(
    1,
    LIQUIDATION_EVENT_MARK_BASE_OPACITY +
      LIQUIDATION_EVENT_MARK_OPACITY_GAIN * decades,
  )
}

/** Integer percent for the shared `marketStyleColorWithOpacity` helper. */
export function liquidationEventMarkOpacityPercent(
  notionalUsd: number,
  thresholdUsd: number,
): number {
  return Math.round(liquidationEventMarkOpacity(notionalUsd, thresholdUsd) * 100)
}

/**
 * Notional size class shown in the hover readout, from the same log anchor:
 * `S` < 3× threshold, `M` < 10×, `L` < 30×, `XL` ≥ 30×.
 */
export type LiquidationEventMarkSizeClass = 'S' | 'M' | 'L' | 'XL'

export function liquidationEventMarkSizeClass(
  notionalUsd: number,
  thresholdUsd: number,
): LiquidationEventMarkSizeClass {
  const ratio =
    Number.isFinite(notionalUsd) &&
    Number.isFinite(thresholdUsd) &&
    notionalUsd > 0 &&
    thresholdUsd > 0
      ? notionalUsd / thresholdUsd
      : 1
  if (ratio < 3) return 'S'
  if (ratio < 10) return 'M'
  if (ratio < 30) return 'L'
  return 'XL'
}

function formatCompactUsd(value: number): string {
  const units: ReadonlyArray<readonly [number, string]> = [
    [1_000_000_000, 'B'],
    [1_000_000, 'M'],
    [1_000, 'k'],
  ]
  for (const [size, suffix] of units) {
    if (value < size) continue
    const scaled = value / size
    const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
    // Strip decimals only: `100.00` must read `100k`, not `1k`.
    let text = scaled.toFixed(digits)
    if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '')
    return `$${text}${suffix}`
  }
  return `$${Math.round(value)}`
}

/** Compact persistent label text, e.g. `$6.2M`. */
export function formatLiquidationEventMarkNotional(notionalUsd: number): string {
  if (!Number.isFinite(notionalUsd) || notionalUsd < 0) return '$0'
  return formatCompactUsd(notionalUsd)
}

export type LiquidationEventMarkCandle = {
  /** Candle open time in unix seconds. */
  time: number
  open: number
  high: number
  low: number
  close: number
}

export type LiquidationEventMarkLabelModel = {
  text: string
  /** CSS px: text start for `align: 'left'`, text end for `align: 'right'`. */
  x: number
  /** CSS px: top of the text line. */
  y: number
  align: 'left' | 'right'
}

export type LiquidationEventMark = {
  eventId: string
  side: LiquidationSide
  notionalUsd: number
  /** Binance execution time of the event, epoch milliseconds. */
  tradeTimeMs: number
  /**
   * Real execution price reported by the exchange, drawn as-is on the chart's
   * price scale. Never clamped into the containing candle's `low…high` band.
   */
  executionPrice: number
  /** Open time of the candle that contains the event. */
  candleTime: number
  /** Mark centre in CSS px. */
  centerX: number
  /** Mark centre line in CSS px. */
  y: number
  lengthPx: number
  thicknessPx: number
  opacityPercent: number
  lengthFactor: number
  sizeClass: LiquidationEventMarkSizeClass
  label: LiquidationEventMarkLabelModel | null
}

export type BuildLiquidationEventMarksParams = {
  /** Events for the visible window, ascending by `tradeTime`. */
  events: readonly AggregatedLiquidationEvent[]
  /** Candles of the visible window (plus neighbours), ascending by `time`. */
  candles: readonly LiquidationEventMarkCandle[]
  settings: LiquidationEventMarksSettings
  intervalDurationSeconds: number
  /** Current bar spacing from the chart's time scale, in CSS px. */
  barSpacing: number
  /** Plot width of the candle pane in CSS px. */
  plotWidth: number
  priceToY: (price: number) => number | null
  timeToX: (time: number) => number | null
}

type Rect = { left: number; right: number; top: number; bottom: number }

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

function markRect(mark: {
  centerX: number
  y: number
  lengthPx: number
  thicknessPx: number
}): Rect {
  return {
    left: mark.centerX - mark.lengthPx / 2,
    right: mark.centerX + mark.lengthPx / 2,
    top: mark.y - mark.thicknessPx / 2,
    bottom: mark.y + mark.thicknessPx / 2,
  }
}

type BodyRect = Rect & { centerX: number }

/**
 * Builds the drawable marks for one paint.
 *
 * Work is bounded by the supplied visible-window slices: every candle and event
 * is visited at most once, label collision checks stop at the candle bodies
 * under the label's own x span, and no coordinate is cached across calls.
 */
export function buildLiquidationEventMarks(
  params: BuildLiquidationEventMarksParams,
): LiquidationEventMark[] {
  const { events, candles, settings } = params
  const barSpacing = params.barSpacing
  const plotWidth = params.plotWidth
  const durationSeconds = params.intervalDurationSeconds
  if (events.length === 0 || candles.length === 0) return []
  if (!Number.isFinite(barSpacing) || barSpacing <= 0) return []
  if (!Number.isFinite(plotWidth) || plotWidth <= 0) return []
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return []

  const halfSpacing = barSpacing / 2
  const marks: LiquidationEventMark[] = []
  /** Marks per visible-candle index, for the label collision window. */
  const marksByCandleIndex: Array<Rect[] | undefined> = []
  const candleIndexByMark: number[] = []
  let candleIndex = 0
  let previousTradeTime = Number.NEGATIVE_INFINITY
  /** `centerXCandle` belongs to this candle index; recomputed when it changes. */
  let centerXCandleIndex = -1
  let centerXCandle: number | null = null

  for (const event of events) {
    if (!Number.isFinite(event.notional) || !Number.isFinite(event.tradeTime)) continue
    // Defensive: the ascending-by-tradeTime order is the caller's contract, but
    // a backwards step restarts the scan instead of silently mis-assigning every
    // later event to the current candle.
    if (event.tradeTime < previousTradeTime) candleIndex = 0
    previousTradeTime = event.tradeTime
    // Boundary rule: an event exactly at the threshold is drawn.
    if (event.notional < settings.minNotionalUsd) continue
    if (!liquidationEventMarkSideVisible(event.side, settings)) continue
    if (!Number.isFinite(event.price) || event.price <= 0) continue

    const tradeTimeSeconds = event.tradeTime / 1000
    while (
      candleIndex + 1 < candles.length &&
      candles[candleIndex + 1].time <= tradeTimeSeconds
    ) {
      candleIndex += 1
    }
    const candle = candles[candleIndex]
    if (!candle || !Number.isFinite(candle.time)) continue
    if (candle.time > tradeTimeSeconds) continue
    if (tradeTimeSeconds >= candle.time + durationSeconds) continue
    // Candle sanity, not placement: a candle without a usable `low…high` band is
    // not a candle this overlay can place an event in (the band no longer defines
    // the mark's price — see below).
    if (
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.high) ||
      candle.high < candle.low
    ) {
      continue
    }

    // The centre is a per-candle fact: resolve it when the scan enters a candle
    // instead of once per event in it (16–83 events per candle at current
    // densities, each previously paying a `timeToCoordinate` call). The value is
    // still recomputed on every paint — nothing survives this call — and the
    // visibility rejection below is per candle, so an off-plot candle still
    // drops all of its events.
    if (centerXCandleIndex !== candleIndex) {
      centerXCandleIndex = candleIndex
      centerXCandle = params.timeToX(candle.time)
    }
    const centerX = centerXCandle
    if (centerX === null || !Number.isFinite(centerX)) continue
    if (centerX < -halfSpacing || centerX > plotWidth + halfSpacing) continue

    // The exchange's execution price is drawn as-is on the current price scale
    // (Issue #301): no clamp into this candle's `low…high` band, no scaling and no
    // rebase to the chart's exchange. On a Hyperliquid chart the basis can put the
    // mark slightly outside the candle band, which is the accepted behaviour.
    const price = event.price
    const y = params.priceToY(price)
    if (y === null || !Number.isFinite(y)) continue

    const lengthFactor = liquidationEventMarkLengthFactor(
      event.notional,
      settings.minNotionalUsd,
    )
    const lengthPx = Math.min(barSpacing * lengthFactor, barSpacing * 1.5)
    const thicknessPx = liquidationEventMarkThicknessPx(
      event.notional,
      settings.minNotionalUsd,
    )
    if (!Number.isFinite(lengthPx) || lengthPx <= 0) continue

    const mark: LiquidationEventMark = {
      eventId: event.id,
      side: event.side,
      notionalUsd: event.notional,
      tradeTimeMs: event.tradeTime,
      executionPrice: event.price,
      candleTime: candle.time,
      centerX,
      y,
      lengthPx,
      thicknessPx,
      opacityPercent: liquidationEventMarkOpacityPercent(
        event.notional,
        settings.minNotionalUsd,
      ),
      lengthFactor,
      sizeClass: liquidationEventMarkSizeClass(
        event.notional,
        settings.minNotionalUsd,
      ),
      label: null,
    }
    marks.push(mark)
    const rect = markRect(mark)
    const bucket = marksByCandleIndex[candleIndex]
    if (bucket) bucket.push(rect)
    else marksByCandleIndex[candleIndex] = [rect]
    candleIndexByMark.push(candleIndex)
  }

  if (marks.length === 0) return marks

  // Persistent labels: fixed threshold rule, never "top N in view".
  const labelThreshold = settings.labelThresholdUsd
  const wantsLabels =
    Number.isFinite(labelThreshold) &&
    barSpacing >= LIQUIDATION_EVENT_MARK_MIN_LABEL_BAR_SPACING_PX &&
    marks.some((mark) => mark.notionalUsd >= labelThreshold)
  if (!wantsLabels) return marks

  const bodyRects = buildBodyRects(candles, params.timeToX, params.priceToY, barSpacing)
  const placedLabels: Rect[] = []

  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index]
    if (mark.notionalUsd < labelThreshold) continue
    const text = formatLiquidationEventMarkNotional(mark.notionalUsd)
    const rect = markRect(mark)
    const candleIndex = candleIndexByMark[index]
    const neighbourMarks: Rect[] = []
    for (
      let neighbour = Math.max(0, candleIndex - 1);
      neighbour <= Math.min(marksByCandleIndex.length - 1, candleIndex + 1);
      neighbour += 1
    ) {
      const bucket = marksByCandleIndex[neighbour]
      if (bucket) neighbourMarks.push(...bucket)
    }
    const label = resolveLabelPlacement({
      text,
      markRect: rect,
      plotWidth,
      bodyRects,
      placedLabels,
      markRects: neighbourMarks,
    })
    if (label === null) continue
    placedLabels.push(labelRect(label, text))
    mark.label = label
  }

  return marks
}

function labelRect(label: LiquidationEventMarkLabelModel, text: string): Rect {
  const width = labelWidthPx(text)
  return {
    left: label.align === 'left' ? label.x : label.x - width,
    right: label.align === 'left' ? label.x + width : label.x,
    top: label.y,
    bottom: label.y + LIQUIDATION_EVENT_MARK_LABEL_LINE_HEIGHT_PX,
  }
}

function labelWidthPx(text: string): number {
  return text.length * LIQUIDATION_EVENT_MARK_LABEL_CHAR_WIDTH_PX
}

function buildBodyRects(
  candles: readonly LiquidationEventMarkCandle[],
  timeToX: (time: number) => number | null,
  priceToY: (price: number) => number | null,
  barSpacing: number,
): BodyRect[] {
  const bodyHalfWidth = Math.max(1, barSpacing * 0.35)
  const rects: BodyRect[] = []
  for (const candle of candles) {
    if (
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.close) ||
      !Number.isFinite(candle.time)
    ) {
      continue
    }
    const centerX = timeToX(candle.time)
    const openY = priceToY(candle.open)
    const closeY = priceToY(candle.close)
    if (
      centerX === null ||
      openY === null ||
      closeY === null ||
      !Number.isFinite(centerX) ||
      !Number.isFinite(openY) ||
      !Number.isFinite(closeY)
    ) {
      continue
    }
    const top = Math.min(openY, closeY)
    const bottom = Math.max(openY, closeY)
    rects.push({
      centerX,
      left: centerX - bodyHalfWidth,
      right: centerX + bodyHalfWidth,
      top,
      // A doji body is a one-pixel line, so it still blocks a label.
      bottom: bottom - top < 1 ? top + 1 : bottom,
    })
  }
  return rects
}

/**
 * First free label slot, or `null` when every candidate collides.
 *
 * Candidate order: right-above, right-below, left-above, left-below. A rejected
 * candidate never removes the mark or its hover readout — only the persistent
 * label is dropped, which is the documented collision fallback.
 */
function resolveLabelPlacement(params: {
  text: string
  markRect: Rect
  plotWidth: number
  bodyRects: readonly BodyRect[]
  placedLabels: readonly Rect[]
  markRects: readonly Rect[]
}): LiquidationEventMarkLabelModel | null {
  const { text, markRect, plotWidth, bodyRects, placedLabels, markRects } = params
  const height = LIQUIDATION_EVENT_MARK_LABEL_LINE_HEIGHT_PX
  const gap = LIQUIDATION_EVENT_MARK_LABEL_GAP_PX
  const rightX = markRect.right + gap
  const leftX = markRect.left - gap
  const aboveY = markRect.top - height - 1
  const belowY = markRect.bottom + 1

  const candidates: LiquidationEventMarkLabelModel[] = [
    { text, x: rightX, y: aboveY, align: 'left' },
    { text, x: rightX, y: belowY, align: 'left' },
    { text, x: leftX, y: aboveY, align: 'right' },
    { text, x: leftX, y: belowY, align: 'right' },
  ]

  for (const candidate of candidates) {
    const rect = labelRect(candidate, text)
    // A clipped label is worse than no label.
    if (rect.left < 0 || rect.right > plotWidth) continue
    if (placedLabels.some((placed) => rectsOverlap(rect, placed))) continue
    if (markRects.some((mark) => rectsOverlap(rect, mark))) continue
    if (overlapsAnyBodyRect(rect, bodyRects)) continue
    return candidate
  }

  return null
}

/** Binary search into the ascending body list, then a bounded forward scan. */
function overlapsAnyBodyRect(rect: Rect, bodyRects: readonly BodyRect[]): boolean {
  if (bodyRects.length === 0) return false
  const halfWidth = Math.max(1, bodyRects[0].right - bodyRects[0].centerX)
  let low = 0
  let high = bodyRects.length - 1
  let start = bodyRects.length
  while (low <= high) {
    const mid = (low + high) >> 1
    if (bodyRects[mid].centerX + halfWidth >= rect.left) {
      start = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  for (let index = start; index < bodyRects.length; index += 1) {
    const body = bodyRects[index]
    if (body.centerX - halfWidth > rect.right) return false
    if (rectsOverlap(rect, body)) return true
  }
  return false
}

export type LiquidationEventMarkHitTarget = {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * Pointer target of one mark: the painted rect grown by `tolerancePx` and, when
 * that is still narrower, a square of `LIQUIDATION_EVENT_MARK_HIT_TARGET_PX` in
 * its shorter dimension. The painted mark itself is never changed.
 */
export function liquidationEventMarkHitTarget(
  mark: LiquidationEventMark,
  tolerancePx: number = LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX,
): LiquidationEventMarkHitTarget {
  const tolerance =
    Number.isFinite(tolerancePx) && tolerancePx >= 0
      ? tolerancePx
      : LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX
  const rect = markRect(mark)
  const width = Math.max(
    rect.right - rect.left + tolerance * 2,
    LIQUIDATION_EVENT_MARK_HIT_TARGET_PX,
  )
  const height = Math.max(
    rect.bottom - rect.top + tolerance * 2,
    LIQUIDATION_EVENT_MARK_HIT_TARGET_PX,
  )
  return {
    left: mark.centerX - width / 2,
    right: mark.centerX + width / 2,
    top: mark.y - height / 2,
    bottom: mark.y + height / 2,
  }
}

/**
 * Bars a mark's pointer target can reach away from its own column at this zoom.
 *
 * The crosshair pre-filter uses it so its cheap event-window rejection can never
 * discard a mark the target accepts: with a small bar spacing the 10 px target
 * spans several candles. The result is a count of **bars**, so a time window may
 * only use it after scaling it by the candle interval —
 * see `liquidationEventMarkPrefilterWindowMs`.
 */
export function liquidationEventMarkHitReachBars(
  barSpacing: number,
  tolerancePx: number = LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX,
): number {
  if (!Number.isFinite(barSpacing) || barSpacing <= 0) return 0
  const tolerance =
    Number.isFinite(tolerancePx) && tolerancePx >= 0
      ? tolerancePx
      : LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX
  const maxPaintedWidth =
    barSpacing *
    (LIQUIDATION_EVENT_MARK_MIN_LENGTH_FACTOR + LIQUIDATION_EVENT_MARK_LENGTH_GAIN)
  const halfWidth =
    Math.max(maxPaintedWidth + tolerance * 2, LIQUIDATION_EVENT_MARK_HIT_TARGET_PX) / 2
  return Math.ceil(halfWidth / barSpacing)
}

/**
 * Trade-time window (epoch milliseconds) the panel's crosshair pre-filter keeps
 * around the candle under the pointer.
 *
 * `param.time` is a candle time in **seconds**, while a pointer target reaches
 * `liquidationEventMarkHitReachBars(barSpacing)` **bars** away from a mark's own
 * column. The two only agree after the reach is scaled by the active candle
 * interval, which is what this helper does; a bar count used directly as a time
 * offset widens the window by a couple of seconds instead of a couple of candles
 * and silently drops marks the 10 px target still accepts. The ±2/+3-candle
 * slack and the one-interval tail are candle counts to keep the whole window in
 * one unit. That is a superset margin, not a correctness requirement: seconds
 * would still cover the target at every measured bar spacing (from 8 px up the
 * reach is one bar). The uniform unit also keeps the window valid if the
 * reference time ever stops being a candle open, e.g. an interpolated crosshair
 * time.
 *
 * The window is deliberately a superset of everything the hit test can accept:
 * `lightweight-charts` derives the reported candle with `coordinateToTime` →
 * `ceil(coordinateToFloatIndex(x))`, so it snaps forward — the pointer sits
 * between zero and one bar before the candle whose time it reports, never after
 * it — and the ±2/+3-candle slack covers that with margin. The target reaches
 * `reachBars` bars away from the mark's own column.
 *
 * An unusable interval or reference time collapses to an empty window
 * (`toMs <= fromMs`), so the caller clears the readout instead of slicing.
 */
export function liquidationEventMarkPrefilterWindowMs(params: {
  referenceTimeSeconds: number
  barSpacing: number
  intervalSeconds: number
}): { fromMs: number; toMs: number } {
  const { referenceTimeSeconds, barSpacing, intervalSeconds } = params
  const interval =
    Number.isFinite(intervalSeconds) && intervalSeconds > 0 ? intervalSeconds : 0
  if (!Number.isFinite(referenceTimeSeconds) || interval === 0) {
    return { fromMs: 0, toMs: 0 }
  }
  const reachSeconds = liquidationEventMarkHitReachBars(barSpacing) * interval
  return {
    fromMs:
      (referenceTimeSeconds -
        (LIQUIDATION_EVENT_MARK_PREFILTER_CANDLES_BEFORE * interval +
          reachSeconds)) *
      1000,
    toMs:
      (referenceTimeSeconds +
        (LIQUIDATION_EVENT_MARK_PREFILTER_CANDLES_AFTER * interval +
          reachSeconds +
          interval)) *
      1000,
  }
}

/** Shortest distance from a point to a rect; `0` inside it. */
function distanceToRect(rect: Rect, x: number, y: number): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
  return dx === 0 && dy === 0 ? 0 : Math.hypot(dx, dy)
}

/**
 * Mark under a pointer, or `null`.
 *
 * Every mark owns a pointer target of at least
 * `LIQUIDATION_EVENT_MARK_HIT_TARGET_PX` in its shorter dimension, so a mark
 * painted as a 1 px tick at the default zoom answers like a thick one. Targets
 * overlap when marks sit on nearby candles or prices: the **nearest** painted
 * rect wins, and an exact tie keeps the last drawn (top-most) mark, the same
 * rule the canvas applies. Outside every target the crosshair and the candles
 * stay untouched — this is a hover hit test only: marks are not selectable chart
 * objects and have no settings double-click target.
 */
export function hitTestLiquidationEventMark(
  marks: readonly LiquidationEventMark[],
  x: number,
  y: number,
  tolerancePx: number = LIQUIDATION_EVENT_MARK_HIT_TOLERANCE_PX,
): LiquidationEventMark | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let best: LiquidationEventMark | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index]
    const target = liquidationEventMarkHitTarget(mark, tolerancePx)
    if (
      x < target.left ||
      x > target.right ||
      y < target.top ||
      y > target.bottom
    ) {
      continue
    }
    const distance = distanceToRect(markRect(mark), x, y)
    // `<=` keeps the last drawn mark on an exact tie: deterministic and stable.
    if (distance <= bestDistance) {
      bestDistance = distance
      best = mark
    }
  }
  return best
}

/** Resolved length/thickness class text for the hover readout. */
export function describeLiquidationEventMarkScale(mark: LiquidationEventMark): string {
  return `${mark.sizeClass} · ×${mark.lengthFactor.toFixed(2)} candle · ${mark.thicknessPx.toFixed(1)} px · ${mark.opacityPercent}%`
}
