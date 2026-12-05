import {
  HistogramSeries,
  LineSeries,
  LineStyle,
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
  ROLLING_VWAP_DISTANCE_HISTOGRAM_OPACITY_PERCENT,
  ROLLING_VWAP_DISTANCE_NEUTRAL_COLOR,
  rollingVwapDistanceHistogramColor,
  rollingVwapDistanceReferenceLineColor,
  rollingVwapDistanceValue,
  resolveRollingVwapDistanceSource,
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapCenterPoint,
  type RollingVwapDistanceAvailableSource,
  type RollingVwapDistancePoint,
  type RollingVwapDistanceSettings,
  type RollingVwapDistanceSourceResolution,
} from './rollingVwapDistance.ts'
import type { RollingVwapInstance } from './rollingVwapInstances.ts'
import {
  computeRollingVwapPointsForSettings,
  type RollingVwapSettings,
} from './rollingVwapSettings.ts'
import type { CandleInterval, MarketCandle } from './types.ts'

/**
 * Rolling VWAP distance lives in its own native pane below the candles: one
 * histogram (same distance, from zero) plus one line (the absolute distance),
 * both native series. The pane is created with `chart.addPane()` and removed
 * through `chart.removeSeries` (its last series drops the pane), so nothing
 * here depends on pane indices.
 */

/** Default share of the plot height, matching the RSI pane's relative sizing. */
export const ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE = 0.2

/** Percent-formatted price scale and last-value label for the distance pane. */
const DISTANCE_PRICE_FORMAT = {
  type: 'custom' as const,
  formatter: (price: number) => `${price.toFixed(2)}%`,
  minMove: 0.01,
}

/** Reference line title/axis label for one threshold. */
export function rollingVwapDistanceThresholdLabel(thresholdPercent: number): string {
  return `${thresholdPercent}%`
}

export type RollingVwapDistanceChartPaneBundle = {
  pane: IPaneApi<Time>
  /** Histogram is created first so the distance line paints above it. */
  histogram: ISeriesApi<'Histogram'>
  line: ISeriesApi<'Line'>
  referenceLine: IPriceLine
  settings: RollingVwapDistanceSettings
  /**
   * Last source resolution this pane applied (`null` before the first hydrate).
   * Published on the chart container for browser verification only; it never
   * changes rendering.
   */
  lastResolution: RollingVwapDistanceSourceResolution | null
}

function distanceLineColor(settings: RollingVwapDistanceSettings): string {
  return marketStyleColorWithOpacity(settings.lineColor, settings.lineOpacity)
}

function histogramBaseColor(): string {
  return marketStyleColorWithOpacity(
    ROLLING_VWAP_DISTANCE_NEUTRAL_COLOR,
    ROLLING_VWAP_DISTANCE_HISTOGRAM_OPACITY_PERCENT,
  )
}

function createReferenceLine(
  line: ISeriesApi<'Line'>,
  thresholdPercent: number,
): IPriceLine {
  return line.createPriceLine({
    price: thresholdPercent,
    color: rollingVwapDistanceReferenceLineColor(),
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    axisLabelVisible: true,
    // The axis label already prints the formatted threshold value; a constant
    // title names it once instead of duplicating "5% 5.00%".
    title: 'Threshold',
  })
}

export function createRollingVwapDistanceChartPane(
  chart: IChartApi,
  settings: RollingVwapDistanceSettings,
  rememberedShare: number | null = null,
): RollingVwapDistanceChartPaneBundle {
  const sanitized = sanitizeRollingVwapDistanceSettings(settings)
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

  const histogram = pane.addSeries(HistogramSeries, {
    base: 0,
    color: histogramBaseColor(),
    priceLineVisible: false,
    lastValueVisible: false,
    priceFormat: DISTANCE_PRICE_FORMAT,
  })
  // Created after the histogram: later series paint on top, so the distance
  // line stays readable where the bars reach it.
  const line = pane.addSeries(LineSeries, {
    color: distanceLineColor(sanitized),
    lineWidth: sanitized.lineWidth,
    lineStyle: lineChartStrokeStyleToChartLineStyle(sanitized.lineStyle),
    priceLineVisible: false,
    lastValueVisible: true,
    crosshairMarkerVisible: false,
    pointMarkersVisible: false,
    priceFormat: DISTANCE_PRICE_FORMAT,
  })
  // Pane double-click / empty-space handling resolves the pane by series
  // identity, because the pane index changes as other panes come and go.
  registerChartPaneRoleSeries(chart, 'rolling-vwap-distance', line)

  return {
    pane,
    histogram,
    line,
    referenceLine: createReferenceLine(line, sanitized.thresholdPercent),
    settings: sanitized,
    lastResolution: null,
  }
}

