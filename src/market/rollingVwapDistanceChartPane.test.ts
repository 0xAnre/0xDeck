import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BaselineSeries,
  LineStyle,
  type AutoscaleInfoProvider,
  type IChartApi,
  type IPriceLine,
  type PriceLineOptions,
} from 'lightweight-charts'
import type { ChartSeriesBundle } from './applyChartLiveCandle.ts'
import { resolveChartPaneRolePane } from './chartPaneRoles.ts'
import {
  applyRollingVwapDistanceHistory,
  applyRollingVwapDistanceLive,
  applyRollingVwapDistanceSettings,
  clearRollingVwapDistanceData,
  createRollingVwapDistanceChartPane,
  deriveRollingVwapDistanceCenters,
  moveRollingVwapDistancePaneAbove,
  removeRollingVwapDistancePane,
  setRollingVwapDistanceData,
  updateRollingVwapDistanceLiveData,
  ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE,
  type RollingVwapDistanceCenterDerivation,
} from './rollingVwapDistanceChartPane.ts'
import {
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
  computeRollingVwapDistancePoints,
  createDefaultRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import { marketStyleColorWithOpacity } from './marketStylePalette.ts'
import {
  computeRollingVwapPointsForSettings,
  createDefaultRollingVwapSettings,
} from './rollingVwapSettings.ts'
import { createRollingVwapInstance } from './rollingVwapInstances.ts'
import type { MarketCandle } from './types.ts'

type FakePoint = { time: number; value?: number; color?: string }

type FakePriceLine = {
  options: PriceLineOptions
  applyOptionsCalls: Partial<PriceLineOptions>[]
}

type FakeSeries = {
  kind: 'baseline' | 'line'
  options: Record<string, unknown>
  stored: FakePoint[]
  setDataCalls: FakePoint[][]
  updateCalls: FakePoint[]
  applyOptionsCalls: Record<string, unknown>[]
  priceLines: FakePriceLine[]
  getPane: () => FakePane
  setPane: (pane: FakePane) => void
  setData: (data: FakePoint[]) => void
  update: (point: FakePoint) => void
  applyOptions: (options: Record<string, unknown>) => void
  createPriceLine: (options: PriceLineOptions) => IPriceLine
  data: () => FakePoint[]
}

type FakePane = {
  stretchFactor: number
  index: number
  series: FakeSeries[]
  setStretchFactor: (factor: number) => void
  getStretchFactor: () => number
  paneIndex: () => number
  moveTo: (index: number) => void
  addSeries: (definition: unknown, options: Record<string, unknown>) => FakeSeries
  getHTMLElement: () => null
}

function makeSeries(kind: 'baseline' | 'line'): FakeSeries {
  let pane: FakePane | null = null
  const series: FakeSeries = {
    kind,
    options: {},
    stored: [],
    setDataCalls: [],
    updateCalls: [],
    applyOptionsCalls: [],
    priceLines: [],
    getPane: () => {
      assert.ok(pane, 'series has no pane')
      return pane
    },
    setPane: (next) => {
      pane = next
    },
    setData: (data) => {
      series.stored = [...data]
      series.setDataCalls.push(series.stored)
    },
    update: (point) => {
      series.updateCalls.push(point)
      const last = series.stored[series.stored.length - 1]
      if (last && last.time === point.time) {
        series.stored = [...series.stored.slice(0, -1), point]
      } else {
        series.stored = [...series.stored, point]
      }
    },
    applyOptions: (options) => {
      series.applyOptionsCalls.push(options)
      series.options = { ...series.options, ...options }
    },
    createPriceLine: (options) => {
      const line: FakePriceLine = { options, applyOptionsCalls: [] }
      series.priceLines.push(line)
      const api: IPriceLine = {
        applyOptions: (next: Partial<PriceLineOptions>) => {
          line.applyOptionsCalls.push(next)
          line.options = { ...line.options, ...next }
        },
        options: () => line.options,
      }
      return api
    },
    data: () => series.stored,
  }
  return series
}

function makeChart(initialStretchFactors: readonly number[] = [2]) {
  const created: FakeSeries[] = []
  const removed: FakeSeries[] = []
  const paneStates = initialStretchFactors.map((stretchFactor, index) => ({
    stretchFactor,
    index,
  }))

  const makePane = (index: number): FakePane => {
    const pane: FakePane = {
      stretchFactor: 1,
      index,
      series: [],
      setStretchFactor: (factor) => {
        pane.stretchFactor = factor
      },
      getStretchFactor: () => pane.stretchFactor,
      paneIndex: () => pane.index,
      moveTo: (target) => {
        pane.index = target
      },
      addSeries: (definition, options) => {
        const series = makeSeries(definition === BaselineSeries ? 'baseline' : 'line')
        series.options = { ...options }
        series.setPane(pane)
        pane.series.push(series)
        created.push(series)
        return series
      },
      getHTMLElement: () => null,
    }
    return pane
  }

  let nextPane: FakePane | null = null
  const chart = {
    addPane: () => {
      const state = { stretchFactor: 1, index: paneStates.length }
      paneStates.push(state)
      nextPane = makePane(state.index)
      const originalSet = nextPane.setStretchFactor
      nextPane.setStretchFactor = (factor) => {
        state.stretchFactor = factor
        originalSet(factor)
      }
      const originalGet = nextPane.getStretchFactor
      nextPane.getStretchFactor = () => {
        void originalGet
        return state.stretchFactor
      }
      return nextPane
    },
    removeSeries: (series: FakeSeries) => {
      removed.push(series)
    },
    panes: () =>
      paneStates.map((state) => ({
        getStretchFactor: () => state.stretchFactor,
      })),
  }
  return {
    chart: chart as unknown as IChartApi,
    created,
    removed,
    get pane() {
      assert.ok(nextPane)
      return nextPane
    },
  }
}

function makeCandles(closes: readonly number[], startTime = 1_700_000_000): MarketCandle[] {
  return closes.map((close, index) => ({
    symbol: 'BTCUSDT',
    interval: '1m',
    time: startTime + index * 60,
    open: close,
    high: close + 10,
    low: close - 10,
    close,
    volume: 1,
    closed: true,
  }))
}

/**
 * Scripted centre for the data tests. The pane derives its own Rolling VWAP from
 * its settings, so a test that wants exact distances injects the derivation
 * instead of building a centre series for a source instance.
 */
let scriptedCentres: readonly { time: number; value?: number }[] = []

const scriptedDerivation: RollingVwapDistanceCenterDerivation = () =>
  scriptedCentres.map((point) => ({ time: point.time, value: point.value ?? 0 }))

/** Pane-only bundle whose applies use the scripted centre above. */
function bundleWithCentres(params: {
  chart: IChartApi
  settings?: Partial<RollingVwapDistanceSettings>
  centers: readonly { time: number; value?: number }[]
}): ChartSeriesBundle {
  scriptedCentres = params.centers
  return {
    rollingVwapDistance: createRollingVwapDistanceChartPane(params.chart, {
      ...createDefaultRollingVwapDistanceSettings(),
      ...params.settings,
    }),
    rollingVwaps: new Map(),
    rsi: null,
  } as unknown as ChartSeriesBundle
}

function distanceSettings(): RollingVwapDistanceSettings {
  return createDefaultRollingVwapDistanceSettings()
}

/**
 * A window the shared interval table rejects on `1m` (365 days needs a 4h
 * chart), so the pane's unsupported-window path can be exercised.
 */
function unsupportedWindow(): RollingVwapDistanceSettings['windowSettings'] {
  return {
    ...createDefaultRollingVwapSettings(),
    fixedTimePeriod: { useFixedTimePeriod: true, days: 365, hours: 0, minutes: 0 },
  }
}

/** Pane only: no Rolling VWAP overlay instance and no centre series anywhere. */
function standaloneBundle(
  chart: IChartApi,
  settings: Partial<RollingVwapDistanceSettings> = {},
): ChartSeriesBundle {
  return {
    rollingVwapDistance: createRollingVwapDistanceChartPane(chart, {
      ...createDefaultRollingVwapDistanceSettings(),
      ...settings,
    }),
    rollingVwaps: new Map(),
    rsi: null,
  } as unknown as ChartSeriesBundle
}

function varyingCandles(count: number): MarketCandle[] {
  return makeCandles(
    Array.from(
      { length: count },
      (_, index) => 30_000 + Math.sin(index / 3) * 250 + index * 2,
    ),
  )
}

function countingDerivation(): {
  deriveCenters: RollingVwapDistanceCenterDerivation
  derivations: () => number
  settings: () => readonly unknown[]
} {
  let count = 0
  const seen: unknown[] = []
  return {
    deriveCenters: (candles, interval, settings) => {
      count += 1
      seen.push(settings)
      return deriveRollingVwapDistanceCenters(candles, interval, settings)
    },
    derivations: () => count,
    settings: () => seen,
  }
}

function distanceAt(candles: readonly MarketCandle[], index: number, vwap: number | null): number {
  assert.ok(vwap !== null && Number.isFinite(vwap) && vwap > 0)
  // The pane's formula is signed: positive above the centre, negative below it.
  return (100 * (candles[index].close - vwap)) / vwap
}

function fillColor(color: string): string {
  return marketStyleColorWithOpacity(
    color,
    ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
  )
}

function transparentFillColor(color: string): string {
  return marketStyleColorWithOpacity(color, 0)
}

function aboveFillColor(): string {
  return fillColor(ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
}

function belowFillColor(): string {
  return fillColor(ROLLING_VWAP_DISTANCE_BELOW_COLOR)
}

describe('rollingVwapDistanceChartPane creation', () => {
  it('creates both threshold fills then the line, line last so it paints above', () => {
    const harness = makeChart()
    const settings = {
      ...distanceSettings(),
      upperLevelPercent: 2.5,
      lowerLevelPercent: -0.5,
    }
    const bundle = createRollingVwapDistanceChartPane(harness.chart, settings)

    // Two threshold washes and one line: the rejected baseline columns are gone.
    assert.deepEqual(
      harness.created.map((series) => series.kind),
      ['baseline', 'baseline', 'line'],
    )
    assert.deepEqual(bundle.fills.above.options.baseValue, { type: 'price', price: 2.5 })
    assert.deepEqual(bundle.fills.below.options.baseValue, { type: 'price', price: -0.5 })
    // Above the upper level: green, fading out towards the pane top.
    assert.equal(
      bundle.fills.above.options.topFillColor1,
      transparentFillColor(ROLLING_VWAP_DISTANCE_ABOVE_COLOR),
    )
    assert.equal(bundle.fills.above.options.topFillColor2, aboveFillColor())
    // The upper fill paints nothing on its bottom side, so the band is empty.
    assert.equal(
      bundle.fills.above.options.bottomFillColor1,
      transparentFillColor(ROLLING_VWAP_DISTANCE_ABOVE_COLOR),
    )
    assert.equal(
      bundle.fills.above.options.bottomFillColor2,
      transparentFillColor(ROLLING_VWAP_DISTANCE_ABOVE_COLOR),
    )
    // Below the lower level: red, fading out towards the pane bottom.
    assert.equal(
      bundle.fills.below.options.bottomFillColor1,
      belowFillColor(),
    )
    assert.equal(
      bundle.fills.below.options.bottomFillColor2,
      transparentFillColor(ROLLING_VWAP_DISTANCE_BELOW_COLOR),
    )
    // The lower fill paints nothing on its top side: no fill between the levels.
    assert.equal(
      bundle.fills.below.options.topFillColor1,
      transparentFillColor(ROLLING_VWAP_DISTANCE_BELOW_COLOR),
    )
    assert.equal(
      bundle.fills.below.options.topFillColor2,
      transparentFillColor(ROLLING_VWAP_DISTANCE_BELOW_COLOR),
    )
    for (const fill of [bundle.fills.above, bundle.fills.below]) {
      assert.equal(fill.options.relativeGradient, false)
      assert.equal(fill.options.lineVisible, false)
      assert.equal(fill.options.lastValueVisible, false)
      assert.equal(fill.options.priceLineVisible, false)
      assert.equal(fill.options.crosshairMarkerVisible, false)
      assert.equal(fill.options.visible, true)
      // The percentage formatter stays on every pane series.
      assert.equal(
        (fill.options.priceFormat as { formatter: (price: number) => string }).formatter(1.234),
        '1.23%',
      )
    }
    assert.equal(
      (bundle.line.options.priceFormat as { formatter: (price: number) => string }).formatter(
        1.234,
      ),
      '1.23%',
    )
    // The series color is the neutral in-band color; out-of-band points carry
    // their own per-point semantic color.
    assert.equal(bundle.line.options.color, settings.lineColor)
    assert.equal(bundle.line.options.lineWidth, settings.lineWidth)
    assert.equal(bundle.line.options.lineStyle, LineStyle.Solid)
    assert.equal(harness.pane.series[0], bundle.fills.above)
    assert.equal(harness.pane.series[1], bundle.fills.below)
    assert.equal(harness.pane.series[2], bundle.line)
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rolling-vwap-distance'), harness.pane)
  })

  it('hides both washes when Threshold Glow is off, like RSI', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, {
      ...distanceSettings(),
      thresholdGlow: false,
    })
    assert.equal(bundle.fills.above.options.visible, false)
    assert.equal(bundle.fills.below.options.visible, false)
  })

  it('creates two subtle dashed level lines without axis badges', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, {
      ...distanceSettings(),
      upperLevelPercent: 1.5,
      lowerLevelPercent: -0.25,
    })
    assert.equal(bundle.referenceLines.upper.options().price, 1.5)
    assert.equal(bundle.referenceLines.upper.options().title, 'Upper')
    assert.equal(bundle.referenceLines.lower.options().price, -0.25)
    assert.equal(bundle.referenceLines.lower.options().title, 'Lower')
    for (const line of [bundle.referenceLines.upper, bundle.referenceLines.lower]) {
      assert.equal(line.options().lineStyle, LineStyle.Dashed)
      // Only the distance line's last-value badge remains on the right axis.
      assert.equal(line.options().axisLabelVisible, false)
      assert.equal(line.options().lineWidth, 1)
    }
  })

  it('merges both signed levels and the 0 % anchor into the pane autoscale', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, {
      ...distanceSettings(),
      upperLevelPercent: 50,
      lowerLevelPercent: -50,
    })
    const provider = bundle.line.options.autoscaleInfoProvider as AutoscaleInfoProvider

    // Distances around zero (±2 %): the +50/−50 reference rows used to
    // vanish because the scale followed the data only. Both levels and the
    // 0 % baseline must stay inside the visible range.
    assert.deepEqual(provider(() => ({ priceRange: { minValue: -2, maxValue: 2 } })), {
      priceRange: { minValue: -50, maxValue: 50 },
    })
    // The load-bearing part of the bug: both reference lines still exist, so
    // an autoscaled range that reaches them draws both dashed rows.
    assert.deepEqual(
      [bundle.referenceLines.upper.options().price, bundle.referenceLines.lower.options().price],
      [50, -50],
    )
    // A data range wider than the levels is widened, never clipped to them.
    assert.deepEqual(provider(() => ({ priceRange: { minValue: -80, maxValue: 3 } })), {
      priceRange: { minValue: -80, maxValue: 50 },
    })
    // The library's own scale margins survive the merge.
    assert.deepEqual(
      provider(() => ({
        priceRange: { minValue: -1, maxValue: 1 },
        margins: { below: 4, above: 6 },
      })),
      {
        priceRange: { minValue: -50, maxValue: 50 },
        margins: { below: 4, above: 6 },
      },
    )
    // No data in the visible range keeps the library behaviour: an empty
    // pane does not build a scale (and level rows) out of the levels alone.
    assert.equal(provider(() => null), null)
    const emptyBase = { priceRange: null }
    assert.equal(provider(() => emptyBase), emptyBase)
  })

  it('re-pins the pane autoscale when the levels change', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    applyRollingVwapDistanceSettings(bundle, {
      ...distanceSettings(),
      upperLevelPercent: 60,
      lowerLevelPercent: -60,
    })
    const provider = bundle.line.options.autoscaleInfoProvider as AutoscaleInfoProvider
    assert.deepEqual(provider(() => ({ priceRange: { minValue: -2, maxValue: 2 } })), {
      priceRange: { minValue: -60, maxValue: 60 },
    })
  })

  it('sizes the pane from the other panes instead of a fixed index', () => {
    const harness = makeChart([2])
    createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    const share = harness.pane.getStretchFactor() / (2 + harness.pane.getStretchFactor())
    assert.ok(Math.abs(share - ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE) < 1e-9)
  })
})

