import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_LEVEL_PERCENT,
  DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW,
  DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_LEVEL_PERCENT,
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
  computeRollingVwapDistancePoints,
  createDefaultRollingVwapDistanceSettings,
  createRollingVwapDistanceStandardWindowSettings,
  rollingVwapDistanceReferenceLineColor,
  rollingVwapDistanceThresholdState,
  rollingVwapDistanceTimeWindowChanged,
  rollingVwapDistanceUnavailableNotice,
  rollingVwapDistanceValue,
  resolveRollingVwapDistanceSource,
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import {
  computeRollingVwap,
  DEFAULT_ROLLING_VWAP_MIN_BARS,
  resolveRollingVwapWindowMs,
} from './rollingVwap.ts'
import {
  createDefaultRollingVwapSettings,
  computeRollingVwapPointsForSettings,
} from './rollingVwapSettings.ts'
import { createRollingVwapInstance } from './rollingVwapInstances.ts'
import { MARKET_INDICATOR_DEFINITIONS } from './indicators.ts'
import { rollingVwapSettingsSupportedOnInterval } from './rollingVwapMinimumTimeframe.ts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import { MARKET_STYLE_DEFAULTS, MARKET_STYLE_OPACITY_PERCENT, marketStyleColorWithOpacity } from './marketStylePalette.ts'
import { marketStyleRoleDefault } from './marketStylePalette.ts'
import type { MarketCandle } from './types.ts'

function makeCandles(
  count: number,
  closeFor: (index: number) => number = (index) => 30_000 + index,
  startTime = 1_700_000_000,
): MarketCandle[] {
  const candles: MarketCandle[] = []
  for (let index = 0; index < count; index += 1) {
    const close = closeFor(index)
    const time = startTime + index * 60
    candles.push({
      symbol: 'BTCUSDT',
      interval: '1m',
      time,
      open: close - 10,
      high: close + 20,
      low: close - 20,
      close,
      volume: 1 + (index % 4),
      closed: true,
    })
  }
  return candles
}

function hlc3(candle: MarketCandle): number {
  return (candle.high + candle.low + candle.close) / 3
}

function instance(id: string, overrides?: (settings: ReturnType<typeof createDefaultRollingVwapSettings>) => void) {
  const created = createRollingVwapInstance({ id, randomId: () => id })
  overrides?.(created.settings)
  return created
}

