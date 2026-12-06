/**
 * Rolling VWAP distance indicator (BTC Perpetual).
 *
 * Pure model + math only: settings, the signed `100 × (close − centre) / centre`
 * distance, level classification, source resolution and menu wording. The
 * pane/series wire-up lives in `rollingVwapDistanceChartPane.ts`.
 *
 * The centre is always the Rolling VWAP calculation: the source instance's
 * already-computed native centre `LineSeries` data when it is rendered, or —
 * only while the pane is enabled — `computeRollingVwapPointsForSettings` output
 * for the resolved settings (an unrendered instance's own settings, or the
 * pane's own standalone Rolling VWAP window, edited with the shared time-window
 * controls). This module never re-implements the rolling-window math, never
 * creates an overlay or a persisted instance for that fallback and never
 * substitutes a session/anchored VWAP.
 */

import {
  DEFAULT_LINE_CHART_STROKE_STYLE,
  DEFAULT_LINE_CHART_STROKE_WIDTH,
  isLineChartStrokeWidth,
  sanitizeLineChartStrokeStyle,
  type LineChartStrokeStyle,
  type LineChartStrokeWidth,
} from './lineChartStroke.ts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import {
  MARKET_STYLE_DEFAULTS,
  MARKET_STYLE_OPACITY_PERCENT,
  isMarketStyleHexColor,
  isMarketStyleOpacityPercent,
  marketStyleColorWithOpacity,
} from './marketStylePalette.ts'
import {
  rollingVwapSettingsTimeframeCompatibility,
  rollingVwapTimeframeCompatibilityReason,
  type RollingVwapTimeframeCompatibility,
} from './rollingVwapMinimumTimeframe.ts'
import {
  rollingVwapInstanceDisplayLabel,
  type RollingVwapInstance,
} from './rollingVwapInstances.ts'
import {
  createDefaultRollingVwapSettings,
  sanitizeRollingVwapSettings,
  type RollingVwapSettings,
} from './rollingVwapSettings.ts'
import type { CandleInterval, MarketCandle } from './types.ts'

/** Indicator registry id (`MARKET_INDICATOR_IDS`). */
export const ROLLING_VWAP_DISTANCE_INDICATOR_ID = 'rolling-vwap-distance'

/**
 * Default level pair, in signed percent, matching the RSI pane's two independent
 * levels rather than a single boundary. The value is signed — positive above the
 * Rolling VWAP centre, negative below it — so the pair is symmetric around the
 * zero anchor: `-1 %` is the lower (red) level and `+1 %` the upper (green) one.
 * A fresh pane therefore shows green above the centre beyond +1 %, red below it
 * beyond -1 %, and the neutral band across the anchor in between.
 */
export const DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_LEVEL_PERCENT = 1

export const DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_LEVEL_PERCENT = -1

/** The level-bounded wash is on unless the user turns it off (RSI parity). */
export const DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW = true

/** Level fill colours are fixed/semantic, like the RSI threshold pair. */
export const ROLLING_VWAP_DISTANCE_ABOVE_COLOR = MARKET_SEMANTIC_POSITIVE_COLOR

export const ROLLING_VWAP_DISTANCE_BELOW_COLOR = MARKET_SEMANTIC_NEGATIVE_COLOR

/**
 * Fixed opacity for the level-bounded fill, matching RSI's threshold wash
 * (`RSI_THRESHOLD_FILL_OPACITY_PERCENT`). The pane's gradient puts this opacity
 * on the level-adjacent stop and fades to 0 % towards the pane edge. The band
 * between the two levels is never painted, so there is no neutral fill colour.
 */
export const ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT =
  MARKET_STYLE_OPACITY_PERCENT.fill

/** At/above the upper level, at/below the lower level, or strictly between. */
export type RollingVwapDistanceThresholdState = 'above' | 'below' | 'neutral'

/** The two persisted signed percentage levels, in the form helpers need. */
export type RollingVwapDistanceLevels = {
  upperLevelPercent: number
  lowerLevelPercent: number
}