describe('rollingVwapDistanceChartPane line colors', () => {
  it('colors the trace green above the upper level, red below the lower and neutral between', () => {
    const harness = makeChart()
    // Signed distances against a 100 centre: -10 %, -5 %, 0 %, +5 %, +10 %.
    const candles = makeCandles([90, 95, 100, 105, 110])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 6, lowerLevelPercent: -2 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    const result = applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    assert.equal(result.points, 5)

    const line = bundle.rollingVwapDistance!.line.data()
    assert.deepEqual(
      line.map((point) => point.color ?? null),
      [
        ROLLING_VWAP_DISTANCE_BELOW_COLOR, // -10 % — below the -2 % lower level
        ROLLING_VWAP_DISTANCE_BELOW_COLOR, // -5 % — below the lower level
        null, // 0 % — the zero anchor inside the band
        null, // +5 % — inside the neutral band
        ROLLING_VWAP_DISTANCE_ABOVE_COLOR, // +10 % — above the 6 % upper level
      ],
    )
    // Fills never carry a per-point color: their color comes from the gradient.
    for (const fill of [bundle.rollingVwapDistance!.fills.above, bundle.rollingVwapDistance!.fills.below]) {
      assert.deepEqual(
        fill.data().map((point) => point.color ?? null),
        [null, null, null, null, null],
      )
    }
  })

  it('colors exact equality with either level on that level\'s side (RSI parity)', () => {
    const harness = makeChart()
    const candles = makeCandles([105, 98])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 5, lowerLevelPercent: -2 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    assert.deepEqual(
      bundle.rollingVwapDistance!.line.data().map((point) => point.color ?? null),
      [ROLLING_VWAP_DISTANCE_ABOVE_COLOR, ROLLING_VWAP_DISTANCE_BELOW_COLOR],
    )
  })

  it('flips green to red across the zero crossing of the signed distance', () => {
    const harness = makeChart()
    // Price walks from above the centre to below it: +5 %, 0 %, -5 %.
    const candles = makeCandles([105, 100, 95])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 5, lowerLevelPercent: -5 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })

    const pane = bundle.rollingVwapDistance!
    assert.deepEqual(
      pane.line.data().map((point) => point.value),
      [5, 0, -5],
    )
    // Both levels are inclusive, so the two sides switch at the crossings.
    assert.deepEqual(
      pane.line.data().map((point) => point.color ?? null),
      [
        ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
        null,
        ROLLING_VWAP_DISTANCE_BELOW_COLOR,
      ],
    )
    // The zero anchor sits inside the band between the signed levels.
    assert.deepEqual(pane.fills.above.options.baseValue, { type: 'price', price: 5 })
    assert.deepEqual(pane.fills.below.options.baseValue, { type: 'price', price: -5 })
  })

  it('colors the live point from the current signed levels', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 6, lowerLevelPercent: -2 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const liveCandles = makeCandles([110, 140])

    applyRollingVwapDistanceLive(liveCandles, bundle, { deriveCenters: scriptedDerivation })

    const pane = bundle.rollingVwapDistance!
    assert.equal(pane.line.updateCalls.length, 1)
    assert.equal(pane.line.updateCalls[0].value, 40)
    assert.equal(pane.line.updateCalls[0].color, ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    // Both washes carry the same plain point.
    assert.equal(pane.fills.above.updateCalls[0].color, undefined)
    assert.equal(pane.fills.below.updateCalls[0].color, undefined)
  })
})

