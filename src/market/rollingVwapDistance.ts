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
 * repository standard window when Automatic has no instance). This module never
 * re-implements the rolling-window math, never creates an overlay or a persisted
 * instance for that fallback and never substitutes a session/anchored VWAP.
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
  MARKET_STYLE_PALETTE,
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
  type RollingVwapSettings,
} from './rollingVwapSettings.ts'
import type { CandleInterval, MarketCandle } from './types.ts'

/** Indicator registry id (`MARKET_INDICATOR_IDS`). */
export const ROLLING_VWAP_DISTANCE_INDICATOR_ID = 'rolling-vwap-distance'

/** Proposed default threshold: every strictly positive distance is "above". */
export const DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT = 0

/** Histogram threshold colours are fixed/semantic, like the RSI threshold pair. */
export const ROLLING_VWAP_DISTANCE_ABOVE_COLOR = MARKET_SEMANTIC_POSITIVE_COLOR

export const ROLLING_VWAP_DISTANCE_BELOW_COLOR = MARKET_SEMANTIC_NEGATIVE_COLOR

/** Exact-equality bars are neutral (palette gray), never green or red. */
export const ROLLING_VWAP_DISTANCE_NEUTRAL_COLOR = MARKET_STYLE_PALETTE.medium

/** Fixed histogram opacity: the bars sit behind the distance line. */
export const ROLLING_VWAP_DISTANCE_HISTOGRAM_OPACITY_PERCENT =
  MARKET_STYLE_OPACITY_PERCENT.secondary

export type RollingVwapDistanceThresholdState = 'above' | 'below' | 'equal'

export type RollingVwapDistanceSettings = {
  /**
   * Persisted source choice. `null` means Automatic: the first enabled Rolling
   * VWAP instance in panel order, else the first instance.
   */
  sourceInstanceId: string | null
  /** Nonnegative percentage distance; bars above it are green, below it red. */
  thresholdPercent: number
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
    thresholdPercent: DEFAULT_ROLLING_VWAP_DISTANCE_THRESHOLD_PERCENT,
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
  return {
    sourceInstanceId: sanitizeRollingVwapDistanceSourceInstanceId(record.sourceInstanceId),
    thresholdPercent: isRollingVwapDistanceThresholdPercent(record.thresholdPercent)
      ? record.thresholdPercent
      : defaults.thresholdPercent,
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

/** Strictly above threshold ⇒ above; strictly below ⇒ below; equality ⇒ equal. */
export function rollingVwapDistanceThresholdState(
  value: number,
  thresholdPercent: number,
): RollingVwapDistanceThresholdState {
  if (value > thresholdPercent) return 'above'
  if (value < thresholdPercent) return 'below'
  return 'equal'
}

/** Fixed semantic histogram colour for one distance value. */
export function rollingVwapDistanceHistogramColor(
  value: number,
  thresholdPercent: number,
): string {
  const state = rollingVwapDistanceThresholdState(value, thresholdPercent)
  const color =
    state === 'above'
      ? ROLLING_VWAP_DISTANCE_ABOVE_COLOR
      : state === 'below'
        ? ROLLING_VWAP_DISTANCE_BELOW_COLOR
        : ROLLING_VWAP_DISTANCE_NEUTRAL_COLOR
  return marketStyleColorWithOpacity(color, ROLLING_VWAP_DISTANCE_HISTOGRAM_OPACITY_PERCENT)
}

/** Fixed reference-line colour (secondary palette role, dashed chrome). */
export function rollingVwapDistanceReferenceLineColor(): string {
  const line = MARKET_STYLE_DEFAULTS.secondaryLine
  return marketStyleColorWithOpacity(line.color, line.opacityPercent)
}

/** Which Rolling VWAP centre a resolved source uses. */
export type RollingVwapDistanceSourceKind = 'instance' | 'standard-window'

/**
 * Repository standard Rolling VWAP window, used only as the Automatic fallback
 * when the panel has no instance to read. A fresh settings object per call, so
 * the on-demand derivation can never mutate shared state.
 */
export function createRollingVwapDistanceStandardWindowSettings(): RollingVwapSettings {
  return createDefaultRollingVwapSettings()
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
      compatibility: RollingVwapTimeframeCompatibility & { supported: true }
    }
  | {
      available: true
      automatic: true
      /**
       * Automatic with no Rolling VWAP instance: the repository standard window
       * is derived on demand while the pane is enabled. No overlay series, no
       * `bundle.rollingVwaps` entry and no persisted instance are created.
       */
      sourceKind: 'standard-window'
      instance: null
      settings: RollingVwapSettings
      compatibility: RollingVwapTimeframeCompatibility & { supported: true }
    }

export type RollingVwapDistanceSourceResolution =
  | RollingVwapDistanceAvailableSource
  | {
      available: false
      automatic: boolean
      sourceKind: null
      reason: 'source-missing' | 'interval-unsupported' | 'standard-window-unsupported'
      /** The resolved (or last selected) instance, when one exists. */
      instance: RollingVwapInstance | null
      compatibility: RollingVwapTimeframeCompatibility | null
    }

/**
 * Resolve the source without ever silently switching a user choice.
 *
 * - Automatic (`null`): first enabled instance in panel order, else the first
 *   instance; with no instance at all the repository standard Rolling VWAP
 *   window, derived on demand (never persisted, never an overlay series).
 * - Explicit id: that instance only. If it was deleted the result is
 *   `source-missing` (never a fallback to another instance). A source whose
 *   Rolling VWAP window is unsupported on the interval is unavailable.
 */
export function resolveRollingVwapDistanceSource(
  instances: readonly RollingVwapInstance[],
  settings: Pick<RollingVwapDistanceSettings, 'sourceInstanceId'>,
  interval: CandleInterval,
): RollingVwapDistanceSourceResolution {
  const selectedId = sanitizeRollingVwapDistanceSourceInstanceId(settings.sourceInstanceId)
  const automatic = selectedId === null

  if (automatic && instances.length === 0) {
    const standard = createRollingVwapDistanceStandardWindowSettings()
    const compatibility = rollingVwapSettingsTimeframeCompatibility(
      standard.fixedTimePeriod,
      interval,
    )
    if (!compatibility.supported) {
      // Only a genuinely unsupported standard window is unavailable; the pane
      // then draws nothing and shows this reason (never "add an instance").
      return {
        available: false,
        automatic,
        sourceKind: null,
        reason: 'standard-window-unsupported',
        instance: null,
        compatibility,
      }
    }
    return {
      available: true,
      automatic,
      sourceKind: 'standard-window',
      instance: null,
      settings: standard,
      compatibility,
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
    compatibility,
  }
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
      const label = resolution.instance
        ? rollingVwapInstanceDisplayLabel(resolution.instance)
        : 'Rolling VWAP'
      const reason =
        resolution.compatibility === null
          ? 'is unavailable on this chart interval'
          : (rollingVwapTimeframeCompatibilityReason(resolution.compatibility) ??
            'is unavailable on this chart interval')
      return `Rolling VWAP distance: source ${label} ${reason}`
    }
    case 'standard-window-unsupported': {
      const reason =
        resolution.compatibility === null
          ? 'is unavailable on this chart interval'
          : (rollingVwapTimeframeCompatibilityReason(resolution.compatibility) ??
            'is unavailable on this chart interval')
      return `Rolling VWAP distance: the standard Rolling VWAP window ${reason}`
    }
    default: {
      const unreachable: never = resolution.reason
      return unreachable
    }
  }
}
