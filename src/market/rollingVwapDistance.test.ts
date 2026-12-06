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
  rollingVwapDistanceReferenceLineColor,
  rollingVwapDistanceThresholdState,
  rollingVwapDistanceTimeWindowChanged,
  rollingVwapDistanceValue,
  rollingVwapDistanceWindowLabel,
  rollingVwapDistanceWindowNotice,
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
import { MARKET_INDICATOR_DEFINITIONS } from './indicators.ts'
import { rollingVwapSettingsSupportedOnInterval } from './rollingVwapMinimumTimeframe.ts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import { MARKET_STYLE_DEFAULTS, MARKET_STYLE_OPACITY_PERCENT, marketStyleColorWithOpacity } from './marketStylePalette.ts'
import { marketStyleRoleDefault } from './marketStylePalette.ts'
import type { CandleInterval, MarketCandle } from './types.ts'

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
  it('defaults to the repository Rolling VWAP window, the signed level pair, glow on and the primary line role', () => {
    const defaults = createDefaultRollingVwapDistanceSettings()
    // The record holds exactly what the pane renders: no source field survives
    // the removal of source selection.
    assert.deepEqual(Object.keys(defaults).sort(), [
      'lineColor',
      'lineOpacity',
      'lineStyle',
      'lineWidth',
      'lowerLevelPercent',
      'thresholdGlow',
      'upperLevelPercent',
      'windowSettings',
    ])
    assert.deepEqual(defaults.windowSettings, createDefaultRollingVwapSettings())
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
      windowSettings: createDefaultRollingVwapSettings(),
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
      upperLevelPercent: 'x',
      lowerLevelPercent: Number.NaN,
      thresholdGlow: 'yes',
      lineColor: 'red',
      lineOpacity: 101,
      lineWidth: 9,
      lineStyle: 'dashed',
    })
    const defaults = createDefaultRollingVwapDistanceSettings()
    assert.equal(sanitized.upperLevelPercent, defaults.upperLevelPercent)
    assert.equal(sanitized.lowerLevelPercent, defaults.lowerLevelPercent)
    // Only an explicit `false` turns the glow off (RSI parity).
    assert.equal(sanitized.thresholdGlow, true)
    assert.equal(sanitized.lineColor, defaults.lineColor)
    assert.equal(sanitized.lineOpacity, defaults.lineOpacity)
    assert.equal(sanitized.lineWidth, defaults.lineWidth)
    // `dashed` is the retired legacy style and sanitizes to solid.
    assert.equal(sanitized.lineStyle, 'solid')
    assert.deepEqual(sanitized.windowSettings, createDefaultRollingVwapSettings())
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

  it('sanitizes its own Rolling VWAP window with the shared rules', () => {
    const sanitized = sanitizeRollingVwapDistanceSettings({
      windowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 2, minutes: 30 },
        minBars: 42,
      },
    })
    assert.deepEqual(sanitized.windowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 2,
      minutes: 30,
    })
    assert.equal(sanitized.windowSettings.minBars, 42)

    // Invalid window fields fall back per field through the shared sanitizer.
    const fallback = sanitizeRollingVwapDistanceSettings({
      windowSettings: {
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 99, minutes: 99 },
        minBars: 0,
      },
    })
    assert.deepEqual(fallback.windowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 0,
      minutes: 0,
    })
    assert.equal(fallback.windowSettings.minBars, createDefaultRollingVwapSettings().minBars)
  })

  it('drops the retired source fields and keeps the saved window under its legacy name', () => {
    const sanitized = sanitizeRollingVwapDistanceSettings({
      sourceInstanceId: '  rvwap-a  ',
      standardWindowSource: true,
      standardWindowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 1, minutes: 0 },
        minBars: 9,
      },
      upperLevelPercent: 2,
      lowerLevelPercent: -2,
    })
    // Source selection is gone, so its fields are simply not part of the record.
    assert.equal('sourceInstanceId' in sanitized, false)
    assert.equal('standardWindowSource' in sanitized, false)
    assert.equal('standardWindowSettings' in sanitized, false)
    // A saved window survives the rename to `windowSettings`.
    assert.equal(sanitized.upperLevelPercent, 2)
    assert.equal(sanitized.lowerLevelPercent, -2)
    assert.deepEqual(sanitized.windowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 1,
      minutes: 0,
    })
    assert.equal(sanitized.windowSettings.minBars, 9)

    // The new field name wins when a record somehow carries both.
    const renamed = sanitizeRollingVwapDistanceSettings({
      standardWindowSettings: { ...createDefaultRollingVwapSettings(), minBars: 3 },
      windowSettings: { ...createDefaultRollingVwapSettings(), minBars: 11 },
    })
    assert.equal(renamed.windowSettings.minBars, 11)

    // A payload holding only retired source fields loads as pure defaults.
    assert.deepEqual(
      sanitizeRollingVwapDistanceSettings({
        sourceInstanceId: 'rvwap-a',
        standardWindowSource: false,
      }),
      createDefaultRollingVwapDistanceSettings(),
    )
  })
})

