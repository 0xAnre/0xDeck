import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'
import {
  liquidationEventMarkColor,
  type LiquidationEventMarkCandle,
} from './liquidationEventMarks.ts'
import { DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS } from './liquidationEventMarksSettings.ts'
import {
  LiquidationEventMarksSeriesPrimitive,
  attachLiquidationEventMarksSeriesPrimitive,
  resolveLiquidationEventMarkFillStyles,
  resolveLiquidationEventMarksGeometry,
  sliceLiquidationEventMarkCandles,
  sliceLiquidationEventMarkEvents,
  type LiquidationEventMarksPrimitiveContext,
} from './liquidationEventMarksSeriesPrimitive.ts'
import { liquidationEventMarksPaneLabel } from './liquidationEventMarksLabel.ts'
import { marketStyleColorWithOpacity } from './marketStylePalette.ts'

const T0 = 1_700_000_000
const MINUTE = 60
const THRESHOLD = 100_000
const PLOT_WIDTH = 220
const BAR_SPACING = 20
const PANE_HEIGHT = 400

type Fill = {
  style: string
  x: number
  y: number
  width: number
  height: number
}

type Text = {
  text: string
  x: number
  y: number
  align: string
  style: string
}

/**
 * Pane-label text the primitive paints on top of the marks' value labels, so a
 * test can read the mark labels alone.
 */
const PANE_LABEL_TEXT = liquidationEventMarksPaneLabel().text

function markTexts(canvas: { texts: Text[] }): string[] {
  return canvas.texts
    .filter((text) => text.text !== PANE_LABEL_TEXT)
    .map((text) => text.text)
}

function fakeCanvas(width: number, height: number, dpr = 1) {
  const fills: Fill[] = []
  const texts: Text[] = []
  const context = {
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style: String(this.fillStyle), x, y, width: w, height: h })
    },
    fillText(text: string, x: number, y: number) {
      texts.push({
        text,
        x,
        y,
        align: String(this.textAlign),
        style: String(this.fillStyle),
      })
    },
    // The shared pane-label painter measures its text against the pane width.
    measureText(text: string) {
      return { width: text.length * 6 }
    },
  }
  const target = {
    useBitmapCoordinateSpace: (
      fn: (scope: {
        context: typeof context
        horizontalPixelRatio: number
        verticalPixelRatio: number
        bitmapSize: { width: number; height: number }
      }) => void,
    ) =>
      fn({
        context,
        horizontalPixelRatio: dpr,
        verticalPixelRatio: dpr,
        bitmapSize: { width: width * dpr, height: height * dpr },
      }),
    useMediaCoordinateSpace: (
      fn: (scope: {
        context: typeof context
        mediaSize: { width: number; height: number }
      }) => void,
    ) => fn({ context, mediaSize: { width, height } }),
  }
  return { target, fills, texts }
}

let sequence = 0

function event(
  side: 'long' | 'short',
  notional: number,
  tradeTimeSeconds: number,
  price: number,
  id = `event-${(sequence += 1)}`,
): AggregatedLiquidationEvent {
  return {
    id,
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side,
    price,
    quantity: notional / price,
    notional,
    time: (tradeTimeSeconds + 1) * 1000,
    tradeTime: tradeTimeSeconds * 1000,
  }
}

function candle(
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
): LiquidationEventMarkCandle {
  return { time: T0 + index * MINUTE, open, high, low, close }
}

function defaultCandles(): LiquidationEventMarkCandle[] {
  return [
    candle(0, 120, 200, 100, 180),
    candle(1, 150, 190, 140, 160),
    candle(2, 160, 210, 150, 180),
  ]
}

