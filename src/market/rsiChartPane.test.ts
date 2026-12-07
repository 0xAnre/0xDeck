import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BaselineSeries, LineSeries, LineStyle } from 'lightweight-charts'
import type {
  AutoscaleInfoProvider,
  BaselineStyleOptions,
  IChartApi,
  LineSeriesPartialOptions,
  PriceLineOptions,
} from 'lightweight-charts'
import {
  applyRsiPaneRenderContext,
  applyRsiPaneSettings,
  clearRsiPaneData,
  computeRsiPaneStretchFactor,
  createRsiChartPane,
  moveRsiPaneAbove,
  removeRsiChartPane,
  RSI_PANE_HEIGHT_SHARE,
  RSI_THRESHOLD_FILL_OPACITY_PERCENT,
  rsiPaneHeightShare,
  setRsiPaneHistoryData,
  sumPaneStretchFactors,
  updateRsiPaneLiveData,
  type RsiChartPaneBundle,
} from './rsiChartPane.ts'
import { computeWilderRsi, type RsiSettings } from './rsi.ts'
import { resolveChartPaneRolePane } from './chartPaneRoles.ts'
import {
  RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT,
  RSI_OVERBOUGHT_LINE_COLOR,
  RSI_OVERSOLD_LINE_COLOR,
  rsiNeutralBandLineColor,
} from './rsiLineColors.ts'
import { MARKET_STYLE_DEFAULTS, marketStyleColorWithOpacity } from './marketStylePalette.ts'
import { applyMarketIndicatorPresentationToBundle } from './marketIndicatorPresentationApply.ts'
import type { MarketCandle } from './types.ts'

type FakeLinePoint = { time: number; value: number; color?: string }

type FakePriceLine = {
  options: PriceLineOptions
  applyOptionsCalls: Partial<PriceLineOptions>[]
  applyOptions: (options: Partial<PriceLineOptions>) => void
}

function makeCandle(index: number, close: number): MarketCandle {
  return {
    symbol: 'BTCUSDT',
    interval: '1m',
    time: 1_700_000_000 + index * 60,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
    closed: true,
  }
}

/** Candles from a close series (index i gets time i), one candle per minute. */
function candlesFromCloses(closes: readonly number[]): MarketCandle[] {
  return closes.map((close, index) => makeCandle(index, close))
}

/** RSI 100 on every point: strictly rising closes are always overbought. */
function risingCandles(count = 20): MarketCandle[] {
  return candlesFromCloses(Array.from({ length: count }, (_, index) => 100 + index))
}

/** RSI 0 on every point: strictly falling closes are always oversold. */
function fallingCandles(count = 20): MarketCandle[] {
  return candlesFromCloses(Array.from({ length: count }, (_, index) => 120 - index))
}

/** RSI oscillates around 50 (48.2–53.6 for period 14): strictly between 70/30. */
function oscillatingCandles(count = 30): MarketCandle[] {
  const closes: number[] = [100]
  for (let index = 1; index < count; index += 1) {
    closes.push(closes[index - 1] + (index % 2 === 1 ? 1 : -1))
  }
  return candlesFromCloses(closes)
}

function makeSeries() {
  const setDataCalls: FakeLinePoint[][] = []
  const updateCalls: FakeLinePoint[] = []
  const createdPriceLines: FakePriceLine[] = []
  const applyOptionsCalls: LineSeriesPartialOptions[] = []
  const series = {
    setData: (data: FakeLinePoint[]) => {
      setDataCalls.push(data)
    },
    update: (point: FakeLinePoint) => {
      updateCalls.push(point)
    },
    applyOptions: (options: LineSeriesPartialOptions) => {
      applyOptionsCalls.push(options)
    },
    createPriceLine: (options: PriceLineOptions) => {
      const priceLine: FakePriceLine = {
        options,
        applyOptionsCalls: [],
        applyOptions: (next) => {
          priceLine.applyOptionsCalls.push(next)
          priceLine.options = { ...priceLine.options, ...next }
        },
      }
      createdPriceLines.push(priceLine)
      return priceLine
    },
    // Native price-scale options (scale margins) are applied to the pane scale;
    // the fake only has to accept them, pane sizing is what these tests assert.
    priceScale: () => ({ applyOptions: () => {} }),
    getPane: () => getPane(),
  }
  let getPane = () => ({}) as never
  return {
    series,
    setDataCalls,
    updateCalls,
    createdPriceLines,
    applyOptionsCalls,
    setPane: (pane: unknown) => {
      getPane = () => pane as never
    },
  }
}