/**
 * Apply line+threshold presentation in place. The histogram is recoloured by
 * re-sending its data (its colours are per point), which callers do through
 * `applyRollingVwapDistanceHistory` after this.
 */
export function applyRollingVwapDistanceSettings(
  bundle: RollingVwapDistanceChartPaneBundle,
  settings: RollingVwapDistanceSettings,
): void {
  const sanitized = sanitizeRollingVwapDistanceSettings(settings)
  bundle.settings = sanitized
  bundle.histogram.applyOptions({ color: histogramBaseColor() })
  bundle.line.applyOptions({
    color: distanceLineColor(sanitized),
    lineWidth: sanitized.lineWidth,
    lineStyle: lineChartStrokeStyleToChartLineStyle(sanitized.lineStyle),
  })
  bundle.referenceLine.applyOptions({
    price: sanitized.thresholdPercent,
    title: 'Threshold',
  })
}

function toHistogramPoint(
  point: RollingVwapDistancePoint,
  thresholdPercent: number,
) {
  return {
    time: point.time as UTCTimestamp,
    value: point.value,
    color: rollingVwapDistanceHistogramColor(point.value, thresholdPercent),
  }
}

function toLinePoint(point: RollingVwapDistancePoint) {
  return { time: point.time as UTCTimestamp, value: point.value }
}

export function setRollingVwapDistanceData(
  bundle: RollingVwapDistanceChartPaneBundle,
  points: readonly RollingVwapDistancePoint[],
): void {
  const threshold = bundle.settings.thresholdPercent
  bundle.histogram.setData(points.map((point) => toHistogramPoint(point, threshold)))
  bundle.line.setData(points.map(toLinePoint))
}

export function clearRollingVwapDistanceData(
  bundle: RollingVwapDistanceChartPaneBundle,
): void {
  bundle.histogram.setData([])
  bundle.line.setData([])
}

/** Live candles only move the last distance value; history stays untouched. */
export function updateRollingVwapDistanceLiveData(
  bundle: RollingVwapDistanceChartPaneBundle,
  point: RollingVwapDistancePoint | null,
): void {
  if (point === null) return
  bundle.histogram.update(
    toHistogramPoint(point, bundle.settings.thresholdPercent),
  )
  bundle.line.update(toLinePoint(point))
}

/** Finite, positive centre values only; whitespace points are skipped. */
export function rollingVwapCenterPoints(
  data: readonly { time: Time; value?: number }[],
): { time: number; value: number }[] {
  const points: { time: number; value: number }[] = []
  for (const point of data) {
    if (typeof point.time !== 'number') continue
    const value = point.value
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    points.push({ time: point.time, value })
  }
  return points
}

export type RollingVwapDistanceHistoryResult = {
  resolution: RollingVwapDistanceSourceResolution | null
  points: number
}

/**
 * Centre derivation for the on-demand fallback. The standard implementation is
 * the shared Rolling VWAP calculation (`computeRollingVwapPointsForSettings`),
 * filtered to the finite positive centres a rendered centre series exposes.
 * Injectable so tests can count derivations and assert the pane derives only
 * when it must.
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
 * Centre values for the history apply: the source instance's rendered centre
 * series when it holds data (no second derivation), otherwise the shared
 * calculation for the resolved settings. That covers the Automatic standard
 * window and a resolved instance that has no rendered series yet.
 */
function rollingVwapDistanceHistoryCenters(
  bundle: ChartSeriesBundle,
  candles: readonly MarketCandle[],
  interval: CandleInterval,
  resolution: RollingVwapDistanceAvailableSource,
  derive: RollingVwapDistanceCenterDerivation,
): RollingVwapCenterPoint[] {
  if (resolution.sourceKind === 'instance') {
    const chartBundle = bundle.rollingVwaps.get(resolution.instance.id)
    const rendered = chartBundle ? chartBundle.center.data() : []
    if (rendered.length > 0) {
      // The instance already computed this centre for its own native series.
      return rollingVwapCenterPoints(rendered)
    }
  }
  return [...derive(candles, interval, resolution.settings)]
}

/**
 * Hydrate the pane from the loaded candles and the resolved Rolling VWAP centre.
 *
 * The centre is the source instance's already-rendered series when available and
 * otherwise the shared `computeRollingVwapPointsForSettings` result for the
 * resolved settings — the Automatic standard window when the panel has no
 * instance. VWAP is never re-implemented here and no value is fabricated when
 * the source is unavailable.
 */