function setup(options: {
  events?: AggregatedLiquidationEvent[]
  candles?: LiquidationEventMarkCandle[]
  enabled?: boolean
  settings?: Partial<typeof DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS>
  visibleFrom?: number
  visibleTo?: number
  barSpacing?: number
  paneClientWidth?: number
  /** Chart `layout.textColor` the primitive reads its label ink from. */
  labelTextColor?: string
} = {}) {
  const visible = {
    from: (options.visibleFrom ?? T0) as never,
    to: (options.visibleTo ?? T0 + 180) as never,
  }
  const barSpacing = options.barSpacing ?? BAR_SPACING
  const paneClientWidth = options.paneClientWidth ?? PLOT_WIDTH
  const counts = { timeToX: 0, priceToY: 0, updates: 0, requests: 0 }

  const timeToX = (time: number) => {
    counts.timeToX += 1
    return 20 + ((time - T0) / MINUTE) * barSpacing
  }
  const priceToY = (price: number) => {
    counts.priceToY += 1
    return ((200 - price) / 100) * PANE_HEIGHT
  }

  const timeScale = {
    getVisibleRange: () => visible,
    options: () => ({ barSpacing }),
    timeToCoordinate: (time: number) => timeToX(time),
    width: () => paneClientWidth,
  }
  const pane = {
    getHTMLElement: () => ({ clientWidth: paneClientWidth }) as HTMLElement,
  }
  const series = {
    getPane: () => pane,
    priceScale: () => ({ width: () => 0 }),
    priceToCoordinate: (price: number) => priceToY(price),
  }
  const chart = {
    timeScale: () => timeScale,
    priceScale: () => ({ width: () => 0 }),
    options: () => ({ layout: { textColor: options.labelTextColor ?? '#ABCDEF' } }),
  }

  const context: LiquidationEventMarksPrimitiveContext = {
    enabled: options.enabled ?? true,
    settings: { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS, ...options.settings },
    events: options.events ?? [],
    candles: options.candles ?? defaultCandles(),
    intervalDurationSeconds: MINUTE,
  }
  const primitive = new LiquidationEventMarksSeriesPrimitive(() => context)
  primitive.attached({
    chart: chart as never,
    series: series as never,
    requestUpdate: () => {
      counts.requests += 1
    },
  })

  return {
    primitive,
    context,
    visible,
    counts,
    timeToX,
    priceToY,
    chart,
    series,
    updateViews: () => {
      counts.updates += 1
      primitive.updateAllViews()
    },
    draw: (dpr = 1) => {
      const view = primitive.paneViews()[0]
      const renderer = view.renderer()
      if (renderer === null) return { fills: [], texts: [] } as unknown as {
        fills: Fill[]
        texts: Text[]
      }
      const canvas = fakeCanvas(PLOT_WIDTH, PANE_HEIGHT, dpr)
      renderer.draw(canvas.target as never)
      return canvas
    },
  }
}

function defaultEvents(): AggregatedLiquidationEvent[] {
  return [
    event('long', THRESHOLD, T0 + 30, 250, 'above-band'),
    event('short', 3 * THRESHOLD, T0 + 31, 50, 'below-band'),
    event('long', 10 * THRESHOLD, T0 + 90, 160, 'middle'),
    event('long', 60 * THRESHOLD, T0 + 150, 180, 'labelled'),
  ]
}