describe('rollingVwapDistance math', () => {
  it('computes signed 100 * (close - centre) / centre with the price side', () => {
    // Above the centre is positive, below it negative, exactly on it zero.
    assert.equal(rollingVwapDistanceValue(110, 100), 10)
    assert.equal(rollingVwapDistanceValue(90, 100), -10)
    assert.equal(rollingVwapDistanceValue(100, 100), 0)
    assert.equal(rollingVwapDistanceValue(100, 80), 25)
    assert.equal(rollingVwapDistanceValue(80, 100), -20)
  })

  it('never invents a value for a zero/non-finite centre or close', () => {
    assert.equal(rollingVwapDistanceValue(100, 0), null)
    assert.equal(rollingVwapDistanceValue(Number.NaN, 100), null)
    assert.equal(rollingVwapDistanceValue(100, Number.POSITIVE_INFINITY), null)
    assert.equal(rollingVwapDistanceValue(Number.POSITIVE_INFINITY, 100), null)
  })

  it('drops centre points without a matching candle or a positive finite centre', () => {
    const candles = makeCandles(3)
    const points = computeRollingVwapDistancePoints(candles, [
      { time: candles[0].time, value: 30_000 },
      { time: candles[1].time, value: 0 },
      { time: candles[2].time, value: Number.NaN },
      { time: candles[0].time - 60, value: 30_000 },
    ])
    assert.deepEqual(
      points.map((point) => point.time),
      [candles[0].time],
    )
  })

  it('matches the Rolling VWAP centre values for the loaded window (no re-derived VWAP)', () => {
    const candles = makeCandles(30, (index) => 30_000 + Math.sin(index / 3) * 250 + index)
    const rollingPoints = computeRollingVwap(candles, resolveRollingVwapWindowMs('1m', createDefaultRollingVwapSettings().fixedTimePeriod), {
      minBars: DEFAULT_ROLLING_VWAP_MIN_BARS,
    })
    const centres = rollingPoints
      .filter((point) => point.vwap !== null)
      .map((point) => ({ time: point.time, value: point.vwap as number }))
    const distances = computeRollingVwapDistancePoints(candles, centres)

    assert.equal(distances.length, candles.length)
    for (let index = 0; index < distances.length; index += 1) {
      const expected =
        (100 * (candles[index].close - centres[index].value)) / centres[index].value
      assert.ok(Math.abs(distances[index].value - expected) < 1e-9)
    }
  })

  it('applies the Rolling VWAP window and minBars floor during warmup', () => {
    const candles = makeCandles(8, (index) => 100 + index * 3)
    const fixedPeriod = { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 2 }
    const windowMs = resolveRollingVwapWindowMs('1m', fixedPeriod)
    const minBars = 3
    const rollingPoints = computeRollingVwap(candles, windowMs, { minBars })
    const centres = rollingPoints.map((point) => ({
      time: point.time,
      value: point.vwap as number,
    }))

    const expectedCentreAt = (index: number) => {
      const first = Math.max(0, Math.min(index - minBars + 1, index - 2))
      let sumSrcVol = 0
      let sumVol = 0
      for (let cursor = first; cursor <= index; cursor += 1) {
        sumSrcVol += hlc3(candles[cursor]) * candles[cursor].volume
        sumVol += candles[cursor].volume
      }
      return sumSrcVol / sumVol
    }

    // Bar 0 uses only itself (warmup), bar 2 uses bars 0–2, bar 3 drops bar 0
    // because the 2-minute window no longer covers it.
    for (const index of [0, 2, 3, 7]) {
      assert.ok(
        Math.abs(centres[index].value - expectedCentreAt(index)) < 1e-9,
        `centre ${index}`,
      )
    }

    const distances = computeRollingVwapDistancePoints(candles, centres)
    assert.equal(distances.length, candles.length)
    const index = 3
    const windowVwap = expectedCentreAt(index)
    const expectedDistance = (100 * (candles[index].close - windowVwap)) / windowVwap
    assert.ok(Math.abs(distances[index].value - expectedDistance) < 1e-9)
  })
})

