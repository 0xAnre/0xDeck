import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  attachLiquidationLevelsSeriesPrimitive,
  LIQUIDATION_LEVELS_CUMULATIVE_STROKE_OPACITY_PERCENT,
  liquidationLevelsStatusLabel,
  priceLevelStatusLabel,
  resolveLiquidationLevelsPaneProfile,
  LiquidationLevelsSeriesPrimitive,
  type LiquidationLevelsPrimitiveContext,
} from './liquidationLevelsSeriesPrimitive.ts'
import { createLiquidationLevelsIndex } from './liquidationLevelsIndex.ts'
import { LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION } from './liquidationLevelsCumulative.ts'
import { DEFAULT_LIQUIDATION_LEVELS_SETTINGS } from './liquidationLevelsSettings.ts'
import type { LiquidationLevelBook } from './liquidationLevelsProtocol.ts'
import { composePaneStatusLabel } from './paneStatusLabel.ts'
import { PRICE_LEVEL_KIND_SOURCE_TOKEN } from './priceLevelsKind.ts'

interface Fill {
  style: string
  x: number
  y: number
  width: number
  height: number
  alpha: number
}

interface Stroke {
  style: string
  x: number
  y: number
  width: number
  height: number
}

interface Line {
  style: string
  width: number
  points: Array<{ x: number; y: number }>
}

/**
 * Deterministic glyph advance of the fake canvas, relative to the font size.
 * The primitive's fit check measures the real canvas; the fake only has to be
 * predictable so the degradation branch is pinned in pixels.
 */
const FAKE_GLYPH_WIDTH_RATIO = 0.6

function fakeCanvas(width: number, height: number, dpr = 1) {
  const fills: Fill[] = []
  const strokes: Stroke[] = []
  const lines: Line[] = []
  const texts: Array<{ text: string; x: number; y: number }> = []
  let currentPath: Array<{ x: number; y: number }> = []
  const context = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: '',
    lineCap: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    save() {},
    restore() {},
    beginPath() {
      currentPath = []
    },
    moveTo(x: number, y: number) {
      currentPath.push({ x, y })
    },
    lineTo(x: number, y: number) {
      currentPath.push({ x, y })
    },
    stroke() {
      lines.push({
        style: String(this.strokeStyle),
        width: this.lineWidth,
        points: [...currentPath],
      })
    },
    rect() {},
    clip() {},
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({
        style: String(this.fillStyle),
        x,
        y,
        width: w,
        height: h,
        alpha: this.globalAlpha,
      })
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({ style: String(this.strokeStyle), x, y, width: w, height: h })
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y })
    },
    measureText(text: string) {
      // Widths are reported in the context's own units, exactly like a browser
      // bitmap-space context: font size × glyph count × a fixed ratio.
      const fontPx = Number.parseFloat(String(this.font))
      return { width: String(text).length * fontPx * FAKE_GLYPH_WIDTH_RATIO }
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
  }
  return { target, fills, strokes, lines, texts }
}

function bookWith(rows: Array<[string, number, number]>): LiquidationLevelBook {
  const positions = new Map()
  for (const [user, price, size] of rows) {
    positions.set(user, { user, price, size, ts: 1 })
  }
  return { epoch: 'e1', seq: 1, headTs: 1_700_000_000_000, positions }
}