describe('liquidation event marks primitive redraw lifecycle', () => {
  it('requests once on attach and never from a render pass', () => {
    const h = setup({ events: defaultEvents() })
    assert.equal(h.counts.requests, 1)
    for (let index = 0; index < 5; index += 1) h.updateViews()
    assert.equal(h.counts.requests, 1)
    assert.ok(h.counts.updates >= 5)

    h.primitive.invalidate()
    assert.equal(h.counts.requests, 2)
    // A library view rebuild alone is never an invalidation source, even when
    // the visible range changed underneath it.
    h.visible.from = (T0 + MINUTE) as never
    h.updateViews()
    assert.equal(h.counts.requests, 2)
  })

  it('settles to zero requests after the initial paint, and paints only the source label without marks', () => {
    const disabled = setup({ events: defaultEvents(), enabled: false })
    const empty = setup({ events: [] })
    const noCandles = setup({ events: defaultEvents(), candles: [] })

    for (const h of [disabled, empty, noCandles]) {
      const before = h.counts.requests
      for (let index = 0; index < 3; index += 1) h.updateViews()
      assert.equal(h.counts.requests, before)
    }

    // Disabled means zero work: no marks and no pane label.
    assert.equal(disabled.primitive.paneViews()[0].renderer(), null)
    // Enabled with nothing to draw still states the feed: one label, no marks.
    for (const h of [empty, noCandles]) {
      const canvas = h.draw()
      assert.equal(canvas.fills.length, 0)
      assert.deepEqual(
        canvas.texts.map((text) => text.text),
        ['LIQ EVT · BINANCE'],
      )
    }
  })

  it('treats each explicit data, settings and visibility change as one request', () => {
    const h = setup({ events: defaultEvents() })
    h.primitive.invalidate()
    h.primitive.invalidate()
    assert.equal(h.counts.requests, 3)

    h.context.events = [...h.context.events, event('long', 500_000, T0 + 40, 150)]
    h.primitive.invalidate()
    assert.equal(h.counts.requests, 4)

    h.context.settings = {
      ...h.context.settings,
      minNotionalUsd: 1_000_000,
      showLong: false,
    }
    h.primitive.invalidate()
    assert.equal(h.counts.requests, 5)

    h.context.enabled = false
    h.primitive.invalidate()
    assert.equal(h.counts.requests, 6)
  })

  it('stops scheduling and painting after dispose', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    assert.ok(h.primitive.paneViews()[0].renderer())
    h.primitive.detached()
    h.primitive.invalidate()
    h.primitive.updateAllViews()
    assert.equal(h.counts.requests, 1)
    assert.equal(h.primitive.paneViews()[0].renderer(), null)
  })

  it('detaches through the attach helper and stops scheduling', () => {
    let attachedPrimitive: LiquidationEventMarksSeriesPrimitive | null = null
    let requests = 0
    const series = {
      attachPrimitive: (primitive: LiquidationEventMarksSeriesPrimitive) => {
        attachedPrimitive = primitive
        primitive.attached({
          chart: { timeScale: () => ({}), priceScale: () => ({ width: () => 0 }) } as never,
          series: {} as never,
          requestUpdate: () => {
            requests += 1
          },
        })
      },
      detachPrimitive: (primitive: LiquidationEventMarksSeriesPrimitive) => {
        primitive.detached()
      },
    }
    const attachment = attachLiquidationEventMarksSeriesPrimitive(
      series as never,
      () => ({ enabled: true, settings: {}, events: [], candles: [], intervalDurationSeconds: 60 }) as never,
    )
    assert.ok(attachedPrimitive)
    const afterAttach = requests
    attachment.update()
    assert.equal(requests, afterAttach + 1)
    attachment.dispose()
    attachment.update()
    assert.equal(requests, afterAttach + 1)
    assert.equal(attachedPrimitive?.paneViews()[0].renderer(), null)
  })
})