type CreatedSeries = {
  definition: unknown
  options: LineSeriesPartialOptions
  bundle: ReturnType<typeof makeSeries>
  label: 'rsi' | 'overboughtFill' | 'oversoldFill' | 'other'
}

/**
 * Fake chart with pane-level stretch-factor state, mirroring how Lightweight
 * Charts sizes panes (`height = factor / totalStretch * plotHeight`). Pane index
 * 0 is the candle pane, seeded by `createChart({ addDefaultPane })` with
 * `DEFAULT_STRETCH_FACTOR * 2` (= 2).
 */
function makeChart(initialPaneStretchFactors: readonly number[] = [2]) {
  const calls: string[] = []
  const createdSeries: CreatedSeries[] = []

  type PaneState = { stretchFactor: number; index: number }
  const paneStates: PaneState[] = initialPaneStretchFactors.map(
    (stretchFactor, index) => ({ stretchFactor, index }),
  )
  // The RSI pane is appended by `chart.addPane()`, like the library does.
  const rsiState: PaneState = { stretchFactor: 1, index: paneStates.length }

  const paneApi = (state: PaneState) => ({
    setStretchFactor: (factor: number) => {
      state.stretchFactor = factor
      calls.push(`stretchFactor:${factor}`)
    },
    getStretchFactor: () => state.stretchFactor,
    paneIndex: () => state.index,
    moveTo: (target: number) => {
      calls.push(`moveTo:${target}`)
      state.index = target
    },
    addSeries: (definition: unknown, options: LineSeriesPartialOptions) => {
      calls.push('pane.addSeries')
      const bundle = makeSeries()
      bundle.setPane(pane)
      const baselineCount = createdSeries.filter(
        (created) => created.definition === BaselineSeries,
      ).length
      const label =
        definition === LineSeries
          ? 'rsi'
          : definition === BaselineSeries
            ? baselineCount === 0
              ? 'overboughtFill'
              : 'oversoldFill'
            : 'other'
      createdSeries.push({ definition, options, bundle, label })
      return bundle.series
    },
  })

  const pane = paneApi(rsiState)

  const chart = {
    addPane: () => {
      calls.push('chart.addPane')
      paneStates.push(rsiState)
      return pane
    },
    removeSeries: (series: unknown) => {
      const created = createdSeries.find((entry) => entry.bundle.series === series)
      calls.push(`removeSeries:${created?.label ?? 'other'}`)
    },
    removePane: () => {
      calls.push('removePane')
    },
    // The library returns a fresh `IPaneApi` per call, so tests must never rely
    // on object identity here.
    panes: () => paneStates.map((state) => paneApi(state)),
  }

  return {
    chart: chart as unknown as IChartApi,
    calls,
    pane,
    paneStates,
    get seriesBundle() {
      return createdSeries.find((created) => created.label === 'rsi')!.bundle
    },
    baselineSeriesBundles: () =>
      createdSeries
        .filter((created) => created.definition === BaselineSeries)
        .map((created) => created.bundle),
    createdSeries: () => createdSeries,
    setPaneIndex: (next: number) => {
      rsiState.index = next
    },
    /** Simulate a user dragging the candle/RSI separator: totals are preserved. */
    dragPaneSeparator: (candleStretchFactor: number, rsiStretchFactor: number) => {
      paneStates[0].stretchFactor = candleStretchFactor
      rsiState.stretchFactor = rsiStretchFactor
    },
    stretchFactorCalls: () =>
      calls.filter((call) => call.startsWith('stretchFactor:')),
    createdSeriesOptions: () =>
      createdSeries.find((created) => created.label === 'rsi')?.options ?? {},
  }
}

const DEFAULTS: RsiSettings = {
  period: 14,
  overbought: 70,
  oversold: 30,
  thresholdGlow: true,
}

/** Candle pane baseline seeded by `createChart({ addDefaultPane })`. */
const CANDLE_BASELINE = 2

/** Stretch factor the RSI pane opens with on a fresh chart. */
const DEFAULT_STRETCH_FACTOR = computeRsiPaneStretchFactor(CANDLE_BASELINE)

/** Series colour of the in-band stroke: primary line colour at the fixed fade. */
const DEFAULT_IN_BAND_COLOR = rsiNeutralBandLineColor(
  MARKET_STYLE_DEFAULTS.primaryLine.color,
  MARKET_STYLE_DEFAULTS.primaryLine.opacityPercent,
)

function assertShare(actual: number, expected: number, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `expected share ${expected}, got ${actual}`,
  )
}