describe('rollingVwapDistance level classification', () => {
  const pair = { upperLevelPercent: 1, lowerLevelPercent: -1 }

  it('is above the upper level, below the lower level and neutral across zero', () => {
    assert.equal(rollingVwapDistanceThresholdState(1.000001, pair), 'above')
    assert.equal(rollingVwapDistanceThresholdState(0.999, pair), 'neutral')
    assert.equal(rollingVwapDistanceThresholdState(0, pair), 'neutral')
    assert.equal(rollingVwapDistanceThresholdState(-0.999, pair), 'neutral')
    assert.equal(rollingVwapDistanceThresholdState(-1.000001, pair), 'below')
  })

  it('handles zero, positive and negative signed distances', () => {
    // A price exactly on the centre is the zero anchor: neutral.
    assert.equal(rollingVwapDistanceThresholdState(0, pair), 'neutral')
    // Positive distances can only be green beyond the upper level.
    assert.equal(rollingVwapDistanceThresholdState(0.4, pair), 'neutral')
    assert.equal(rollingVwapDistanceThresholdState(40, pair), 'above')
    // Negative distances can only be red beyond the lower level.
    assert.equal(rollingVwapDistanceThresholdState(-0.4, pair), 'neutral')
    assert.equal(rollingVwapDistanceThresholdState(-40, pair), 'below')
  })

  it('classifies both crossings of the centre as they happen', () => {
    const sequence = [2, 0.5, 0, -0.5, -2, -0.2, 0.2]
    assert.deepEqual(
      sequence.map((value) => rollingVwapDistanceThresholdState(value, pair)),
      ['above', 'neutral', 'neutral', 'neutral', 'below', 'neutral', 'neutral'],
    )
  })

  it('colors the levels themselves inclusively, like RSI', () => {
    assert.equal(rollingVwapDistanceThresholdState(1, pair), 'above')
    assert.equal(rollingVwapDistanceThresholdState(-1, pair), 'below')
    // A zero-width band (both levels zero) has no neutral value: the upper side
    // is checked first, so the anchor itself reads as above.
    const zeroBand = { upperLevelPercent: 0, lowerLevelPercent: 0 }
    assert.equal(rollingVwapDistanceThresholdState(0, zeroBand), 'above')
    assert.equal(rollingVwapDistanceThresholdState(0.000001, zeroBand), 'above')
    assert.equal(rollingVwapDistanceThresholdState(-0.000001, zeroBand), 'below')
  })

  it('uses the fixed semantic pair at the RSI-style level fill opacity', () => {
    assert.equal(ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT, 25)
    assert.equal(ROLLING_VWAP_DISTANCE_ABOVE_COLOR, MARKET_SEMANTIC_POSITIVE_COLOR)
    assert.equal(ROLLING_VWAP_DISTANCE_BELOW_COLOR, MARKET_SEMANTIC_NEGATIVE_COLOR)
    assert.equal(
      marketStyleColorWithOpacity(
        ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
        ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
      ),
      marketStyleColorWithOpacity(MARKET_SEMANTIC_POSITIVE_COLOR, 25),
    )
    assert.equal(
      marketStyleColorWithOpacity(
        ROLLING_VWAP_DISTANCE_BELOW_COLOR,
        ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
      ),
      marketStyleColorWithOpacity(MARKET_SEMANTIC_NEGATIVE_COLOR, 25),
    )
  })

  it('keeps the agreed VWAP direction: green high, red low', () => {
    assert.equal(ROLLING_VWAP_DISTANCE_ABOVE_COLOR, MARKET_SEMANTIC_POSITIVE_COLOR)
    assert.equal(ROLLING_VWAP_DISTANCE_BELOW_COLOR, MARKET_SEMANTIC_NEGATIVE_COLOR)
  })

  it('uses the secondary palette role for the level lines', () => {
    const secondary = marketStyleRoleDefault('secondaryLine')
    assert.equal(
      rollingVwapDistanceReferenceLineColor(),
      marketStyleColorWithOpacity(secondary.color, secondary.opacityPercent),
    )
    assert.equal(MARKET_STYLE_DEFAULTS.secondaryLine.opacityPercent, MARKET_STYLE_OPACITY_PERCENT.secondary)
  })
})