export type RollingVwapDistanceSettings = {
  /**
   * Persisted source choice. `null` means Automatic: the first enabled Rolling
   * VWAP instance in panel order, else the first instance, else the standalone
   * window below.
   */
  sourceInstanceId: string | null
  /**
   * Explicit `Standard window` source: always the standalone Rolling VWAP
   * window below, even while Rolling VWAP instances exist. It is only honest
   * with `sourceInstanceId: null`, so sanitizing clears the id when it is set.
   */
  standardWindowSource: boolean
  /**
   * The pane's own Rolling VWAP time window and minimum-bars floor, used by the
   * standalone source (Automatic without an instance, or `Standard window`).
   * A full `RollingVwapSettings` so the shared sanitizer and the shared
   * `computeRollingVwapPointsForSettings` calculation apply unchanged; the
   * distance dialog edits only its time-window fields.
   */
  standardWindowSettings: RollingVwapSettings
  /**
   * Signed percentage distance at or above which the trace, fill and level line
   * take the semantic positive (green) side. Must be >= 0; it is the upper end of
   * the neutral band anchored at the zero crossing.
   */
  upperLevelPercent: number
  /**
   * Signed percentage distance at or below which the trace, fill and level line
   * take the semantic negative (red) side. Must be <= 0.
   */
  lowerLevelPercent: number
  /** Soft fill between the trace and each level; default on, opt-out only. */
  thresholdGlow: boolean
  lineColor: string
  lineOpacity: number
  lineWidth: LineChartStrokeWidth
  lineStyle: LineChartStrokeStyle
}

export type RollingVwapCenterPoint = {
  time: number
  value: number
}

export type RollingVwapDistancePoint = {
  time: number
  value: number
}

export function createDefaultRollingVwapDistanceSettings(): RollingVwapDistanceSettings {
  return {
    sourceInstanceId: null,
    standardWindowSource: false,
    standardWindowSettings: createDefaultRollingVwapSettings(),
    upperLevelPercent: DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_LEVEL_PERCENT,
    lowerLevelPercent: DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_LEVEL_PERCENT,
    thresholdGlow: DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW,
    lineColor: MARKET_STYLE_DEFAULTS.primaryLine.color,
    lineOpacity: MARKET_STYLE_DEFAULTS.primaryLine.opacityPercent,
    lineWidth: DEFAULT_LINE_CHART_STROKE_WIDTH,
    lineStyle: DEFAULT_LINE_CHART_STROKE_STYLE,
  }
}

/**
 * Finite signed percentage level; NaN, Infinity and strings are invalid.
 * A level may be zero or either sign; the pair's order is validated separately.
 */
export function isRollingVwapDistanceLevelPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Signed levels migrated from a previous record, preserving the stored
 * magnitudes. The earlier shapes were unsigned (absolute distance), so an
 * unsigned upper magnitude becomes the positive level and an unsigned lower
 * magnitude the negative one. Returns `null` when no earlier level shape exists.
 */
function migratedSignedLevels(
  record: Record<string, unknown>,
): { upper: number; lower: number } | null {
  const unsignedUpper = isRollingVwapDistanceLevelPercent(record.upperThresholdPercent)
    ? Math.abs(record.upperThresholdPercent)
    : null
  const unsignedLower = isRollingVwapDistanceLevelPercent(record.lowerThresholdPercent)
    ? Math.abs(record.lowerThresholdPercent)
    : null
  if (unsignedUpper !== null || unsignedLower !== null) {
    const upper = unsignedUpper ?? unsignedLower ?? 0
    const lower = unsignedLower ?? unsignedUpper ?? 0
    return { upper, lower: -lower }
  }
  const single = isRollingVwapDistanceLevelPercent(record.thresholdPercent)
    ? Math.abs(record.thresholdPercent)
    : null
  if (single !== null) return { upper: single, lower: -single }
  return null
}

/** A source id is a non-empty trimmed string; anything else means Automatic. */
export function sanitizeRollingVwapDistanceSourceInstanceId(
  value: unknown,
): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Per-field sanitizer: invalid values fall back to that field's default, so a
 * hand-edited or older record can never render an invalid style or a level pair
 * that is not anchored at zero (`lower <= 0 <= upper`). `0%` opacity is a valid
 * persisted value and is kept.
 */
