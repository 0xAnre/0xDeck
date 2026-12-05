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
  type RollingVwapDistancePoint,
  type RollingVwapDistanceSettings,
  type RollingVwapDistanceSourceResolution,
} from './rollingVwapDistance.ts'
import type { RollingVwapInstance } from './rollingVwapInstances.ts'
import type { MarketCandle } from './types.ts'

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
 * Hydrate the pane from the loaded candles and the source instance's existing
 * Rolling VWAP centre series. The centre is read from the series the Rolling
 * VWAP instance already rendered; VWAP is never re-derived here and no value is
 * fabricated when the source is unavailable.
 */
export function applyRollingVwapDistanceHistory(
  bundle: ChartSeriesBundle,
  candles: readonly MarketCandle[],
  instances: readonly RollingVwapInstance[],
): RollingVwapDistanceHistoryResult {
  const pane = bundle.rollingVwapDistance
  if (!pane) return { resolution: null, points: 0 }

  const interval = candles.length > 0 ? candles[candles.length - 1].interval : null
  if (interval === null) {
    clearRollingVwapDistanceData(pane)
    return { resolution: null, points: 0 }
  }

  const resolution = resolveRollingVwapDistanceSource(
    instances,
    pane.settings,
    interval,
  )
  if (!resolution.available) {
    clearRollingVwapDistanceData(pane)
    return { resolution, points: 0 }
  }

  const chartBundle = bundle.rollingVwaps.get(resolution.instance.id)
  const centers = chartBundle ? rollingVwapCenterPoints(chartBundle.center.data()) : []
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
 * Live update: the source centre is patched by its own Rolling VWAP live path
 * before this runs, so the last centre value already belongs to the live candle.
 */
export function applyRollingVwapDistanceLive(
  candles: readonly MarketCandle[],
  bundle: ChartSeriesBundle,
  instances: readonly RollingVwapInstance[],
): void {
  const pane = bundle.rollingVwapDistance
  if (!pane || candles.length === 0) return
  const lastCandle = candles[candles.length - 1]

  const resolution = resolveRollingVwapDistanceSource(
    instances,
    pane.settings,
    lastCandle.interval,
  )
  if (!resolution.available) {
    clearRollingVwapDistanceData(pane)
    return
  }

  const chartBundle = bundle.rollingVwaps.get(resolution.instance.id)
  if (!chartBundle) {
    clearRollingVwapDistanceData(pane)
    return
  }
  // O(1) last centre: the source's live path already patched it this tick.
  const center = chartBundle.lastCenterPoint
  if (
    !center ||
    center.time !== lastCandle.time ||
    !Number.isFinite(center.value) ||
    center.value <= 0
  ) {
    return
  }
  const value = rollingVwapDistanceValue(lastCandle.close, center.value)
  if (value === null) return
  updateRollingVwapDistanceLiveData(pane, { time: lastCandle.time, value })
}

/**
 * Move a newly created distance pane above a pane that must stay last (the
 * Aggregated Liquidations pane with `Position: Bottom`). Same safe direction as
 * the RSI pane: only ever move to a lower index.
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