describe('rollingVwapDistanceChartPane data', () => {
  it('hydrates the full history into the line and both threshold fills', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130, 140])
    const centers = [100, 100, 100, 100]
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 35, lowerLevelPercent: -15 },
      centers: candles.map((candle, index) => ({
        time: candle.time,
        value: centers[index],
      })),
    })

    const result = applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    assert.equal(result.points, 4)

    const pane = bundle.rollingVwapDistance!
    const expected = [
      [candles[0].time, 10],
      [candles[1].time, 20],
      [candles[2].time, 30],
      [candles[3].time, 40],
    ]
    assert.deepEqual(
      pane.fills.above.data().map((point) => [point.time, point.value]),
      expected,
    )
    assert.deepEqual(
      pane.fills.below.data().map((point) => [point.time, point.value]),
      expected,
    )
    assert.deepEqual(
      pane.line.data().map((point) => [point.time, point.value]),
      expected,
    )
    // Each fill is bounded by its own signed level.
    assert.deepEqual(pane.fills.above.options.baseValue, { type: 'price', price: 35 })
    assert.deepEqual(pane.fills.below.options.baseValue, { type: 'price', price: -15 })
    assert.equal(pane.hasData, true)
  })

  it('moves both baseValues and level lines and recolors the loaded points without re-sending fills', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130, 140])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { upperLevelPercent: 35, lowerLevelPercent: -15 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const pane = bundle.rollingVwapDistance!
    const aboveSetDataCalls = pane.fills.above.setDataCalls.length
    const belowSetDataCalls = pane.fills.below.setDataCalls.length
    const pointsBefore = pane.fills.above.data()
    // +10, +20, +30 are inside the +35/-15 band; only +40 is above it.
    assert.deepEqual(
      pane.line.data().map((point) => point.color ?? null),
      [null, null, null, ROLLING_VWAP_DISTANCE_ABOVE_COLOR],
    )

    applyRollingVwapDistanceSettings(pane, {
      ...pane.settings,
      upperLevelPercent: 25,
      lowerLevelPercent: -25,
    })

    assert.deepEqual(pane.fills.above.options.baseValue, { type: 'price', price: 25 })
    assert.deepEqual(pane.fills.below.options.baseValue, { type: 'price', price: -25 })
    assert.equal(pane.referenceLines.upper.options().price, 25)
    assert.equal(pane.referenceLines.lower.options().price, -25)
    assert.equal(pane.line.options.color, distanceSettings().lineColor)
    // The fills keep their loaded data: only the baseValue moved.
    assert.deepEqual(pane.fills.above.data(), pointsBefore)
    assert.equal(pane.fills.above.setDataCalls.length, aboveSetDataCalls)
    assert.equal(pane.fills.below.setDataCalls.length, belowSetDataCalls)
    // The line is recolored from its own data, without a new derivation.
    assert.deepEqual(
      pane.line.data().map((point) => point.color ?? null),
      [null, null, ROLLING_VWAP_DISTANCE_ABOVE_COLOR, ROLLING_VWAP_DISTANCE_ABOVE_COLOR],
    )
    assert.equal(pane.line.data().length, 4)
  })

  it('applies the Threshold Glow toggle to both washes without touching the data', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const pane = bundle.rollingVwapDistance!
    const setDataCalls = pane.fills.above.setDataCalls.length

    applyRollingVwapDistanceSettings(pane, { ...pane.settings, thresholdGlow: false })
    assert.equal(pane.fills.above.options.visible, false)
    assert.equal(pane.fills.below.options.visible, false)

    applyRollingVwapDistanceSettings(pane, { ...pane.settings, thresholdGlow: true })
    assert.equal(pane.fills.above.options.visible, true)
    assert.equal(pane.fills.below.options.visible, true)
    assert.equal(pane.fills.above.setDataCalls.length, setDataCalls)
  })

  it('updates only the live point on a live candle', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const pane = bundle.rollingVwapDistance!
    const historyCalls = pane.fills.above.setDataCalls.length

    const liveCandles = makeCandles([110, 120, 150])
    const liveBundle = bundleWithCentres({
      chart: harness.chart,
      centers: liveCandles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(liveBundle, candles, { deriveCenters: scriptedDerivation })
    const livePane = liveBundle.rollingVwapDistance!
    livePane.fills.above.stored = [...livePane.fills.above.stored.slice(0, -1)]
    livePane.fills.below.stored = [...livePane.fills.below.stored.slice(0, -1)]
    livePane.line.stored = [...livePane.line.stored.slice(0, -1)]
    livePane.fills.above.setDataCalls.length = 0
    livePane.fills.below.setDataCalls.length = 0
    livePane.line.setDataCalls.length = 0

    applyRollingVwapDistanceLive(liveCandles, liveBundle, { deriveCenters: scriptedDerivation })

    assert.equal(livePane.fills.above.updateCalls.length, 1)
    assert.equal(livePane.fills.below.updateCalls.length, 1)
    assert.equal(livePane.line.updateCalls.length, 1)
    assert.equal(livePane.line.updateCalls[0].value, 50)
    assert.equal(livePane.fills.above.updateCalls[0].value, 50)
    assert.equal(livePane.fills.below.updateCalls[0].value, 50)
    assert.equal(livePane.fills.above.updateCalls[0].time, livePane.line.updateCalls[0].time)
    assert.equal(livePane.fills.above.setDataCalls.length, 0)
    assert.equal(livePane.fills.below.setDataCalls.length, 0)
    assert.equal(livePane.line.setDataCalls.length, 0)
    // The original pane and its history call are untouched.
    assert.equal(pane.fills.above.setDataCalls.length, historyCalls)
  })

  it('draws nothing when its own window is unsupported on the interval (no synthetic zero/flat line or fill)', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      settings: { windowSettings: unsupportedWindow() },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(bundle, candles, {
      deriveCenters: derivation.deriveCenters,
    })
    assert.equal(result.points, 0)
    // The shared interval-compatibility table decides, so nothing is derived.
    assert.equal(derivation.derivations(), 0)
    assert.deepEqual(bundle.rollingVwapDistance!.fills.above.data(), [])
    assert.deepEqual(bundle.rollingVwapDistance!.fills.below.data(), [])
    assert.deepEqual(bundle.rollingVwapDistance!.line.data(), [])
    assert.equal(bundle.rollingVwapDistance!.hasData, false)

    // A live tick must not zero-fill the pane either.
    applyRollingVwapDistanceLive(candles, bundle, { deriveCenters: scriptedDerivation })
    assert.deepEqual(bundle.rollingVwapDistance!.line.updateCalls, [])
    assert.equal(derivation.derivations(), 0)
  })

  it('clears a hydrated pane once when its window becomes unsupported and never re-clears it per tick', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const pane = bundle.rollingVwapDistance!
    assert.equal(pane.fills.above.data().length, 2)

    // Edit only the pane's own window: the next apply clears exactly once.
    applyRollingVwapDistanceSettings(pane, {
      ...pane.settings,
      windowSettings: unsupportedWindow(),
    })
    const cleared = applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    assert.equal(cleared.points, 0)
    assert.deepEqual(pane.fills.above.data(), [])
    assert.deepEqual(pane.fills.below.data(), [])
    assert.deepEqual(pane.line.data(), [])
    assert.equal(pane.hasData, false)
    const fillSetDataCalls = pane.fills.above.setDataCalls.length
    const lineSetDataCalls = pane.line.setDataCalls.length

    // While the window is unsupported, live ticks must not re-send `setData([])`.
    for (let tick = 0; tick < 3; tick += 1) {
      applyRollingVwapDistanceLive(candles, bundle, { deriveCenters: scriptedDerivation })
    }
    assert.equal(pane.fills.above.setDataCalls.length, fillSetDataCalls)
    assert.equal(pane.fills.below.setDataCalls.length, fillSetDataCalls)
    assert.equal(pane.line.setDataCalls.length, lineSetDataCalls)
    assert.deepEqual(pane.fills.above.data(), [])
    assert.deepEqual(pane.line.data(), [])
  })

  it('clears instead of zero-filling when the derivation has no usable centre', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      // A zero centre has no percentage distance and must never be drawn as 0 %.
      centers: candles.map((candle) => ({ time: candle.time, value: 0 })),
    })

    const result = applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    assert.equal(result.points, 0)
    assert.deepEqual(bundle.rollingVwapDistance!.fills.above.data(), [])
    assert.deepEqual(bundle.rollingVwapDistance!.line.data(), [])
  })

  it('derives nothing while the indicator is disabled (no pane on the bundle)', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const disabledBundle = {
      rollingVwapDistance: null,
      rollingVwaps: new Map(),
      rsi: null,
    } as unknown as ChartSeriesBundle
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(disabledBundle, candles, {
      deriveCenters: derivation.deriveCenters,
    })
    assert.deepEqual(result, { points: 0 })
    applyRollingVwapDistanceLive(candles, disabledBundle, {
      deriveCenters: derivation.deriveCenters,
    })

    // An off indicator costs nothing: no derivation and no created series.
    assert.equal(derivation.derivations(), 0)
    assert.equal(harness.created.length, 0)
  })

  it('removes both fills and the line and unregisters the pane role', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    setRollingVwapDistanceData(bundle, [{ time: 1_700_000_000, value: 1 }])

    removeRollingVwapDistancePane(harness.chart, bundle)
    assert.deepEqual(
      harness.removed.map((series) => series.kind),
      ['baseline', 'baseline', 'line'],
    )
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rolling-vwap-distance'), null)
  })

  it('paints no wash at exact equality, which is a zero-height baseline', () => {
    const harness = makeChart()
    const candles = makeCandles([100, 110])
    const bundle = bundleWithCentres({
      chart: harness.chart,
      // A band starting at 0 makes an exact 0 % distance sit on the lower level.
      settings: { upperLevelPercent: 1, lowerLevelPercent: 0 },
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: scriptedDerivation })
    const pane = bundle.rollingVwapDistance!
    // The trace takes the lower level's side (RSI-style inclusivity), while the
    // below wash has no height at its own baseline.
    assert.equal(pane.line.data()[0].value, 0)
    assert.equal(pane.line.data()[0].color, ROLLING_VWAP_DISTANCE_BELOW_COLOR)
    assert.deepEqual(pane.fills.above.options.baseValue, { type: 'price', price: 1 })
    assert.deepEqual(pane.fills.below.options.baseValue, { type: 'price', price: 0 })
    assert.equal(
      pane.fills.below.data()[0].value,
      (pane.fills.below.options.baseValue as { price: number }).price,
    )
  })

  it('derives its own Rolling VWAP window from the loaded candles', () => {
    const harness = makeChart()
    const candles = varyingCandles(40)
    const bundle = standaloneBundle(harness.chart, {
      upperLevelPercent: 100,
      lowerLevelPercent: 0,
    })
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(bundle, candles, {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 1)
    assert.equal(result.points, candles.length)

    // Reference: the shared Rolling VWAP calculation plus the formula, so this
    // proves the pane reuses `computeRollingVwapPointsForSettings`.
    const standard = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const pane = bundle.rollingVwapDistance!
    const line = pane.line.data()
    const fill = pane.fills.above.data()
    assert.equal(line.length, candles.length)
    assert.equal(fill.length, candles.length)
    for (let index = 0; index < candles.length; index += 1) {
      const expected = distanceAt(candles, index, standard[index].vwap)
      assert.equal(line[index].time, candles[index].time)
      assert.ok(Math.abs((line[index].value as number) - expected) < 1e-9)
      assert.ok(Math.abs((fill[index].value as number) - expected) < 1e-9)
      // No zero or warm-up filling: only a real distance is drawn (a 0 is
      // legitimate only where the close sits exactly on the centre).
      assert.equal(line[index].value, expected)
      assert.equal(fill[index].value, expected)
    }
  })

  it('patches only the last point on a live candle from its own window', () => {
    const harness = makeChart()
    const closes = Array.from(
      { length: 30 },
      (_, index) => 30_000 + Math.sin(index / 3) * 250 + index * 2,
    )
    const candles = makeCandles(closes)
    const bundle = standaloneBundle(harness.chart, {
      upperLevelPercent: 1,
      lowerLevelPercent: -0.25,
    })
    applyRollingVwapDistanceHistory(bundle, candles)
    const pane = bundle.rollingVwapDistance!
    const historySetDataCalls = pane.fills.above.setDataCalls.length
    const pointsBefore = pane.line.data().length

    const liveCandles = makeCandles([...closes.slice(0, -1), closes[closes.length - 1] + 400])
    const derivation = countingDerivation()
    applyRollingVwapDistanceLive(liveCandles, bundle, {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 1)
    assert.equal(pane.line.setDataCalls.length, historySetDataCalls)
    assert.equal(pane.fills.above.setDataCalls.length, historySetDataCalls)
    assert.equal(pane.fills.below.setDataCalls.length, historySetDataCalls)
    assert.equal(pane.line.updateCalls.length, 1)
    assert.equal(pane.fills.above.updateCalls.length, 1)
    assert.equal(pane.fills.below.updateCalls.length, 1)
    // The live tick replaces the last point instead of appending a new one.
    assert.equal(pane.line.data().length, pointsBefore)

    const lastIndex = liveCandles.length - 1
    const standard = computeRollingVwapPointsForSettings(
      liveCandles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const expected = distanceAt(liveCandles, lastIndex, standard[lastIndex].vwap)
    assert.equal(pane.line.updateCalls[0].time, liveCandles[lastIndex].time)
    assert.ok(Math.abs((pane.line.updateCalls[0].value as number) - expected) < 1e-9)
    assert.ok(Math.abs((pane.fills.above.updateCalls[0].value as number) - expected) < 1e-9)
    assert.ok(Math.abs((pane.fills.below.updateCalls[0].value as number) - expected) < 1e-9)
  })

  it('skips the live point when the derived centre is missing, zero or stale', () => {
    const harness = makeChart()
    const candles = varyingCandles(20)
    const bundle = standaloneBundle(harness.chart)
    applyRollingVwapDistanceHistory(bundle, candles)
    const pane = bundle.rollingVwapDistance!
    const lastCandle = candles[candles.length - 1]

    applyRollingVwapDistanceLive(candles, bundle, { deriveCenters: () => [] })
    applyRollingVwapDistanceLive(candles, bundle, {
      deriveCenters: () => [{ time: lastCandle.time, value: 0 }],
    })
    applyRollingVwapDistanceLive(candles, bundle, {
      deriveCenters: () => [{ time: candles[0].time, value: 30_000 }],
    })

    assert.deepEqual(pane.line.updateCalls, [])
    assert.deepEqual(pane.fills.above.updateCalls, [])
    assert.deepEqual(pane.fills.below.updateCalls, [])
    // The loaded history stays untouched.
    assert.equal(pane.line.data().length, candles.length)
    assert.equal(pane.fills.above.data().length, candles.length)
  })

  it('adds no overlay series and no Rolling VWAP instance for its own window', () => {
    const harness = makeChart()
    const candles = varyingCandles(25)
    const bundle = standaloneBundle(harness.chart)

    const result = applyRollingVwapDistanceHistory(bundle, candles)

    assert.equal(result.points, candles.length)
    assert.equal(bundle.rollingVwaps.size, 0)
    // The only new series are the pane's own two washes + line, in that order.
    assert.deepEqual(
      harness.created.map((series) => series.kind),
      ['baseline', 'baseline', 'line'],
    )
    assert.equal(harness.created[0], bundle.rollingVwapDistance!.fills.above)
    assert.equal(harness.created[1], bundle.rollingVwapDistance!.fills.below)
    assert.equal(harness.created[2], bundle.rollingVwapDistance!.line)
  })

  it('ignores an existing Rolling VWAP overlay instance and keeps its own centre', () => {
    const harness = makeChart()
    const candles = varyingCandles(60)
    // A rendered overlay instance whose centre series would produce absurd
    // distances if the pane ever read it instead of its own window.
    const overlayCentre = makeSeries('line')
    overlayCentre.stored = candles.map((candle) => ({ time: candle.time, value: 1 }))
    const withOverlay = {
      rollingVwapDistance: createRollingVwapDistanceChartPane(
        harness.chart,
        distanceSettings(),
      ),
      rollingVwaps: new Map([
        [
          'rvwap-a',
          {
            center: overlayCentre,
            lastCenterPoint: {
              time: candles[candles.length - 1].time,
              value: 1,
            },
          },
        ],
      ]),
      rsi: null,
    } as unknown as ChartSeriesBundle
    const withoutOverlay = standaloneBundle(harness.chart)

    applyRollingVwapDistanceHistory(withOverlay, candles)
    applyRollingVwapDistanceHistory(withoutOverlay, candles)

    const withLine = withOverlay.rollingVwapDistance!.line.data()
    const withoutLine = withoutOverlay.rollingVwapDistance!.line.data()
    assert.equal(withLine.length, withoutLine.length)
    assert.equal(withLine.length, candles.length)
    for (let index = 0; index < withLine.length; index += 1) {
      assert.equal(withLine[index].time, withoutLine[index].time)
      assert.equal(withLine[index].value, withoutLine[index].value)
    }

    // Live is independent too: the same last point with or without the overlay.
    const liveCandles = varyingCandles(61)
    applyRollingVwapDistanceLive(liveCandles, withOverlay)
    applyRollingVwapDistanceLive(liveCandles, withoutOverlay)
    assert.equal(
      withOverlay.rollingVwapDistance!.line.updateCalls.length,
      1,
    )
    assert.deepEqual(
      withOverlay.rollingVwapDistance!.line.updateCalls.map((point) => point.value),
      withoutOverlay.rollingVwapDistance!.line.updateCalls.map((point) => point.value),
    )
  })

  it('keeps its own window while a differently configured instance exists', () => {
    const harness = makeChart()
    const candles = varyingCandles(30)
    const source = createRollingVwapInstance({ id: 'rvwap-a', randomId: () => 'rvwap-a' })
    source.settings.fixedTimePeriod = {
      useFixedTimePeriod: true,
      days: 0,
      hours: 0,
      minutes: 5,
    }
    const bundle = standaloneBundle(harness.chart)
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(bundle, candles, {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 1)
    // The derivation is the pane's own window, not the instance's.
    assert.deepEqual(
      derivation.settings()[0],
      bundle.rollingVwapDistance!.settings.windowSettings,
    )
    assert.deepEqual(derivation.settings()[0], createDefaultRollingVwapSettings())
    assert.notDeepEqual(
      (derivation.settings()[0] as { fixedTimePeriod: unknown }).fixedTimePeriod,
      source.settings.fixedTimePeriod,
    )
    assert.equal(result.points, candles.length)
    // No overlay series or instance is created for the pane's window.
    assert.equal(bundle.rollingVwaps.size, 0)

    const lastIndex = candles.length - 1
    const own = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const instanceWindow = computeRollingVwapPointsForSettings(candles, '1m', source.settings)
    const ownDistance = distanceAt(candles, lastIndex, own[lastIndex].vwap)
    const instanceDistance = distanceAt(candles, lastIndex, instanceWindow[lastIndex].vwap)
    // The windows really differ, so this is a meaningful comparison.
    assert.ok(Math.abs(ownDistance - instanceDistance) > 1e-6)
    assert.ok(
      Math.abs(
        (bundle.rollingVwapDistance!.line.data()[lastIndex].value as number) - ownDistance,
      ) < 1e-9,
    )
  })
})

describe('moveRollingVwapDistancePaneAbove', () => {
  it('moves the new distance pane above a pane that must stay last (Bottom liquidations)', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    // `chart.addPane()` always appends, so the distance pane starts below the
    // liquidations pane and has to move up one slot.
    harness.pane.index = 2

    moveRollingVwapDistancePaneAbove(bundle, 1)

    assert.equal(harness.pane.paneIndex(), 1)
  })

  it('never moves the distance pane when it already sits at or above the target', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    harness.pane.index = 1
    let moves = 0
    const originalMoveTo = harness.pane.moveTo
    harness.pane.moveTo = (target) => {
      moves += 1
      originalMoveTo(target)
    }

    moveRollingVwapDistancePaneAbove(bundle, 1)
    moveRollingVwapDistancePaneAbove(bundle, 2)

    assert.equal(moves, 0)
  })
})