describe('liquidation event marks primitive painting', () => {
  it('paints one horizontal mark per event, above the candles and below the crosshair', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    assert.equal(h.primitive.paneViews()[0].zOrder(), 'normal')
    assert.deepEqual(h.primitive.stats(), {
      visibleCandles: 3,
      visibleEvents: 4,
      marks: 4,
      labels: 1,
    })

    const canvas = h.draw()
    assert.equal(canvas.fills.length, 4)
    // Trade-time order: above-band long, below-band short, middle long, label long.
    assert.equal(canvas.fills[0].style, 'rgba(239, 68, 68, 0.55)')
    assert.equal(canvas.fills[1].style, 'rgba(34, 197, 94, 0.65)')
    assert.equal(canvas.fills[2].style, 'rgba(239, 68, 68, 0.77)')
    assert.equal(canvas.fills[3].style, 'rgba(239, 68, 68, 0.94)')

    assert.equal(canvas.texts.length, 2)
    assert.equal(canvas.texts[0].text, '$6M')
    assert.equal(canvas.texts[0].align, 'left')
    // Labels use the chart's theme text color, not a fixed light gray.
    assert.equal(canvas.texts[0].style, 'rgba(171, 205, 239, 0.9)')
    // The last text is the source label: the chart body states that the marks
    // are Binance data (Issue #301), painted through the shared pane-label painter.
    assert.equal(canvas.texts[1].text, 'LIQ EVT · BINANCE')
    assert.equal(canvas.texts[1].align, 'right')
  })

  it('paints the Binance source label on the candle pane line after the price levels', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    h.draw()
    const label = h.primitive.paneViews()[0].renderer()
    assert.ok(label)
    // The renderer is created even when nothing else paints, so the source is
    // readable without hovering and with the Indicators menu closed.
    const empty = setup({ events: [] })
    empty.updateViews()
    assert.ok(empty.primitive.paneViews()[0].renderer())
    const texts = empty.draw().texts
    assert.equal(texts.length, 1)
    assert.equal(texts[0].text, 'LIQ EVT · BINANCE')
    // The three price-level profiles own lines 0–2; the marks take line 3.
    assert.equal(texts[0].y, 40)
  })

  it('keeps its own 90 % label alpha when the chart text token already carries an alpha', () => {
    // #317 paints the axis/value ink as `--muted-foreground` at 50 %. This object
    // reads the same `layout.textColor` key, so its value labels must keep their
    // own 90 % alpha instead of compounding to 45 %, and their ink stays the muted
    // role — the same single ink source, documented in the chart standard.
    const h = setup({
      events: defaultEvents(),
      labelTextColor: 'rgba(161, 161, 161, 0.5)',
    })
    h.updateViews()
    const canvas = h.draw()
    assert.equal(markTexts(canvas).length, 1)
    assert.equal(markTexts(canvas)[0], '$6M')
    assert.equal(canvas.texts[0].style, 'rgba(161, 161, 161, 0.9)')
  })

  it('resolves one colour string per distinct side/opacity pair on a dense buffer', () => {
    const notionals = [THRESHOLD, 3 * THRESHOLD, 10 * THRESHOLD, 60 * THRESHOLD]
    const dense = Array.from({ length: 2_000 }, (_, index) =>
      event(
        index % 2 === 0 ? 'long' : 'short',
        notionals[index % notionals.length],
        T0 + 1 + (index % 170),
        150,
      ),
    )
    const h = setup({
      events: dense,
      // Labels off: this test counts colour resolution, not label placement.
      settings: { labelThresholdUsd: Number.POSITIVE_INFINITY },
    })
    const geometry = resolveLiquidationEventMarksGeometry({
      chart: h.chart as never,
      series: h.series as never,
      context: h.context,
    })
    assert.ok(geometry)
    const pairs = new Set(
      geometry.marks.map((mark) => `${mark.side}:${mark.opacityPercent}`),
    )
    // At most two sides × four distinct notionals.
    assert.ok(pairs.size <= 8)
    assert.ok(geometry.marks.length >= 1_000)

    let calls = 0
    const styles = resolveLiquidationEventMarkFillStyles(geometry.marks, (mark) => {
      calls += 1
      return marketStyleColorWithOpacity(
        liquidationEventMarkColor(mark.side),
        mark.opacityPercent,
      )
    })
    assert.equal(styles.length, geometry.marks.length)
    // Once per distinct pair, not once per mark (2 000 marks).
    assert.equal(calls, pairs.size)
    assert.ok(calls * 10 < geometry.marks.length)

    // The paint loop reuses exactly those resolved strings. Scope: the count
    // above pins `resolveLiquidationEventMarkFillStyles`, the mechanism `draw()`
    // calls once per paint; reverting only the draw-loop call to a per-mark
    // resolution keeps every painted value identical (the assertion below
    // compares value-equal strings) and would not fail here, so this test pins
    // the memo, not the loop.
    h.updateViews()
    const painted = h.draw()
    assert.equal(painted.fills.length, geometry.marks.length)
    assert.deepEqual(
      new Set(painted.fills.map((fill) => fill.style)),
      new Set(styles),
    )
  })

  it('draws every mark at its raw execution price, inside its own candle column (Issue #301)', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    const canvas = h.draw()
    // Trade-time order: 250 (above candle 0's high), 50 (below its low), 160 c1, 180 c2.
    const expected = [
      { price: 250, centerX: h.timeToX(T0) },
      { price: 50, centerX: h.timeToX(T0) },
      { price: 160, centerX: h.timeToX(T0 + MINUTE) },
      { price: 180, centerX: h.timeToX(T0 + 2 * MINUTE) },
    ]
    assert.equal(canvas.fills.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
      const fill = canvas.fills[index]
      const item = expected[index]
      const centerY = fill.y + fill.height / 2
      // The price channel is the event's own Binance price, never clamped into
      // the candle's `low…high` band.
      assert.ok(
        Math.abs(centerY - h.priceToY(item.price)) <= 1,
        `mark ${index} must draw its raw execution price`,
      )
      assert.ok(fill.x >= item.centerX - BAR_SPACING * 0.75)
      assert.ok(fill.x + fill.width <= item.centerX + BAR_SPACING * 0.75)
      assert.ok(fill.height >= 2)
      assert.ok(fill.width >= 1)
    }
    // Both off-band events really are outside their candle band.
    assert.ok(h.priceToY(250) < h.priceToY(200))
    assert.ok(h.priceToY(50) > h.priceToY(100))
  })

  it('scales bitmap geometry by DPR without moving the CSS centre', () => {
    const one = setup({ events: defaultEvents() })
    one.updateViews()
    const css = one.draw(1)
    const two = setup({ events: defaultEvents() })
    two.updateViews()
    const retina = two.draw(2)
    assert.equal(retina.fills.length, css.fills.length)
    for (let index = 0; index < css.fills.length; index += 1) {
      assert.equal(retina.fills[index].style, css.fills[index].style)
      assert.ok(Math.abs(retina.fills[index].x - css.fills[index].x * 2) <= 2)
      assert.ok(Math.abs(retina.fills[index].width - css.fills[index].width * 2) <= 2)
      assert.ok(Math.abs(retina.fills[index].height - css.fills[index].height * 2) <= 2)
    }
    // Text stays in CSS pixels.
    assert.equal(retina.texts[0].x, css.texts[0].x)
    assert.equal(retina.texts[0].y, css.texts[0].y)
  })

  it('recomputes transforms on every paint instead of caching them', () => {
    const h = setup({ events: [event('long', 200_000, T0 + 30, 150)] })
    h.updateViews()
    const before = h.draw().fills[0]
    // Same chart state, different price conversion: a cached y would survive.
    h.series.priceToCoordinate = (price: number) => ((200 - price) / 100) * 200
    h.updateViews()
    const after = h.draw().fills[0]
    assert.ok(Math.abs(before.y + before.height / 2 - 200) <= 1)
    assert.ok(Math.abs(after.y + after.height / 2 - 100) <= 1)
  })
})