describe('rollingVwapDistance settings sanitizer', () => {
  it('defaults to Automatic, the signed level pair, glow on and the primary line role', () => {
    const defaults = createDefaultRollingVwapDistanceSettings()
    assert.equal(defaults.sourceInstanceId, null)
    assert.equal(defaults.standardWindowSource, false)
    assert.deepEqual(defaults.standardWindowSettings, createDefaultRollingVwapSettings())
    assert.equal(defaults.upperLevelPercent, DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_LEVEL_PERCENT)
    assert.equal(defaults.lowerLevelPercent, DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_LEVEL_PERCENT)
    // Signed, symmetric, anchored at zero.
    assert.equal(defaults.upperLevelPercent, 1)
    assert.equal(defaults.lowerLevelPercent, -1)
    assert.equal(defaults.thresholdGlow, DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW)
    assert.equal(defaults.thresholdGlow, true)
    assert.equal(defaults.lineColor, MARKET_STYLE_DEFAULTS.primaryLine.color)
    assert.deepEqual(sanitizeRollingVwapDistanceSettings(null), defaults)
  })

  it('keeps explicit valid signed settings including glow off and 0% opacity', () => {
    const saved: RollingVwapDistanceSettings = {
      sourceInstanceId: 'rvwap-a',
      standardWindowSource: false,
      standardWindowSettings: createDefaultRollingVwapSettings(),
      upperLevelPercent: 2.5,
      lowerLevelPercent: -0.75,
      thresholdGlow: false,
      lineColor: '#123456',
      lineOpacity: 0,
      lineWidth: 3,
      lineStyle: 'dotted',
    }
    const sanitized = sanitizeRollingVwapDistanceSettings(saved)
    assert.deepEqual(sanitized, saved)
    assert.equal(sanitized.upperLevelPercent, 2.5)
    assert.equal(sanitized.lowerLevelPercent, -0.75)
  })

  it('falls back per field for invalid stored values', () => {
    const sanitized = sanitizeRollingVwapDistanceSettings({
      sourceInstanceId: '   ',
      upperLevelPercent: 'x',
      lowerLevelPercent: Number.NaN,
      thresholdGlow: 'yes',
      lineColor: 'red',
      lineOpacity: 101,
      lineWidth: 9,
      lineStyle: 'dashed',
    })
    const defaults = createDefaultRollingVwapDistanceSettings()
    assert.equal(sanitized.sourceInstanceId, null)
    assert.equal(sanitized.upperLevelPercent, defaults.upperLevelPercent)
    assert.equal(sanitized.lowerLevelPercent, defaults.lowerLevelPercent)
    // Only an explicit `false` turns the glow off (RSI parity).
    assert.equal(sanitized.thresholdGlow, true)
    assert.equal(sanitized.lineColor, defaults.lineColor)
    assert.equal(sanitized.lineOpacity, defaults.lineOpacity)
    assert.equal(sanitized.lineWidth, defaults.lineWidth)
    // `dashed` is the retired legacy style and sanitizes to solid.
    assert.equal(sanitized.lineStyle, 'solid')
    assert.deepEqual(sanitized.standardWindowSettings, createDefaultRollingVwapSettings())
  })

  it('rejects a pair that is not anchored at zero', () => {
    const defaults = createDefaultRollingVwapDistanceSettings()
    for (const pair of [
      { upperLevelPercent: 0.1, lowerLevelPercent: 2 },
      { upperLevelPercent: -1, lowerLevelPercent: -2 },
      { upperLevelPercent: -1, lowerLevelPercent: 1 },
      { upperLevelPercent: -0.5, lowerLevelPercent: -0.1 },
    ]) {
      const sanitized = sanitizeRollingVwapDistanceSettings(pair)
      assert.equal(sanitized.upperLevelPercent, defaults.upperLevelPercent)
      assert.equal(sanitized.lowerLevelPercent, defaults.lowerLevelPercent)
    }
  })

  it('keeps edges of the band valid: a zero level, a zero-width band, one-sided bands', () => {
    const zeroUpper = sanitizeRollingVwapDistanceSettings({
      upperLevelPercent: 0,
      lowerLevelPercent: -2,
    })
    assert.equal(zeroUpper.upperLevelPercent, 0)
    assert.equal(zeroUpper.lowerLevelPercent, -2)

    const zeroBand = sanitizeRollingVwapDistanceSettings({
      upperLevelPercent: 0,
      lowerLevelPercent: 0,
    })
    assert.equal(zeroBand.upperLevelPercent, 0)
    assert.equal(zeroBand.lowerLevelPercent, 0)

    const upperOnly = sanitizeRollingVwapDistanceSettings({
      upperLevelPercent: 3,
      lowerLevelPercent: 0,
    })
    assert.equal(upperOnly.upperLevelPercent, 3)
    assert.equal(upperOnly.lowerLevelPercent, 0)
  })

  it('migrates the earlier unsigned records into signed levels, keeping magnitudes', () => {
    // Two unsigned magnitudes (previous preview shape): the upper magnitude
    // becomes the green level above the centre, the lower magnitude the red one
    // below it.
    const pair = sanitizeRollingVwapDistanceSettings({
      upperThresholdPercent: 1.5,
      lowerThresholdPercent: 0.5,
      lineColor: '#123456',
      lineOpacity: 50,
      lineWidth: 2,
      lineStyle: 'dotted',
    })
    assert.equal(pair.upperLevelPercent, 1.5)
    assert.equal(pair.lowerLevelPercent, -0.5)
    assert.equal(pair.lineColor, '#123456')
    assert.equal(pair.lineOpacity, 50)
    assert.equal(pair.lineWidth, 2)
    assert.equal(pair.lineStyle, 'dotted')
    assert.equal(pair.thresholdGlow, true)

    // A single legacy unsigned threshold migrates symmetrically.
    const single = sanitizeRollingVwapDistanceSettings({ thresholdPercent: 4 })
    assert.equal(single.upperLevelPercent, 4)
    assert.equal(single.lowerLevelPercent, -4)

    // Negative or hand-edited unsigned magnitudes keep their absolute size.
    const edited = sanitizeRollingVwapDistanceSettings({ thresholdPercent: -3 })
    assert.equal(edited.upperLevelPercent, 3)
    assert.equal(edited.lowerLevelPercent, -3)

    // An explicit signed pair always wins over an earlier unsigned field.
    const explicit = sanitizeRollingVwapDistanceSettings({
      upperThresholdPercent: 4,
      lowerThresholdPercent: 2,
      upperLevelPercent: 3,
      lowerLevelPercent: -1,
    })
    assert.equal(explicit.upperLevelPercent, 3)
    assert.equal(explicit.lowerLevelPercent, -1)
  })

  it('sanitizes the standalone window with the shared Rolling VWAP rules', () => {
    const sanitized = sanitizeRollingVwapDistanceSettings({
      standardWindowSource: true,
      sourceInstanceId: 'rvwap-a',
      standardWindowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 2, minutes: 30 },
        minBars: 42,
      },
    })
    // The explicit standard window clears any instance id: one source only.
    assert.equal(sanitized.standardWindowSource, true)
    assert.equal(sanitized.sourceInstanceId, null)
    assert.deepEqual(sanitized.standardWindowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 2,
      minutes: 30,
    })
    assert.equal(sanitized.standardWindowSettings.minBars, 42)

    // Invalid window fields fall back per field through the shared sanitizer.
    const fallback = sanitizeRollingVwapDistanceSettings({
      standardWindowSettings: {
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 99, minutes: 99 },
        minBars: 0,
      },
    })
    assert.deepEqual(fallback.standardWindowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 0,
      minutes: 0,
    })
    assert.equal(fallback.standardWindowSettings.minBars, createDefaultRollingVwapSettings().minBars)
  })

  it('trims a persisted source id', () => {
    assert.equal(
      sanitizeRollingVwapDistanceSettings({ sourceInstanceId: '  rvwap-a  ' })
        .sourceInstanceId,
      'rvwap-a',
    )
  })
})

