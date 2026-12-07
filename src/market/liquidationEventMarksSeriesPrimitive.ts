/**
 * Lightweight Charts series primitive for liquidation event marks (Issue #292).
 *
 * One primitive is attached to the candle series, so the marks always paint in
 * the pane that owns the candles and follow pane reordering, resizing, panning
 * and manual price scales. Marks are drawn **above the candles and below the
 * crosshair** (`zOrder: 'normal'`): they carry no selection, drag, lock or
 * settings double-click target, because they are a data overlay, not an
 * editable chart object.
 *
 * Paint contract (project standard):
 *  - `updateAllViews()` rebuilds the visible model from the current chart state
 *    and never requests a repaint; every coordinate conversion is recomputed
 *    per paint, nothing is cached across frames;
 *  - work is bounded by the visible window: candles and events are sliced by
 *    the chart's own visible time range (binary search) plus one neighbour, so
 *    an off-screen candle or event is never converted, and the loaded history
 *    is never walked per paint;
 *  - `invalidate()` is called once per external change (new events, settings,
 *    visibility) and `detached()` clears every reference so disposal stops
 *    scheduling.
 */
import type { CanvasRenderingTarget2D } from 'fancy-canvas'
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts'
import type {
  AggregatedLiquidationEvent,
  LiquidationSide,
} from './aggregatedLiquidations.ts'
import {
  LIQUIDATION_EVENT_MARK_LABEL_FONT_PX,
  buildLiquidationEventMarks,
  liquidationEventMarkColor,
  type LiquidationEventMark,
  type LiquidationEventMarkCandle,
} from './liquidationEventMarks.ts'
import type { LiquidationEventMarksSettings } from './liquidationEventMarksSettings.ts'
import {
  LIQUIDATION_EVENT_MARKS_LABEL_ROW,
  liquidationEventMarksPaneLabel,
} from './liquidationEventMarksLabel.ts'
import {
  MARKET_STYLE_PALETTE,
  marketStyleColorWithOpacity,
} from './marketStylePalette.ts'
import { paintPaneStatusLabel, type PaneStatusLabel } from './paneStatusLabel.ts'

export type LiquidationEventMarksPrimitiveContext = {
  /**
   * Whole-object visibility. False means zero work: the view keeps no model and
   * paints nothing, and the panel does not hydrate events either.
   */
  enabled: boolean
  settings: LiquidationEventMarksSettings
  /** Id-deduplicated, time-ascending event buffer of the loaded candle range. */
  events: readonly AggregatedLiquidationEvent[]
  /** Loaded candles, ascending by open time. */
  candles: readonly LiquidationEventMarkCandle[]
  intervalDurationSeconds: number
  /**
   * Pane label stating the overlay's data source (Issue #301), composed on every
   * paint like the price-level profiles' labels. Defaults to
   * `liquidationEventMarksPaneLabel()`, so the production path can never paint a
   * label naming a different venue.
   */
  label?: () => PaneStatusLabel
}

export type LiquidationEventMarksPrimitiveStats = {
  visibleCandles: number
  visibleEvents: number
  marks: number
  labels: number
}

const EMPTY_STATS: LiquidationEventMarksPrimitiveStats = {
  visibleCandles: 0,
  visibleEvents: 0,
  marks: 0,
  labels: 0,
}

const LABEL_TEXT_OPACITY_PERCENT = 90
/** Fallback when the chart has no theme text color configured. */
const FALLBACK_LABEL_TEXT_COLOR = MARKET_STYLE_PALETTE.light

function resolveLabelTextColor(chart: IChartApi): string {
  const textColor = chart.options().layout?.textColor
  return typeof textColor === 'string' && textColor.trim() !== ''
    ? textColor
    : FALLBACK_LABEL_TEXT_COLOR
}

function numericTime(time: Time | null | undefined): number | null {
  return typeof time === 'number' && Number.isFinite(time) ? time : null
}

/** The only two inputs of a mark's fill colour. */
function liquidationEventMarkFillStyleKey(
  side: LiquidationSide,
  opacityPercent: number,
): string {
  return `${side}:${opacityPercent}`
}

/**
 * Resolve the fill colour of every mark, once per distinct
 * `(side, opacityPercent)` pair.
 *
 * `marketStyleColorWithOpacity` builds a new `rgba()` string on every call, so
 * a dense visible window used to pay one call and one allocation per mark
 * (26 000 of each per paint; PE measured 9.2–24.8 ms). The pair space is only
 * two sides × the 55–100 % opacity channel, so the string is resolved once and
 * the same value is reused for every mark in that pair. The returned array is
 * index-aligned with `marks`, so the paint loop stays a plain walk.
 */