export function sanitizeRollingVwapDistanceSettings(
  value: unknown,
): RollingVwapDistanceSettings {
  const defaults = createDefaultRollingVwapDistanceSettings()
  if (value === null || typeof value !== 'object') return defaults
  const record = value as Record<string, unknown>
  // Levels are signed: positive above the Rolling VWAP centre, negative below.
  // Records from the earlier unsigned shapes keep their magnitudes — an
  // unsigned upper magnitude migrates to `+upper` and an unsigned lower one to
  // `-lower` (the single `thresholdPercent` shape to `+t` / `-t`) — so a saved
  // preference still bounds the same deviating side.
  const migrated = migratedSignedLevels(record)
  const upper = isRollingVwapDistanceLevelPercent(record.upperLevelPercent)
    ? record.upperLevelPercent
    : (migrated?.upper ?? defaults.upperLevelPercent)
  const lower = isRollingVwapDistanceLevelPercent(record.lowerLevelPercent)
    ? record.lowerLevelPercent
    : (migrated?.lower ?? defaults.lowerLevelPercent)
  // The band must be anchored at zero, exactly like the signed distance: green
  // only above a nonnegative upper level, red only below a nonpositive lower
  // level. Anything else falls back to the default signed pair instead of
  // rendering the semantic sides on the wrong side of the centre.
  const anchoredBand = upper >= 0 && lower <= 0
  // An explicit standard window and an instance id cannot both be the source:
  // the explicit standard window wins and the id is cleared, never kept as a
  // hidden fallback.
  const standardWindowSource = record.standardWindowSource === true
  return {
    sourceInstanceId: standardWindowSource
      ? null
      : sanitizeRollingVwapDistanceSourceInstanceId(record.sourceInstanceId),
    standardWindowSource,
    standardWindowSettings: sanitizeRollingVwapSettings(record.standardWindowSettings),
    upperLevelPercent: anchoredBand ? upper : defaults.upperLevelPercent,
    lowerLevelPercent: anchoredBand ? lower : defaults.lowerLevelPercent,
    thresholdGlow: record.thresholdGlow !== false,
    lineColor: isMarketStyleHexColor(record.lineColor)
      ? record.lineColor
      : defaults.lineColor,
    lineOpacity: isMarketStyleOpacityPercent(record.lineOpacity)
      ? record.lineOpacity
      : defaults.lineOpacity,
    lineWidth: isLineChartStrokeWidth(record.lineWidth)
      ? record.lineWidth
      : defaults.lineWidth,
    lineStyle: sanitizeLineChartStrokeStyle(record.lineStyle) ?? defaults.lineStyle,
  }
}

/**
 * Signed `100 × (close − centre) / centre`: positive while the price trades
 * above the Rolling VWAP centre, negative while it trades below it, and exactly
 * zero only when the close sits on the centre.
 *
 * Returns `null` instead of a synthetic value when the close or centre is not
 * finite or the centre is zero: a zero distance would claim the price sits
 * exactly on an unavailable VWAP.
 */
export function rollingVwapDistanceValue(
  close: number,
  center: number,
): number | null {
  if (!Number.isFinite(close) || !Number.isFinite(center) || center === 0) return null
  const value = (100 * (close - center)) / center
  return Number.isFinite(value) ? value : null
}

/**
 * Distance for every centre point that has a matching candle. Points without a
 * finite close/centre (or with a zero centre) are dropped, never zero-filled.
 */
export function computeRollingVwapDistancePoints(
  candles: readonly MarketCandle[],
  centers: readonly RollingVwapCenterPoint[],
): RollingVwapDistancePoint[] {
  if (candles.length === 0 || centers.length === 0) return []
  const closeByTime = new Map<number, number>()
  for (const candle of candles) {
    if (Number.isFinite(candle.close)) closeByTime.set(candle.time, candle.close)
  }
  const points: RollingVwapDistancePoint[] = []
  for (const center of centers) {
    const close = closeByTime.get(center.time)
    if (close === undefined) continue
    const value = rollingVwapDistanceValue(close, center.value)
    if (value === null) continue
    points.push({ time: center.time, value })
  }
  return points
}

