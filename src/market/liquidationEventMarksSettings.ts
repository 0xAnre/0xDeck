/**
 * Per-instance settings for the Liquidation Event Marks overlay (Issue #292).
 *
 * The object is a **fixed / semantic** chart overlay: long liquidations are red
 * and short liquidations green from the shared semantic pair, and mark length,
 * thickness and opacity encode the event's USD notional on a fixed log scale
 * anchored at `minNotionalUsd`. Those three channels are data, not preference,
 * so this record deliberately has no colour, opacity or width field — the only
 * user settings are the filter threshold, the two side toggles and the label
 * threshold (see `docs/CHART-OBJECT-STANDARD.md`).
 *
 * Whole-object visibility is the header Indicators toggle, persisted with the
 * enabled-indicator set (`0xdeck-widget-market-indicators`); this record never
 * stores a second `enabled` flag.
 */

export const LIQUIDATION_EVENT_MARKS_INDICATOR_ID = 'liquidation-event-marks' as const

export type LiquidationEventMarksSettings = {
  /** Minimum event notional drawn on the chart, in USD. Also the log scale anchor. */
  minNotionalUsd: number
  /** Draw long-liquidation marks (red). */
  showLong: boolean
  /** Draw short-liquidation marks (green). */
  showShort: boolean
  /** Persistent labels only at/above this notional, in USD. */
  labelThresholdUsd: number
}

export const DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS: LiquidationEventMarksSettings = {
  minNotionalUsd: 100_000,
  showLong: true,
  showShort: true,
  labelThresholdUsd: 5_000_000,
}

/**
 * Lowest accepted filter threshold. The log scale anchors at this value, so a
 * threshold at or below zero has no geometry; the floor keeps the anchor sane
 * and is stated in the settings dialog.
 */
export const LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD = 1_000
/** Highest accepted threshold; well above any single BTCUSDT force order. */
export const LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD = 1_000_000_000
/** Step used by the settings dialog number inputs. */
export const LIQUIDATION_EVENT_MARKS_THRESHOLD_STEP_USD = 1_000

function readThreshold(
  value: unknown,
  fallback: number,
  minimumUsd: number,
): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(
    LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
    Math.max(minimumUsd, Math.round(parsed)),
  )
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Sanitize one saved settings object: invalid numbers fall back to that field's
 * default, thresholds clamp into the accepted range, and a missing/invalid side
 * toggle keeps its default (`true`). Hand-edited storage can never make the log
 * scale divide by zero.
 */
export function sanitizeLiquidationEventMarksSettings(
  value: unknown,
): LiquidationEventMarksSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS }
  }
  const record = value as Record<string, unknown>
  return {
    minNotionalUsd: readThreshold(
      record.minNotionalUsd,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.minNotionalUsd,
      LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
    ),
    showLong: readBoolean(
      record.showLong,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.showLong,
    ),
    showShort: readBoolean(
      record.showShort,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.showShort,
    ),
    labelThresholdUsd: readThreshold(
      record.labelThresholdUsd,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.labelThresholdUsd,
      0,
    ),
  }
}

export function liquidationEventMarksSettingsEqual(
  a: LiquidationEventMarksSettings,
  b: LiquidationEventMarksSettings,
): boolean {
  return (
    a.minNotionalUsd === b.minNotionalUsd &&
    a.showLong === b.showLong &&
    a.showShort === b.showShort &&
    a.labelThresholdUsd === b.labelThresholdUsd
  )
}

/** True when the event side is enabled by the two independent toggles. */
export function liquidationEventMarkSideVisible(
  side: 'long' | 'short',
  settings: LiquidationEventMarksSettings,
): boolean {
  return side === 'long' ? settings.showLong : settings.showShort
}