describe('rollingVwapDistance source resolution', () => {
  const interval = '1m' as const

  it('is available with the standard window when Automatic has no instance', () => {
    const resolution = resolveRollingVwapDistanceSource(
      [],
      createDefaultRollingVwapDistanceSettings(),
      interval,
    )
    assert.equal(resolution.available, true)
    assert.equal(resolution.automatic, true)
    assert.equal(resolution.sourceKind, 'standard-window')
    assert.equal(resolution.instance, null)
    assert.deepEqual(
      resolution.available ? resolution.settings : null,
      createRollingVwapDistanceStandardWindowSettings(),
    )
    assert.deepEqual(
      createRollingVwapDistanceStandardWindowSettings(),
      createDefaultRollingVwapSettings(),
    )
    // No add-an-instance notice any more: Automatic always has a source.
    assert.equal(rollingVwapDistanceUnavailableNotice(resolution), null)
  })

  it('supports the standard window on every interval where the indicator is offered', () => {
    const standard = createRollingVwapDistanceStandardWindowSettings()
    const definition = MARKET_INDICATOR_DEFINITIONS['rolling-vwap-distance']
    for (const interval of definition.supportedIntervals) {
      assert.equal(
        rollingVwapSettingsSupportedOnInterval(standard.fixedTimePeriod, interval),
        true,
        interval,
      )
    }
  })

  it('uses the standard window only when Automatic has no instance', () => {
    const explicitGone = resolveRollingVwapDistanceSource(
      [],
      { sourceInstanceId: 'rvwap-gone' },
      interval,
    )
    assert.equal(explicitGone.available, false)
    assert.equal(explicitGone.reason, 'source-missing')
    assert.equal(explicitGone.sourceKind, null)

    const withInstance = resolveRollingVwapDistanceSource(
      [instance('a')],
      createDefaultRollingVwapDistanceSettings(),
      interval,
    )
    assert.equal(withInstance.available, true)
    assert.equal(withInstance.sourceKind, 'instance')
  })

  it('uses the first enabled instance for Automatic, else the first instance', () => {
    const disabled = instance('a')
    disabled.enabled = false
    const enabled = instance('b')
    const automatic = resolveRollingVwapDistanceSource(
      [disabled, enabled],
      createDefaultRollingVwapDistanceSettings(),
      interval,
    )
    assert.equal(automatic.available, true)
    assert.equal(automatic.sourceKind, 'instance')
    assert.equal(automatic.available ? (automatic.instance?.id ?? null) : null, 'b')
    assert.equal(automatic.automatic, true)

    const noneEnabled = resolveRollingVwapDistanceSource(
      [disabled],
      createDefaultRollingVwapDistanceSettings(),
      interval,
    )
    assert.equal(noneEnabled.available, true)
    assert.equal(noneEnabled.available ? (noneEnabled.instance?.id ?? null) : null, 'a')
  })

  it('never silently switches a selected source that was removed', () => {
    const a = instance('a')
    const b = instance('b')
    const resolution = resolveRollingVwapDistanceSource(
      [a],
      { sourceInstanceId: 'b' },
      interval,
    )
    assert.equal(resolution.available, false)
    assert.equal(resolution.reason, 'source-missing')
    assert.match(
      rollingVwapDistanceUnavailableNotice(resolution) ?? '',
      /selected Rolling VWAP source is unavailable/,
    )

    // `b` still exists while an explicit selection points at it.
    const present = resolveRollingVwapDistanceSource(
      [a, b],
      { sourceInstanceId: 'b' },
      interval,
    )
    assert.equal(present.available, true)
    assert.equal(present.available ? (present.instance?.id ?? null) : null, 'b')
  })

  it('reports an unsupported source window as unavailable, with the reason', () => {
    const source = instance('a', (settings) => {
      settings.fixedTimePeriod = { useFixedTimePeriod: true, days: 365, hours: 0, minutes: 0 }
    })
    const resolution = resolveRollingVwapDistanceSource(
      [source],
      { sourceInstanceId: 'a' },
      '1m',
    )
    assert.equal(resolution.available, false)
    assert.equal(resolution.reason, 'interval-unsupported')
    assert.match(
      rollingVwapDistanceUnavailableNotice(resolution) ?? '',
      /Rolling VWAP 1 needs 4h chart timeframe/,
    )
  })
})