describe('createRsiChartPane', () => {
  it('creates its own native pane and adds the line and both fill series inside it', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)

    assert.deepEqual(harness.calls, [
      'chart.addPane',
      `stretchFactor:${DEFAULT_STRETCH_FACTOR}`,
      'pane.addSeries',
      'pane.addSeries',
      'pane.addSeries',
    ])
    assert.equal(bundle.pane, harness.pane)
    assert.equal(bundle.series, harness.seriesBundle.series)
    assert.deepEqual(bundle.settings, DEFAULTS)
  })

  it('bounds the RSI scale to the visible 5-95 range through the series autoscale provider', () => {
    const harness = makeChart()
    createRsiChartPane(harness.chart, DEFAULTS)
    const provider = harness.createdSeriesOptions().autoscaleInfoProvider as AutoscaleInfoProvider
    assert.deepEqual(provider(() => null), {
      priceRange: { minValue: 5, maxValue: 95 },
    })
  })

  it('creates the two native baseline fill series with threshold base values and gradient stops', () => {
    const harness = makeChart()
    createRsiChartPane(harness.chart, DEFAULTS)

    const created = harness.createdSeries()
    assert.deepEqual(
      created.map((entry) => entry.definition),
      [LineSeries, BaselineSeries, BaselineSeries],
    )
    const overboughtOptions = created[1].options as BaselineStyleOptions
    const oversoldOptions = created[2].options as BaselineStyleOptions

    const overboughtFill = marketStyleColorWithOpacity(
      RSI_OVERBOUGHT_LINE_COLOR,
      RSI_THRESHOLD_FILL_OPACITY_PERCENT,
    )
    const overboughtStop = marketStyleColorWithOpacity(RSI_OVERBOUGHT_LINE_COLOR, 0)
    const oversoldFill = marketStyleColorWithOpacity(
      RSI_OVERSOLD_LINE_COLOR,
      RSI_THRESHOLD_FILL_OPACITY_PERCENT,
    )
    const oversoldStop = marketStyleColorWithOpacity(RSI_OVERSOLD_LINE_COLOR, 0)

    assert.deepEqual(overboughtOptions.baseValue, { type: 'price', price: 70 })
    assert.equal(overboughtOptions.relativeGradient, false)
    // `topFillColor2` sits at `baseValue`, so the opacity belongs there.
    assert.equal(overboughtOptions.topFillColor1, overboughtStop)
    assert.equal(overboughtOptions.topFillColor2, overboughtFill)
    assert.equal(overboughtOptions.bottomFillColor1, overboughtStop)
    assert.equal(overboughtOptions.bottomFillColor2, overboughtStop)

    assert.deepEqual(oversoldOptions.baseValue, { type: 'price', price: 30 })
    assert.equal(oversoldOptions.relativeGradient, false)
    // `bottomFillColor1` sits at `baseValue`, so the opacity belongs there.
    assert.equal(oversoldOptions.topFillColor1, oversoldStop)
    assert.equal(oversoldOptions.topFillColor2, oversoldStop)
    assert.equal(oversoldOptions.bottomFillColor1, oversoldFill)
    assert.equal(oversoldOptions.bottomFillColor2, oversoldStop)

    for (const options of [overboughtOptions, oversoldOptions]) {
      assert.equal(options.visible, true)
      assert.equal(options.lineVisible, false)
      assert.equal(options.lastValueVisible, false)
      assert.equal(options.priceLineVisible, false)
      assert.equal(options.crosshairMarkerVisible, false)
      assert.equal(options.pointMarkersVisible, false)
      const provider = options.autoscaleInfoProvider as AutoscaleInfoProvider
      assert.deepEqual(provider(() => null), {
        priceRange: { minValue: 5, maxValue: 95 },
      })
    }
  })

  it('paints the line at the fixed neutral-band fade by default', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)

    assert.equal(harness.createdSeriesOptions().color, DEFAULT_IN_BAND_COLOR)
    assert.equal(harness.createdSeriesOptions().color, 'rgba(212, 212, 212, 0.6)')
    // The integer BTC-perp price format is per series on the candle scale; the
    // RSI value scale keeps its own default formatting.
    assert.equal('priceFormat' in harness.createdSeriesOptions(), false)
    assert.equal(bundle.lineColor, MARKET_STYLE_DEFAULTS.primaryLine.color)
    assert.equal(bundle.lineOpacityPercent, MARKET_STYLE_DEFAULTS.primaryLine.opacityPercent)
    assert.equal(RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT, 60)
  })

  it('applies the fixed theme contrast floor and recomputes it on a theme change', () => {
    const dark = makeChart()
    createRsiChartPane(dark.chart, DEFAULTS, null, {
      backgroundColor: 'rgb(0, 0, 0)',
      foregroundColor: 'rgb(250, 250, 250)',
    })
    assert.equal(dark.createdSeriesOptions().color, DEFAULT_IN_BAND_COLOR)

    const cream = makeChart()
    const creamBundle = createRsiChartPane(cream.chart, DEFAULTS, null, {
      backgroundColor: 'rgb(253, 246, 227)',
      foregroundColor: 'rgb(47, 36, 28)',
    })
    assert.notEqual(cream.createdSeriesOptions().color, DEFAULT_IN_BAND_COLOR)
    assert.deepEqual(creamBundle.renderContext, {
      backgroundColor: 'rgb(253, 246, 227)',
      foregroundColor: 'rgb(47, 36, 28)',
    })

    // A theme change only re-applies the in-band series colour: no history is re-sent.
    const setDataBefore = cream.seriesBundle.setDataCalls.length
    applyRsiPaneRenderContext(creamBundle, {
      backgroundColor: 'rgb(0, 0, 0)',
      foregroundColor: 'rgb(250, 250, 250)',
    })
    assert.equal(cream.seriesBundle.applyOptionsCalls.at(-1)?.color, DEFAULT_IN_BAND_COLOR)
    assert.equal(cream.seriesBundle.setDataCalls.length, setDataBefore)
  })

  it('paints the overbought side green and the oversold side red across wash and points', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    const created = harness.createdSeries()
    const overboughtWash = created[1].options as BaselineStyleOptions
    const oversoldWash = created[2].options as BaselineStyleOptions
    const [overboughtLine, oversoldLine] = harness.seriesBundle.createdPriceLines

    assert.equal(RSI_OVERBOUGHT_LINE_COLOR, '#22C55E')
    assert.equal(RSI_OVERSOLD_LINE_COLOR, '#EF4444')

    // Both level lines are neutral palette-secondary chrome, not side colours.
    const levelColor = marketStyleColorWithOpacity(
      MARKET_STYLE_DEFAULTS.secondaryLine.color,
      MARKET_STYLE_DEFAULTS.secondaryLine.opacityPercent,
    )
    assert.equal(overboughtLine.options.color, levelColor)
    assert.equal(oversoldLine.options.color, levelColor)

    // The wash opacity sits on the threshold-adjacent stop.
    assert.equal(
      overboughtWash.topFillColor2,
      marketStyleColorWithOpacity(
        RSI_OVERBOUGHT_LINE_COLOR,
        RSI_THRESHOLD_FILL_OPACITY_PERCENT,
      ),
    )
    assert.equal(
      oversoldWash.bottomFillColor1,
      marketStyleColorWithOpacity(
        RSI_OVERSOLD_LINE_COLOR,
        RSI_THRESHOLD_FILL_OPACITY_PERCENT,
      ),
    )

    // Out-of-band line segments carry the full semantic colour, matching the
    // wash for the same side.
    setRsiPaneHistoryData(bundle, risingCandles(20))
    const overboughtPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.ok(overboughtPoints.length > 0)
    for (const point of overboughtPoints) {
      assert.equal(point.color, RSI_OVERBOUGHT_LINE_COLOR)
    }
    setRsiPaneHistoryData(bundle, fallingCandles(20))
    const oversoldPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.ok(oversoldPoints.length > 0)
    for (const point of oversoldPoints) {
      assert.equal(point.color, RSI_OVERSOLD_LINE_COLOR)
    }
  })

  it('creates only the overbought and oversold reference lines from the settings', () => {
    const harness = makeChart()
    createRsiChartPane(harness.chart, {
      period: 21,
      overbought: 80,
      oversold: 20,
      thresholdGlow: true,
    })
    const prices = harness.seriesBundle.createdPriceLines.map((line) => line.options.price)
    assert.deepEqual(prices, [80, 20])
    // The former middle (50) line is gone: nothing is drawn between the two
    // thresholds any more.
    assert.equal(harness.seriesBundle.createdPriceLines.length, 2)
    assert.equal(prices.includes(50), false)
  })
})

