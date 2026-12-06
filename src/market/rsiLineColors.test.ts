import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RsiPoint } from './rsi.ts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import { marketStyleColorWithOpacity } from './marketStylePalette.ts'
import {
  RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT,
  RSI_OVERBOUGHT_LINE_COLOR,
  RSI_OVERSOLD_LINE_COLOR,
  rsiLineColorForValue,
  rsiNeutralBandLineColor,
  toRsiLineData,
  toRsiLineDataPoint,
} from './rsiLineColors.ts'

const THRESHOLDS = { overbought: 70, oversold: 30 }
const EPSILON = 0.001

function makePoint(time: number, value: number): RsiPoint {
  return { time, value }
}

describe('rsiLineColorForValue', () => {
  it('maps overbought to the semantic positive green and oversold to the negative red', () => {
    assert.equal(RSI_OVERBOUGHT_LINE_COLOR, MARKET_SEMANTIC_POSITIVE_COLOR)
    assert.equal(RSI_OVERSOLD_LINE_COLOR, MARKET_SEMANTIC_NEGATIVE_COLOR)
    assert.equal(RSI_OVERBOUGHT_LINE_COLOR, '#22C55E')
    assert.equal(RSI_OVERSOLD_LINE_COLOR, '#EF4444')
  })

  it('colors exact threshold equality green at overbought and red at oversold', () => {
    assert.equal(rsiLineColorForValue(70, THRESHOLDS), RSI_OVERBOUGHT_LINE_COLOR)
    assert.equal(rsiLineColorForValue(30, THRESHOLDS), RSI_OVERSOLD_LINE_COLOR)
  })

  it('colors values beyond the thresholds', () => {
    assert.equal(rsiLineColorForValue(100, THRESHOLDS), RSI_OVERBOUGHT_LINE_COLOR)
    assert.equal(rsiLineColorForValue(70.5, THRESHOLDS), RSI_OVERBOUGHT_LINE_COLOR)
    assert.equal(rsiLineColorForValue(0, THRESHOLDS), RSI_OVERSOLD_LINE_COLOR)
    assert.equal(rsiLineColorForValue(29.5, THRESHOLDS), RSI_OVERSOLD_LINE_COLOR)
  })

  it('keeps the faded series color strictly between the thresholds', () => {
    assert.equal(rsiLineColorForValue(30 + EPSILON, THRESHOLDS), undefined)
    assert.equal(rsiLineColorForValue(50, THRESHOLDS), undefined)
    assert.equal(rsiLineColorForValue(70 - EPSILON, THRESHOLDS), undefined)
  })

  it('follows custom thresholds', () => {
    const wide = { overbought: 85, oversold: 15 }
    assert.equal(rsiLineColorForValue(70, wide), undefined)
    assert.equal(rsiLineColorForValue(85, wide), RSI_OVERBOUGHT_LINE_COLOR)
    assert.equal(rsiLineColorForValue(15, wide), RSI_OVERSOLD_LINE_COLOR)
  })
})

describe('rsiNeutralBandLineColor', () => {
  it('defines one fixed neutral-band opacity percent', () => {
    assert.equal(RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT, 40)
  })

  it('fades the effective line color at the fixed opacity', () => {
    assert.equal(
      rsiNeutralBandLineColor('#D4D4D4'),
      `rgba(212, 212, 212, ${RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT / 100})`,
    )
    assert.equal(
      rsiNeutralBandLineColor('#D4D4D4'),
      marketStyleColorWithOpacity('#D4D4D4', RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT),
    )
  })

  it('multiplies the line presentation opacity with the fixed fade', () => {
    assert.equal(rsiNeutralBandLineColor('#112233', 100), 'rgba(17, 34, 51, 0.4)')
    assert.equal(rsiNeutralBandLineColor('#112233', 50), 'rgba(17, 34, 51, 0.2)')
    assert.equal(rsiNeutralBandLineColor('#112233', 0), 'rgba(17, 34, 51, 0)')
  })

  it('never fades the fixed threshold colors used outside the band', () => {
    assert.equal(RSI_OVERBOUGHT_LINE_COLOR, '#22C55E')
    assert.equal(RSI_OVERSOLD_LINE_COLOR, '#EF4444')
  })
})

describe('toRsiLineDataPoint', () => {
  it('carries the full overbought color exactly on the threshold', () => {
    assert.deepEqual(toRsiLineDataPoint(makePoint(1_700_000_000, 70), THRESHOLDS), {
      time: 1_700_000_000,
      value: 70,
      color: RSI_OVERBOUGHT_LINE_COLOR,
    })
    assert.deepEqual(toRsiLineDataPoint(makePoint(1_700_000_000, 30), THRESHOLDS), {
      time: 1_700_000_000,
      value: 30,
      color: RSI_OVERSOLD_LINE_COLOR,
    })
  })

  it('omits the point color between the thresholds so the faded series color applies', () => {
    for (const value of [30 + EPSILON, 50, 70 - EPSILON]) {
      const point = toRsiLineDataPoint(makePoint(1_700_000_000, value), THRESHOLDS)
      assert.deepEqual(point, { time: 1_700_000_000, value })
      assert.equal('color' in point, false)
    }
  })
})

describe('toRsiLineData', () => {
  it('switches exactly at the thresholds and keeps in-band points uncolored', () => {
    const points = [
      makePoint(1_700_000_000, 80),
      makePoint(1_700_000_060, 70),
      makePoint(1_700_000_120, 70 - EPSILON),
      makePoint(1_700_000_180, 50),
      makePoint(1_700_000_240, 30 + EPSILON),
      makePoint(1_700_000_300, 30),
      makePoint(1_700_000_360, 20),
    ]

    const line = toRsiLineData(points, THRESHOLDS)

    assert.deepEqual(line, [
      { time: 1_700_000_000, value: 80, color: RSI_OVERBOUGHT_LINE_COLOR },
      { time: 1_700_000_060, value: 70, color: RSI_OVERBOUGHT_LINE_COLOR },
      { time: 1_700_000_120, value: 70 - EPSILON },
      { time: 1_700_000_180, value: 50 },
      { time: 1_700_000_240, value: 30 + EPSILON },
      { time: 1_700_000_300, value: 30, color: RSI_OVERSOLD_LINE_COLOR },
      { time: 1_700_000_360, value: 20, color: RSI_OVERSOLD_LINE_COLOR },
    ])
  })

  it('returns an empty line for empty RSI input', () => {
    assert.deepEqual(toRsiLineData([], THRESHOLDS), [])
  })
})
