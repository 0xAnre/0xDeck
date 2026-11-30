/**
 * Settings persistence for the 3D Liquidations widget (Issue #284).
 *
 * Rules this module enforces:
 *
 * - every key is `0xdeck-`-prefixed and keyed by the panel instance id, so two
 *   `3d-liquidations` instances (or two workspaces) never share a setting and a
 *   sibling widget is never touched;
 * - the supplied package's `sirius-terminal-datacandle3d-*` keys are not reused
 *   (a foreign key prefix would collide with another app on the same origin);
 * - reads are validated and clamped: a corrupted or hand-edited value falls back
 *   to the documented default instead of throwing or rendering a broken scene;
 * - nothing global is written (the supplied package painted `<html>` for its
 *   "look" background; that is not ported).
 *
 * The pure parsers take a `getItem`-shaped reader so the unit tests run without a
 * browser.
 */
import {
  LIQ3D_SIDE_FILTERS,
  normalizeLiq3dDisplayFilter,
  type Liq3dDisplayFilter,
  type Liq3dSideFilter,
} from './liquidations3dFilter.ts'
import {
  LIQ3D_BALL_MODES,
  LIQ3D_DEFAULT_SETTINGS,
  LIQ3D_TIMEFRAMES,
  LIQ3D_TUNING_DEFAULTS,
  LIQ3D_TUNING_KEYS,
  LIQ3D_TUNING_RANGES,
  type Liq3dBallMode,
  type Liq3dColors,
  type Liq3dFadeMode,
  type Liq3dSettings,
  type Liq3dStage,
  type Liq3dTimeframe,
  type Liq3dTuning,
} from './liquidations3dTypes.ts'

export const LIQ3D_STORAGE_PREFIX = '0xdeck-widget-liquidations3d-'

export const LIQ3D_SETTING_FIELDS = [
  'timeframe',
  'ball-mode',
  'stage',
  'wick-boxes',
  'fade-mode',
  'soft-balls',
  'tuning',
  'colors',
  'min-notional',
  'side-filter',
] as const

export type Liq3dSettingField = (typeof LIQ3D_SETTING_FIELDS)[number]

export function liq3dStorageKey(panelId: string, field: Liq3dSettingField): string {
  return `${LIQ3D_STORAGE_PREFIX}${field}:${panelId}`
}

export type Liq3dStorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEnum<T extends string>(
  values: readonly T[],
  raw: string | null | undefined,
  fallback: T,
): T {
  if (typeof raw !== 'string') return fallback
  return (values as readonly string[]).includes(raw) ? (raw as T) : fallback
}

export function clampLiq3dTuningValue(
  key: keyof Liq3dTuning,
  value: number,
): number {
  const range = LIQ3D_TUNING_RANGES[key]
  if (!Number.isFinite(value)) return LIQ3D_TUNING_DEFAULTS[key]
  return Math.min(range.max, Math.max(range.min, value))
}

/** Parse a stored tuning blob; unknown keys are dropped, values clamped. */
export function parseLiq3dTuning(raw: unknown): Liq3dTuning {
  const tuning: Liq3dTuning = { ...LIQ3D_TUNING_DEFAULTS }
  if (!isRecord(raw)) return tuning
  for (const key of LIQ3D_TUNING_KEYS) {
    const value = raw[key]
    if (typeof value !== 'number') continue
    tuning[key] = clampLiq3dTuningValue(key, value)
  }
  return tuning
}

export function parseLiq3dColors(raw: unknown): Liq3dColors {
  if (!isRecord(raw)) return { ...LIQ3D_DEFAULT_SETTINGS.colors }
  const read = (value: unknown): string | null =>
    typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : null
  return { long: read(raw.long), short: read(raw.short) }
}

/** Display filter from the two existing per-panel keys (invalid values fall back). */
export function readLiq3dFilter(
  read: (key: string) => string | null,
  panelId: string,
): Liq3dDisplayFilter {
  const rawMin = read(liq3dStorageKey(panelId, 'min-notional'))
  const parsedMin = rawMin === null || rawMin.trim() === '' ? 0 : Number(rawMin)
  const side = read(liq3dStorageKey(panelId, 'side-filter'))
  return normalizeLiq3dDisplayFilter({
    minNotionalUsd: Number.isFinite(parsedMin) ? parsedMin : 0,
    side: (LIQ3D_SIDE_FILTERS as readonly string[]).includes(side ?? '')
      ? (side as Liq3dSideFilter)
      : 'both',
  })
}

function parseBoolean(raw: string | null | undefined, fallback: boolean): boolean {
  if (raw === '1') return true
  if (raw === '0') return false
  return fallback
}