export function resolveLiquidationEventMarkFillStyles(
  marks: readonly LiquidationEventMark[],
  resolve: (mark: LiquidationEventMark) => string,
): string[] {
  const styles: string[] = new Array(marks.length)
  const resolvedByPair = new Map<string, string>()
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index]
    const key = liquidationEventMarkFillStyleKey(mark.side, mark.opacityPercent)
    let style = resolvedByPair.get(key)
    if (style === undefined) {
      style = resolve(mark)
      resolvedByPair.set(key, style)
    }
    styles[index] = style
  }
  return styles
}

/** Candle pane plot width (pane width minus both price scales) in CSS px. */
export function resolveLiquidationEventMarksPlotWidth(
  chart: IChartApi,
  series: ISeriesApi<SeriesType, Time>,
): number | null {
  const pane = series.getPane()
  let element: HTMLElement | null
  try {
    element = pane.getHTMLElement()
  } catch {
    element = null
  }
  const totalWidth =
    element && element.clientWidth > 0 ? element.clientWidth : chart.timeScale().width()
  if (!Number.isFinite(totalWidth) || totalWidth <= 0) return null
  let rightWidth: number
  try {
    rightWidth = series.priceScale().width()
  } catch {
    rightWidth = 0
  }
  let leftWidth: number
  try {
    leftWidth = chart.priceScale('left').width()
  } catch {
    leftWidth = 0
  }
  const plotWidth = totalWidth - rightWidth - leftWidth
  if (!Number.isFinite(plotWidth) || plotWidth <= 0) return null
  return plotWidth
}

function lowerBoundCandleTime(
  candles: readonly LiquidationEventMarkCandle[],
  time: number,
): number {
  let low = 0
  let high = candles.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (candles[mid].time < time) low = mid + 1
    else high = mid
  }
  return low
}

function upperBoundCandleTime(
  candles: readonly LiquidationEventMarkCandle[],
  time: number,
): number {
  let low = 0
  let high = candles.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (candles[mid].time <= time) low = mid + 1
    else high = mid
  }
  return low
}

/**
 * Candles intersecting `[fromTime, toTime]` plus one neighbour each side.
 *
 * The neighbours keep the first/last visible bar's mark and label geometry exact
 * when a label extends past the pane edge; nothing further is ever converted.
 */
export function sliceLiquidationEventMarkCandles(
  candles: readonly LiquidationEventMarkCandle[],
  fromTime: number,
  toTime: number,
): LiquidationEventMarkCandle[] {
  if (candles.length === 0) return []
  const firstVisible = Math.max(0, lowerBoundCandleTime(candles, fromTime) - 1)
  const afterLast = Math.min(candles.length, upperBoundCandleTime(candles, toTime) + 1)
  if (afterLast <= firstVisible) return []
  return candles.slice(firstVisible, afterLast)
}

/**
 * Events whose trade time falls inside the sliced candle window.
 *
 * Events are ascending, so two binary searches give the visible run; the whole
 * retained buffer is never scanned.
 */
export function sliceLiquidationEventMarkEvents(
  events: readonly AggregatedLiquidationEvent[],
  fromTimeMs: number,
  toTimeMs: number,
): AggregatedLiquidationEvent[] {
  if (events.length === 0 || toTimeMs <= fromTimeMs) return []
  let low = 0
  let high = events.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (events[mid].tradeTime < fromTimeMs) low = mid + 1
    else high = mid
  }
  const start = low
  low = start
  high = events.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (events[mid].tradeTime <= toTimeMs) low = mid + 1
    else high = mid
  }
  const end = low
  if (end <= start) return []
  return events.slice(start, end)
}

export type LiquidationEventMarksGeometry = {
  marks: LiquidationEventMark[]
  plotWidth: number
  stats: LiquidationEventMarksPrimitiveStats
}

/**
 * Rebuild the visible marks from the chart's live conversions.
 *
 * Shared by the pane view and the panel's hover hit test, so the marks the
 * pointer explains are exactly the marks that were painted. Returns `null` when
 * the object is disabled or the pane has no usable plot area.
 */