function setup(options: {
  paneHeight?: number
  plotWidth?: number
  priceScaleWidth?: number
  topPrice?: number
  bottomPrice?: number
  rows?: Array<[string, number, number]>
  enabled?: boolean
  selected?: boolean
  maxWidthPercent?: number
  cumulative?: boolean
  spot?: number | null
  showCumulativeLine?: boolean
  showSymmetricReadout?: boolean
  pairedLevelPrice?: number | null
} = {}) {
  const paneHeight = options.paneHeight ?? 400
  const plotWidth = options.plotWidth ?? 800
  const priceScaleWidth = options.priceScaleWidth ?? 60
  const topPrice = options.topPrice ?? 200
  const bottomPrice = options.bottomPrice ?? 100
  const index = createLiquidationLevelsIndex()
  index.replaceBook(
    bookWith(options.rows ?? [
      ['long', 150, 10],
      ['short', 125, -4],
    ]),
  )
  const prices = { top: topPrice, bottom: bottomPrice }
  const pane = {
    getHeight: () => paneHeight,
    getHTMLElement: () => ({ clientWidth: plotWidth + priceScaleWidth }) as HTMLElement,
    paneIndex: () => 0,
  }
  let requestUpdateCount = 0
  const chart = {
    timeScale: () => ({ width: () => plotWidth + priceScaleWidth }),
    priceScale: () => ({ width: () => 0 }),
  }
  const series = {
    getPane: () => pane,
    coordinateToPrice: (y: number) =>
      prices.bottom + (1 - y / paneHeight) * (prices.top - prices.bottom),
    priceScale: () => ({ width: () => priceScaleWidth }),
  }
  let cumulativeQueries = 0
  const longQuery = index.cumulativeLongUsdBelow.bind(index)
  const shortQuery = index.cumulativeShortUsdAbove.bind(index)
  index.cumulativeLongUsdBelow = (price: number) => {
    cumulativeQueries += 1
    return longQuery(price)
  }
  index.cumulativeShortUsdAbove = (price: number) => {
    cumulativeQueries += 1
    return shortQuery(price)
  }
  const context: LiquidationLevelsPrimitiveContext = {
    enabled: options.enabled ?? true,
    settings: {
      ...DEFAULT_LIQUIDATION_LEVELS_SETTINGS,
      maxWidthPercent: options.maxWidthPercent ?? 25,
      showCumulativeLine: options.showCumulativeLine ?? true,
      showSymmetricReadout: options.showSymmetricReadout ?? true,
    },
    index,
    cumulative: options.cumulative ?? false,
    spotPrice: () => options.spot ?? null,
    pairedLevelPrice: () => options.pairedLevelPrice ?? null,
    selected: options.selected ?? false,
    label: () =>
      composePaneStatusLabel({
        title: 'LEV LIQ',
        source: PRICE_LEVEL_KIND_SOURCE_TOKEN.liquidation,
        status: 'LIVE 2s ago',
        tone: 'live',
      }),
  }
  const primitive = new LiquidationLevelsSeriesPrimitive(() => context)
  const attached = {
    chart: chart as never,
    series: series as never,
    requestUpdate: () => {
      requestUpdateCount += 1
    },
  }
  primitive.attached(attached)

  return {
    primitive,
    index,
    context,
    paneHeight,
    plotWidth,
    prices,
    chart,
    series,
    // Node cannot observe real frames: count the primitive's own requests and
    // the renderer's draw calls separately (as the chart-object standard says).
    requests: () => requestUpdateCount,
    cumulativeQueries: () => cumulativeQueries,
    detach: () => primitive.detached(),
  }
}

