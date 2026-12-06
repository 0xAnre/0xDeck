/**
 * Rolling VWAP distance indicator (BTC Perpetual).
 *
 * Pure model + math only: settings, the signed `100 × (close − centre) / centre`
 * distance, level classification and window wording. The pane/series wire-up
 * lives in `rollingVwapDistanceChartPane.ts`.
 *
 * The centre is always the Rolling VWAP calculation for the pane's own persisted
 * window — the same `computeRollingVwapPointsForSettings` an overlay instance
 * runs, with the same period and minimum-bars settings. The pane never reads a
 * Rolling VWAP overlay instance, never creates one and never substitutes a
 * session/anchored VWAP.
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
  fixedTimePeriodWindowMs,
  rollingVwapAutoWindowMs,
} from './rollingVwap.ts'
import {
  rollingVwapSettingsTimeframeCompatibility,
  rollingVwapTimeframeCompatibilityReason,
  type RollingVwapTimeframeCompatibility,
} from './rollingVwapMinimumTimeframe.ts'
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
   * The pane's own Rolling VWAP time window (Auto, or a fixed
   * days/hours/minutes period) plus the minimum-bars floor, as the full
   * `RollingVwapSettings` record an overlay instance persists. Keeping the same
   * shape means the shared `sanitizeRollingVwapSettings` and the shared
   * `computeRollingVwapPointsForSettings` calculation apply unchanged; the
   * distance dialog edits only the time-window fields and the unused band
   * fields travel through the record untouched.
   */
  windowSettings: RollingVwapSettings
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
    windowSettings: createDefaultRollingVwapSettings(),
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

/**
 * Per-field sanitizer: invalid values fall back to that field's default, so a
 * hand-edited or older record can never render an invalid style or a level pair
 * that is not anchored at zero (`lower <= 0 <= upper`). `0%` opacity is a valid
 * persisted value and is kept.
 *
 * The record holds exactly the fields this pane renders. The retired source
 * fields (`sourceInstanceId`, `standardWindowSource`) are never read, so a
 * payload written before the source concept was removed loads cleanly with them
 * dropped — no crash, no migration prompt, no dangling selection. The window
 * itself is preserved: `windowSettings` is read first and the earlier
 * `standardWindowSettings` name is accepted as its legacy alias, so a saved time
 * period and minimum-bars floor survive the rename.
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
  return {
    windowSettings: sanitizeRollingVwapSettings(
      record.windowSettings ?? record.standardWindowSettings,
    ),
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

/**
 * The pane's own Rolling VWAP window checked against the shared interval
 * compatibility table, exactly like an overlay instance: a fixed period the
 * active chart timeframe cannot support is reported instead of drawn, so the
 * pane never silently substitutes a different window.
 */
export function rollingVwapDistanceWindowCompatibility(
  settings: Pick<RollingVwapDistanceSettings, 'windowSettings'>,
  interval: CandleInterval,
): RollingVwapTimeframeCompatibility {
  return rollingVwapSettingsTimeframeCompatibility(
    settings.windowSettings.fixedTimePeriod,
    interval,
  )
}

/**
 * Compact label for a window length: `15m`, `30m`, `1H`, `4H`, `1D`, `1W`,
 * the Pine month marker `1M`, and one stable space-separated form for a value
 * that is not a round period (`1D 2H 30m`). Minutes use `m` rather than the
 * overlay label's `min`, matching the chart's timeframe wording; every other
 * unit is the same as the overlay instance's badge.
 */
function formatRollingVwapDistanceWindowLabel(timeInMs: number): string {
  const s = Math.trunc(timeInMs / 1000)
  const m = Math.trunc(s / 60)
  const h = Math.trunc(m / 60)
  const tm = Math.floor(m % 60)
  const th = Math.floor(h % 24)
  const d = Math.floor(h / 24)

  // The same round-window markers the shared Rolling VWAP labeler uses.
  if (d === 30 && th === 10 && tm === 30) return '1M'
  if (d === 7 && th === 0 && tm === 0) return '1W'

  const dStr = d > 0 ? `${d}D` : ''
  const hStr = th > 0 ? `${th}H` : ''
  const mStr = tm > 0 ? `${tm}m` : ''
  const hasHours = hStr !== ''
  const hasMins = mStr !== ''
  const gapAfterDays = hasHours || hasMins ? ' ' : ''
  const gapAfterHours = hasMins ? ' ' : ''
  // Trim the placeholder gaps of leading empty units (`15m`, not `  15m`).
  const label = (dStr + gapAfterDays + hStr + gapAfterHours + mStr).trim()
  return label.length > 0 ? label : '0m'
}

/**
 * Window badge for the pane's distance line: the Rolling VWAP window that
 * produced its distances, derived from the pane's own persisted **Time
 * period** — `15m`, `30m`, `1H`, `4H`, `1D`, `1W`, `1M`, or `1D 2H 30m` for a
 * non-round value. It is informational only and takes part in no calculation.
 *
 * An automatic window resolves against the active chart interval, so a fixed
 * period is labelled without one while an automatic window needs `interval`.
 * `interval: null` names a fixed period immediately and reports `Auto` for an
 * automatic one until an apply supplies the interval.
 */
export function rollingVwapDistanceWindowLabel(
  settings: Pick<RollingVwapDistanceSettings, 'windowSettings'>,
  interval: CandleInterval | null,
): string {
  const period = settings.windowSettings.fixedTimePeriod
  if (!period.useFixedTimePeriod) {
    return interval === null
      ? 'Auto'
      : formatRollingVwapDistanceWindowLabel(rollingVwapAutoWindowMs(interval))
  }
  return formatRollingVwapDistanceWindowLabel(fixedTimePeriodWindowMs(period))
}

/**
 * Explicit unsupported-window wording for the panel notice. It names the pane's
 * own time period, never a source: the pane has one calculation and no
 * selectable centre. The pane draws no data while it is shown.
 */
export function rollingVwapDistanceWindowNotice(
  settings: Pick<RollingVwapDistanceSettings, 'windowSettings'>,
  interval: CandleInterval,
): string | null {
  const compatibility = rollingVwapDistanceWindowCompatibility(settings, interval)
  if (compatibility.supported) return null
  const reason =
    rollingVwapTimeframeCompatibilityReason(compatibility) ??
    'is unavailable on this chart interval'
  return `Rolling VWAP distance: its Rolling VWAP time period ${reason} — change it in the distance settings`
}

/**
 * Model helper: true when two persisted records resolve a different Rolling VWAP
 * window (Auto/fixed period fields or the minimum-bars floor). The panel uses it
 * to re-hydrate only when the window really changed.
 */
export function rollingVwapDistanceTimeWindowChanged(
  previous: Pick<RollingVwapDistanceSettings, 'windowSettings'> | null,
  next: Pick<RollingVwapDistanceSettings, 'windowSettings'>,
): boolean {
  if (previous === null) return true
  const before = previous.windowSettings
  const after = next.windowSettings
  return (
    before.minBars !== after.minBars ||
    before.fixedTimePeriod.useFixedTimePeriod !==
      after.fixedTimePeriod.useFixedTimePeriod ||
    before.fixedTimePeriod.days !== after.fixedTimePeriod.days ||
    before.fixedTimePeriod.hours !== after.fixedTimePeriod.hours ||
    before.fixedTimePeriod.minutes !== after.fixedTimePeriod.minutes
  )
}
