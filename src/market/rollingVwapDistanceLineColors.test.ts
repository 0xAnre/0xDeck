import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  type RollingVwapDistancePoint,
} from './rollingVwapDistance.ts'
import {
  rollingVwapDistanceLineColorForValue,
  toRollingVwapDistanceLineData,
  toRollingVwapDistanceLineDataPoint,
} from './rollingVwapDistanceLineColors.ts'

const THRESHOLDS = { upperThresholdPercent: 1, lowerThresholdPercent: 0.25 }

function makePoint(time: number, value: number): RollingVwapDistancePoint {
  return { time, value }
}

describe('rollingVwapDistanceLineColorForValue', () => {
  it('uses the fixed green above / red below semantic pair', () => {
    assert.equal(ROLLING_VWAP_DISTANCE_ABOVE_COLOR, '#22C55E')
    assert.equal(ROLLING_VWAP_DISTANCE_BELOW_COLOR, '#EF4444')
  })

  it('colors the levels themselves inclusively, like RSI', () => {
    assert.equal(rollingVwapDistanceLineColorForValue(1, THRESHOLDS), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(
      rollingVwapDistanceLineColorForValue(0.25, THRESHOLDS),
      ROLLING_VWAP_DISTANCE_BELOW_COLOR,
    )
  })

  it('colors distances beyond the levels', () => {
    assert.equal(rollingVwapDistanceLineColorForValue(40, THRESHOLDS), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(
      rollingVwapDistanceLineColorForValue(1.001, THRESHOLDS),
      ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
    )
    assert.equal(rollingVwapDistanceLineColorForValue(0, THRESHOLDS), ROLLING_VWAP_DISTANCE_BELOW_COLOR)
    assert.equal(
      rollingVwapDistanceLineColorForValue(0.249, THRESHOLDS),
      ROLLING_VWAP_DISTANCE_BELOW_COLOR,
    )
  })

  it('keeps the neutral series color strictly between the levels', () => {
    assert.equal(rollingVwapDistanceLineColorForValue(0.2501, THRESHOLDS), undefined)
    assert.equal(rollingVwapDistanceLineColorForValue(0.5, THRESHOLDS), undefined)
    assert.equal(rollingVwapDistanceLineColorForValue(0.999, THRESHOLDS), undefined)
  })

  it('follows a custom pair', () => {
    const wide = { upperThresholdPercent: 5, lowerThresholdPercent: 0.5 }
    assert.equal(rollingVwapDistanceLineColorForValue(1, wide), undefined)
    assert.equal(rollingVwapDistanceLineColorForValue(5, wide), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(
      rollingVwapDistanceLineColorForValue(0.5, wide),
      ROLLING_VWAP_DISTANCE_BELOW_COLOR,
    )
  })
})

describe('toRollingVwapDistanceLineDataPoint', () => {
  it('carries the side color on the data point', () => {
    assert.deepEqual(toRollingVwapDistanceLineDataPoint(makePoint(1_700_000_000, 2), THRESHOLDS), {
      time: 1_700_000_000,
      value: 2,
      color: ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
    })
  })

  it('omits the point color between the levels so the series color applies', () => {
    const point = toRollingVwapDistanceLineDataPoint(makePoint(1_700_000_000, 0.5), THRESHOLDS)
    assert.deepEqual(point, { time: 1_700_000_000, value: 0.5 })
    assert.equal('color' in point, false)
  })
})

describe('toRollingVwapDistanceLineData', () => {
  it('colors every historical point and preserves time order and values', () => {
    const points = [
      makePoint(1_700_000_000, 3),
      makePoint(1_700_000_060, 0.5),
      makePoint(1_700_000_120, 0),
      makePoint(1_700_000_180, 1),
      makePoint(1_700_000_240, 0.25),
    ]

    assert.deepEqual(toRollingVwapDistanceLineData(points, THRESHOLDS), [
      { time: 1_700_000_000, value: 3, color: ROLLING_VWAP_DISTANCE_ABOVE_COLOR },
      { time: 1_700_000_060, value: 0.5 },
      { time: 1_700_000_120, value: 0, color: ROLLING_VWAP_DISTANCE_BELOW_COLOR },
      { time: 1_700_000_180, value: 1, color: ROLLING_VWAP_DISTANCE_ABOVE_COLOR },
      { time: 1_700_000_240, value: 0.25, color: ROLLING_VWAP_DISTANCE_BELOW_COLOR },
    ])
  })

  it('returns an empty line for empty input', () => {
    assert.deepEqual(toRollingVwapDistanceLineData([], THRESHOLDS), [])
  })
})
