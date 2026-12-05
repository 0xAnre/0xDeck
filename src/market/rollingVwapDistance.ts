/**
 * Rolling VWAP distance indicator (BTC Perpetual).
 *
 * Pure model + math only: settings, the `100 × |close − centre| / centre`
 * distance, threshold classification, source resolution and menu wording. The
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
 * Default threshold pair, in percent, matching the RSI pane's two independent
 * levels rather than a single boundary. The benchmark is the absolute distance
 * itself, not RSI's 0–100 scale: `0.25 %` is the "hugging the centre" lower
 * bound and `1 %` the "stretched away from the centre" upper bound, so a fresh
 * pane already shows both semantic sides on a typical BTC interval.
 */
export const DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_THRESHOLD_PERCENT = 1

export const DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_THRESHOLD_PERCENT = 0.25

/** The threshold-bounded wash is on unless the user turns it off (RSI parity). */
export const DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW = true

/** Threshold fill colours are fixed/semantic, like the RSI threshold pair. */
export const ROLLING_VWAP_DISTANCE_ABOVE_COLOR = MARKET_SEMANTIC_POSITIVE_COLOR

export const ROLLING_VWAP_DISTANCE_BELOW_COLOR = MARKET_SEMANTIC_NEGATIVE_COLOR

/**
 * Fixed opacity for the threshold-bounded fill, matching RSI's threshold wash
 * (`RSI_THRESHOLD_FILL_OPACITY_PERCENT`). The pane's gradient puts this opacity
 * on the threshold-adjacent stop and fades to 0 % towards the pane edge. The
 * band between the two thresholds is never painted, so there is no neutral
 * fill colour.
 */
export const ROLLING_VWAP_DISTANCE_THRESHOLD_FILL_OPACITY_PERCENT =
  MARKET_STYLE_OPACITY_PERCENT.fill

/** At/above the upper level, at/below the lower level, or strictly between. */
export type RollingVwapDistanceThresholdState = 'above' | 'below' | 'neutral'

/** The two persisted percentage thresholds, in the form the helpers need. */
export type RollingVwapDistanceThresholds = {
  upperThresholdPercent: number
  lowerThresholdPercent: number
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
   * Nonnegative percentage distance strictly above which the trace, fill and
   * level line take the semantic positive (green) side. Never below
   * `lowerThresholdPercent`; equal is a valid legacy-derived empty band.
   */
  upperThresholdPercent: number
  /**
   * Nonnegative percentage distance strictly below which the trace, fill and
   * level line take the semantic negative (red) side.
   */
  lowerThresholdPercent: number
  /** Soft fill between the trace and each threshold; default on, opt-out only. */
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
    upperThresholdPercent: DEFAULT_ROLLING_VWAP_DISTANCE_UPPER_THRESHOLD_PERCENT,
    lowerThresholdPercent: DEFAULT_ROLLING_VWAP_DISTANCE_LOWER_THRESHOLD_PERCENT,
    thresholdGlow: DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_GLOW,
    lineColor: MARKET_STYLE_DEFAULTS.primaryLine.color,
    lineOpacity: MARKET_STYLE_DEFAULTS.primaryLine.opacityPercent,
    lineWidth: DEFAULT_LINE_CHART_STROKE_WIDTH,
    lineStyle: DEFAULT_LINE_CHART_STROKE_STYLE,
  }
}

/** Nonnegative finite threshold only; NaN/Infinity/strings and negatives are invalid. */
export function isRollingVwapDistanceThresholdPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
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
 * hand-edited or older record can never render an invalid style or a negative
 * threshold. `0%` opacity is a valid persisted value and is kept.
 */
export function sanitizeRollingVwapDistanceSettings(
  value: unknown,
): RollingVwapDistanceSettings {
  const defaults = createDefaultRollingVwapDistanceSettings()
  if (value === null || typeof value !== 'object') return defaults
  const record = value as Record<string, unknown>
  // Legacy records (before the two-threshold correction) stored one
  // `thresholdPercent`. It migrates to a coincident pair — `upper === lower` —
  // which reproduces the previous classification exactly: strictly above the
  // single threshold was above, strictly below was below. A user can separate
  // the pair in the dialog afterwards.
  const legacyPercent = isRollingVwapDistanceThresholdPercent(record.thresholdPercent)
    ? record.thresholdPercent
    : null
  const upper = isRollingVwapDistanceThresholdPercent(record.upperThresholdPercent)
    ? record.upperThresholdPercent
    : (legacyPercent ?? defaults.upperThresholdPercent)
  const lower = isRollingVwapDistanceThresholdPercent(record.lowerThresholdPercent)
    ? record.lowerThresholdPercent
    : (legacyPercent ?? defaults.lowerThresholdPercent)
  // An inverted pair would paint the semantic sides against each other, so it
  // falls back to the default pair (the same rule RSI applies to its
  // overbought/oversold levels). Equality stays valid: it is the legacy shape.
  const ordered = upper >= lower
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
    upperThresholdPercent: ordered ? upper : defaults.upperThresholdPercent,
    lowerThresholdPercent: ordered ? lower : defaults.lowerThresholdPercent,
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
 * `100 × |close − centre| / centre`.
 *
 * Returns `null` instead of a synthetic value when the close or centre is not
 * finite or the centre is zero: a zero/flat distance would claim the price sits
 * exactly on an unavailable VWAP.
 */
export function rollingVwapDistanceValue(
  close: number,
  center: number,
): number | null {
  if (!Number.isFinite(close) || !Number.isFinite(center) || center === 0) return null
  const value = (100 * Math.abs(close - center)) / center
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
 * At or above the upper threshold ⇒ above; at or below the lower ⇒ below;
 * strictly between them ⇒ neutral. The levels themselves take their own side's
 * state, exactly like RSI's inclusive overbought/oversold points, so only the
 * open band between the levels stays neutral (an empty band when the pair
 * coincides).
 */
export function rollingVwapDistanceThresholdState(
  value: number,
  thresholds: RollingVwapDistanceThresholds,
): RollingVwapDistanceThresholdState {
  if (value >= thresholds.upperThresholdPercent) return 'above'
  if (value <= thresholds.lowerThresholdPercent) return 'below'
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
