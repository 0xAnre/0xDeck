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

const LEVELS = { upperLevelPercent: 1, lowerLevelPercent: -1 }

function makePoint(time: number, value: number): RollingVwapDistancePoint {
  return { time, value }
}

describe('rollingVwapDistanceLineColorForValue', () => {
  it('uses the fixed green above / red below semantic pair', () => {
    assert.equal(ROLLING_VWAP_DISTANCE_ABOVE_COLOR, '#22C55E')
    assert.equal(ROLLING_VWAP_DISTANCE_BELOW_COLOR, '#EF4444')
  })

  it('colors signed distances on the side of their level', () => {
    // Positive distances: green only at/above the upper level.
    assert.equal(rollingVwapDistanceLineColorForValue(10, LEVELS), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(1, LEVELS), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(0.999, LEVELS), undefined)
    // Negative distances: red only at/below the lower level.
    assert.equal(rollingVwapDistanceLineColorForValue(-10, LEVELS), ROLLING_VWAP_DISTANCE_BELOW_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(-1, LEVELS), ROLLING_VWAP_DISTANCE_BELOW_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(-0.999, LEVELS), undefined)
    // The zero anchor stays neutral.
    assert.equal(rollingVwapDistanceLineColorForValue(0, LEVELS), undefined)
  })

  it('colors the levels themselves inclusively, like RSI', () => {
    assert.equal(rollingVwapDistanceLineColorForValue(1, LEVELS), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(-1, LEVELS), ROLLING_VWAP_DISTANCE_BELOW_COLOR)
  })

  it('follows a custom signed pair', () => {
    const wide = { upperLevelPercent: 5, lowerLevelPercent: -0.5 }
    assert.equal(rollingVwapDistanceLineColorForValue(1, wide), undefined)
    assert.equal(rollingVwapDistanceLineColorForValue(-0.2, wide), undefined)
    assert.equal(rollingVwapDistanceLineColorForValue(5, wide), ROLLING_VWAP_DISTANCE_ABOVE_COLOR)
    assert.equal(rollingVwapDistanceLineColorForValue(-0.5, wide), ROLLING_VWAP_DISTANCE_BELOW_COLOR)
  })
})

describe('toRollingVwapDistanceLineDataPoint', () => {
  it('carries the side color on the data point', () => {
    assert.deepEqual(toRollingVwapDistanceLineDataPoint(makePoint(1_700_000_000, 2), LEVELS), {
      time: 1_700_000_000,
      value: 2,
      color: ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
    })
    assert.deepEqual(toRollingVwapDistanceLineDataPoint(makePoint(1_700_000_000, -2), LEVELS), {
      time: 1_700_000_000,
      value: -2,
      color: ROLLING_VWAP_DISTANCE_BELOW_COLOR,
    })
  })

  it('omits the point color inside the band so the series color applies', () => {
    const point = toRollingVwapDistanceLineDataPoint(makePoint(1_700_000_000, 0), LEVELS)
    assert.deepEqual(point, { time: 1_700_000_000, value: 0 })
    assert.equal('color' in point, false)
  })
})

describe('toRollingVwapDistanceLineData', () => {
  it('colors every historical point and preserves time order, sign and values', () => {
    const points = [
      makePoint(1_700_000_000, 3),
      makePoint(1_700_000_060, 0.5),
      makePoint(1_700_000_120, 0),
      makePoint(1_700_000_180, -0.5),
      makePoint(1_700_000_240, -3),
    ]

    assert.deepEqual(toRollingVwapDistanceLineData(points, LEVELS), [
      { time: 1_700_000_000, value: 3, color: ROLLING_VWAP_DISTANCE_ABOVE_COLOR },
      { time: 1_700_000_060, value: 0.5 },
      { time: 1_700_000_120, value: 0 },
      { time: 1_700_000_180, value: -0.5 },
      { time: 1_700_000_240, value: -3, color: ROLLING_VWAP_DISTANCE_BELOW_COLOR },
    ])
  })

  it('returns an empty line for empty input', () => {
    assert.deepEqual(toRollingVwapDistanceLineData([], LEVELS), [])
  })
})