describe('liquidation event marks primitive filtering and live append', () => {
  it('repaints a threshold change without touching the event buffer', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    const eventsBefore = h.context.events
    assert.equal(h.primitive.stats().marks, 4)

    h.context.settings = { ...h.context.settings, minNotionalUsd: 1_000_000 }
    h.primitive.invalidate()
    h.updateViews()
    assert.equal(h.primitive.stats().marks, 2)
    assert.equal(h.context.events, eventsBefore)
    assert.equal(h.counts.requests, 2)
  })

  it('drops a side without refetching or reordering the other side', () => {
    const h = setup({ events: defaultEvents() })
    h.updateViews()
    h.context.settings = { ...h.context.settings, showLong: false }
    h.primitive.invalidate()
    h.updateViews()
    const canvas = h.draw()
    assert.equal(canvas.fills.length, 1)
    assert.equal(canvas.fills[0].style, 'rgba(34, 197, 94, 0.65)')

    h.context.settings = {
      ...h.context.settings,
      showLong: true,
      showShort: false,
    }
    h.primitive.invalidate()
    h.updateViews()
    assert.equal(h.draw().fills.length, 3)
  })

  it('appends a live event without rewriting the marks already painted', () => {
    const first = event('long', 200_000, T0 + 30, 150, 'first')
    const h = setup({ events: [first] })
    h.updateViews()
    const before = h.primitive.stats()
    assert.equal(before.marks, 1)

    const appended = event('short', 900_000, T0 + 150, 170, 'live')
    h.context.events = [first, appended]
    h.primitive.invalidate()
    h.updateViews()
    assert.equal(h.primitive.stats().marks, 2)
    assert.equal(h.primitive.stats().visibleEvents, 2)

    const marks = h.draw()
    assert.equal(marks.fills.length, 2)
    // The earlier mark keeps its exact geometry and style.
    assert.equal(marks.fills[0].style, 'rgba(239, 68, 68, 0.62)')
    assert.ok(Math.abs(marks.fills[0].x + marks.fills[0].width / 2 - 20) <= 1)
    assert.equal(marks.fills[1].style, 'rgba(34, 197, 94, 0.76)')
  })

  it('keeps a sub-threshold live event out of the paint', () => {
    const h = setup({ events: [] })
    h.context.events = [event('long', THRESHOLD - 1, T0 + 30, 150)]
    h.primitive.invalidate()
    h.updateViews()
    assert.equal(h.primitive.stats().marks, 0)
    // Nothing is marked, but the pane still states the overlay's source.
    assert.equal(h.draw().fills.length, 0)
    assert.deepEqual(markTexts(h.draw()), [])
  })

  it('honours the label threshold on repaint, keeping every mark hoverable', () => {
    const h = setup({ events: defaultEvents(), settings: { labelThresholdUsd: 1_000_000 } })
    h.updateViews()
    assert.equal(h.primitive.stats().marks, 4)
    assert.equal(h.primitive.stats().labels, 2)
    const texts = markTexts(h.draw())
    assert.deepEqual(texts, ['$1M', '$6M'])

    h.context.settings = { ...h.context.settings, labelThresholdUsd: 10_000_000 }
    h.primitive.invalidate()
    h.updateViews()
    assert.equal(h.primitive.stats().marks, 4)
    assert.equal(h.primitive.stats().labels, 0)
  })
})