describe('rollingVwapDistance standalone window', () => {
  const interval = '1m' as const

  it('uses the explicit Standard window source even while instances exist', () => {
    const settings = sanitizeRollingVwapDistanceSettings({
      standardWindowSource: true,
      standardWindowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 30 },
        minBars: 7,
      },
    })
    const resolution = resolveRollingVwapDistanceSource([instance('a')], settings, interval)
    assert.equal(resolution.available, true)
    assert.equal(resolution.sourceKind, 'standard-window')
    assert.equal(resolution.instance, null)
    // Explicit standard is not Automatic: the label stays distinguishable.
    assert.equal(resolution.automatic, false)
    assert.deepEqual(resolution.available ? resolution.settings : null, settings.standardWindowSettings)
    assert.equal(resolution.available ? resolution.settings.fixedTimePeriod.minutes : null, 30)
    assert.equal(resolution.available ? resolution.settings.minBars : null, 7)
  })

  it('follows the selected instance settings for an explicit overlay source', () => {
    const source = instance('a', (settings) => {
      settings.fixedTimePeriod = { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 5 }
      settings.minBars = 3
    })
    const resolution = resolveRollingVwapDistanceSource(
      [source],
      {
        ...createDefaultRollingVwapDistanceSettings(),
        sourceInstanceId: 'a',
        standardWindowSource: false,
        standardWindowSettings: {
          ...createDefaultRollingVwapSettings(),
          fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 1, minutes: 0 },
        },
      },
      interval,
    )
    assert.equal(resolution.available, true)
    assert.equal(resolution.sourceKind, 'instance')
    assert.deepEqual(
      resolution.available ? resolution.settings.fixedTimePeriod : null,
      { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 5 },
    )
  })

  it('reports an unsupported standalone window with the shared reason', () => {
    const settings = sanitizeRollingVwapDistanceSettings({
      standardWindowSource: true,
      standardWindowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 365, hours: 0, minutes: 0 },
      },
    })
    const resolution = resolveRollingVwapDistanceSource([], settings, '1m')
    assert.equal(resolution.available, false)
    assert.equal(resolution.reason, 'interval-unsupported')
    assert.equal(resolution.instance, null)
    assert.match(
      rollingVwapDistanceUnavailableNotice(resolution) ?? '',
      /standalone Rolling VWAP window .*4h/,
    )
  })

  it('detects a real time-window change only when a window field changed', () => {
    const base = createDefaultRollingVwapDistanceSettings()
    assert.equal(rollingVwapDistanceTimeWindowChanged(null, base), true)
    assert.equal(rollingVwapDistanceTimeWindowChanged(base, base), false)
    assert.equal(
      rollingVwapDistanceTimeWindowChanged(base, {
        ...base,
        upperLevelPercent: 9,
      }),
      false,
    )
    for (const window of [
      { fixedTimePeriod: { useFixedTimePeriod: true, days: 1, hours: 0, minutes: 0 } },
      { fixedTimePeriod: { useFixedTimePeriod: false, days: 2, hours: 0, minutes: 0 } },
      { fixedTimePeriod: { useFixedTimePeriod: false, days: 1, hours: 2, minutes: 0 } },
      { fixedTimePeriod: { useFixedTimePeriod: false, days: 1, hours: 0, minutes: 30 } },
      { minBars: 25 },
    ]) {
      assert.equal(
        rollingVwapDistanceTimeWindowChanged(base, {
          ...base,
          standardWindowSettings: { ...base.standardWindowSettings, ...window },
        }),
        true,
      )
    }
  })

  it('produces the same centre as Rolling VWAP with identical window settings', () => {
    const candles = makeCandles(90, (index) => 30_000 + Math.sin(index / 3) * 250 + index)
    const window = {
      fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 15 },
      minBars: 12,
    }
    const settings = sanitizeRollingVwapDistanceSettings({
      standardWindowSettings: { ...createDefaultRollingVwapSettings(), ...window },
    })
    const resolution = resolveRollingVwapDistanceSource([], settings, '1m')
    assert.equal(resolution.available, true)

    // What an overlay instance with the same window would render.
    const overlayCentre = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      { ...createDefaultRollingVwapSettings(), ...window },
    )
    // What the distance pane derives for its standalone window.
    const paneCentre = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      resolution.available ? resolution.settings : createDefaultRollingVwapSettings(),
    )
    assert.equal(paneCentre.length, overlayCentre.length)
    for (let index = 0; index < overlayCentre.length; index += 1) {
      assert.equal(paneCentre[index].time, overlayCentre[index].time)
      assert.equal(paneCentre[index].vwap, overlayCentre[index].vwap)
    }
    // The window really changed the maths compared with the default Auto window.
    const autoCentre = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    const last = overlayCentre.length - 1
    assert.notEqual(autoCentre[last].vwap, overlayCentre[last].vwap)
  })

  it('changes the computed distances when the standalone window changes', () => {
    const candles = makeCandles(40, (index) => 30_000 + Math.sin(index / 3) * 250 + index)
    const centresFor = (window: { useFixedTimePeriod: boolean; days: number; hours: number; minutes: number }) =>
      computeRollingVwapPointsForSettings(candles, '1m', {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: window,
      })
        .filter((point) => point.vwap !== null)
        .map((point) => ({ time: point.time, value: point.vwap as number }))

    const auto = computeRollingVwapDistancePoints(
      candles,
      centresFor({ useFixedTimePeriod: false, days: 1, hours: 0, minutes: 0 }),
    )
    const fixed = computeRollingVwapDistancePoints(
      candles,
      centresFor({ useFixedTimePeriod: true, days: 0, hours: 0, minutes: 30 }),
    )
    assert.equal(auto.length, fixed.length)
    const last = auto.length - 1
    assert.ok(Math.abs(auto[last].value - fixed[last].value) > 1e-6)
  })
})