describe('liquidation level series primitive', () => {
  it('requests once on attach and never from a render pass', () => {
    const h = setup()
    assert.equal(h.requests(), 1)
    for (let index = 0; index < 5; index += 1) {
      h.primitive.updateAllViews()
    }
    assert.equal(h.requests(), 1)
    h.primitive.invalidate()
    assert.equal(h.requests(), 2)
    // A view rebuild on its own still requests nothing, even with new data.
    h.index.replaceBook(bookWith([['x', 160, 3]]))
    h.primitive.updateAllViews()
    assert.equal(h.requests(), 2)
  })

  it('paints bars right-aligned to the plot edge with one shared scale', () => {
    const h = setup()
    h.primitive.updateAllViews()
    const view = h.primitive.paneViews()[0]
    const renderer = view.renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
    renderer.draw(canvas.target as never)

    assert.equal(canvas.fills.length, 2)
    for (const fill of canvas.fills) {
      assert.equal(fill.x + fill.width, h.plotWidth)
    }
    const longFill = canvas.fills.find((fill) => fill.style.includes('34, 197, 94'))
    const shortFill = canvas.fills.find((fill) => fill.style.includes('239, 68, 68'))
    assert.ok(longFill && shortFill)
    // 10 vs 4 on one scale: the short bar is 40% of the long bar.
    assert.equal(longFill.width, Math.round(h.plotWidth * 0.25))
    assert.equal(shortFill.width, Math.round((4 / 10) * h.plotWidth * 0.25))
    assert.equal(canvas.texts.length, 1)
    assert.equal(canvas.texts[0].text, 'LEV LIQ · HYPERLIQUID · LIVE 2s ago')
  })

  it('caps DPR-2 bitmap geometry at the same CSS extent', () => {
    const h = setup()
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight, 2)
    renderer.draw(canvas.target as never)
    assert.ok(canvas.fills.length > 0)
    for (const fill of canvas.fills) {
      assert.equal(fill.x + fill.width, h.plotWidth * 2)
      assert.ok(fill.height >= 1)
    }
  })

  it('draws only the honest label when the visible window is empty', () => {
    const empty = setup({ rows: [['far', 1_000, 1]] })
    empty.primitive.updateAllViews()
    const renderer = empty.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(empty.plotWidth, empty.paneHeight)
    renderer.draw(canvas.target as never)
    assert.equal(canvas.fills.length, 0)
    assert.equal(canvas.texts.length, 1)
  })

  it('draws nothing when disabled or the price scale cannot be read', () => {
    const disabled = setup({ enabled: false })
    disabled.primitive.updateAllViews()
    assert.equal(disabled.primitive.paneViews()[0].renderer(), null)

    const noConversion = setup({ topPrice: 100, bottomPrice: 100 })
    noConversion.primitive.updateAllViews()
    assert.equal(noConversion.primitive.paneViews()[0].renderer(), null)
  })

  it('draws a selection halo without touching persisted styles', () => {
    const h = setup({ selected: true })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
    renderer.draw(canvas.target as never)
    assert.equal(canvas.strokes.length, canvas.fills.length)
  })

  it('stops requesting and painting after dispose', () => {
    const h = setup()
    h.primitive.updateAllViews()
    h.detach()
    h.primitive.invalidate()
    h.primitive.updateAllViews()
    assert.equal(h.requests(), 1)
    assert.equal(h.primitive.paneViews()[0].renderer(), null)
  })

  it('bounds rows by the pane height instead of the book size', () => {
    const rows: Array<[string, number, number]> = []
    for (let index = 0; index < 500; index += 1) {
      rows.push([`p${index}`, 101 + (index % 99), 1])
    }
    const h = setup({ paneHeight: 5_000, rows })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, 5_000)
    renderer.draw(canvas.target as never)
    assert.ok(canvas.fills.length > 0)
    assert.ok(canvas.fills.length <= 2_000)
  })

  it('resolves the candle-pane profile from live conversions, without a cache', () => {
    const h = setup()
    const first = resolveLiquidationLevelsPaneProfile({
      chart: h.chart as never,
      series: h.series as never,
      index: h.index,
    })
    assert.ok(first)
    assert.equal(first.plotWidth, h.plotWidth)
    assert.equal(first.topPrice, h.prices.top)
    // Change the price scale: the next resolution reflects it immediately.
    h.prices.top = 400
    const second = resolveLiquidationLevelsPaneProfile({
      chart: h.chart as never,
      series: h.series as never,
      index: h.index,
    })
    assert.ok(second)
    assert.equal(second.topPrice, 400)
    assert.notDeepEqual(first.profile.rows, second.profile.rows)
  })

  it('detaches through the attach helper and stops scheduling', () => {
    const h = setup()
    let attachedPrimitive: LiquidationLevelsSeriesPrimitive | null = null
    const series = {
      attachPrimitive: (primitive: LiquidationLevelsSeriesPrimitive) => {
        attachedPrimitive = primitive
        primitive.attached({
          chart: h.chart as never,
          series: h.series as never,
          requestUpdate: () => {},
        })
      },
      detachPrimitive: (primitive: LiquidationLevelsSeriesPrimitive) => {
        primitive.detached()
      },
    }
    const attachment = attachLiquidationLevelsSeriesPrimitive(
      series as never,
      () => h.context,
    )
    assert.ok(attachedPrimitive)
    attachment.update()
    attachment.dispose()
    attachment.update()
    assert.equal(attachedPrimitive?.paneViews()[0].renderer(), null)
  })

  it('keeps the price rows aligned on a pane taller than the row cap', () => {
    const h = setup({
      paneHeight: 5_000,
      rows: [
        ['top', 199.9, 1],
        ['middle', 150, 2],
        ['bottom', 100, 3],
      ],
    })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, 5_000)
    renderer.draw(canvas.target as never)
    assert.equal(canvas.fills.length, 3)

    const priceToY = (price: number) =>
      h.paneHeight * (1 - (price - h.prices.bottom) / (h.prices.top - h.prices.bottom))
    // 2000 capped rows of 2.5 CSS px each: rows 1, 1000 and 1999, each painted
    // from floor(row * 2.5) so the row's whole price extent is covered.
    const expectedY = [2, 2_500, 4_997]
    assert.deepEqual(
      canvas.fills.map((fill) => fill.y).sort((a, b) => a - b),
      expectedY,
    )
    // The bottom price maps to the pane's bottom edge (y = 5000), which is
    // outside the pixel range; its row must still reach that edge (next check).
    for (const price of [199.9, 150]) {
      const y = priceToY(price)
      const covering = canvas.fills.find(
        (fill) => fill.y <= y + 0.001 && y < fill.y + fill.height,
      )
      assert.ok(covering, `a row must cover the price ${price} at y=${y}`)
    }
    const bottom = canvas.fills.find((fill) => fill.y === 4_997)
    assert.ok(bottom, 'the bottom price must paint at the pane bottom, not at y≈1999')
    assert.equal(bottom.height, 3)
    assert.equal(bottom.y + bottom.height, 5_000)
  })

  it('keeps DPR-2 bitmap rows aligned on a tall pane', () => {
    const h = setup({
      paneHeight: 5_000,
      rows: [['bottom', 100, 1]],
    })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, 5_000, 2)
    renderer.draw(canvas.target as never)
    assert.equal(canvas.fills.length, 1)
    const fill = canvas.fills[0]
    // CSS row [4997.5, 5000) → bitmap [9995, 10000); 5 bitmap px at 2.5 CSS px.
    assert.equal(fill.x + fill.width, h.plotWidth * 2)
    assert.equal(fill.y, 9_995)
    assert.equal(fill.height, 5)
  })

  it('paints the status label when the visible window holds no positions', () => {
    const h = setup({ rows: [['far', 1_000_000, 1]] })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer, 'the label alone must still paint')
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
    renderer.draw(canvas.target as never)
    assert.equal(canvas.fills.length, 0)
    assert.equal(canvas.texts.length, 1)
    assert.equal(canvas.texts[0].text, 'LEV LIQ · HYPERLIQUID · LIVE 2s ago')
  })

  it('states the data source in the pane label and degrades it, never drops it', () => {
    const drawLabel = (plotWidth: number) => {
      const h = setup({ plotWidth })
      h.primitive.updateAllViews()
      const renderer = h.primitive.paneViews()[0].renderer()
      assert.ok(renderer)
      const canvas = fakeCanvas(plotWidth, h.paneHeight)
      renderer.draw(canvas.target as never)
      assert.equal(canvas.texts.length, 1)
      return canvas.texts[0]
    }

    // Wide pane: the full venue token, still right- and top-aligned.
    const wide = drawLabel(800)
    assert.equal(wide.text, 'LEV LIQ · HYPERLIQUID · LIVE 2s ago')
    assert.equal(wide.x, 800 - 4)
    assert.equal(wide.y, 4)

    const fullText = 'LEV LIQ · HYPERLIQUID · LIVE 2s ago'
    const compactText = 'LEV LIQ · HL · LIVE 2s ago'
    const widthOf = (text: string, fontPx = 10) =>
      text.length * fontPx * FAKE_GLYPH_WIDTH_RATIO
    // Sanity: 200 px really is narrower than the full label and wide enough for
    // the compact one, so the assertion below is about the fit branch.
    assert.ok(widthOf(fullText) > 200 - 12)
    assert.ok(widthOf(compactText) <= 200 - 12)

    // Narrow pane: the compact token, so the source survives the shrink.
    const narrow = drawLabel(200)
    assert.equal(narrow.text, compactText)
    assert.equal(narrow.x, 200 - 4)

    // Even narrower than the compact label: still the compact label, never a
    // label without a source.
    const veryNarrow = drawLabel(120)
    assert.equal(veryNarrow.text, compactText)
    assert.match(veryNarrow.text, / · HL · /)
  })

  it('paints both sides of a mixed row with equal extents and parity', () => {
    const h = setup({
      rows: [
        ['long', 100, 5],
        ['short', 100, -5],
      ],
      maxWidthPercent: 25,
    })
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
    renderer.draw(canvas.target as never)
    // Both sides exist and have the same extent, so both are drawn; the second
    // one uses half alpha so the equal-width overlap does not hide the first.
    assert.equal(canvas.fills.length, 2)
    const green = canvas.fills.find((fill) => fill.style.includes('34, 197, 94'))
    const red = canvas.fills.find((fill) => fill.style.includes('239, 68, 68'))
    assert.ok(green && red)
    assert.equal(green.width, red.width)
    assert.equal(green.x + green.width, h.plotWidth)
    assert.equal(red.x + red.width, h.plotWidth)
    assert.equal(green.alpha, 1)
    assert.equal(red.alpha, 0.5)
  })

  it('stacks one status label per enabled profile', () => {
    const h = setup()
    const texts = [0, 1, 2].map((labelRow) => {
      const primitive = new LiquidationLevelsSeriesPrimitive(() => ({
        ...h.context,
        labelRow,
      }))
      primitive.attached({
        chart: h.chart as never,
        series: h.series as never,
        requestUpdate: () => {},
      })
      primitive.updateAllViews()
      const renderer = primitive.paneViews()[0].renderer()
      assert.ok(renderer)
      const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
      renderer.draw(canvas.target as never)
      assert.equal(canvas.texts.length, 1)
      const text = canvas.texts[0]
      primitive.detached()
      return text
    })
    // Fixed 12 CSS px rows, never the same line for two profiles.
    assert.deepEqual(
      texts.map((text) => text.y),
      [4, 16, 28],
    )
    // Every stacked line states the same source, so three enabled profiles read
    // as one feed instead of three unnamed ones.
    for (const text of texts) {
      assert.match(text.text, /^LEV LIQ · HYPERLIQUID · /)
    }
  })

  it('labels a trigger-order profile with its own prefix and its source', () => {
    assert.deepEqual(
      priceLevelStatusLabel({
        kind: 'stop-loss',
        phase: 'live',
        resyncing: false,
        lastAppliedAt: 1_000,
        nowMs: 4_000,
      }),
      {
        text: 'SL · HYPERLIQUID · LIVE 3s ago',
        compactText: 'SL · HL · LIVE 3s ago',
        tone: 'live',
      },
    )
    assert.deepEqual(
      priceLevelStatusLabel({
        kind: 'take-profit',
        phase: 'live',
        resyncing: false,
        lastAppliedAt: 1_000,
        nowMs: 40_000,
      }),
      {
        text: 'TP · HYPERLIQUID · LIVE 39s ago',
        compactText: 'TP · HL · LIVE 39s ago',
        tone: 'live',
      },
    )
    // A live connection whose channel has been quiet is stale per channel.
    assert.deepEqual(
      priceLevelStatusLabel({
        kind: 'stop-loss',
        phase: 'live',
        resyncing: false,
        lastAppliedAt: 1_000,
        lastFileAt: 1_000,
        nowMs: 40_000,
      }),
      {
        text: 'SL · HYPERLIQUID · STALE 39s',
        compactText: 'SL · HL · STALE 39s',
        tone: 'stale',
      },
    )
  })

  it('labels the profile as current and honest about staleness', () => {
    // With a source segment the liquidation label names the MarketLens
    // Hyperliquid feed, because the numbers are not the chart's candle exchange
    // (Issue #306).
    assert.deepEqual(
      liquidationLevelsStatusLabel({
        phase: 'live',
        resyncing: false,
        lastAppliedAt: 1_000,
        nowMs: 4_000,
        source: PRICE_LEVEL_KIND_SOURCE_TOKEN.liquidation,
      }),
      {
        text: 'LEV LIQ · HYPERLIQUID · LIVE 3s ago',
        compactText: 'LEV LIQ · HL · LIVE 3s ago',
        tone: 'live',
      },
    )
    assert.deepEqual(
      liquidationLevelsStatusLabel({
        phase: 'stale',
        resyncing: false,
        lastAppliedAt: 1_000,
        nowMs: 43_000,
        source: PRICE_LEVEL_KIND_SOURCE_TOKEN.liquidation,
      }),
      {
        text: 'LEV LIQ · HYPERLIQUID · STALE 42s',
        compactText: 'LEV LIQ · HL · STALE 42s',
        tone: 'stale',
      },
    )
    assert.deepEqual(
      liquidationLevelsStatusLabel({
        phase: 'connecting',
        resyncing: false,
        lastAppliedAt: null,
        nowMs: 0,
        source: PRICE_LEVEL_KIND_SOURCE_TOKEN.liquidation,
      }),
      {
        text: 'LEV LIQ · HYPERLIQUID · SYNCING',
        compactText: 'LEV LIQ · HL · SYNCING',
        tone: 'pending',
      },
    )
    assert.deepEqual(
      liquidationLevelsStatusLabel({
        phase: 'live',
        resyncing: true,
        lastAppliedAt: 1_000,
        nowMs: 2_000,
        source: PRICE_LEVEL_KIND_SOURCE_TOKEN.liquidation,
      }),
      {
        text: 'LEV LIQ · HYPERLIQUID · SYNCING',
        compactText: 'LEV LIQ · HL · SYNCING',
        tone: 'pending',
      },
    )
    // Without a source token (chart-derived data) the wording is unchanged and
    // the compact variant differs only when the title itself has one.
    assert.deepEqual(
      liquidationLevelsStatusLabel({
        phase: 'live',
        resyncing: false,
        lastAppliedAt: 1_000,
        nowMs: 4_000,
      }),
      {
        text: 'LEV LIQ · LIVE 3s ago',
        compactText: 'LEV LIQ · LIVE 3s ago',
        tone: 'live',
      },
    )
  })
})