describe('liquidation event marks visible-window bound', () => {
  it('slices candles to the visible range plus one neighbour per side', () => {
    const candles = Array.from({ length: 10 }, (_, index) =>
      candle(index, 100, 200, 100, 150),
    )
    const sliced = sliceLiquidationEventMarkCandles(
      candles,
      T0 + 3 * MINUTE,
      T0 + 5 * MINUTE,
    )
    assert.deepEqual(
      sliced.map((item) => item.time),
      [T0 + 2 * MINUTE, T0 + 3 * MINUTE, T0 + 4 * MINUTE, T0 + 5 * MINUTE, T0 + 6 * MINUTE],
    )
    assert.deepEqual(sliceLiquidationEventMarkCandles([], T0, T0), [])
  })

  it('slices events inclusively by trade time', () => {
    const events = [
      event('long', 100_000, T0, 150, 'before'),
      event('long', 100_000, T0 + 1, 150, 'start'),
      event('long', 100_000, T0 + 2, 150, 'end'),
      event('long', 100_000, T0 + 3, 150, 'after'),
    ]
    assert.deepEqual(
      sliceLiquidationEventMarkEvents(
        events,
        (T0 + 1) * 1000,
        (T0 + 2) * 1000,
      ).map((item) => item.id),
      ['start', 'end'],
    )
    assert.deepEqual(sliceLiquidationEventMarkEvents(events, T0 * 1000, T0 * 1000), [])
  })

  it('never converts candles or events outside the visible window', () => {
    const candles = Array.from({ length: 200 }, (_, index) =>
      candle(index - 100, 100, 200, 100, 150),
    )
    const h = setup({
      candles,
      events: [
        event('long', 200_000, T0 + 30, 150, 'visible'),
        event('long', 200_000, T0 + 600, 150, 'far-right'),
        event('long', 200_000, T0 - 6_000, 150, 'far-left'),
      ],
    })
    h.updateViews()
    assert.equal(h.primitive.stats().visibleCandles, 6)
    assert.equal(h.primitive.stats().visibleEvents, 1)
    assert.equal(h.primitive.stats().marks, 1)
    assert.ok(
      h.counts.timeToX <= h.primitive.stats().visibleCandles + 1,
      `timeToCoordinate calls ${h.counts.timeToX} must stay bounded by the window`,
    )
    assert.ok(
      h.counts.priceToY <= h.primitive.stats().visibleCandles * 2 + 1,
      `priceToCoordinate calls ${h.counts.priceToY} must stay bounded by the window`,
    )
    const fills = h.draw().fills
    assert.equal(fills.length, 1)
  })

  it('returns no geometry when disabled or when the pane has no plot area', () => {
    const h = setup({ events: defaultEvents() })
    assert.ok(
      resolveLiquidationEventMarksGeometry({
        chart: h.chart as never,
        series: h.series as never,
        context: h.context,
      }),
    )
    assert.equal(
      resolveLiquidationEventMarksGeometry({
        chart: h.chart as never,
        series: h.series as never,
        context: { ...h.context, enabled: false },
      }),
      null,
    )
    const noWidth = setup({ events: defaultEvents(), paneClientWidth: 0 })
    assert.equal(
      resolveLiquidationEventMarksGeometry({
        chart: noWidth.chart as never,
        series: noWidth.series as never,
        context: noWidth.context,
      }),
      null,
    )
  })

  it('does not paint a value label when the bar spacing is too narrow to read it', () => {
    const h = setup({ events: defaultEvents(), barSpacing: 4 })
    h.updateViews()
    assert.ok(h.primitive.stats().marks > 0)
    assert.equal(h.primitive.stats().labels, 0)
    assert.deepEqual(markTexts(h.draw()), [])
  })
})