describe('rollingVwapDistanceChartPane own Rolling VWAP window', () => {
  const fixedWindow = {
    useFixedTimePeriod: true,
    days: 0,
    hours: 0,
    minutes: 15,
  }

  it('derives the pane configured window, not the repository default', () => {
    const harness = makeChart()
    const candles = varyingCandles(90)
    const configured = standaloneBundle(harness.chart, {
      windowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: fixedWindow,
        minBars: 12,
      },
    })
    const fallback = standaloneBundle(harness.chart)
    const settings = configured.rollingVwapDistance!.settings.windowSettings

    applyRollingVwapDistanceHistory(configured, candles)
    applyRollingVwapDistanceHistory(fallback, candles)

    const configuredLine = configured.rollingVwapDistance!.line.data()
    const fallbackLine = fallback.rollingVwapDistance!.line.data()
    assert.equal(configuredLine.length, fallbackLine.length)

    // Reference: the shared calculation for the configured window.
    const expected = computeRollingVwapPointsForSettings(candles, '1m', settings)
    const expectedCentres = expected
      .filter((point) => point.vwap !== null)
      .map((point) => ({ time: point.time, value: point.vwap as number }))
    const lastIndex = candles.length - 1
    assert.ok(
      Math.abs(
        (configuredLine[lastIndex].value as number) -
          distanceAt(candles, lastIndex, expectedCentres[lastIndex].value),
      ) < 1e-9,
    )
    // A shorter fixed window changes the maths compared with the default window.
    assert.ok(
      Math.abs(
        (configuredLine[lastIndex].value as number) -
          (fallbackLine[lastIndex].value as number),
      ) > 1e-6,
    )
  })

  it('produces the centre Rolling VWAP itself produces for the same settings', () => {
    const harness = makeChart()
    const candles = varyingCandles(90)
    const windowSettings = {
      ...createDefaultRollingVwapSettings(),
      fixedTimePeriod: fixedWindow,
      minBars: 12,
    }
    const standalone = standaloneBundle(harness.chart, {
      windowSettings: windowSettings,
    })
    applyRollingVwapDistanceHistory(standalone, candles)

    // An overlay instance with the identical window renders exactly what the
    // shared calculation produces, so comparing against it proves the pane
    // reuses that calculation instead of a parallel implementation.
    const overlay = createRollingVwapInstance({ id: 'rvwap-w', randomId: () => 'rvwap-w' })
    overlay.settings.fixedTimePeriod = { ...fixedWindow }
    overlay.settings.minBars = 12
    const overlayCentres = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      overlay.settings,
    )
      .filter((point) => point.vwap !== null)
      .map((point) => ({ time: point.time, value: point.vwap as number }))
    const overlayDistances = computeRollingVwapDistancePoints(candles, overlayCentres)

    const paneLine = standalone.rollingVwapDistance!.line.data()
    assert.equal(paneLine.length, overlayDistances.length)
    for (let index = 0; index < paneLine.length; index += 1) {
      assert.equal(paneLine[index].time, overlayDistances[index].time)
      assert.ok(
        Math.abs(
          (paneLine[index].value as number) - overlayDistances[index].value,
        ) < 1e-9,
      )
    }
  })
})

