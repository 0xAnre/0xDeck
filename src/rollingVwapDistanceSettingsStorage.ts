import {
  createDefaultRollingVwapDistanceSettings,
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from './market/rollingVwapDistance.ts'

/**
 * Per-panel Rolling VWAP distance settings (BTC Perp): the pane's own Rolling
 * VWAP window (period + minimum bars), signed upper/lower levels, the threshold
 * glow and the distance line's color/opacity/width/style.
 *
 * Same per-widget map pattern as `marketRsiSettingsStorage.ts`: every panel
 * instance reads and writes only its own entry, and reading sanitizes on load so
 * hand-edited or older storage falls back per field.
 */
export const WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY =
  '0xdeck-widget-rolling-vwap-distance-settings'

function loadSettingsMap(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

export function loadWidgetRollingVwapDistanceSettings(
  panelId: string,
): RollingVwapDistanceSettings {
  const map = loadSettingsMap()
  if (!(panelId in map)) return createDefaultRollingVwapDistanceSettings()
  return sanitizeRollingVwapDistanceSettings(map[panelId])
}

export function saveWidgetRollingVwapDistanceSettings(
  panelId: string,
  settings: RollingVwapDistanceSettings,
): void {
  const map = loadSettingsMap()
  map[panelId] = sanitizeRollingVwapDistanceSettings(settings)
  localStorage.setItem(
    WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
    JSON.stringify(map),
  )
}