describe('RSI pane role registration', () => {
  it('registers the pane by series identity and forgets it on removal', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rsi'), harness.pane)

    removeRsiChartPane(harness.chart, bundle)
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rsi'), null)
    assert.equal(harness.calls.at(-1), 'removeSeries:rsi')
  })
})

describe('applyRsiPaneSettings', () => {
  it('moves only the overbought/oversold lines and keeps the bundle settings in sync', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    applyRsiPaneSettings(bundle, {
      period: 21,
      overbought: 85,
      oversold: 15,
      thresholdGlow: true,
    })

    const [overbought, oversold] = harness.seriesBundle.createdPriceLines
    assert.deepEqual(bundle.settings, {
      period: 21,
      overbought: 85,
      oversold: 15,
      thresholdGlow: true,
    })
    assert.deepEqual(overbought.applyOptionsCalls, [{ price: 85, title: '85' }])
    assert.deepEqual(oversold.applyOptionsCalls, [{ price: 15, title: '15' }])
    // Only the two threshold lines exist, so no removed line is ever updated.
    assert.equal(harness.seriesBundle.createdPriceLines.length, 2)
  })

  it('re-applies the new thresholds to both native baseline series', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    applyRsiPaneSettings(bundle, {
      period: 21,
      overbought: 85,
      oversold: 15,
      thresholdGlow: true,
    })

    const [overboughtFill, oversoldFill] = harness.baselineSeriesBundles()
    assert.deepEqual(overboughtFill.applyOptionsCalls, [
      { baseValue: { type: 'price', price: 85 }, visible: true },
    ])
    assert.deepEqual(oversoldFill.applyOptionsCalls, [
      { baseValue: { type: 'price', price: 15 }, visible: true },
    ])
    // Threshold changes must not trigger a candle refetch or history re-send.
    assert.equal(harness.seriesBundle.setDataCalls.length, 0)
  })

  it('sanitizes invalid settings and applies the glow toggle to both fill series', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    applyRsiPaneSettings(bundle, {
      period: 0,
      overbought: 10,
      oversold: 90,
      thresholdGlow: false,
    })
    assert.deepEqual(bundle.settings, {
      period: 2,
      overbought: 70,
      oversold: 30,
      thresholdGlow: false,
    })
    const [overboughtFill, oversoldFill] = harness.baselineSeriesBundles()
    assert.deepEqual(overboughtFill.applyOptionsCalls.at(-1), {
      baseValue: { type: 'price', price: 70 },
      visible: false,
    })
    assert.deepEqual(oversoldFill.applyOptionsCalls.at(-1), {
      baseValue: { type: 'price', price: 30 },
      visible: false,
    })
  })
})