describe('liquidation level cumulative line', () => {
  const cumulativeRows: Array<[string, number, number]> = [
    ['long-150', 150, 10],
    ['long-125', 125, 4],
    ['short-185', 185, -2],
    ['short-175', 175, -4],
  ]

  function draw(h: ReturnType<typeof setup>, dpr = 1) {
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight, dpr)
    renderer.draw(canvas.target as never)
    return canvas
  }

  it('draws both sides from the axis at spot and grows leftward', () => {
    const h = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      maxWidthPercent: 25,
    })
    const canvas = draw(h)
    assert.equal(canvas.lines.length, 2)
    const green = canvas.lines.find((line) =>
      line.style.toLowerCase().includes('34, 197, 94'),
    )
    const red = canvas.lines.find((line) =>
      line.style.toLowerCase().includes('239, 68, 68'),
    )
    assert.ok(green && red)
    assert.equal(green.width, 1)
    assert.equal(red.width, 1)

    const width = h.plotWidth * LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION
    // Long: axis at spot → 75 % → full width at the outermost row.
    assert.deepEqual(
      green.points.map((point) => [point.x, point.y]),
      [
        [h.plotWidth, 160],
        [h.plotWidth - 0.75 * width, 200.5],
        [h.plotWidth - width, 300.5],
      ],
    )
    // Short: full width at the outermost row → 65.4 % → axis at spot.
    assert.equal(red.points[0].x, h.plotWidth - width)
    assert.equal(red.points[0].y, 60.5)
    assert.ok(Math.abs(red.points[1].x - (h.plotWidth - (700 / 1070) * width)) < 0.001)
    assert.deepEqual(red.points[2], { x: h.plotWidth, y: 160 })

    // Histogram fills are untouched by the line.
    assert.equal(canvas.fills.length, 4)
    for (const fill of canvas.fills) {
      assert.equal(fill.x + fill.width, h.plotWidth)
    }
  })

  it('scales the cumulative stroke with DPR without moving its CSS geometry', () => {
    const h = setup({ rows: cumulativeRows, spot: 160, cumulative: true })
    const canvas = draw(h, 2)
    assert.equal(canvas.lines.length, 2)
    for (const line of canvas.lines) {
      assert.equal(line.width, 2)
    }
    const green = canvas.lines.find((line) =>
      line.style.toLowerCase().includes('34, 197, 94'),
    )
    const red = canvas.lines.find((line) =>
      line.style.toLowerCase().includes('239, 68, 68'),
    )
    assert.ok(green && red)
    assert.equal(green.points[0].x, h.plotWidth * 2)
    assert.equal(red.points[red.points.length - 1].x, h.plotWidth * 2)
  })

  it('scales to the outermost visible level when the book extends past the band', () => {
    const h = setup({
      rows: [
        ['long-below-band', 60, 5],
        ['long-110', 110, 2],
        ['long-140', 140, 3],
        ['short-180', 180, -2],
        ['short-above-band', 260, -4],
      ],
      spot: 160,
      topPrice: 200,
      bottomPrice: 100,
      cumulative: true,
    })
    const canvas = draw(h)
    assert.equal(canvas.lines.length, 2)
    const green = canvas.lines.find((line) => line.style.toLowerCase().includes('34, 197, 94'))
    assert.ok(green)
    const width = h.plotWidth * LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION
    // Zero on the axis at spot; the visible outermost row (110) at exactly the
    // allowance even though the book holds more long notional below it.
    assert.deepEqual(
      green.points.map((point) => point.x),
      [h.plotWidth, h.plotWidth - (420 / 640) * width, h.plotWidth - width],
    )
  })

  it('keeps the cumulative scale independent from the histogram max width', () => {
    const narrow = draw(
      setup({
        rows: cumulativeRows,
        spot: 160,
        cumulative: true,
        maxWidthPercent: 10,
      }),
    )
    const wide = draw(
      setup({
        rows: cumulativeRows,
        spot: 160,
        cumulative: true,
        maxWidthPercent: 90,
      }),
    )
    assert.deepEqual(
      narrow.lines.map((line) => line.points),
      wide.lines.map((line) => line.points),
    )
    // Bar extents did change, so the histogram scale is untouched and separate.
    const narrowLong = narrow.fills.find((fill) => fill.style.includes('34, 197, 94'))
    const wideLong = wide.fills.find((fill) => fill.style.includes('34, 197, 94'))
    assert.ok(narrowLong && wideLong)
    assert.ok(wideLong.width > narrowLong.width)
  })

  it('does no cumulative work and draws nothing when the line is off', () => {
    const h = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      showCumulativeLine: false,
      pairedLevelPrice: 175,
    })
    const canvas = draw(h)
    assert.equal(h.cumulativeQueries(), 0)
    assert.equal(canvas.lines.length, 0)
    // The histogram still paints normally.
    assert.equal(canvas.fills.length, 4)
  })

  it('does no cumulative work for a disabled trigger-order profile', () => {
    const h = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: false,
      pairedLevelPrice: 175,
    })
    const canvas = draw(h)
    assert.equal(h.cumulativeQueries(), 0)
    assert.equal(canvas.lines.length, 0)

    const disabled = setup({ rows: cumulativeRows, spot: 160, cumulative: true, enabled: false })
    disabled.primitive.updateAllViews()
    assert.equal(disabled.primitive.paneViews()[0].renderer(), null)
    assert.equal(disabled.cumulativeQueries(), 0)
  })

  it('draws only the side the book supports', () => {
    const longOnly = setup({
      rows: [['long', 150, 10], ['long', 125, 4]],
      spot: 160,
      cumulative: true,
    })
    const longCanvas = draw(longOnly)
    assert.equal(longCanvas.lines.length, 1)
    assert.ok(longCanvas.lines[0].style.toLowerCase().includes('34, 197, 94'))

    const empty = setup({ rows: [], spot: 160, cumulative: true })
    const emptyCanvas = draw(empty)
    assert.equal(emptyCanvas.lines.length, 0)
  })

  it('marks the paired level at the axis only while it is in the price band', () => {
    const inside = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      pairedLevelPrice: 175,
    })
    const insideCanvas = draw(inside)
    assert.equal(insideCanvas.lines.length, 3)
    const marker = insideCanvas.lines[2]
    assert.equal(marker.points.length, 2)
    assert.equal(marker.points[0].x, inside.plotWidth - 10)
    assert.equal(marker.points[1].x, inside.plotWidth)
    // 175 is above spot, so the marker uses the short (red) semantic colour.
    assert.ok(marker.style.toLowerCase().includes('ef4444'))
    assert.deepEqual(marker.points.map((point) => point.y), [100, 100])

    const outside = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      pairedLevelPrice: 250,
    })
    assert.equal(draw(outside).lines.length, 2)

    const readoutOff = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      pairedLevelPrice: 175,
      showSymmetricReadout: false,
    })
    assert.equal(draw(readoutOff).lines.length, 2)

    const lineOff = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      pairedLevelPrice: 175,
      showCumulativeLine: false,
    })
    assert.equal(draw(lineOff).lines.length, 0)
  })

  it('clears the cumulative line and marker after dispose', () => {
    const h = setup({
      rows: cumulativeRows,
      spot: 160,
      cumulative: true,
      pairedLevelPrice: 175,
    })
    h.primitive.updateAllViews()
    h.detach()
    h.primitive.invalidate()
    h.primitive.updateAllViews()
    assert.equal(h.requests(), 1)
    assert.equal(h.primitive.paneViews()[0].renderer(), null)
  })

  it('requests one paint per external change and none from the render pass', () => {
    const h = setup({ rows: cumulativeRows, spot: 160, cumulative: true })
    assert.equal(h.requests(), 1)
    for (let index = 0; index < 4; index += 1) h.primitive.updateAllViews()
    assert.equal(h.requests(), 1)
    h.index.replaceBook(bookWith([['next', 170, -1]]))
    h.primitive.updateAllViews()
    assert.equal(h.requests(), 1)
    h.primitive.invalidate()
    assert.equal(h.requests(), 2)
    // Idle view rebuilds are allowed to recompute geometry, never to schedule.
    const queriesAfterInvalidate = h.cumulativeQueries()
    h.primitive.updateAllViews()
    assert.equal(h.requests(), 2)
    assert.ok(h.cumulativeQueries() > queriesAfterInvalidate)
  })
})

