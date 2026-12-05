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
  deriveRollingVwapDistanceCenters,
  removeRollingVwapDistancePane,
  setRollingVwapDistanceData,
  ROLLING_VWAP_DISTANCE_PANE_HEIGHT_SHARE,
  type RollingVwapDistanceCenterDerivation,
} from './rollingVwapDistanceChartPane.ts'
import {
  DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT,
  createDefaultRollingVwapDistanceSettings,
  rollingVwapDistanceHistogramColor,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import {
  computeRollingVwapPointsForSettings,
  createDefaultRollingVwapSettings,
} from './rollingVwapSettings.ts'
import { createRollingVwapInstance, type RollingVwapInstance } from './rollingVwapInstances.ts'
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

/** Pane only: no Rolling VWAP instance and no rendered centre series. */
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
  return (100 * Math.abs(candles[index].close - vwap)) / vwap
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

    // Counted source reads on the instance list and counted derivations: a
    // disabled pane must do neither, and must write no series.
    let sourceReads = 0
    const instances = new Proxy([instance('rvwap-a')], {
      get(target, property, receiver) {
        sourceReads += 1
        return Reflect.get(target, property, receiver)
      },
    })
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(disabledBundle, candles, instances, {
      deriveCenters: derivation.deriveCenters,
    })
    assert.deepEqual(result, { resolution: null, points: 0 })
    assert.equal(dataReads, 0)
    assert.equal(harness.created.length, 0)

    applyRollingVwapDistanceLive(candles, disabledBundle, instances, {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(sourceReads, 0)
    assert.equal(derivation.derivations(), 0)
    assert.equal(harness.created.length, 0)
    assert.equal(dataReads, 0)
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

  it('derives the standard window on demand for Automatic with no instance', () => {
    const harness = makeChart()
    const candles = varyingCandles(40)
    const bundle = standaloneBundle(harness.chart)
    const derivation = countingDerivation()

    const result = applyRollingVwapDistanceHistory(bundle, candles, [], {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 1)
    assert.equal(result.points, candles.length)
    assert.equal(result.resolution?.available, true)
    assert.equal(result.resolution?.sourceKind, 'standard-window')
    assert.equal(result.resolution?.instance, null)

    // Reference: the shared Rolling VWAP calculation plus the formula, so this
    // proves the pane reuses `computeRollingVwapPointsForSettings`.
    const standard = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const line = bundle.rollingVwapDistance!.line.data()
    const histogram = bundle.rollingVwapDistance!.histogram.data()
    assert.equal(line.length, candles.length)
    assert.equal(histogram.length, candles.length)
    for (let index = 0; index < candles.length; index += 1) {
      const expected = distanceAt(candles, index, standard[index].vwap)
      assert.equal(line[index].time, candles[index].time)
      assert.ok(Math.abs((line[index].value as number) - expected) < 1e-9)
      assert.ok(Math.abs((histogram[index].value as number) - expected) < 1e-9)
      // No zero or warm-up filling: only a real distance is drawn (a 0 is
      // legitimate only where the close sits exactly on the centre).
      assert.equal(line[index].value, expected)
      assert.equal(
        histogram[index].color,
        rollingVwapDistanceHistogramColor(expected, 0),
      )
    }
  })

  it('patches only the last point on a live candle in standalone Automatic mode', () => {
    const harness = makeChart()
    const closes = Array.from(
      { length: 30 },
      (_, index) => 30_000 + Math.sin(index / 3) * 250 + index * 2,
    )
    const candles = makeCandles(closes)
    const bundle = standaloneBundle(harness.chart, { thresholdPercent: 1 })
    applyRollingVwapDistanceHistory(bundle, candles, [])
    const pane = bundle.rollingVwapDistance!
    const historySetDataCalls = pane.histogram.setDataCalls.length
    const pointsBefore = pane.line.data().length

    const liveCandles = makeCandles([...closes.slice(0, -1), closes[closes.length - 1] + 400])
    const derivation = countingDerivation()
    applyRollingVwapDistanceLive(liveCandles, bundle, [], {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 1)
    assert.equal(pane.line.setDataCalls.length, historySetDataCalls)
    assert.equal(pane.histogram.setDataCalls.length, historySetDataCalls)
    assert.equal(pane.line.updateCalls.length, 1)
    assert.equal(pane.histogram.updateCalls.length, 1)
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
    assert.equal(
      pane.histogram.updateCalls[0].color,
      rollingVwapDistanceHistogramColor(expected, 1),
    )
  })

  it('skips the live point when the derived centre is missing, zero or stale', () => {
    const harness = makeChart()
    const candles = varyingCandles(20)
    const bundle = standaloneBundle(harness.chart)
    applyRollingVwapDistanceHistory(bundle, candles, [])
    const pane = bundle.rollingVwapDistance!
    const lastCandle = candles[candles.length - 1]

    applyRollingVwapDistanceLive(candles, bundle, [], { deriveCenters: () => [] })
    applyRollingVwapDistanceLive(candles, bundle, [], {
      deriveCenters: () => [{ time: lastCandle.time, value: 0 }],
    })
    applyRollingVwapDistanceLive(candles, bundle, [], {
      deriveCenters: () => [{ time: candles[0].time, value: 30_000 }],
    })

    assert.deepEqual(pane.line.updateCalls, [])
    assert.deepEqual(pane.histogram.updateCalls, [])
    // The loaded history stays untouched.
    assert.equal(pane.line.data().length, candles.length)
  })

  it('adds no overlay series and no Rolling VWAP instance for the standard window', () => {
    const harness = makeChart()
    const candles = varyingCandles(25)
    const instances: readonly RollingVwapInstance[] = Object.freeze([])
    const bundle = standaloneBundle(harness.chart)

    const result = applyRollingVwapDistanceHistory(bundle, candles, instances)

    assert.equal(result.points, candles.length)
    assert.equal(bundle.rollingVwaps.size, 0)
    assert.equal(instances.length, 0)
    // The only new series are the pane's own histogram + line, in that order.
    assert.deepEqual(
      harness.created.map((series) => series.kind),
      ['histogram', 'line'],
    )
    assert.equal(harness.created[0], bundle.rollingVwapDistance!.histogram)
    assert.equal(harness.created[1], bundle.rollingVwapDistance!.line)
  })

  it('reads a rendered instance centre without deriving a second time', () => {
    const harness = makeChart()
    const candles = makeCandles([110, 120, 130])
    const bundle = bundleWithSource({
      chart: harness.chart,
      sourceId: 'rvwap-a',
      centers: candles.map((candle) => ({ time: candle.time, value: 100 })),
    })
    const derivation = countingDerivation()
    const result = applyRollingVwapDistanceHistory(bundle, candles, [instance('rvwap-a')], {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(derivation.derivations(), 0)
    assert.equal(result.points, 3)
    assert.equal(result.resolution?.sourceKind, 'instance')
    assert.deepEqual(
      bundle.rollingVwapDistance!.line.data().map((point) => point.value),
      [10, 20, 30],
    )

    // Live reads the source's O(1) last centre, never a derivation either.
    bundle.rollingVwaps.get('rvwap-a')!.lastCenterPoint = {
      time: candles[candles.length - 1].time,
      value: 100,
    }
    applyRollingVwapDistanceLive(candles, bundle, [instance('rvwap-a')], {
      deriveCenters: derivation.deriveCenters,
    })
    assert.equal(derivation.derivations(), 0)
    assert.equal(bundle.rollingVwapDistance!.line.updateCalls.length, 1)
    assert.equal(bundle.rollingVwapDistance!.line.updateCalls[0].value, 30)
  })

  it("derives from an unrendered automatic instance's own settings", () => {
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

    const result = applyRollingVwapDistanceHistory(bundle, candles, [source], {
      deriveCenters: derivation.deriveCenters,
    })

    assert.equal(result.resolution?.sourceKind, 'instance')
    assert.equal(result.resolution?.instance?.id, 'rvwap-a')
    assert.equal(derivation.derivations(), 1)
    assert.deepEqual(
      (derivation.settings()[0] as { fixedTimePeriod?: unknown }).fixedTimePeriod,
      { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 5 },
    )
    assert.equal(result.points, candles.length)
    // Nothing was rendered for that instance, so no overlay exists for it.
    assert.equal(bundle.rollingVwaps.size, 0)

    const lastIndex = candles.length - 1
    const own = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      source.settings,
    )
    const standard = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const ownDistance = distanceAt(candles, lastIndex, own[lastIndex].vwap)
    const standardDistance = distanceAt(candles, lastIndex, standard[lastIndex].vwap)
    // The instance's own window changes the maths; it is not the standard one.
    assert.ok(Math.abs(ownDistance - standardDistance) > 1e-6)
    assert.ok(
      Math.abs(
        (bundle.rollingVwapDistance!.line.data()[lastIndex].value as number) - ownDistance,
      ) < 1e-9,
    )
  })
})