describe('RSI pane data', () => {
  function candles(): MarketCandle[] {
    return risingCandles(20)
  }

  function pointColors(points: readonly FakeLinePoint[]): (string | undefined)[] {
    return points.map((point) => point.color)
  }

  it('sets Wilder RSI history computed from the candles', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    setRsiPaneHistoryData(bundle, candles())

    const expected = computeWilderRsi(candles(), 14)
    assert.equal(harness.seriesBundle.setDataCalls.length, 1)
    // Points also carry a threshold color now, so compare the RSI values only.
    assert.deepEqual(
      harness.seriesBundle.setDataCalls[0].map(({ time, value }) => ({ time, value })),
      expected,
    )
    for (const fillSeries of harness.baselineSeriesBundles()) {
      assert.deepEqual(fillSeries.setDataCalls, [expected])
    }
  })

  it('colors every history point from the thresholds, not just the last one', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)

    setRsiPaneHistoryData(bundle, risingCandles(20))
    const overboughtPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.equal(overboughtPoints.length, computeWilderRsi(risingCandles(20), 14).length)
    assert.deepEqual(pointColors(overboughtPoints), [
      ...Array.from({ length: overboughtPoints.length }, () => RSI_OVERBOUGHT_LINE_COLOR),
    ])

    setRsiPaneHistoryData(bundle, fallingCandles(20))
    const oversoldPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.equal(oversoldPoints.length, computeWilderRsi(fallingCandles(20), 14).length)
    assert.deepEqual(pointColors(oversoldPoints), [
      ...Array.from({ length: oversoldPoints.length }, () => RSI_OVERSOLD_LINE_COLOR),
    ])
  })

  it('keeps in-band history points on the faded series color', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    setRsiPaneHistoryData(bundle, oscillatingCandles(30))

    const points = harness.seriesBundle.setDataCalls[0] ?? []
    const values = computeWilderRsi(oscillatingCandles(30), 14)
    assert.equal(points.length, values.length)
    for (const [index, point] of points.entries()) {
      assert.equal(point.value, values[index].value)
      assert.ok(point.value > DEFAULTS.oversold && point.value < DEFAULTS.overbought)
      assert.equal('color' in point, false)
    }
    // No per-point colour means the pane's faded series colour paints them.
    assert.equal(harness.createdSeriesOptions().color, DEFAULT_IN_BAND_COLOR)
  })

  it('recolors the already-loaded line when only the thresholds change', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    const history = oscillatingCandles(30)
    setRsiPaneHistoryData(bundle, history)
    assert.deepEqual(pointColors(harness.seriesBundle.setDataCalls[0] ?? []), [
      ...Array.from({ length: computeWilderRsi(history, 14).length }, () => undefined),
    ])

    // Mirrors `handleRsiSettingsChange`: apply the settings, then recolor from
    // the candles that are already loaded (no refetch).
    applyRsiPaneSettings(bundle, {
      period: 14,
      overbought: 40,
      oversold: 20,
      thresholdGlow: true,
    })
    setRsiPaneHistoryData(bundle, history)
    const overboughtPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.deepEqual(pointColors(overboughtPoints), [
      ...Array.from(
        { length: overboughtPoints.length },
        () => RSI_OVERBOUGHT_LINE_COLOR,
      ),
    ])

    applyRsiPaneSettings(bundle, {
      period: 14,
      overbought: 90,
      oversold: 60,
      thresholdGlow: true,
    })
    setRsiPaneHistoryData(bundle, history)
    const oversoldPoints = harness.seriesBundle.setDataCalls.at(-1) ?? []
    assert.deepEqual(pointColors(oversoldPoints), [
      ...Array.from({ length: oversoldPoints.length }, () => RSI_OVERSOLD_LINE_COLOR),
    ])
  })

  it('updates only the last RSI point on a live candle', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    const live = [...candles(), makeCandle(20, 140)]
    updateRsiPaneLiveData(bundle, live)

    const expected = computeWilderRsi(live, 14)
    const last = expected[expected.length - 1]
    // The live point is overbought here, so it also carries the green override.
    assert.deepEqual(harness.seriesBundle.updateCalls, [
      { ...last, color: RSI_OVERBOUGHT_LINE_COLOR },
    ])
  })

  it('carries the threshold color on live updates in both directions', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)

    updateRsiPaneLiveData(bundle, fallingCandles(20))
    assert.deepEqual(pointColors(harness.seriesBundle.updateCalls), [
      RSI_OVERSOLD_LINE_COLOR,
    ])

    updateRsiPaneLiveData(bundle, risingCandles(20))
    assert.deepEqual(pointColors(harness.seriesBundle.updateCalls), [
      RSI_OVERSOLD_LINE_COLOR,
      RSI_OVERBOUGHT_LINE_COLOR,
    ])
  })

  it('omits the color on a live update between the thresholds', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    const live = oscillatingCandles(31)
    updateRsiPaneLiveData(bundle, live)

    const [update] = harness.seriesBundle.updateCalls
    const values = computeWilderRsi(live, 14)
    assert.deepEqual(update, values[values.length - 1])
    assert.equal('color' in update, false)
    // The live point inherits the same faded series colour as history points.
    assert.equal(harness.createdSeriesOptions().color, DEFAULT_IN_BAND_COLOR)
  })

  it('applies presentation colour and opacity to the in-band line without re-sending history', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    setRsiPaneHistoryData(bundle, risingCandles(20))
    const history = harness.seriesBundle.setDataCalls.at(-1) ?? []
    const setDataCallsBefore = harness.seriesBundle.setDataCalls.length
    const chartBundle = { rsi: bundle } as unknown as Parameters<
      typeof applyMarketIndicatorPresentationToBundle
    >[0]

    applyMarketIndicatorPresentationToBundle(chartBundle, 'rsi', {
      color: '#112233',
      opacity: 50,
      lineWidth: 2,
      lineStyle: 'dotted',
    })

    // Presentation opacity and the fixed band fade multiply: 50 % * 60 % = 30 %.
    assert.deepEqual(harness.seriesBundle.applyOptionsCalls.at(-1), {
      color: 'rgba(17, 34, 51, 0.3)',
      lineWidth: 2,
      lineStyle: LineStyle.Dotted,
    })
    assert.equal(bundle.lineColor, '#112233')
    assert.equal(bundle.lineOpacityPercent, 50)
    // A presentation change is a series-option change only: the already-loaded
    // line (including its full-opacity threshold points) is not re-sent.
    assert.equal(harness.seriesBundle.setDataCalls.length, setDataCallsBefore)
    assert.deepEqual(harness.seriesBundle.setDataCalls.at(-1), history)
    for (const point of history) {
      assert.equal(point.color, RSI_OVERBOUGHT_LINE_COLOR)
    }

    // Opacity-only follow-up keeps the presentation colour and re-folds the fade.
    applyMarketIndicatorPresentationToBundle(chartBundle, 'rsi', { opacity: 25 })
    assert.equal(
      harness.seriesBundle.applyOptionsCalls.at(-1)?.color,
      'rgba(17, 34, 51, 0.15)',
    )
    assert.equal(harness.seriesBundle.setDataCalls.length, setDataCallsBefore)
  })

  it('skips live updates while there are not enough candles for the period', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    updateRsiPaneLiveData(bundle, [makeCandle(0, 100), makeCandle(1, 101)])
    assert.deepEqual(harness.seriesBundle.updateCalls, [])
    for (const fillSeries of harness.baselineSeriesBundles()) {
      assert.deepEqual(fillSeries.updateCalls, [])
    }
  })

  it('clears all three series without touching the pane', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    clearRsiPaneData(bundle)
    assert.deepEqual(harness.seriesBundle.setDataCalls, [[]])
    for (const fillSeries of harness.baselineSeriesBundles()) {
      assert.deepEqual(fillSeries.setDataCalls, [[]])
    }
    assert.deepEqual(harness.calls, [
      'chart.addPane',
      `stretchFactor:${DEFAULT_STRETCH_FACTOR}`,
      'pane.addSeries',
      'pane.addSeries',
      'pane.addSeries',
    ])
  })
})

