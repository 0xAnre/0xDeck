import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT,
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT,
  computeRollingVwapDistancePoints,
  createDefaultRollingVwapDistanceSettings,
  createRollingVwapDistanceStandardWindowSettings,
  rollingVwapDistanceReferenceLineColor,
  rollingVwapDistanceThresholdState,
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
import { createDefaultRollingVwapSettings } from './rollingVwapSettings.ts'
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
  it('computes 100 * abs(close - centre) / centre in both directions', () => {
    assert.equal(rollingVwapDistanceValue(110, 100), 10)
    assert.equal(rollingVwapDistanceValue(90, 100), 10)
    assert.equal(rollingVwapDistanceValue(100, 100), 0)
    assert.equal(rollingVwapDistanceValue(100, 80), 25)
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
        (100 * Math.abs(candles[index].close - centres[index].value)) / centres[index].value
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
    const expectedDistance = (100 * Math.abs(candles[index].close - windowVwap)) / windowVwap
    assert.ok(Math.abs(distances[index].value - expectedDistance) < 1e-9)
  })
})

describe('rollingVwapDistance threshold classification', () => {
  it('is strictly above/below and neutral at exact equality', () => {
    assert.equal(rollingVwapDistanceThresholdState(5.000001, 5), 'above')
    assert.equal(rollingVwapDistanceThresholdState(4.999999, 5), 'below')
    assert.equal(rollingVwapDistanceThresholdState(5, 5), 'equal')
    assert.equal(rollingVwapDistanceThresholdState(0, 0), 'equal')
  })

  it('uses the fixed semantic pair at the RSI-style threshold fill opacity', () => {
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
    // Equality paints nothing (zero-height baseline), so no neutral colour exists.
    assert.equal(rollingVwapDistanceThresholdState(5, 5), 'equal')
  })

  it('uses the secondary palette role for the reference line', () => {
    const secondary = marketStyleRoleDefault('secondaryLine')
    assert.equal(
      rollingVwapDistanceReferenceLineColor(),
      marketStyleColorWithOpacity(secondary.color, secondary.opacityPercent),
    )
    assert.equal(MARKET_STYLE_DEFAULTS.secondaryLine.opacityPercent, MARKET_STYLE_OPACITY_PERCENT.secondary)
  })
})

describe('rollingVwapDistance settings sanitizer', () => {
  it('defaults to Automatic with a 0% threshold and the primary line role', () => {
    const defaults = createDefaultRollingVwapDistanceSettings()
    assert.equal(defaults.sourceInstanceId, null)
    assert.equal(defaults.thresholdPercent, DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT)
    assert.equal(defaults.lineColor, MARKET_STYLE_DEFAULTS.primaryLine.color)
    assert.deepEqual(sanitizeRollingVwapDistanceSettings(null), defaults)
  })

  it('keeps explicit valid settings including 0% opacity', () => {
    const saved: RollingVwapDistanceSettings = {
      sourceInstanceId: 'rvwap-a',
      thresholdPercent: 1.25,
      lineColor: '#123456',
      lineOpacity: 0,
      lineWidth: 3,
      lineStyle: 'dotted',
    }
    assert.deepEqual(sanitizeRollingVwapDistanceSettings(saved), saved)
  })

  it('falls back per field for invalid stored values', () => {
    const sanitized = sanitizeRollingVwapDistanceSettings({
      sourceInstanceId: '   ',
      thresholdPercent: -1,
      lineColor: 'red',
      lineOpacity: 101,
      lineWidth: 9,
      lineStyle: 'dashed',
    })
    const defaults = createDefaultRollingVwapDistanceSettings()
    assert.equal(sanitized.sourceInstanceId, null)
    assert.equal(sanitized.thresholdPercent, 0)
    assert.equal(sanitized.lineColor, defaults.lineColor)
    assert.equal(sanitized.lineOpacity, defaults.lineOpacity)
    assert.equal(sanitized.lineWidth, defaults.lineWidth)
    // `dashed` is the retired legacy style and sanitizes to solid.
    assert.equal(sanitized.lineStyle, 'solid')
  })

  it('rejects NaN, Infinity and numeric strings as thresholds', () => {
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, '2', null]) {
      assert.equal(
        sanitizeRollingVwapDistanceSettings({ thresholdPercent: invalid }).thresholdPercent,
        0,
      )
    }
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
