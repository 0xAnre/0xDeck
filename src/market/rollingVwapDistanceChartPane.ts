import {
  BaselineSeries,
  LineSeries,
  LineStyle,
  type AutoscaleInfoProvider,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import type { ChartSeriesBundle } from './applyChartLiveCandle.ts'
import { registerChartPaneRoleSeries, unregisterChartPaneRoleSeries } from './chartPaneRoles.ts'
import {
  computePaneStretchFactor,
  paneHeightShare,
  sumPaneStretchFactors,
} from './chartPaneSizing.ts'
import { lineChartStrokeStyleToChartLineStyle } from './lineChartStroke.ts'
import { marketStyleColorWithOpacity } from './marketStylePalette.ts'
import {
  computeRollingVwapDistancePoints,
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
  rollingVwapDistanceReferenceLineColor,
  rollingVwapDistanceValue,
  rollingVwapDistanceWindowCompatibility,
  rollingVwapDistanceWindowLabel,
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapCenterPoint,
  type RollingVwapDistancePoint,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import {
  toRollingVwapDistanceLineData,
  toRollingVwapDistanceLineDataPoint,
} from './rollingVwapDistanceLineColors.ts'
import {
  computeRollingVwapPointsForSettings,
  type RollingVwapSettings,
} from './rollingVwapSettings.ts'
import type { CandleInterval, MarketCandle } from './types.ts'

/**
 * Rolling VWAP distance lives in its own native pane below the candles and
 * mirrors the RSI pane: two independently persisted signed percentage levels, one
 * neutral distance line, one threshold-bounded fill per side and two dashed
 * level lines without axis badges.
 *
 * The pane is created with `chart.addPane()` and removed through
 * `chart.removeSeries` (its last series drops the pane), so nothing here depends
 * on pane indices.
 *
 * The distance line's series `title` carries the pane's own Rolling VWAP window
 * (`15m`, `4H`, `1D`, …), which lightweight-charts paints on the in-pane
 * last-value plate immediately left of the price-axis percent label — the same
 * mechanism an overlay instance's centre uses. It names the window that
 * produced the distance and takes part in no calculation.
 *
 * Each fill is a native `BaselineSeries` whose `baseValue` is its own persisted
 * level. The distance is signed, so the upper (nonnegative) level bounds the
 * green side above the Rolling VWAP centre and the lower (nonpositive) level
 * bounds the red side below it: values at or above the upper level paint the
 * semantic positive top side of the upper baseline, values at or below the
 * lower level the semantic negative bottom side of the lower baseline. The band
 * between the two levels is never painted, and the line keeps its neutral color
 * there, including across the zero anchor.
 */

/** Default share of the plot height, matching the RSI pane's relative sizing. */
export const ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE = 0.2

/** Percent-formatted price scale and last-value label for the distance pane. */
const DISTANCE_PRICE_FORMAT = {
  type: 'custom' as const,
  formatter: (price: number) => `${price.toFixed(2)}%`,
  minMove: 0.01,
}

export type RollingVwapDistanceFillSeries = {
  above: ISeriesApi<'Baseline'>
  below: ISeriesApi<'Baseline'>
}

export type RollingVwapDistanceLevelPriceLines = {
  upper: IPriceLine
  lower: IPriceLine
}

export type RollingVwapDistanceChartPaneBundle = {
  pane: IPaneApi<Time>
  /** Upper/lower threshold washes, created before the line so it paints above. */
  fills: RollingVwapDistanceFillSeries
  line: ISeriesApi<'Line'>
  referenceLines: RollingVwapDistanceLevelPriceLines
  settings: RollingVwapDistanceSettings
  /**
   * Active chart interval the window badge resolves an automatic window
   * against. `null` until an apply reports one.
   */
  interval: CandleInterval | null
  /**
   * Window badge text currently painted on the line's `title`. A label change
   * is written once; an unchanged one never touches the series.
   */
  windowLabel: string
  /**
   * True while the fills/line hold at least one point. Lets the unsupported
   * window path skip a redundant `setData([])` on every live tick once the
   * pane is already empty.
   */
  hasData: boolean
}

function distanceLineColor(settings: RollingVwapDistanceSettings): string {
  return marketStyleColorWithOpacity(settings.lineColor, settings.lineOpacity)
}

/** One gradient stop: the semantic threshold colour at the fixed fill opacity. */
function thresholdFillColor(
  color: string,
  opacityPercent: number = ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
): string {
  return marketStyleColorWithOpacity(color, opacityPercent)
}

/**
 * Native BaselineSeries whose fill spans exactly between the distance trace and
 * one threshold, the way RSI's threshold washes do.
 *
 * Gradient orientation (`relativeGradient: false`) matches RSI: `topFillColor1`
 * sits at the pane top, `topFillColor2` at `baseValue`, `bottomFillColor1` at
 * `baseValue` and `bottomFillColor2` at the pane bottom. The 25 % opacity
 * therefore sits on the threshold-adjacent stop and fades to 0 % towards the
 * pane edge. The opposite side's stops are always transparent, so a value on
 * the other side of its own level cannot paint: the band between the two
 * levels stays empty.
 */
function createThresholdFillSeries(
  pane: IPaneApi<Time>,
  baseValue: number,
  color: string,
  side: 'above' | 'below',
  visible: boolean,
): ISeriesApi<'Baseline'> {
  const fill = thresholdFillColor(color)
  const transparent = thresholdFillColor(color, 0)
  const aboveSide = side === 'above'
  return pane.addSeries(BaselineSeries, {
    baseValue: { type: 'price', price: baseValue },
    relativeGradient: false,
    topFillColor1: transparent,
    topFillColor2: aboveSide ? fill : transparent,
    bottomFillColor1: aboveSide ? transparent : fill,
    bottomFillColor2: transparent,
    topLineColor: transparent,
    bottomLineColor: transparent,
    lineVisible: false,
    visible,
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
    pointMarkersVisible: false,
    priceFormat: DISTANCE_PRICE_FORMAT,
  })
}

/**
 * Dashed secondary-palette level line at one signed level. `axisLabelVisible` is
 * false exactly like RSI's level lines, so the distance line's in-pane title
 * plate is the pane's only badge inside the plot area.
 */
function createLevelPriceLine(
  line: ISeriesApi<'Line'>,
  price: number,
  title: 'Upper' | 'Lower',
): IPriceLine {
  return line.createPriceLine({
    price,
    color: rollingVwapDistanceReferenceLineColor(),
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    axisLabelVisible: false,
    title,
  })
}

/**
 * Pane autoscale that always keeps both signed levels and the 0 % baseline
 * inside the visible price range, the way RSI pins its 5–95 range so its
 * level lines are never scrolled out of view. The data range still decides
 * the rest: the base implementation is widened, never replaced, so a level
 * typed far outside the current distances still draws its reference row
 * instead of reading as an inert setting. With no data in the visible range
 * the base implementation returns `null` and the provider keeps that, so an
 * empty pane shows no scale and no level rows of its own.
 */
function createLevelAutoscaleInfoProvider(
  settings: RollingVwapDistanceSettings,
): AutoscaleInfoProvider {
  return (baseImplementation) => {
    const base = baseImplementation()
    if (base === null || base.priceRange === null) return base
    return {
      ...base,
      priceRange: {
        minValue: Math.min(base.priceRange.minValue, settings.lowerLevelPercent, 0),
        maxValue: Math.max(base.priceRange.maxValue, settings.upperLevelPercent, 0),
      },
    }
  }
}

export function createRollingVwapDistanceChartPane(
  chart: IChartApi,
  settings: RollingVwapDistanceSettings,
  rememberedShare: number | null = null,
): RollingVwapDistanceChartPaneBundle {
  const sanitized = sanitizeRollingVwapDistanceSettings(settings)
  // Fixed period: labelled immediately. Automatic: `Auto` until the first
  // history pass reports the active interval.
  const windowLabel = rollingVwapDistanceWindowLabel(sanitized, null)
  // Measure the other panes before adding this one: `chart.addPane()` appends a
  // pane with the library default factor, which must not count as "other".
  const otherPanesStretch = sumPaneStretchFactors(chart)
  const pane = chart.addPane()
  pane.setStretchFactor(
    computePaneStretchFactor(
      otherPanesStretch,
      rememberedShare ?? ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE,
      ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE,
    ),
  )

  const fills: RollingVwapDistanceFillSeries = {
    above: createThresholdFillSeries(
      pane,
      sanitized.upperLevelPercent,
      ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
      'above',
      sanitized.thresholdGlow,
    ),
    below: createThresholdFillSeries(
      pane,
      sanitized.lowerLevelPercent,
      ROLLING_VWAP_DISTANCE_BELOW_COLOR,
      'below',
      sanitized.thresholdGlow,
    ),
  }
  // Created after the fills: later series paint on top, so the distance line
  // stays readable above the threshold areas. Its own color is the neutral
  // in-band color; outside the band each point overrides it per point.
  const line = pane.addSeries(LineSeries, {
    color: distanceLineColor(sanitized),
    lineWidth: sanitized.lineWidth,
    lineStyle: lineChartStrokeStyleToChartLineStyle(sanitized.lineStyle),
    priceLineVisible: false,
    lastValueVisible: true,
    // The window badge: lightweight-charts paints a series `title` on the
    // in-pane last-value plate immediately left of the price-axis percent label,
    // the same mechanism an overlay instance's centre uses. It names the pane's
    // own Rolling VWAP window and is presentation only, so it never touches the
    // distance calculation.
    title: windowLabel,
    crosshairMarkerVisible: false,
    pointMarkersVisible: false,
    priceFormat: DISTANCE_PRICE_FORMAT,
    autoscaleInfoProvider: createLevelAutoscaleInfoProvider(sanitized),
  })
  // Pane double-click / empty-space handling resolves the pane by series
  // identity, because the pane index changes as other panes come and go.
  registerChartPaneRoleSeries(chart, 'rolling-vwap-distance', line)

  return {
    pane,
    fills,
    line,
    referenceLines: {
      upper: createLevelPriceLine(line, sanitized.upperLevelPercent, 'Upper'),
      lower: createLevelPriceLine(line, sanitized.lowerLevelPercent, 'Lower'),
    },
    settings: sanitized,
    interval: null,
    windowLabel,
    hasData: false,
  }
}

/**
 * Recolor the already-loaded line points from the current signed levels.
 *
 * RSI re-sends its whole history on a settings change because it also has to
 * recompute the indicator; the distance trace only needs new per-point colors,
 * so this reads the line's own data and never re-derives a Rolling VWAP centre
 * or refetches candles.
 */
export function recolorRollingVwapDistanceLine(
  bundle: RollingVwapDistanceChartPaneBundle,
): void {
  const data = bundle.line.data()
  const points: RollingVwapDistancePoint[] = []
  for (const point of data) {
    if (!('value' in point)) continue
    if (typeof point.time !== 'number' || typeof point.value !== 'number') continue
    points.push({ time: point.time, value: point.value })
  }
  bundle.line.setData(toRollingVwapDistanceLineData(points, bundle.settings))
}

/**
 * Resolve the window badge for the pane's own persisted window and remember the
 * interval it was resolved against.
 *
 * The badge is the line's series `title`, which lightweight-charts paints on
 * the in-pane last-value plate immediately left of the price-axis percent label
 * — the same mechanism an overlay instance's centre uses. An automatic window
 * resolves per interval, so the data path passes the active interval; the
 * settings path passes `null` and this keeps the last known one. One place
 * resolves the text, so both paths agree.
 *
 * Presentation only: it writes no data, derives no centre and changes no
 * viewport. The history path paints only when the text really changed; the
 * settings path carries the text in its own presentation write.
 */
function syncRollingVwapDistanceWindowLabel(
  bundle: RollingVwapDistanceChartPaneBundle,
  interval: CandleInterval | null,
): string {
  if (interval !== null) bundle.interval = interval
  const windowLabel = rollingVwapDistanceWindowLabel(bundle.settings, bundle.interval)
  bundle.windowLabel = windowLabel
  return windowLabel
}

/**
 * Apply line + threshold presentation in place. A threshold change only moves
 * each native baseline's `baseValue`, moves its level line and recolors the
 * line's in-memory points; the fill data itself stays exactly as it is, so no
 * centre derivation, candle refetch or viewport reset is needed.
 *
 * The window badge rides along in the same `applyOptions` call, so a Time period
 * change relabels the pane immediately without a second series update. A
 * window-only change does not need the point colors recalculated; only a level
 * edit re-sends the line's own points, because the levels are the only input to
 * the per-point colors.
 */
export function applyRollingVwapDistanceSettings(
  bundle: RollingVwapDistanceChartPaneBundle,
  settings: RollingVwapDistanceSettings,
): void {
  const sanitized = sanitizeRollingVwapDistanceSettings(settings)
  const levelsChanged =
    bundle.settings.upperLevelPercent !== sanitized.upperLevelPercent ||
    bundle.settings.lowerLevelPercent !== sanitized.lowerLevelPercent
  bundle.settings = sanitized
  const windowLabel = syncRollingVwapDistanceWindowLabel(bundle, null)
  bundle.fills.above.applyOptions({
    baseValue: { type: 'price', price: sanitized.upperLevelPercent },
    visible: sanitized.thresholdGlow,
  })
  bundle.fills.below.applyOptions({
    baseValue: { type: 'price', price: sanitized.lowerLevelPercent },
    visible: sanitized.thresholdGlow,
  })
  bundle.line.applyOptions({
    color: distanceLineColor(sanitized),
    lineWidth: sanitized.lineWidth,
    lineStyle: lineChartStrokeStyleToChartLineStyle(sanitized.lineStyle),
    // The pane's own Rolling VWAP window, for the in-pane window badge.
    title: windowLabel,
    // A new provider (not a mutated one) re-runs the pane autoscale with the
    // new levels, so both reference rows stay reachable in the same frame.
    autoscaleInfoProvider: createLevelAutoscaleInfoProvider(sanitized),
  })
  bundle.referenceLines.upper.applyOptions({
    price: sanitized.upperLevelPercent,
    title: 'Upper',
  })
  bundle.referenceLines.lower.applyOptions({
    price: sanitized.lowerLevelPercent,
    title: 'Lower',
  })
  if (bundle.hasData && levelsChanged) recolorRollingVwapDistanceLine(bundle)
}

function toDistancePoint(point: RollingVwapDistancePoint) {
  return { time: point.time as UTCTimestamp, value: point.value }
}

export function setRollingVwapDistanceData(
  bundle: RollingVwapDistanceChartPaneBundle,
  points: readonly RollingVwapDistancePoint[],
): void {
  const fillData = points.map(toDistancePoint)
  bundle.fills.above.setData(fillData)
  bundle.fills.below.setData(fillData)
  bundle.line.setData(toRollingVwapDistanceLineData(points, bundle.settings))
  bundle.hasData = points.length > 0
}

export function clearRollingVwapDistanceData(
  bundle: RollingVwapDistanceChartPaneBundle,
): void {
  // An already-cleared pane has nothing to clear: an unsupported-window live
  // path must not re-send `setData([])` on every tick.
  if (!bundle.hasData) return
  bundle.fills.above.setData([])
  bundle.fills.below.setData([])
  bundle.line.setData([])
  bundle.hasData = false
}

/** Live candles only move the last distance value; history stays untouched. */
export function updateRollingVwapDistanceLiveData(
  bundle: RollingVwapDistanceChartPaneBundle,
  point: RollingVwapDistancePoint | null,
): void {
  if (point === null) return
  const fillPoint = toDistancePoint(point)
  bundle.fills.above.update(fillPoint)
  bundle.fills.below.update(fillPoint)
  bundle.line.update(toRollingVwapDistanceLineDataPoint(point, bundle.settings))
  bundle.hasData = true
}

export type RollingVwapDistanceHistoryResult = {
  points: number
}

/**
 * Centre derivation for this pane. The standard implementation is the shared
 * Rolling VWAP calculation (`computeRollingVwapPointsForSettings`), filtered to
 * the finite positive centres a rendered centre series exposes. Injectable so
 * tests can count derivations and assert the pane derives exactly once per
 * apply.
 */
export type RollingVwapDistanceCenterDerivation = (
  candles: readonly MarketCandle[],
  interval: CandleInterval,
  settings: RollingVwapSettings,
) => readonly RollingVwapCenterPoint[]

/** Shared, never re-implemented: the exact Rolling VWAP centre calculation. */
export const deriveRollingVwapDistanceCenters: RollingVwapDistanceCenterDerivation = (
  candles,
  interval,
  settings,
) => {
  const points = computeRollingVwapPointsForSettings(candles, interval, settings)
  const centers: RollingVwapCenterPoint[] = []
  for (const point of points) {
    const value = point.vwap
    if (value === null || !Number.isFinite(value) || value <= 0) continue
    centers.push({ time: point.time, value })
  }
  return centers
}

export type RollingVwapDistanceHistoryOptions = {
  /** Injectable derivation; defaults to the shared Rolling VWAP calculation. */
  deriveCenters?: RollingVwapDistanceCenterDerivation
}

/**
 * Hydrate the pane from the loaded candles and the pane's own Rolling VWAP
 * centre.
 *
 * The centre is always `computeRollingVwapPointsForSettings` for the pane's
 * persisted window — the same calculation, settings shape and interval
 * compatibility table a Rolling VWAP overlay instance uses. No overlay instance
 * is read, created or required: the pane owns its calculation and renders no
 * second centre series. VWAP is never re-implemented here, and a window the
 * active interval cannot support draws nothing instead of silently computing a
 * different one.
 */
export function applyRollingVwapDistanceHistory(
  bundle: ChartSeriesBundle,
  candles: readonly MarketCandle[],
  options: RollingVwapDistanceHistoryOptions = {},
): RollingVwapDistanceHistoryResult {
  const pane = bundle.rollingVwapDistance
  // Opt-in: without a pane there is no derivation and no series write.
  if (!pane) return { points: 0 }

  const interval = candles.length > 0 ? candles[candles.length - 1].interval : null
  // The badge names the pane's own window for this interval (an automatic window
  // resolves per interval), so an interval change relabels it here — without a
  // reload and without touching the data it is about to write.
  const previousWindowLabel = pane.windowLabel
  const windowLabel = syncRollingVwapDistanceWindowLabel(pane, interval)
  if (windowLabel !== previousWindowLabel) {
    pane.line.applyOptions({ title: windowLabel })
  }
  if (interval === null) {
    clearRollingVwapDistanceData(pane)
    return { points: 0 }
  }
  if (!rollingVwapDistanceWindowCompatibility(pane.settings, interval).supported) {
    clearRollingVwapDistanceData(pane)
    return { points: 0 }
  }

  const centers = (options.deriveCenters ?? deriveRollingVwapDistanceCenters)(
    candles,
    interval,
    pane.settings.windowSettings,
  )
  if (centers.length === 0) {
    // No usable centre: draw nothing. A zero/flat line would be a fabricated value.
    clearRollingVwapDistanceData(pane)
    return { points: 0 }
  }

  const points = computeRollingVwapDistancePoints(candles, centers)
  if (points.length === 0) {
    clearRollingVwapDistanceData(pane)
    return { points: 0 }
  }

  setRollingVwapDistanceData(pane, points)
  return { points: points.length }
}

/**
 * Centre for the live candle, or `null` when the derivation has none for it.
 *
 * The pane derives its own centre, so this costs exactly what one Rolling VWAP
 * instance's own live path costs (`applyRollingVwapLiveFromCandles` also runs
 * the shared calculation per tick). A missing, zero, non-finite or stale centre
 * yields `null` rather than a synthetic value.
 */
function rollingVwapDistanceLiveCenter(
  candles: readonly MarketCandle[],
  lastCandle: MarketCandle,
  settings: RollingVwapSettings,
  derive: RollingVwapDistanceCenterDerivation,
): number | null {
  const centers = derive(candles, lastCandle.interval, settings)
  for (let index = centers.length - 1; index >= 0; index -= 1) {
    const center = centers[index]
    if (center.time !== lastCandle.time) continue
    return Number.isFinite(center.value) && center.value > 0 ? center.value : null
  }
  return null
}

/**
 * Live update: the last distance point only, from the pane's own Rolling VWAP
 * centre. A missing/zero/non-finite/stale centre skips the tick instead of
 * drawing a synthetic point.
 */
export function applyRollingVwapDistanceLive(
  candles: readonly MarketCandle[],
  bundle: ChartSeriesBundle,
  options: RollingVwapDistanceHistoryOptions = {},
): void {
  const pane = bundle.rollingVwapDistance
  if (!pane || candles.length === 0) return
  const lastCandle = candles[candles.length - 1]

  if (!rollingVwapDistanceWindowCompatibility(pane.settings, lastCandle.interval).supported) {
    clearRollingVwapDistanceData(pane)
    return
  }

  const center = rollingVwapDistanceLiveCenter(
    candles,
    lastCandle,
    pane.settings.windowSettings,
    options.deriveCenters ?? deriveRollingVwapDistanceCenters,
  )
  if (center === null) return
  const value = rollingVwapDistanceValue(lastCandle.close, center)
  if (value === null) return
  updateRollingVwapDistanceLiveData(pane, { time: lastCandle.time, value })
}

/**
 * Move a newly created distance pane above a pane that must stay the last one
 * (the Aggregated Liquidations pane with `Position: Bottom`).
 *
 * Only ever moves to a lower index: `chart.addPane()` updates the pane model
 * immediately but creates the pane widgets on the next invalidation frame, and
 * `moveTo` asserts against those widgets, so moving down is the safe direction.
 */
export function moveRollingVwapDistancePaneAbove(
  bundle: RollingVwapDistanceChartPaneBundle,
  paneIndex: number,
): void {
  if (bundle.pane.paneIndex() > paneIndex) {
    bundle.pane.moveTo(paneIndex)
  }
}

/** Share of the plot height the pane occupies right now (for re-add sizing). */
export function rollingVwapDistancePaneHeightShare(
  chart: IChartApi,
  bundle: RollingVwapDistanceChartPaneBundle,
): number | null {
  return paneHeightShare(chart, bundle.pane)
}

/**
 * Remove both threshold fills and the distance line. Removing a pane's last
 * series also removes that pane, while the candle pane and every other overlay
 * stay untouched.
 */
export function removeRollingVwapDistancePane(
  chart: IChartApi,
  bundle: RollingVwapDistanceChartPaneBundle,
): void {
  chart.removeSeries(bundle.fills.above)
  chart.removeSeries(bundle.fills.below)
  unregisterChartPaneRoleSeries(chart, 'rolling-vwap-distance', bundle.line)
  chart.removeSeries(bundle.line)
}