describe('rollingVwapDistance window badge (right-axis title)', () => {
  function fixedWindowSettings(
    days: number,
    hours: number,
    minutes: number,
  ): RollingVwapDistanceSettings {
    return {
      ...createDefaultRollingVwapDistanceSettings(),
      windowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days, hours, minutes },
      },
    }
  }

  function withInterval(candles: readonly MarketCandle[], interval: MarketCandle['interval']) {
    return candles.map((candle) => ({ ...candle, interval }))
  }

  it('paints the pane window on the last-value badge and leaves the rest of the badge alone', () => {
    const fourHours = makeChart()
    const fixed = createRollingVwapDistanceChartPane(
      fourHours.chart,
      fixedWindowSettings(0, 4, 0),
    )
    // A fixed period is known at creation, without an interval.
    assert.equal(fixed.line.options.title, '4H')
    // Informational: the last-value badge itself keeps its percent format and
    // the level rows stay badge-free.
    assert.equal(fixed.line.options.lastValueVisible, true)
    assert.equal(fixed.line.options.priceLineVisible, false)
    assert.equal(
      (fixed.line.options.priceFormat as { formatter: (price: number) => string }).formatter(
        0.849722,
      ),
      '0.85%',
    )
    for (const level of [fixed.referenceLines.upper, fixed.referenceLines.lower]) {
      assert.equal(level.options().axisLabelVisible, false)
    }

    // An automatic window needs the active interval: named, never guessed, until
    // one is reported.
    const automatic = makeChart()
    const auto = createRollingVwapDistanceChartPane(automatic.chart, distanceSettings())
    assert.equal(auto.line.options.title, 'Auto')
  })

  it('relabels on a Time period change without data, derivation or geometry work', () => {
    const harness = makeChart()
    const bundle = standaloneBundle(harness.chart)
    const candles = varyingCandles(60)
    const counting = countingDerivation()
    applyRollingVwapDistanceHistory(bundle, candles, { deriveCenters: counting.deriveCenters })
    const pane = bundle.rollingVwapDistance!
    // Automatic on 1m candles: the shared auto window for that interval.
    assert.equal(pane.line.options.title, '1H')

    const derivations = counting.derivations()
    const aboveSetDataCalls = pane.fills.above.setDataCalls.length
    const belowSetDataCalls = pane.fills.below.setDataCalls.length
    const lineUpdateCalls = pane.line.updateCalls.length
    const lineApplyOptionsCalls = pane.line.applyOptionsCalls.length
    const lineSetDataCalls = pane.line.setDataCalls.length
    const pointsBefore = pane.line.data()
    const stretchFactor = harness.pane.stretchFactor

    applyRollingVwapDistanceSettings(pane, fixedWindowSettings(1, 0, 0))

    assert.equal(pane.line.options.title, '1D')
    assert.equal(pane.windowLabel, '1D')
    // Exactly one line presentation write for the change, and the badge rides in
    // it: no second series update and no data rewrite for the label.
    assert.equal(pane.line.applyOptionsCalls.length, lineApplyOptionsCalls + 1)
    assert.equal(pane.line.applyOptionsCalls[lineApplyOptionsCalls].title, '1D')
    assert.equal(pane.line.updateCalls.length, lineUpdateCalls)
    // A window-only change is a pure relabel of already-loaded points: the
    // levels did not move, so no point is recolored and no data is re-sent.
    assert.equal(pane.line.setDataCalls.length, lineSetDataCalls)
    assert.equal(pane.line.data().length, pointsBefore.length)
    // The fills keep their loaded data: a window badge never touches them.
    assert.equal(pane.fills.above.setDataCalls.length, aboveSetDataCalls)
    assert.equal(pane.fills.below.setDataCalls.length, belowSetDataCalls)
    // Back to Auto: the remembered 1m interval resolves the window immediately,
    // still without any data or derivation work for the label.
    applyRollingVwapDistanceSettings(pane, distanceSettings())
    assert.equal(pane.line.options.title, '1H')
    assert.equal(pane.line.applyOptionsCalls.length, lineApplyOptionsCalls + 2)
    assert.equal(pane.line.setDataCalls.length, lineSetDataCalls)
    // No centre derivation, no pane resize.
    assert.equal(counting.derivations(), derivations)
    assert.equal(harness.pane.stretchFactor, stretchFactor)
  })

  it('writes no data at all when an empty pane relabels', () => {
    const harness = makeChart()
    const pane = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())

    applyRollingVwapDistanceSettings(pane, fixedWindowSettings(0, 0, 15))

    assert.equal(pane.line.options.title, '15m')
    assert.equal(pane.hasData, false)
    assert.equal(pane.line.setDataCalls.length, 0)
    assert.equal(pane.line.updateCalls.length, 0)
    assert.equal(pane.fills.above.setDataCalls.length, 0)
    assert.equal(pane.fills.below.setDataCalls.length, 0)
  })

  it('refreshes an automatic window when the interval changes, and only then', () => {
    const harness = makeChart()
    const bundle = standaloneBundle(harness.chart)
    const pane = bundle.rollingVwapDistance!

    applyRollingVwapDistanceHistory(bundle, varyingCandles(60))
    assert.equal(pane.line.options.title, '1H')
    const afterFirstApply = pane.line.applyOptionsCalls.length

    // Same interval again: nothing to relabel.
    applyRollingVwapDistanceHistory(bundle, varyingCandles(60))
    assert.equal(pane.line.applyOptionsCalls.length, afterFirstApply)

    // The interval change arrives with the candles and relabels in the same pass.
    applyRollingVwapDistanceHistory(bundle, withInterval(varyingCandles(60), '1d'))
    assert.equal(pane.line.options.title, '1M')
    assert.equal(pane.line.applyOptionsCalls.length, afterFirstApply + 1)
    assert.deepEqual(pane.line.applyOptionsCalls[afterFirstApply], { title: '1M' })
    assert.equal(pane.line.applyOptionsCalls[afterFirstApply].color, undefined)
    // The badge update carries no data write from the relabel itself.
    assert.equal(pane.line.data().length, 60)
  })

  it('keeps naming the persisted window while that window is unsupported', () => {
    const harness = makeChart()
    const bundle = standaloneBundle(harness.chart, { windowSettings: unsupportedWindow() })
    const pane = bundle.rollingVwapDistance!
    // 365 days: the interval table rejects it on 1m, and the shared formatter
    // still names exactly the persisted window.
    assert.equal(pane.line.options.title, '365D')

    const result = applyRollingVwapDistanceHistory(bundle, varyingCandles(40))
    assert.equal(result.points, 0)
    assert.equal(pane.hasData, false)
    assert.equal(pane.line.options.title, '365D')
    assert.equal(pane.windowLabel, '365D')
  })

  it('never relabels from a data pass, a clear or a live tick', () => {
    const harness = makeChart()
    const bundle = standaloneBundle(harness.chart)
    const pane = bundle.rollingVwapDistance!
    applyRollingVwapDistanceHistory(bundle, varyingCandles(30))
    const afterHistory = pane.line.applyOptionsCalls.length
    assert.equal(pane.line.options.title, '1H')

    setRollingVwapDistanceData(pane, [{ time: 1_700_000_000, value: 0.5 }])
    updateRollingVwapDistanceLiveData(pane, { time: 1_700_000_060, value: 0.6 })
    clearRollingVwapDistanceData(pane)

    assert.equal(pane.line.applyOptionsCalls.length, afterHistory)
    assert.equal(pane.line.options.title, '1H')
  })
})