export function applyRollingVwapDistanceHistory(
  bundle: ChartSeriesBundle,
  candles: readonly MarketCandle[],
  instances: readonly RollingVwapInstance[],
  options: RollingVwapDistanceHistoryOptions = {},
): RollingVwapDistanceHistoryResult {
  const pane = bundle.rollingVwapDistance
  // Opt-in: without a pane there is no source read, no derivation, no write.
  if (!pane) return { resolution: null, points: 0 }

  const interval = candles.length > 0 ? candles[candles.length - 1].interval : null
  if (interval === null) {
    pane.lastResolution = null
    clearRollingVwapDistanceData(pane)
    return { resolution: null, points: 0 }
  }

  const resolution = resolveRollingVwapDistanceSource(
    instances,
    pane.settings,
    interval,
  )
  pane.lastResolution = resolution
  if (!resolution.available) {
    clearRollingVwapDistanceData(pane)
    return { resolution, points: 0 }
  }

  const centers = rollingVwapDistanceHistoryCenters(
    bundle,
    candles,
    interval,
    resolution,
    options.deriveCenters ?? deriveRollingVwapDistanceCenters,
  )
  if (centers.length === 0) {
    // No source data: draw nothing. A zero/flat line would be a fabricated value.
    clearRollingVwapDistanceData(pane)
    return { resolution, points: 0 }
  }

  const points = computeRollingVwapDistancePoints(candles, centers)
  if (points.length === 0) {
    clearRollingVwapDistanceData(pane)
    return { resolution, points: 0 }
  }

  setRollingVwapDistanceData(pane, points)
  return { resolution, points: points.length }
}

/**
 * Centre for the live candle, or `null` when the source has none.
 *
 * A rendered source instance patches its own `lastCenterPoint` in O(1) before
 * this runs, so the live path never copies the centre series. The on-demand
 * paths derive exactly what one Rolling VWAP instance derives per tick.
 */
function rollingVwapDistanceLiveCenter(
  bundle: ChartSeriesBundle,
  candles: readonly MarketCandle[],
  lastCandle: MarketCandle,
  resolution: RollingVwapDistanceAvailableSource,
  derive: RollingVwapDistanceCenterDerivation,
): number | null {
  if (resolution.sourceKind === 'instance') {
    const chartBundle = bundle.rollingVwaps.get(resolution.instance.id)
    if (chartBundle) {
      const center = chartBundle.lastCenterPoint
      if (
        !center ||
        center.time !== lastCandle.time ||
        !Number.isFinite(center.value) ||
        center.value <= 0
      ) {
        return null
      }
      return center.value
    }
  }
  const centers = derive(candles, lastCandle.interval, resolution.settings)
  for (let index = centers.length - 1; index >= 0; index -= 1) {
    const center = centers[index]
    if (center.time !== lastCandle.time) continue
    return Number.isFinite(center.value) && center.value > 0 ? center.value : null
  }
  return null
}

/**
 * Live update: the last distance point only. A rendered source centre was
 * patched by its own Rolling VWAP live path; the on-demand paths derive the
 * same single last centre. A missing/zero/non-finite centre skips the tick
 * instead of drawing a synthetic point.
 */
export function applyRollingVwapDistanceLive(
  candles: readonly MarketCandle[],
  bundle: ChartSeriesBundle,
  instances: readonly RollingVwapInstance[],
  options: RollingVwapDistanceHistoryOptions = {},
): void {
  const pane = bundle.rollingVwapDistance
  if (!pane || candles.length === 0) return
  const lastCandle = candles[candles.length - 1]

  const resolution = resolveRollingVwapDistanceSource(
    instances,
    pane.settings,
    lastCandle.interval,
  )
  pane.lastResolution = resolution
  if (!resolution.available) {
    clearRollingVwapDistanceData(pane)
    return
  }

  const center = rollingVwapDistanceLiveCenter(
    bundle,
    candles,
    lastCandle,
    resolution,
    options.deriveCenters ?? deriveRollingVwapDistanceCenters,
  )
  if (center === null) return
  const value = rollingVwapDistanceValue(lastCandle.close, center)
  if (value === null) return
  updateRollingVwapDistanceLiveData(pane, { time: lastCandle.time, value })
}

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
 * Remove both native series. Removing a pane's last series also removes that
 * pane, while the candle pane and every other overlay stay untouched.
 */
export function removeRollingVwapDistancePane(
  chart: IChartApi,
  bundle: RollingVwapDistanceChartPaneBundle,
): void {
  chart.removeSeries(bundle.histogram)
  unregisterChartPaneRoleSeries(chart, 'rolling-vwap-distance', bundle.line)
  chart.removeSeries(bundle.line)
}