/**
 * At or above the (nonnegative) upper level ⇒ above; at or below the
 * (nonpositive) lower level ⇒ below; strictly between them ⇒ neutral. The
 * levels themselves take their own side's state, exactly like RSI's inclusive
 * overbought/oversold points, and the zero crossing always sits inside the
 * neutral band because the pair is anchored at zero.
 */
export function rollingVwapDistanceThresholdState(
  value: number,
  levels: RollingVwapDistanceLevels,
): RollingVwapDistanceThresholdState {
  if (value >= levels.upperLevelPercent) return 'above'
  if (value <= levels.lowerLevelPercent) return 'below'
  return 'neutral'
}

/** Fixed reference-line colour (secondary palette role, dashed chrome). */
export function rollingVwapDistanceReferenceLineColor(): string {
  const line = MARKET_STYLE_DEFAULTS.secondaryLine
  return marketStyleColorWithOpacity(line.color, line.opacityPercent)
}

/** Which Rolling VWAP centre a resolved source uses. */
export type RollingVwapDistanceSourceKind = 'instance' | 'standard-window'

/**
 * The pane's standalone Rolling VWAP window, sanitized through the same
 * `sanitizeRollingVwapSettings` an overlay instance uses. Reading it never adds
 * an overlay, an instance or a `bundle.rollingVwaps` entry.
 */
export function createRollingVwapDistanceStandardWindowSettings(
  value?: unknown,
): RollingVwapSettings {
  return sanitizeRollingVwapSettings(value)
}

/** A resolved, usable source: a Rolling VWAP instance or the standard window. */
export type RollingVwapDistanceAvailableSource =
  | {
      available: true
      /** True while the persisted source is Automatic (`sourceInstanceId: null`). */
      automatic: boolean
      sourceKind: 'instance'
      instance: RollingVwapInstance
      /** The instance's own settings; consulted only when deriving on demand. */
      settings: RollingVwapSettings
    }
  | {
      available: true
      /** True only for the Automatic source (never the explicit standard one). */
      automatic: boolean
      /**
       * The pane's own standalone Rolling VWAP window: Automatic with no
       * Rolling VWAP instance, or the explicit `Standard window` source. It is
       * derived on demand while the pane is enabled. No overlay series, no
       * `bundle.rollingVwaps` entry and no persisted instance are created.
       */
      sourceKind: 'standard-window'
      instance: null
      settings: RollingVwapSettings
    }

export type RollingVwapDistanceSourceResolution =
  | RollingVwapDistanceAvailableSource
  | {
      available: false
      automatic: boolean
      sourceKind: null
      reason: 'source-missing' | 'interval-unsupported'
      /** The resolved (or last selected) instance, when one exists. */
      instance: RollingVwapInstance | null
      compatibility: RollingVwapTimeframeCompatibility | null
    }

/**
 * Resolve the source without ever silently switching a user choice.
 *
 * - `Standard window` (explicit): always the pane's own Rolling VWAP window,
 *   even while instances exist. Nothing is added as an overlay.
 * - Automatic (`null`, no explicit standard source): first enabled instance in
 *   panel order, else the first instance; with no instance at all the pane's
 *   standalone Rolling VWAP window, derived on demand.
 * - Explicit id: that instance only, following its own settings. If it was
 *   deleted the result is `source-missing` (never a fallback to another
 *   instance or to the standalone window). A source whose Rolling VWAP window is
 *   unsupported on the interval is unavailable, including the standalone
 *   window, which uses the shared compatibility table.
 */
