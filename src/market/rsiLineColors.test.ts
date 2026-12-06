import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RsiPoint } from './rsi.ts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import {
  RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT,
  RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO,
  RSI_OVERBOUGHT_LINE_COLOR,
  RSI_OVERSOLD_LINE_COLOR,
  rsiLineColorForValue,
  rsiNeutralBandLineColor,
  toRsiLineData,
  toRsiLineDataPoint,
  type RsiNeutralBandRenderContext,
} from './rsiLineColors.ts'

const THRESHOLDS = { overbought: 70, oversold: 30 }
const EPSILON = 0.001

function makePoint(time: number, value: number): RsiPoint {
  return { time, value }
}

type Rgb = readonly [number, number, number]

const CREAM: RsiNeutralBandRenderContext = {
  backgroundColor: 'rgb(253, 246, 227)',
  foregroundColor: 'rgb(47, 36, 28)',
}

const BLACK: RsiNeutralBandRenderContext = {
  backgroundColor: 'rgb(0, 0, 0)',
  foregroundColor: 'rgb(250, 250, 250)',
}

/**
 * Every built-in theme, resolved from `src/index.css` (`--card` as the actual
 * pane backdrop and `--foreground` as the theme text colour). Kept explicit so
 * the fixed rule is pinned against the themes the app actually ships.
 */
const SHIPPED_THEMES: ReadonlyArray<{
  theme: string
  context: RsiNeutralBandRenderContext
}> = [
  { theme: 'neutral', context: { backgroundColor: 'rgb(23, 23, 23)', foregroundColor: 'rgb(250, 250, 250)' } },
  { theme: 'stone', context: { backgroundColor: 'rgb(28, 25, 23)', foregroundColor: 'rgb(250, 250, 249)' } },
  { theme: 'mauve', context: { backgroundColor: 'rgb(29, 22, 30)', foregroundColor: 'rgb(250, 250, 250)' } },
  { theme: 'taupe', context: { backgroundColor: 'rgb(29, 24, 22)', foregroundColor: 'rgb(251, 250, 249)' } },
  { theme: 'olive', context: { backgroundColor: 'rgb(29, 29, 22)', foregroundColor: 'rgb(251, 251, 249)' } },
  { theme: 'black', context: BLACK },
  { theme: 'cream', context: CREAM },
]

function parseColor(value: string): { rgb: Rgb; alpha: number } {
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(
    value.trim(),
  )
  assert.ok(match, `expected an rgb/rgba color, got ${value}`)
  return {
    rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
    alpha: match[4] === undefined ? 1 : Number(match[4]),
  }
}

function srgbToLinear(channel: number): number {
  const normalized = channel / 255
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4
}

function luminance([red, green, blue]: Rgb): number {
  return (
    0.2126 * srgbToLinear(red) +
    0.7152 * srgbToLinear(green) +
    0.0722 * srgbToLinear(blue)
  )
}

function contrast(first: Rgb, second: Rgb): number {
  const firstLuminance = luminance(first)
  const secondLuminance = luminance(second)
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  )
}

function compositedContrast(fadedColor: string, background: string): number {
  const source = parseColor(fadedColor)
  const backdrop = parseColor(background).rgb
  const composited: Rgb = [
    source.rgb[0] * source.alpha + backdrop[0] * (1 - source.alpha),
    source.rgb[1] * source.alpha + backdrop[1] * (1 - source.alpha),
    source.rgb[2] * source.alpha + backdrop[2] * (1 - source.alpha),
  ]
  return contrast(composited, backdrop)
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
  it('defines one fixed fade and one fixed contrast floor', () => {
    assert.equal(RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT, 60)
    assert.equal(RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO, 3)
  })

  it('fades the effective line color at the fixed opacity', () => {
    assert.equal(
      rsiNeutralBandLineColor('#D4D4D4'),
      `rgba(212, 212, 212, ${RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT / 100})`,
    )
  })

  it('multiplies the line presentation opacity with the fixed fade', () => {
    assert.equal(rsiNeutralBandLineColor('#112233', 100), 'rgba(17, 34, 51, 0.6)')
    assert.equal(rsiNeutralBandLineColor('#112233', 50), 'rgba(17, 34, 51, 0.3)')
    assert.equal(rsiNeutralBandLineColor('#112233', 0), 'rgba(17, 34, 51, 0)')
  })

  it('keeps the in-band stroke above the fixed contrast floor on every shipped theme', () => {
    for (const { theme, context } of SHIPPED_THEMES) {
      const faded = rsiNeutralBandLineColor('#D4D4D4', 100, context)
      assert.ok(
        compositedContrast(faded, context.backgroundColor) >=
          RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO,
        `${theme} in-band stroke ${faded} must reach ${RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO}:1`,
      )
    }
  })

  it('leaves the dark themes on the plain faded presentation color', () => {
    for (const { theme, context } of SHIPPED_THEMES) {
      if (theme === 'cream') continue
      assert.equal(
        rsiNeutralBandLineColor('#D4D4D4', 100, context),
        'rgba(212, 212, 212, 0.6)',
        `${theme} needs no contrast adjustment`,
      )
    }
  })

  it('rescues the near-invisible cream stroke by blending toward the theme foreground', () => {
    const plain = rsiNeutralBandLineColor('#D4D4D4')
    const rescued = rsiNeutralBandLineColor('#D4D4D4', 100, CREAM)

    assert.notEqual(rescued, plain)
    // The old 40 % treatment measured 1.13:1; even the 60 % plain fade is below 1.5:1.
    assert.ok(compositedContrast(plain, CREAM.backgroundColor) < 1.5)
    assert.ok(
      compositedContrast(rescued, CREAM.backgroundColor) >=
        RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO,
    )
  })

  it('cannot reach the floor once the presentation opacity removes the needed alpha', () => {
    // Documented best effort, not a guarantee: the floor is folded with the
    // user's own opacity, so a low enough opacity keeps the stroke under 3:1.
    const half = rsiNeutralBandLineColor('#D4D4D4', 50, CREAM)
    assert.equal(parseColor(half).alpha, 0.3)
    assert.ok(
      compositedContrast(half, CREAM.backgroundColor) <
        RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO,
      `${half} at 50 % presentation opacity stays under the floor by design`,
    )
  })

  it('keeps the presentation color and its opacity meaningful inside the band', () => {
    const gray = rsiNeutralBandLineColor('#D4D4D4', 100, BLACK)
    const blue = rsiNeutralBandLineColor('#112233', 100, BLACK)
    const half = rsiNeutralBandLineColor('#112233', 50, BLACK)

    assert.notEqual(blue, gray)
    assert.equal(parseColor(half).alpha, 0.3)
    assert.equal(parseColor(blue).alpha, 0.6)
  })

  it('falls back to the plain fade when the render context is unusable', () => {
    assert.equal(
      rsiNeutralBandLineColor('#112233', 100, {
        backgroundColor: 'not-a-color',
        foregroundColor: 'also-not-a-color',
      }),
      'rgba(17, 34, 51, 0.6)',
    )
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
