import {
  DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
  sanitizeLiquidationEventMarksSettings,
  type LiquidationEventMarksSettings,
} from './market/liquidationEventMarksSettings.ts'

/**
 * Per-instance Liquidation Event Marks settings (Issue #292), keyed by panel
 * instance id like every other `0xdeck-widget-*` record, so instances never
 * leak across panels or workspaces.
 *
 * The whole-indicator visibility toggle is not stored here: it is the header
 * Indicators toggle, persisted with the enabled-indicator set in
 * `0xdeck-widget-market-indicators`.
 */
export const WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY =
  '0xdeck-widget-liquidation-event-marks-settings'

function loadWidgetLiquidationEventMarksSettingsMap(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(
      WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY,
    )
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

export function loadWidgetLiquidationEventMarksSettings(
  panelId: string,
): LiquidationEventMarksSettings {
  const map = loadWidgetLiquidationEventMarksSettingsMap()
  if (!Object.hasOwn(map, panelId)) {
    return { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS }
  }
  return sanitizeLiquidationEventMarksSettings(map[panelId])
}

export function saveWidgetLiquidationEventMarksSettings(
  panelId: string,
  settings: LiquidationEventMarksSettings,
): void {
  const map = loadWidgetLiquidationEventMarksSettingsMap()
  map[panelId] = sanitizeLiquidationEventMarksSettings(settings)
  localStorage.setItem(
    WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY,
    JSON.stringify(map),
  )
}