describe('RSI native threshold fill', () => {
  it('keeps the single fixed fill opacity constant', () => {
    assert.equal(RSI_THRESHOLD_FILL_OPACITY_PERCENT, 25)
  })

  it('feeds both native fill series the same history, live point and clear as the line', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    const history = risingCandles(20)
    const fillSeries = harness.baselineSeriesBundles()
    assert.equal(fillSeries.length, 2)

    setRsiPaneHistoryData(bundle, history)
    const expectedHistory = computeWilderRsi(history, 14)
    for (const fill of fillSeries) {
      assert.deepEqual(fill.setDataCalls, [expectedHistory])
    }

    const live = [...history, makeCandle(20, 140)]
    updateRsiPaneLiveData(bundle, live)
    const liveValues = computeWilderRsi(live, 14)
    const expectedLivePoint = liveValues[liveValues.length - 1]
    for (const fill of fillSeries) {
      assert.deepEqual(fill.updateCalls, [expectedLivePoint])
    }

    clearRsiPaneData(bundle)
    for (const fill of fillSeries) {
      assert.deepEqual(fill.setDataCalls.at(-1), [])
    }
  })

  it('removes both baseline series with the RSI line', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    removeRsiChartPane(harness.chart, bundle)

    assert.deepEqual(harness.calls.slice(-3), [
      'removeSeries:overboughtFill',
      'removeSeries:oversoldFill',
      'removeSeries:rsi',
    ])
  })
})

