import {
  CandlestickSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import type { AggregatedLiquidationEvent } from '../../src/market/aggregatedLiquidations.ts'
import {
  DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
  type LiquidationEventMarksSettings,
} from '../../src/market/liquidationEventMarksSettings.ts'
import {
  LiquidationEventMarksSeriesPrimitive,
  type LiquidationEventMarksPrimitiveContext,
} from '../../src/market/liquidationEventMarksSeriesPrimitive.ts'
import { liquidationEventMarksPaneLabel } from '../../src/market/liquidationEventMarksLabel.ts'

/**
 * Real installed-lightweight-charts (5.2.x) harness for the liquidation event
 * marks primitive (Issue #292).
 *
 * It imports the production primitive and seeds a real candlestick series, then
 * counts `requestUpdate()` callbacks, library `updateAllViews()` passes and real
 * canvas fills/texts per animation frame. The spec asserts counters and pixel
 * geometry; the harness itself asserts nothing and never measures time.
 *
 * Every mark is painted at its **raw** Binance execution price (Issue #301), so
 * the harness exposes `priceToY`/`candleCenterX` and the spec maps each seeded
 * event to the exact pixel it must occupy, including the two seeded prices that
 * fall outside their candle's `low…high` band.
 */

type MarkFill = {
  style: string
  x: number
  y: number
  w: number
  h: number
  frame: number
}

type Harness = {
  create: () => void
  resetCounters: () => void
  stats: () => {
    requestUpdates: number
    viewUpdates: number
    frames: number
    fillCount: number
    textCount: number
    markFills: number
    plotWidth: number
    barSpacing: number
    eventCount: number
    markCount: number
    labelCount: number
  }
  lastFrameMarkFills: () => MarkFill[]
  lastFrameTexts: () => Array<{ text: string; x: number; y: number }>
  lastFramePaneLabels: () => Array<{ text: string; x: number; y: number }>
  setSettings: (patch: Partial<LiquidationEventMarksSettings>) => void
  setEnabled: (enabled: boolean) => void
  setEvents: (events: AggregatedLiquidationEvent[]) => void
  bands: () => Array<{
    time: number
    centerX: number
    lowY: number
    highY: number
  }>
  /** CSS-pixel y of a raw price on the chart's own price scale. */
  priceToY: (price: number) => number | null
  /** CSS-pixel x of a candle's centre. */
  candleCenterX: (index: number) => number | null
  barSpacing: () => number
  panLogical: (from: number, to: number) => void
  dispose: () => void
}

declare global {
  interface Window {
    __liquidationEventMarksHarness: Harness
  }
}

const START = 1_700_000_000
const BAR_SECONDS = 60
const BAR_COUNT = 30

let chart: IChartApi | null = null
let series: ISeriesApi<'Candlestick', Time> | null = null
let primitive: LiquidationEventMarksSeriesPrimitive | null = null

let frames = 0
let requestUpdates = 0
let viewUpdates = 0
let fills: MarkFill[] = []
let texts: Array<{ text: string; x: number; y: number; frame: number }> = []
let paneLabels: Array<{ text: string; x: number; y: number; frame: number }> = []

const originalRequestAnimationFrame = window.requestAnimationFrame.bind(window)
window.requestAnimationFrame = (callback: FrameRequestCallback) => {
  return originalRequestAnimationFrame((time) => {
    frames += 1
    callback(time)
  })
}

/** Fill/text records from the primitive use the semantic pair or palette text. */
function isMarkStyle(style: string): boolean {
  // 100% opacity folds to the exact semantic hex, every lower value to rgba.
  const normalized = style.trim().toUpperCase()
  return (
    normalized === '#EF4444' ||
    normalized === '#22C55E' ||
    style.startsWith('rgba(239, 68, 68,') ||
    style.startsWith('rgba(34, 197, 94,')
  )
}

const originalFillRect = CanvasRenderingContext2D.prototype.fillRect
CanvasRenderingContext2D.prototype.fillRect = function (
  this: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const style = String(this.fillStyle)
  if (isMarkStyle(style)) {
    const canvas = this.canvas
    const ratio = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1
    fills.push({
      style,
      x: x / ratio,
      y: y / ratio,
      w: w / ratio,
      h: h / ratio,
      frame: frames,
    })
  }
  return originalFillRect.call(this, x, y, w, h)
}

const originalFillText = CanvasRenderingContext2D.prototype.fillText
const PANE_LABEL_TEXT = liquidationEventMarksPaneLabel().text
CanvasRenderingContext2D.prototype.fillText = function (
  this: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth?: number,
) {
  // Only the primitive's persistent value labels start with `$`; the chart's
  // own axis/crosshair text is irrelevant to this harness. The overlay's own
  // source label is recorded separately, so the value-label assertions stay
  // value-label assertions.
  if (text.startsWith('$')) texts.push({ text, x, y, frame: frames })
  if (text === PANE_LABEL_TEXT) paneLabels.push({ text, x, y, frame: frames })
  return originalFillText.call(this, text, x, y, maxWidth)
}

type CandleRow = {
  time: UTCTimestamp
  open: number
  high: number
  low: number
  close: number
}

const CANDLES: CandleRow[] = Array.from({ length: BAR_COUNT }, (_, index) => {
  const open = 110 + (index % 7) * 5
  const close = open + ((index % 3) - 1) * 8
  // A strictly varying, open/close-enclosing band makes a raw-price placement
  // error visible: a clamped mark would land on the band edge instead.
  return {
    time: (START + index * BAR_SECONDS) as UTCTimestamp,
    open,
    close,
    high: Math.max(open, close) + 4 + index * 0.5,
    low: Math.min(open, close) - 4 - index * 0.5,
  }
})

function candleData(): CandleRow[] {
  return CANDLES
}

function candleLow(index: number): number {
  return CANDLES[index].low
}

function candleHigh(index: number): number {
  return CANDLES[index].high
}

function seedEvents(): AggregatedLiquidationEvent[] {
  const make = (
    id: string,
    side: 'long' | 'short',
    notional: number,
    tradeTimeSeconds: number,
    price: number,
  ): AggregatedLiquidationEvent => ({
    id,
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side,
    price,
    quantity: notional / price,
    notional,
    time: (tradeTimeSeconds + 1) * 1000,
    tradeTime: tradeTimeSeconds * 1000,
  })
  return [
    // Above the candle high and below the low: both keep their raw price, which
    // is what a Hyperliquid chart's basis can do to a Binance event (Issue #301).
    make('above-band', 'long', 100_000, START + 2 * BAR_SECONDS + 10, 500),
    make('below-band', 'short', 300_000, START + 5 * BAR_SECONDS + 10, 1),
    // Inside its own candle band; above the default label threshold.
    make('inside', 'long', 6_000_000, START + 12 * BAR_SECONDS + 10, 135),
    // A second labelled event on a later candle.
    make('labelled', 'short', 50_000_000, START + 20 * BAR_SECONDS + 10, 140),
  ]
}

let context: LiquidationEventMarksPrimitiveContext = {
  enabled: true,
  settings: { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS },
  events: seedEvents(),
  candles: [],
  intervalDurationSeconds: BAR_SECONDS,
}

function lastMarkFrame(): number {
  let last = -1
  for (const fill of fills) if (fill.frame > last) last = fill.frame
  return last
}

const harness: Harness = {
  create() {
    const container = document.getElementById('chart')
    if (!container) throw new Error('missing chart container')
    chart = createChart(container, {
      width: 820,
      height: 420,
      layout: {
        background: { color: '#111111' },
        textColor: '#d4d4d4',
      },
      timeScale: { barSpacing: 22 },
      rightPriceScale: { visible: true },
    })
    series = chart.addSeries(CandlestickSeries, {
      upColor: '#DBDBDB',
      downColor: '#808080',
      wickUpColor: '#DBDBDB',
      wickDownColor: '#808080',
      borderVisible: false,
    })
    const candles = candleData()
    series.setData(candles)
    chart.timeScale().fitContent()
    context = {
      ...context,
      candles: candles.map((candle) => ({
        time: candle.time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })),
    }

    primitive = new LiquidationEventMarksSeriesPrimitive(() => context)
    const originalAttached = primitive.attached.bind(primitive)
    primitive.attached = (param) => {
      originalAttached({
        ...param,
        requestUpdate: () => {
          requestUpdates += 1
          param.requestUpdate()
        },
      })
    }
    const originalUpdateAllViews = primitive.updateAllViews.bind(primitive)
    primitive.updateAllViews = () => {
      viewUpdates += 1
      originalUpdateAllViews()
    }
    series.attachPrimitive(primitive)
  },

  resetCounters() {
    fills = []
    texts = []
    paneLabels = []
    requestUpdates = 0
    viewUpdates = 0
  },

  stats() {
    const markFills = fills.filter((fill) => fill.frame === lastMarkFrame())
    return {
      requestUpdates,
      viewUpdates,
      frames,
      fillCount: fills.length,
      textCount: texts.length,
      markFills: markFills.length,
      plotWidth: chart?.timeScale().width() ?? 0,
      barSpacing: chart?.timeScale().options().barSpacing ?? 0,
      eventCount: context.events.length,
      markCount: primitive?.stats().marks ?? 0,
      labelCount: primitive?.stats().labels ?? 0,
    }
  },

  lastFrameMarkFills() {
    const last = lastMarkFrame()
    return fills.filter((fill) => fill.frame === last)
  },

  lastFrameTexts() {
    let last = -1
    for (const text of texts) if (text.frame > last) last = text.frame
    return texts.filter((text) => text.frame === last)
  },

  lastFramePaneLabels() {
    let last = -1
    for (const label of paneLabels) if (label.frame > last) last = label.frame
    return paneLabels.filter((label) => label.frame === last)
  },

  setSettings(patch) {
    context = { ...context, settings: { ...context.settings, ...patch } }
    primitive?.invalidate()
  },

  setEnabled(enabled) {
    context = { ...context, enabled }
    primitive?.invalidate()
  },

  setEvents(events) {
    context = { ...context, events: [...events].sort((a, b) => a.tradeTime - b.tradeTime) }
    primitive?.invalidate()
  },

  bands() {
    if (!chart || !series) return []
    const timeScale = chart.timeScale()
    return candleData()
      .map((candle, index) => {
        const centerX = timeScale.timeToCoordinate(candle.time as UTCTimestamp)
        const lowY = series!.priceToCoordinate(candleLow(index))
        const highY = series!.priceToCoordinate(candleHigh(index))
        if (centerX === null || lowY === null || highY === null) return null
        return {
          time: candle.time as number,
          centerX,
          lowY,
          highY,
        }
      })
      .filter((band): band is NonNullable<typeof band> => band !== null)
  },

  barSpacing() {
    return chart?.timeScale().options().barSpacing ?? 0
  },

  priceToY(price) {
    if (!series) return null
    return series.priceToCoordinate(price)
  },

  candleCenterX(index) {
    const candle = candleData()[index]
    if (!chart || !candle) return null
    return chart.timeScale().timeToCoordinate(candle.time as UTCTimestamp)
  },

  panLogical(from, to) {
    chart?.timeScale().setVisibleLogicalRange({ from, to })
  },

  dispose() {
    if (series && primitive) series.detachPrimitive(primitive)
    primitive = null
  },
}

window.__liquidationEventMarksHarness = harness