function readJson(raw: string | null | undefined): unknown {
  if (typeof raw !== 'string' || raw === '') return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

/**
 * Read one panel's settings through `read`. Every field is independent, so a
 * single unreadable key cannot reset the rest.
 */
export function readLiq3dSettings(
  read: (key: string) => string | null,
  panelId: string,
): Liq3dSettings {
  const defaults = LIQ3D_DEFAULT_SETTINGS
  return {
    timeframe: readEnum<Liq3dTimeframe>(
      LIQ3D_TIMEFRAMES,
      read(liq3dStorageKey(panelId, 'timeframe')),
      defaults.timeframe,
    ),
    ballMode: readEnum<Liq3dBallMode>(
      LIQ3D_BALL_MODES,
      read(liq3dStorageKey(panelId, 'ball-mode')),
      defaults.ballMode,
    ),
    stage: readEnum<Liq3dStage>(
      ['chart', 'single'],
      read(liq3dStorageKey(panelId, 'stage')),
      defaults.stage,
    ),
    wickBoxes: parseBoolean(
      read(liq3dStorageKey(panelId, 'wick-boxes')),
      defaults.wickBoxes,
    ),
    fadeMode: readEnum<Liq3dFadeMode>(
      ['off', 'wick', 'body'],
      read(liq3dStorageKey(panelId, 'fade-mode')),
      defaults.fadeMode,
    ),
    softBalls: parseBoolean(
      read(liq3dStorageKey(panelId, 'soft-balls')),
      defaults.softBalls,
    ),
    tuning: parseLiq3dTuning(readJson(read(liq3dStorageKey(panelId, 'tuning')))),
    colors: parseLiq3dColors(readJson(read(liq3dStorageKey(panelId, 'colors')))),
    filter: readLiq3dFilter(read, panelId),
  }
}

function browserStorage(): Liq3dStorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    // Storage can throw in private / blocked contexts; settings stay in memory.
    return null
  }
}

export function loadLiq3dSettings(
  panelId: string,
  storage: Liq3dStorageLike | null = browserStorage(),
): Liq3dSettings {
  if (!storage) return readLiq3dSettings(() => null, panelId)
  return readLiq3dSettings((key) => {
    try {
      return storage.getItem(key)
    } catch {
      return null
    }
  }, panelId)
}

function serializeField(field: Liq3dSettingField, value: unknown): string {
  switch (field) {
    case 'timeframe':
      return String(value)
    case 'ball-mode':
      return String(value)
    case 'stage':
      return String(value)
    case 'fade-mode':
      return String(value)
    case 'wick-boxes':
      return value === true ? '1' : '0'
    case 'soft-balls':
      return value === true ? '1' : '0'
    case 'tuning':
      return JSON.stringify(value)
    case 'colors':
      return JSON.stringify(value)
    case 'min-notional':
      return String(value)
    case 'side-filter':
      return String(value)
    default: {
      const _exhaustive: never = field
      return _exhaustive
    }
  }
}

const FIELD_BY_SETTING = {
  timeframe: 'timeframe',
  ballMode: 'ball-mode',
  stage: 'stage',
  wickBoxes: 'wick-boxes',
  fadeMode: 'fade-mode',
  softBalls: 'soft-balls',
  tuning: 'tuning',
  colors: 'colors',
} as const satisfies Record<Exclude<keyof Liq3dSettings, 'filter'>, Liq3dSettingField>

/**
 * Persist only the settings that changed. A failed write (quota, blocked
 * storage) is swallowed: the setting still works for this session.
 */
export function saveLiq3dSettings(
  panelId: string,
  patch: Partial<Liq3dSettings>,
  storage: Liq3dStorageLike | null = browserStorage(),
): void {
  if (!storage) return
  // The display filter spans its own two keys (min-notional + side-filter) so the
  // existing per-instance sanitizer can read it back; no second store is added.
  if (patch.filter) {
    const filter = normalizeLiq3dDisplayFilter(patch.filter)
    try {
      storage.setItem(liq3dStorageKey(panelId, 'min-notional'), String(filter.minNotionalUsd))
      storage.setItem(liq3dStorageKey(panelId, 'side-filter'), filter.side)
    } catch {
      // Storage unavailable: the filter still applies for this session.
    }
  }
  for (const key of Object.keys(patch) as (keyof Liq3dSettings)[]) {
    if (key === 'filter') continue
    const field = FIELD_BY_SETTING[key]
    const value = patch[key]
    if (value === undefined) continue
    try {
      storage.setItem(liq3dStorageKey(panelId, field), serializeField(field, value))
    } catch {
      // Storage unavailable: the change still applies for this session.
    }
  }
}