describe('RSI pane default height', () => {
  it('derives the stretch factor from the candle-pane baseline so the pane opens at 22 %', () => {
    const factor = computeRsiPaneStretchFactor(CANDLE_BASELINE)
    // The old constant 0.35 only produced 0.35 / (2 + 0.35) ≈ 14.9 %.
    assert.equal(factor, (CANDLE_BASELINE * RSI_PANE_HEIGHT_SHARE) / (1 - RSI_PANE_HEIGHT_SHARE))
    assertShare(factor / (CANDLE_BASELINE + factor), RSI_PANE_HEIGHT_SHARE)
    assert.ok(Math.abs(RSI_PANE_HEIGHT_SHARE - 0.22) < 1e-9)
  })

  it('keeps the share at 22 % for any other-pane total (dragged candles, extra panes)', () => {
    for (const otherStretchTotal of [1, 1.4, 2, 3.5, 8]) {
      const factor = computeRsiPaneStretchFactor(otherStretchTotal)
      assertShare(factor / (otherStretchTotal + factor), RSI_PANE_HEIGHT_SHARE)
    }
  })

  it('falls back to the candle-pane baseline when the chart reports no other panes', () => {
    const fallback = computeRsiPaneStretchFactor(CANDLE_BASELINE)
    assert.equal(computeRsiPaneStretchFactor(0), fallback)
    assert.equal(computeRsiPaneStretchFactor(-1), fallback)
    assert.equal(computeRsiPaneStretchFactor(Number.NaN), fallback)
    assert.equal(computeRsiPaneStretchFactor(Number.POSITIVE_INFINITY), fallback)
  })

  it('clamps a degenerate remembered share instead of collapsing the pane', () => {
    const clampedMax = computeRsiPaneStretchFactor(CANDLE_BASELINE, 0.8)
    assert.equal(computeRsiPaneStretchFactor(CANDLE_BASELINE, 0.99), clampedMax)
    assert.ok(computeRsiPaneStretchFactor(CANDLE_BASELINE, 0) > 0)
    assert.equal(
      computeRsiPaneStretchFactor(CANDLE_BASELINE, Number.NaN),
      computeRsiPaneStretchFactor(CANDLE_BASELINE),
    )
  })

  it('sets the sizing factor once, on creation, using the live total of other panes', () => {
    // Candle pane only: 2.
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    assert.equal(sumPaneStretchFactors(harness.chart), CANDLE_BASELINE + DEFAULT_STRETCH_FACTOR)
    assertShare(rsiPaneHeightShare(harness.chart, bundle.pane) ?? 0, RSI_PANE_HEIGHT_SHARE)

    // Candle pane plus a fixed-height liquidations pane that is already there.
    const withLiquidations = makeChart([CANDLE_BASELINE, 0.7])
    const liquidationsBundle = createRsiChartPane(withLiquidations.chart, DEFAULTS)
    assertShare(
      rsiPaneHeightShare(withLiquidations.chart, liquidationsBundle.pane) ?? 0,
      RSI_PANE_HEIGHT_SHARE,
    )
  })

  it('never re-applies the default factor on later RSI updates (manual drag wins)', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    // The user drags the candle/RSI separator: the pair keeps its stretch total.
    const draggedRsiStretch = 1.5
    harness.dragPaneSeparator(
      CANDLE_BASELINE + DEFAULT_STRETCH_FACTOR - draggedRsiStretch,
      draggedRsiStretch,
    )

    applyRsiPaneSettings(bundle, {
      period: 21,
      overbought: 80,
      oversold: 20,
      thresholdGlow: true,
    })
    setRsiPaneHistoryData(bundle, risingCandles(20))
    updateRsiPaneLiveData(bundle, risingCandles(20))
    clearRsiPaneData(bundle)
    moveRsiPaneAbove(bundle, 0)

    assert.deepEqual(harness.stretchFactorCalls(), [`stretchFactor:${DEFAULT_STRETCH_FACTOR}`])
    assert.equal(bundle.pane.getStretchFactor(), 1.5)
  })

  it('restores a user-dragged share when the pane is re-created after a toggle', () => {
    const harness = makeChart()
    const firstBundle = createRsiChartPane(harness.chart, DEFAULTS)
    // Drag the RSI pane taller than the default 22 %.
    const draggedRsiStretch = 1.5
    harness.dragPaneSeparator(
      CANDLE_BASELINE + DEFAULT_STRETCH_FACTOR - draggedRsiStretch,
      draggedRsiStretch,
    )
    const draggedShare = rsiPaneHeightShare(harness.chart, firstBundle.pane)
    assert.ok(draggedShare !== null && draggedShare > RSI_PANE_HEIGHT_SHARE)

    // Indicator toggled off …
    removeRsiChartPane(harness.chart, firstBundle)
    harness.paneStates.pop()
    // … and on again with the remembered share.
    const secondBundle = createRsiChartPane(harness.chart, DEFAULTS, draggedShare)
    assertShare(rsiPaneHeightShare(harness.chart, secondBundle.pane) ?? 0, draggedShare)
    assert.ok(Math.abs(secondBundle.pane.getStretchFactor() - draggedRsiStretch) < 1e-9)
  })

  it('returns null instead of a bogus share when no stretch total is available', () => {
    const harness = makeChart([])
    assert.equal(sumPaneStretchFactors(harness.chart), 0)
    assert.equal(rsiPaneHeightShare(harness.chart, harness.pane), null)
  })
})