export function resolveLiquidationEventMarksGeometry(params: {
  chart: IChartApi
  series: ISeriesApi<SeriesType, Time>
  context: LiquidationEventMarksPrimitiveContext
}): LiquidationEventMarksGeometry | null {
  const { chart, series, context } = params
  if (!context.enabled) return null
  const timeScale = chart.timeScale()
  const range = timeScale.getVisibleRange()
  const fromTime = numericTime(range?.from)
  const toTime = numericTime(range?.to)
  if (fromTime === null || toTime === null) return null
  const plotWidth = resolveLiquidationEventMarksPlotWidth(chart, series)
  if (plotWidth === null) return null
  const barSpacing = timeScale.options().barSpacing
  if (!Number.isFinite(barSpacing) || barSpacing <= 0) return null
  if (!Number.isFinite(context.intervalDurationSeconds) || context.intervalDurationSeconds <= 0) {
    return null
  }

  const candles = sliceLiquidationEventMarkCandles(context.candles, fromTime, toTime)
  if (candles.length === 0) {
    return { marks: [], plotWidth, stats: EMPTY_STATS }
  }
  const windowFromMs = Math.min(candles[0].time, fromTime) * 1000
  const windowToMs =
    (Math.max(candles[candles.length - 1].time, toTime) +
      context.intervalDurationSeconds) *
    1000
  const events = sliceLiquidationEventMarkEvents(
    context.events,
    windowFromMs,
    windowToMs,
  )

  const marks = buildLiquidationEventMarks({
    events,
    candles,
    settings: context.settings,
    intervalDurationSeconds: context.intervalDurationSeconds,
    barSpacing,
    plotWidth,
    priceToY: (price) => series.priceToCoordinate(price),
    timeToX: (time) => timeScale.timeToCoordinate(time as UTCTimestamp),
  })
  let labels = 0
  for (const mark of marks) {
    if (mark.label !== null) labels += 1
  }
  return {
    marks,
    plotWidth,
    stats: {
      visibleCandles: candles.length,
      visibleEvents: events.length,
      marks: marks.length,
      labels,
    },
  }
}

class LiquidationEventMarksRenderer implements IPrimitivePaneRenderer {
  private readonly _marks: readonly LiquidationEventMark[]
  private readonly _labelColor: string
  private readonly _paneLabel: PaneStatusLabel | null

  constructor(
    marks: readonly LiquidationEventMark[],
    labelColor: string,
    paneLabel: PaneStatusLabel | null,
  ) {
    this._marks = marks
    this._labelColor = labelColor
    this._paneLabel = paneLabel
  }

  draw(target: CanvasRenderingTarget2D): void {
    if (this._marks.length > 0) this._drawMarks(target)
    const paneLabel = this._paneLabel
    if (paneLabel === null) return
    // The source label is painted even when the visible window holds no event:
    // an empty window must still read as the Binance-sourced overlay it is (Issue
    // #301), and it goes through the shared pane-label painter so it states its
    // feed with the same font, insets and source-token degradation as every pane.
    target.useBitmapCoordinateSpace((scope) => {
      paintPaneStatusLabel({
        context: scope.context,
        horizontalPixelRatio: scope.horizontalPixelRatio,
        verticalPixelRatio: scope.verticalPixelRatio,
        bitmapWidth: scope.bitmapSize.width,
        label: paneLabel,
        row: LIQUIDATION_EVENT_MARKS_LABEL_ROW,
      })
    })
  }

  private _drawMarks(target: CanvasRenderingTarget2D): void {
    // Marks are crisp geometry: bitmap space, integer pixels, ×DPR widths.
    target.useBitmapCoordinateSpace((scope) => {
      const { context, horizontalPixelRatio, verticalPixelRatio, bitmapSize } = scope
      // Colour strings are resolved once per (side, opacity) pair, not per mark.
      const fillStyles = resolveLiquidationEventMarkFillStyles(this._marks, (mark) =>
        marketStyleColorWithOpacity(
          liquidationEventMarkColor(mark.side),
          mark.opacityPercent,
        ),
      )
      context.save()
      context.beginPath()
      context.rect(0, 0, bitmapSize.width, bitmapSize.height)
      context.clip()

      for (let index = 0; index < this._marks.length; index += 1) {
        const mark = this._marks[index]
        const left = Math.round((mark.centerX - mark.lengthPx / 2) * horizontalPixelRatio)
        const width = Math.max(1, Math.round(mark.lengthPx * horizontalPixelRatio))
        const top = Math.round((mark.y - mark.thicknessPx / 2) * verticalPixelRatio)
        const height = Math.max(1, Math.round(mark.thicknessPx * verticalPixelRatio))
        context.fillStyle = fillStyles[index]
        context.fillRect(left, top, width, height)
      }

      context.restore()
    })

    // Labels are text: CSS-pixel space, never scaled by DPR.
    const hasLabel = this._marks.some((mark) => mark.label !== null)
    if (!hasLabel) return
    target.useMediaCoordinateSpace((scope) => {
      const { context } = scope
      context.save()
      context.font = `${LIQUIDATION_EVENT_MARK_LABEL_FONT_PX}px system-ui, sans-serif`
      context.textBaseline = 'top'
      // Labels take the theme's chart text color, so the cream theme stays
      // readable instead of painting a light gray on a light background.
      context.fillStyle = marketStyleColorWithOpacity(
        this._labelColor,
        LABEL_TEXT_OPACITY_PERCENT,
      )
      for (const mark of this._marks) {
        const label = mark.label
        if (label === null) continue
        context.textAlign = label.align
        context.fillText(label.text, label.x, label.y)
      }
      context.restore()
    })
  }
}