export function resolveRollingVwapDistanceSource(
  instances: readonly RollingVwapInstance[],
  settings: Pick<RollingVwapDistanceSettings, 'sourceInstanceId'> &
    Partial<
      Pick<RollingVwapDistanceSettings, 'standardWindowSource' | 'standardWindowSettings'>
    >,
  interval: CandleInterval,
): RollingVwapDistanceSourceResolution {
  const selectedId = sanitizeRollingVwapDistanceSourceInstanceId(settings.sourceInstanceId)
  const explicitStandard = settings.standardWindowSource === true
  const automatic = !explicitStandard && selectedId === null

  if (explicitStandard || (automatic && instances.length === 0)) {
    // The standalone window is the same Rolling VWAP window an overlay could
    // run, so it uses the same interval-compatibility table: a fixed period the
    // active interval cannot support is reported instead of drawn.
    const standardWindowSettings = createRollingVwapDistanceStandardWindowSettings(
      settings.standardWindowSettings,
    )
    const compatibility = rollingVwapSettingsTimeframeCompatibility(
      standardWindowSettings.fixedTimePeriod,
      interval,
    )
    if (!compatibility.supported) {
      return {
        available: false,
        automatic,
        sourceKind: null,
        reason: 'interval-unsupported',
        instance: null,
        compatibility,
      }
    }
    return {
      available: true,
      automatic,
      sourceKind: 'standard-window',
      instance: null,
      settings: standardWindowSettings,
    }
  }

  const instance = automatic
    ? (instances.find((item) => item.enabled) ?? instances[0])
    : instances.find((item) => item.id === selectedId)

  if (!instance) {
    return {
      available: false,
      automatic,
      sourceKind: null,
      reason: 'source-missing',
      instance: null,
      compatibility: null,
    }
  }

  const compatibility = rollingVwapSettingsTimeframeCompatibility(
    instance.settings.fixedTimePeriod,
    interval,
  )
  if (!compatibility.supported) {
    return {
      available: false,
      automatic,
      sourceKind: null,
      reason: 'interval-unsupported',
      instance,
      compatibility,
    }
  }

  return {
    available: true,
    automatic,
    sourceKind: 'instance',
    instance,
    settings: instance.settings,
  }
}

/**
 * Model helper: true when two persisted records resolve a different standalone
 * Rolling VWAP window (Auto/fixed period fields or the minimum-bars floor).
 * The panel uses it to re-hydrate only when the window really changed.
 */
export function rollingVwapDistanceTimeWindowChanged(
  previous: Pick<RollingVwapDistanceSettings, 'standardWindowSettings'> | null,
  next: Pick<RollingVwapDistanceSettings, 'standardWindowSettings'>,
): boolean {
  if (previous === null) return true
  const before = previous.standardWindowSettings
  const after = next.standardWindowSettings
  return (
    before.minBars !== after.minBars ||
    before.fixedTimePeriod.useFixedTimePeriod !==
      after.fixedTimePeriod.useFixedTimePeriod ||
    before.fixedTimePeriod.days !== after.fixedTimePeriod.days ||
    before.fixedTimePeriod.hours !== after.fixedTimePeriod.hours ||
    before.fixedTimePeriod.minutes !== after.fixedTimePeriod.minutes
  )
}

/**
 * Explicit unavailable-state wording for the panel notice. The pane draws no
 * data in every unavailable case (never a synthetic zero or flat line).
 */
export function rollingVwapDistanceUnavailableNotice(
  resolution: RollingVwapDistanceSourceResolution,
): string | null {
  if (resolution.available) return null
  switch (resolution.reason) {
    case 'source-missing':
      return 'Rolling VWAP distance: its selected Rolling VWAP source is unavailable — choose a source in its settings'
    case 'interval-unsupported': {
      if (resolution.instance === null) {
        const reason =
          resolution.compatibility === null
            ? 'is unavailable on this chart interval'
            : (rollingVwapTimeframeCompatibilityReason(resolution.compatibility) ??
              'is unavailable on this chart interval')
        return `Rolling VWAP distance: its standalone Rolling VWAP window ${reason} — change it in the distance settings`
      }
      const label = rollingVwapInstanceDisplayLabel(resolution.instance)
      const reason =
        resolution.compatibility === null
          ? 'is unavailable on this chart interval'
          : (rollingVwapTimeframeCompatibilityReason(resolution.compatibility) ??
            'is unavailable on this chart interval')
      return `Rolling VWAP distance: source ${label} ${reason}`
    }
    default: {
      const unreachable: never = resolution.reason
      return unreachable
    }
  }
}