describe('rollingVwapDistance own Rolling VWAP window', () => {
  it('reports no notice for the default window on every interval the indicator is offered', () => {
    const settings = createDefaultRollingVwapDistanceSettings()
    const definition = MARKET_INDICATOR_DEFINITIONS['rolling-vwap-distance']
    for (const interval of definition.supportedIntervals) {
      assert.equal(rollingVwapDistanceWindowNotice(settings, interval), null, interval)
      assert.equal(
        rollingVwapSettingsSupportedOnInterval(
          settings.windowSettings.fixedTimePeriod,
          interval,
        ),
        true,
        interval,
      )
    }
  })

  it('reports its own unsupported time period with the shared reason and no source wording', () => {
    const settings = sanitizeRollingVwapDistanceSettings({
      windowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 365, hours: 0, minutes: 0 },
      },
    })
    const notice = rollingVwapDistanceWindowNotice(settings, '1m')
    assert.ok(notice)
    assert.match(notice, /its Rolling VWAP time period needs 4h chart timeframe/)
    assert.equal(rollingVwapDistanceWindowNotice(settings, '4h'), null)
    // The pane has one calculation and no selectable centre, so nothing in the
    // notice may talk about a source, an instance or a selection.
    assert.doesNotMatch(notice, /source|instance|automatic|select/i)
  })

  it('derives its centre with the shared Rolling VWAP calculation, with no instance anywhere', () => {
    const candles = makeCandles(90, (index) => 30_000 + Math.sin(index / 3) * 250 + index)
    const window = {
      fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 0, minutes: 15 },
      minBars: 12,
    }
    const settings = sanitizeRollingVwapDistanceSettings({
      windowSettings: { ...createDefaultRollingVwapSettings(), ...window },
    })

    // What an overlay instance with the same window would render: the distance
    // pane feeds the identical settings into the identical calculation.
    const overlayCentre = computeRollingVwapPointsForSettings(candles, '1m', {
      ...createDefaultRollingVwapSettings(),
      ...window,
    })
    const paneCentre = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      settings.windowSettings,
    )
    assert.equal(paneCentre.length, overlayCentre.length)
    for (let index = 0; index < overlayCentre.length; index += 1) {
      assert.equal(paneCentre[index].time, overlayCentre[index].time)
      assert.equal(paneCentre[index].vwap, overlayCentre[index].vwap)
    }

    const centres = paneCentre
      .filter((point) => point.vwap !== null)
      .map((point) => ({ time: point.time, value: point.vwap as number }))
    const distances = computeRollingVwapDistancePoints(candles, centres)
    assert.equal(distances.length, candles.length)
    const last = distances.length - 1
    const expected =
      (100 * (candles[last].close - centres[last].value)) / centres[last].value
    assert.ok(Math.abs(distances[last].value - expected) < 1e-9)

    // The window really changed the maths compared with the default Auto window.
    const autoCentre = computeRollingVwapPointsForSettings(
      candles,
      '1m',
      createDefaultRollingVwapSettings(),
    )
    assert.notEqual(autoCentre[last].vwap, overlayCentre[last].vwap)
  })

  it('changes the computed distances when its own window changes', () => {
    const candles = makeCandles(40, (index) => 30_000 + Math.sin(index / 3) * 250 + index)
    const centresFor = (window: {
      useFixedTimePeriod: boolean
      days: number
      hours: number
      minutes: number
    }) =>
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
          windowSettings: { ...base.windowSettings, ...window },
        }),
        true,
      )
    }
  })
})