class LiquidationEventMarksPaneView implements IPrimitivePaneView {
  private readonly _getChart: () => IChartApi | null
  private readonly _getSeries: () => ISeriesApi<SeriesType, Time> | null
  private readonly _getContext: () => LiquidationEventMarksPrimitiveContext
  private readonly _onStats: (stats: LiquidationEventMarksPrimitiveStats) => void
  private _marks: readonly LiquidationEventMark[] = []
  private _labelColor: string = FALLBACK_LABEL_TEXT_COLOR
  private _paneLabel: PaneStatusLabel | null = null

  constructor(
    getChart: () => IChartApi | null,
    getSeries: () => ISeriesApi<SeriesType, Time> | null,
    getContext: () => LiquidationEventMarksPrimitiveContext,
    onStats: (stats: LiquidationEventMarksPrimitiveStats) => void,
  ) {
    this._getChart = getChart
    this._getSeries = getSeries
    this._getContext = getContext
    this._onStats = onStats
  }

  zOrder(): 'normal' {
    return 'normal'
  }

  update(): void {
    const chart = this._getChart()
    const series = this._getSeries()
    if (!chart || !series) {
      this._marks = []
      this._paneLabel = null
      this._onStats(EMPTY_STATS)
      return
    }
    const context = this._getContext()
    const geometry = resolveLiquidationEventMarksGeometry({ chart, series, context })
    if (geometry === null) {
      this._marks = []
      this._paneLabel = null
      this._onStats(EMPTY_STATS)
      return
    }
    this._marks = geometry.marks
    // Composed on every paint, from the current chart state, exactly like the
    // price-level profiles: nothing about the source is cached across frames.
    this._paneLabel = context.enabled
      ? (context.label ?? liquidationEventMarksPaneLabel)()
      : null
    this._labelColor = resolveLabelTextColor(chart)
    this._onStats(geometry.stats)
  }

  renderer(): IPrimitivePaneRenderer | null {
    if (this._marks.length === 0 && this._paneLabel === null) return null
    return new LiquidationEventMarksRenderer(
      this._marks,
      this._labelColor,
      this._paneLabel,
    )
  }
}

export class LiquidationEventMarksSeriesPrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApi | null = null
  private _series: ISeriesApi<SeriesType, Time> | null = null
  private _requestUpdate: (() => void) | null = null
  private _getContext: () => LiquidationEventMarksPrimitiveContext
  private _stats: LiquidationEventMarksPrimitiveStats = EMPTY_STATS
  private readonly _view: LiquidationEventMarksPaneView

  constructor(getContext: () => LiquidationEventMarksPrimitiveContext) {
    this._getContext = getContext
    this._view = new LiquidationEventMarksPaneView(
      () => this._chart,
      () => this._series,
      () => this._getContext(),
      (stats) => {
        this._stats = stats
      },
    )
  }

  setContextProvider(getContext: () => LiquidationEventMarksPrimitiveContext): void {
    this._getContext = getContext
    this.invalidate()
  }

  /** Diagnostics for the visible-window bound and the redraw counting tests. */
  stats(): LiquidationEventMarksPrimitiveStats {
    return this._stats
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this._view]
  }

  updateAllViews(): void {
    this._view.update()
  }

  /** Explicit data/style/visibility change: one request per change. */
  invalidate(): void {
    this._requestUpdate?.()
  }

  attached(param: {
    chart: IChartApi
    series: ISeriesApi<SeriesType, Time>
    requestUpdate: () => void
  }): void {
    this._chart = param.chart
    this._series = param.series
    this._requestUpdate = param.requestUpdate
    this.invalidate()
  }

  detached(): void {
    this._chart = null
    this._series = null
    this._requestUpdate = null
    this._stats = EMPTY_STATS
  }
}

export function attachLiquidationEventMarksSeriesPrimitive(
  series: ISeriesApi<'Candlestick', Time>,
  getContext: () => LiquidationEventMarksPrimitiveContext,
): {
  primitive: LiquidationEventMarksSeriesPrimitive
  dispose: () => void
  update: () => void
} {
  const primitive = new LiquidationEventMarksSeriesPrimitive(getContext)
  series.attachPrimitive(primitive)
  return {
    primitive,
    update: () => primitive.invalidate(),
    dispose: () => {
      series.detachPrimitive(primitive)
      primitive.detached()
    },
  }
}