describe('removeRsiChartPane', () => {
  it('removes only the RSI series and never a pane index', () => {
    const harness = makeChart()
    const bundle: RsiChartPaneBundle = createRsiChartPane(harness.chart, DEFAULTS)
    removeRsiChartPane(harness.chart, bundle)

    assert.deepEqual(harness.calls.slice(-1), ['removeSeries:rsi'])
    assert.equal(harness.calls.includes('removePane'), false)
    assert.equal(harness.calls.includes('removeSeries:other'), false)
  })
})

describe('moveRsiPaneAbove', () => {
  it('moves the new RSI pane above a pane that must stay last (Bottom liquidations)', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    // `chart.addPane()` always appends, so the RSI pane starts below the
    // liquidations pane and has to move up one slot.
    harness.setPaneIndex(2)
    harness.calls.length = 0

    moveRsiPaneAbove(bundle, 1)

    assert.deepEqual(harness.calls, ['moveTo:1'])
    assert.equal(harness.pane.paneIndex(), 1)
  })

  it('never moves the RSI pane when it already sits at or above the target', () => {
    const harness = makeChart()
    const bundle = createRsiChartPane(harness.chart, DEFAULTS)
    harness.setPaneIndex(1)
    harness.calls.length = 0

    moveRsiPaneAbove(bundle, 1)
    moveRsiPaneAbove(bundle, 2)

    assert.deepEqual(harness.calls, [])
  })
})