describe('rollingVwapDistance window badge label', () => {
  function fixedSettings(days: number, hours: number, minutes: number) {
    return sanitizeRollingVwapDistanceSettings({
      windowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days, hours, minutes },
      },
    })
  }

  const BADGE_INTERVALS: CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d']

  it('labels every fixed time period with compact chart wording', () => {
    // The requested badge wording: minutes as `15m`/`30m`, whole hours, days
    // and weeks with an uppercase unit, and one stable space-separated form for
    // a value that is not a round period.
    const cases: [{ days: number; hours: number; minutes: number }, string][] = [
      [{ days: 0, hours: 0, minutes: 15 }, '15m'],
      [{ days: 0, hours: 0, minutes: 30 }, '30m'],
      [{ days: 0, hours: 1, minutes: 0 }, '1H'],
      [{ days: 0, hours: 4, minutes: 0 }, '4H'],
      [{ days: 1, hours: 0, minutes: 0 }, '1D'],
      [{ days: 7, hours: 0, minutes: 0 }, '1W'],
      [{ days: 30, hours: 10, minutes: 30 }, '1M'],
      [{ days: 0, hours: 1, minutes: 30 }, '1H 30m'],
      [{ days: 1, hours: 2, minutes: 30 }, '1D 2H 30m'],
      // A zero-length fixed period still reads as a period, never as nothing.
      [{ days: 0, hours: 0, minutes: 0 }, '0m'],
    ]
    for (const [period, expected] of cases) {
      const settings = fixedSettings(period.days, period.hours, period.minutes)
      // A fixed period is interval-independent: the same badge on every chart.
      for (const interval of BADGE_INTERVALS) {
        assert.equal(rollingVwapDistanceWindowLabel(settings, interval), expected, interval)
      }
      assert.equal(rollingVwapDistanceWindowLabel(settings, null), expected)
    }
  })

  it('resolves an automatic window for the active interval, and names it without one', () => {
    const settings = createDefaultRollingVwapDistanceSettings()
    assert.equal(settings.windowSettings.fixedTimePeriod.useFixedTimePeriod, false)
    const expected: [CandleInterval, string][] = [
      ['1m', '1H'],
      ['5m', '4H'],
      ['15m', '1D'],
      ['1h', '1D'],
      ['4h', '3D'],
      ['1d', '1M'],
      ['1w', '90D'],
    ]
    for (const [interval, label] of expected) {
      assert.equal(rollingVwapDistanceWindowLabel(settings, interval), label, interval)
    }
    // No interval known yet: the automatic window is named, never guessed.
    assert.equal(rollingVwapDistanceWindowLabel(settings, null), 'Auto')
  })

  it('reads the persisted Time period, so a reload labels the saved window', () => {
    // Exactly what a stored record round-trips through: the dialog saves a
    // window, the sanitizer reads it back, the badge names it.
    const stored = JSON.parse(
      JSON.stringify({ windowSettings: fixedSettings(0, 1, 30).windowSettings }),
    )
    assert.equal(
      rollingVwapDistanceWindowLabel(sanitizeRollingVwapDistanceSettings(stored), '1m'),
      '1H 30m',
    )
    const storedFourHours = JSON.parse(
      JSON.stringify({ windowSettings: fixedSettings(0, 4, 0).windowSettings }),
    )
    assert.equal(
      rollingVwapDistanceWindowLabel(sanitizeRollingVwapDistanceSettings(storedFourHours), '1d'),
      '4H',
    )
  })
})