describe('liquidation level cumulative line opacity', () => {
  const rows: Array<[string, number, number]> = [
    ['long-150', 150, 10],
    ['long-125', 125, 4],
    ['short-185', 185, -2],
    ['short-175', 175, -4],
  ]

  function draw(h: ReturnType<typeof setup>) {
    h.primitive.updateAllViews()
    const renderer = h.primitive.paneViews()[0].renderer()
    assert.ok(renderer)
    const canvas = fakeCanvas(h.plotWidth, h.paneHeight)
    renderer.draw(canvas.target as never)
    return canvas
  }

  it('paints only the two cumulative strokes at 50 % alpha', () => {
    assert.equal(LIQUIDATION_LEVELS_CUMULATIVE_STROKE_OPACITY_PERCENT, 50)
    const h = setup({
      rows,
      spot: 160,
      cumulative: true,
      selected: true,
      pairedLevelPrice: 175,
    })
    const canvas = draw(h)
    assert.equal(canvas.lines.length, 3)
    assert.equal(canvas.lines[0].style, 'rgba(34, 197, 94, 0.5)')
    assert.equal(canvas.lines[1].style, 'rgba(239, 68, 68, 0.5)')
    // The paired-level tick keeps the opaque side colour.
    assert.equal(canvas.lines[2].style.toLowerCase(), '#ef4444')

    // Histogram bars still use the per-side bar opacity (default 60 %).
    assert.equal(canvas.fills.length, 4)
    for (const fill of canvas.fills) {
      assert.match(fill.style, /^rgba\(34, 197, 94, 0\.6\)$|^rgba\(239, 68, 68, 0\.6\)$/)
    }
    // The selected-row outline also stays fully opaque.
    assert.equal(canvas.strokes.length, canvas.fills.length)
    for (const stroke of canvas.strokes) {
      const style = stroke.style.toLowerCase()
      assert.ok(style === '#22c55e' || style === '#ef4444')
    }
  })

  it('keeps the 50 % line independent of the per-side bar opacity and colour', () => {
    const h = setup({ rows, spot: 160, cumulative: true })
    h.context.settings = {
      ...h.context.settings,
      longColor: '#123456',
      shortColor: '#654321',
      longOpacityPercent: 20,
      shortOpacityPercent: 80,
    }
    const canvas = draw(h)
    assert.equal(canvas.lines.length, 2)
    assert.equal(canvas.lines[0].style, 'rgba(18, 52, 86, 0.5)')
    assert.equal(canvas.lines[1].style, 'rgba(101, 67, 33, 0.5)')

    const longFill = canvas.fills.find((fill) => fill.style.includes('18, 52, 86'))
    const shortFill = canvas.fills.find((fill) => fill.style.includes('101, 67, 33'))
    assert.ok(longFill && shortFill)
    assert.equal(longFill.style, 'rgba(18, 52, 86, 0.2)')
    assert.equal(shortFill.style, 'rgba(101, 67, 33, 0.8)')
  })
})
