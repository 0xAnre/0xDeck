import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  HistogramSeries,
  LineStyle,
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
  createRollingVwapDistanceChartPane,
  removeRollingVwapDistancePane,
  setRollingVwapDistanceData,
  ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE,
} from './rollingVwapDistanceChartPane.ts'
import {
  DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT,
  createDefaultRollingVwapDistanceSettings,
  rollingVwapDistanceHistogramColor,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import { createDefaultRollingVwapSettings } from './rollingVwapSettings.ts'
import { createRollingVwapInstance } from './rollingVwapInstances.ts'
import type { MarketCandle } from './types.ts'

type FakePoint = { time: number; value?: number; color?: string }

type FakePriceLine = {
  options: PriceLineOptions
  applyOptionsCalls: Partial<PriceLineOptions>[]
}

type FakeSeries = {
  kind: 'histogram' | 'line'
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

function makeSeries(kind: 'histogram' | 'line'): FakeSeries {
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
        const series = makeSeries(definition === HistogramSeries ? 'histogram' : 'line')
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

function instance(id: string) {
  const settings = createDefaultRollingVwapSettings()
  return createRollingVwapInstance({ id, settings, randomId: () => id })
}

function bundleWithSource(params: {
  chart: IChartApi
  settings?: Partial<RollingVwapDistanceSettings>
  sourceId: string
  centers: readonly { time: number; value?: number }[]
}): ChartSeriesBundle {
  const distance = createRollingVwapDistanceChartPane(params.chart, {
    ...createDefaultRollingVwapDistanceSettings(),
    ...params.settings,
  })
  const center = makeSeries('line')
  center.stored = params.centers.map((point) => ({ ...point }))
  const rollingVwaps = new Map([
    [params.sourceId, { center }],
  ])
  return {
    rollingVwapDistance: distance,
    rollingVwaps,
    rsi: null,
  } as unknown as ChartSeriesBundle
}

function distanceSettings(): RollingVwapDistanceSettings {
  return createDefaultRollingVwapDistanceSettings()
}

describe('rollingVwapDistanceChartPane creation', () => {
  it('creates histogram then line in one new pane, line last so it paints above', () => {
    const harness = makeChart()
    const settings = { ...distanceSettings(), thresholdPercent: 2.5 }
    const bundle = createRollingVwapDistanceChartPane(harness.chart, settings)

    assert.deepEqual(
      harness.created.map((series) => series.kind),
      ['histogram', 'line'],
    )
    assert.equal(bundle.histogram.options.base, 0)
    assert.equal(bundle.line.options.color, settings.lineColor)
    assert.equal(bundle.line.options.lineWidth, settings.lineWidth)
    assert.equal(bundle.line.options.lineStyle, LineStyle.Solid)
    // The line is the second (last) series: later series paint on top.
    assert.equal(harness.pane.series[1], bundle.line)
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rolling-vwap-distance'), harness.pane)
  })

  it('creates the visible dashed reference line at the threshold', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, {
      ...distanceSettings(),
      thresholdPercent: 0.75,
    })
    assert.equal(bundle.referenceLine.options().price, 0.75)
    assert.equal(bundle.referenceLine.options().title, 'Threshold')
    assert.equal(bundle.referenceLine.options().lineStyle, LineStyle.Dashed)
    assert.equal(bundle.referenceLine.options().axisLabelVisible, true)
  })

  it('sizes the pane from the other panes instead of a fixed index', () => {
    const harness = makeChart([2])
    createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    const share = harness.pane.getStretchFactor() / (2 + harness.pane.getStretchFactor())
    assert.ok(Math.abs(share - ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE) < 1e-9)
  })
})

describe('rollingVwapDistanceChartPane data', () => {
  it('hydrates the full history with threshold-coloured histogram and the same line values', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130, 140])
    const centers = [100, 100, 100, 100]
    const bundle = bundleWithSource({
      chart: harness.chart,
      settings: { thresholdPercent: 15 },
      sourceId: 'rvwap-a',
      centers: candles.map((candle, index) => ({
        time: candle.time,
        value: centers[index],
      })),
    })

    const result = applyRollingVwapDistanceHistory(
      bundle,
      candles,
      [instance('rvwap-a')],
    )
    assert.equal(result.points, 4)
    assert.equal(result.resolution?.available, true)

    const histogram = bundle.rollingVwapDistance!.histogram
    const line = bundle.rollingVwapDistance!.line
    assert.deepEqual(
      histogram.data().map((point) => [point.time, point.value]),
      [
        [candles[0].time, 10],
        [candles[1].time, 20],
        [candles[2].time, 30],
        [candles[3].time, 40],
      ],
    )
    assert.deepEqual(
      histogram.data().map((point) => point.color),
      [
        rollingVwapDistanceHistogramColor(10, 15),
        rollingVwapDistanceHistogramColor(20, 15),
        rollingVwapDistanceHistogramColor(30, 15),
        rollingVwapDistanceHistogramColor(40, 15),
      ],
    )
    assert.equal(histogram.data()[0].color, rollingVwapDistanceHistogramColor(10, 15))
    assert.notEqual(histogram.data()[0].color, rollingVwapDistanceHistogramColor(20, 15))
    assert.deepEqual(
      line.data().map((point) => point.value),
      [10, 20, 30, 40],
    )
  })

  it('recolours the loaded histogram when the threshold changes and moves the reference line', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130, 140])
    const bundle = bundleWithSource({
      chart: harness.chart,
      settings: { thresholdPercent: 15 },
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    const pane = bundle.rollingVwapDistance!
    applyRollingVwapDistanceSettings(pane, {
      ...pane.settings,
      thresholdPercent: 25,
    })
    applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])

    assert.equal(pane.referenceLine.options().price, 25)
    assert.equal(pane.referenceLine.options().title, 'Threshold')
    assert.equal(pane.line.options.color, distanceSettings().lineColor)
    assert.deepEqual(
      pane.histogram.data().map((point) => point.color),
      [
        rollingVwapDistanceHistogramColor(10, 25),
        rollingVwapDistanceHistogramColor(20, 25),
        rollingVwapDistanceHistogramColor(30, 25),
        rollingVwapDistanceHistogramColor(40, 25),
      ],
    )
  })

  it('updates only the live point on a live candle', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130])
    const bundle = bundleWithSource({
      chart: harness.chart,
      settings: { thresholdPercent: 15 },
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    const pane = bundle.rollingVwapDistance!
    const historyCalls = pane.histogram.setDataCalls.length

    const liveCandles = makeCandles([110, 120, 150])
    const liveBundle = bundleWithSource({
      chart: harness.chart,
      settings: { thresholdPercent: 15 },
      sourceId: 'rvwap-a',
      centers: liveCandles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(liveBundle, candles, [instance('rvwap-a')])
    const livePane = liveBundle.rollingVwapDistance!
    livePane.histogram.stored = [...livePane.histogram.stored.slice(0, -1)]
    livePane.line.stored = [...livePane.line.stored.slice(0, -1)]
    livePane.histogram.setDataCalls.length = 0
    livePane.line.setDataCalls.length = 0

    // Rolling VWAP live updates the source centre first; the distance reads it.
    const lastCandle = liveCandles[liveCandles.length - 1]
    liveBundle.rollingVwaps.get('rvwap-a')!.lastCenterPoint = {
      time: lastCandle.time,
      value: 100,
    }
    applyRollingVwapDistanceLive(liveCandles, liveBundle, [instance('rvwap-a')])

    assert.equal(livePane.histogram.updateCalls.length, 1)
    assert.equal(livePane.line.updateCalls.length, 1)
    assert.equal(livePane.line.updateCalls[0].value, 50)
    assert.equal(
      livePane.histogram.updateCalls[0].color,
      rollingVwapDistanceHistogramColor(50, 15),
    )
    assert.equal(livePane.histogram.setDataCalls.length, 0)
    assert.equal(livePane.line.setDataCalls.length, 0)
    // The original pane and its history call are untouched.
    assert.equal(pane.histogram.setDataCalls.length, historyCalls)
  })

  it('does not update when the source centre has no point for the live candle', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithSource({
      chart: harness.chart,
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    const liveBundle = bundleWithSource({
      chart: harness.chart,
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    liveBundle.rollingVwaps.get('rvwap-a')!.lastCenterPoint = {
      time: candles[0].time,
      value: 100,
    }
    applyRollingVwapDistanceLive(candles, liveBundle, [instance('rvwap-a')])
    assert.deepEqual(liveBundle.rollingVwapDistance!.line.updateCalls, [])
    assert.deepEqual(liveBundle.rollingVwapDistance!.histogram.updateCalls, [])
  })

  it('draws nothing for an unavailable source (no synthetic zero/flat line)', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithSource({
      chart: harness.chart,
      settings: { sourceInstanceId: 'rvwap-gone' },
      sourceId: 'rvwap-gone',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })

    const result = applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    assert.equal(result.points, 0)
    assert.equal(result.resolution?.available, false)
    assert.equal(result.resolution?.reason, 'source-missing')
    assert.deepEqual(bundle.rollingVwapDistance!.histogram.data(), [])
    assert.deepEqual(bundle.rollingVwapDistance!.line.data(), [])
  })

  it('clears instead of zero-filling when the source centre has no usable values', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const bundle = bundleWithSource({
      chart: harness.chart,
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time })),
    })

    const result = applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    assert.equal(result.points, 0)
    assert.deepEqual(bundle.rollingVwapDistance!.histogram.data(), [])
    assert.deepEqual(bundle.rollingVwapDistance!.line.data(), [])
  })

  it('derives nothing while the indicator is disabled (no pane on the bundle)', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120])
    const center = makeSeries('line')
    let dataReads = 0
    center.data = () => {
      dataReads += 1
      return candles.map((candle) => ({ time: candle.time, value: 100 }))
    }
    const disabledBundle = {
      rollingVwapDistance: null,
      rollingVwaps: new Map([['rvwap-a', { center }]]),
      rsi: null,
    } as unknown as ChartSeriesBundle

    const result = applyRollingVwapDistanceHistory(
      disabledBundle,
      candles,
      [instance('rvwap-a')],
    )
    assert.deepEqual(result, { resolution: null, points: 0 })
    assert.equal(dataReads, 0)
    assert.equal(harness.created.length, 0)
  })

  it('removes both native series and unregisters the pane role', () => {
    const harness = makeChart()
    const bundle = createRollingVwapDistanceChartPane(harness.chart, distanceSettings())
    setRollingVwapDistanceData(bundle, [{ time: 1_700_000_000, value: 1 }])

    removeRollingVwapDistancePane(harness.chart, bundle)
    assert.deepEqual(
      harness.removed.map((series) => series.kind),
      ['histogram', 'line'],
    )
    assert.equal(resolveChartPaneRolePane(harness.chart, 'rolling-vwap-distance'), null)
  })

  it('keeps above/below classification fixed when threshold is the default 0', () => {
    const harness = makeChart()
    const candles = makeCandles([100, 110])
    const bundle = bundleWithSource({
      chart: harness.chart,
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')])
    const histogram = bundle.rollingVwapDistance!.histogram
    assert.equal(histogram.data()[0].value, 0)
    // Exactly 0 with a 0% threshold is neutral, never green or red.
    assert.notEqual(histogram.data()[0].color, rollingVwapDistanceHistogramColor(0.0001, 0))
    assert.equal(
      (
        bundle.rollingVwapDistance!.settings.thresholdPercent
      ),
      DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT,
    )
  })
})
