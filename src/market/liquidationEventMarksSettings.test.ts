import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
  LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
  LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
  liquidationEventMarkSideVisible,
  liquidationEventMarksSettingsEqual,
  sanitizeLiquidationEventMarksSettings,
  type LiquidationEventMarksSettings,
} from './liquidationEventMarksSettings.ts'
import {
  createDefaultLiquidationEventMarksSettingsDraft,
  isLiquidationEventMarksSettingsDraftPatchEmpty,
  liquidationEventMarksSettingsDraftFrom,
  liquidationEventMarksSettingsDraftPatch,
  sanitizeLiquidationEventMarksSettingsDraft,
} from './liquidationEventMarksSettingsDraft.ts'
import {
  WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY,
  loadWidgetLiquidationEventMarksSettings,
  saveWidgetLiquidationEventMarksSettings,
} from '../liquidationEventMarksSettingsStorage.ts'

const memory = new Map<string, string>()

beforeEach(() => {
  memory.clear()
  globalThis.localStorage = {
    get length() {
      return memory.size
    },
    clear() {
      memory.clear()
    },
    getItem(key: string) {
      return memory.get(key) ?? null
    },
    setItem(key: string, value: string) {
      memory.set(key, value)
    },
    removeItem(key: string) {
      memory.delete(key)
    },
    key(index: number) {
      return [...memory.keys()][index] ?? null
    },
  } as Storage
})

afterEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (globalThis as any).localStorage
})

function settings(
  overrides: Partial<LiquidationEventMarksSettings> = {},
): LiquidationEventMarksSettings {
  return { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS, ...overrides }
}

describe('liquidation event marks defaults', () => {
  it('filters at $100k and labels at $5M by default', () => {
    assert.deepEqual(DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS, {
      minNotionalUsd: 100_000,
      showLong: true,
      showShort: true,
      labelThresholdUsd: 5_000_000,
    })
  })

  it('reports side visibility from the two independent toggles', () => {
    assert.equal(liquidationEventMarkSideVisible('long', settings()), true)
    assert.equal(liquidationEventMarkSideVisible('short', settings()), true)
    assert.equal(
      liquidationEventMarkSideVisible('long', settings({ showLong: false })),
      false,
    )
    assert.equal(
      liquidationEventMarkSideVisible('short', settings({ showShort: false })),
      false,
    )
  })
})

describe('sanitizeLiquidationEventMarksSettings', () => {
  it('falls back to the defaults for missing or malformed records', () => {
    for (const value of [null, undefined, 42, 'nope', [], true]) {
      assert.deepEqual(
        sanitizeLiquidationEventMarksSettings(value),
        DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
      )
    }
  })

  it('keeps valid fields and falls back per field', () => {
    assert.deepEqual(
      sanitizeLiquidationEventMarksSettings({
        minNotionalUsd: 250_000,
        showLong: false,
        showShort: 'yes',
        labelThresholdUsd: 7_500_000,
      }),
      {
        minNotionalUsd: 250_000,
        showLong: false,
        showShort: true,
        labelThresholdUsd: 7_500_000,
      },
    )
  })

  it('clamps the filter threshold into the documented range', () => {
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: 0 }).minNotionalUsd,
      LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: -50_000 }).minNotionalUsd,
      LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({
        minNotionalUsd: LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD * 10,
      }).minNotionalUsd,
      LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: 1_234.6 }).minNotionalUsd,
      1_235,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: '250000' }).minNotionalUsd,
      250_000,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: '' }).minNotionalUsd,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.minNotionalUsd,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ minNotionalUsd: Number.NaN }).minNotionalUsd,
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.minNotionalUsd,
    )
  })

  it('allows a zero label threshold and clamps it to the same maximum', () => {
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ labelThresholdUsd: 0 }).labelThresholdUsd,
      0,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({ labelThresholdUsd: -1 }).labelThresholdUsd,
      0,
    )
    assert.equal(
      sanitizeLiquidationEventMarksSettings({
        labelThresholdUsd: LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD + 1,
      }).labelThresholdUsd,
      LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
    )
  })

  it('never returns the same mutable default record', () => {
    const first = sanitizeLiquidationEventMarksSettings(null)
    const second = sanitizeLiquidationEventMarksSettings(null)
    first.showLong = false
    assert.equal(second.showLong, true)
    assert.equal(DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.showLong, true)
  })
})

describe('liquidationEventMarksSettingsEqual', () => {
  it('compares every persisted field', () => {
    const base = settings()
    assert.equal(liquidationEventMarksSettingsEqual(base, { ...base }), true)
    for (const patch of [
      { minNotionalUsd: 200_000 },
      { showLong: false },
      { showShort: false },
      { labelThresholdUsd: 0 },
    ]) {
      assert.equal(
        liquidationEventMarksSettingsEqual(base, { ...base, ...patch }),
        false,
      )
    }
  })
})

describe('liquidation event marks settings draft', () => {
  it('copies saved settings into a fresh draft', () => {
    const saved = settings({ minNotionalUsd: 250_000, showShort: false })
    const draft = liquidationEventMarksSettingsDraftFrom(saved)
    assert.deepEqual(draft, {
      minNotionalUsd: 250_000,
      showLong: true,
      showShort: false,
      labelThresholdUsd: 5_000_000,
    })
    assert.notEqual(draft, saved)
  })

  it('produces no commit for an untouched or discarded draft', () => {
    const initial = liquidationEventMarksSettingsDraftFrom(settings())
    assert.deepEqual(liquidationEventMarksSettingsDraftPatch(initial, { ...initial }), {})
    assert.equal(
      isLiquidationEventMarksSettingsDraftPatchEmpty(
        liquidationEventMarksSettingsDraftPatch(initial, initial),
      ),
      true,
    )
  })

  it('commits only the changed fields', () => {
    const initial = liquidationEventMarksSettingsDraftFrom(settings())
    assert.deepEqual(
      liquidationEventMarksSettingsDraftPatch(initial, {
        ...initial,
        minNotionalUsd: 1_000_000,
        showLong: false,
      }),
      { minNotionalUsd: 1_000_000, showLong: false },
    )
  })

  it('sanitizes a cleared number field back to the stored value', () => {
    const initial = liquidationEventMarksSettingsDraftFrom(
      settings({ minNotionalUsd: 250_000, labelThresholdUsd: 7_000_000 }),
    )
    const sanitized = sanitizeLiquidationEventMarksSettingsDraft(initial, {
      ...initial,
      minNotionalUsd: Number.NaN,
      labelThresholdUsd: Number.NaN,
    })
    assert.deepEqual(sanitized, initial)
    assert.deepEqual(liquidationEventMarksSettingsDraftPatch(initial, sanitized), {})
  })

  it('clamps edited numbers without writing storage', () => {
    const initial = liquidationEventMarksSettingsDraftFrom(settings())
    const sanitized = sanitizeLiquidationEventMarksSettingsDraft(initial, {
      ...initial,
      minNotionalUsd: 10,
      labelThresholdUsd: -5,
      showLong: false,
      showShort: true,
    })
    assert.equal(sanitized.minNotionalUsd, LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD)
    assert.equal(sanitized.labelThresholdUsd, 0)
    assert.equal(sanitized.showLong, false)
    assert.equal(memory.size, 0)
  })

  it('creates a default draft for callers without saved settings', () => {
    assert.deepEqual(
      createDefaultLiquidationEventMarksSettingsDraft(),
      liquidationEventMarksSettingsDraftFrom(DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS),
    )
  })
})

describe('liquidation event marks settings storage', () => {
  it('uses the documented per-panel key and loads defaults when absent', () => {
    assert.equal(
      WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY,
      '0xdeck-widget-liquidation-event-marks-settings',
    )
    assert.deepEqual(
      loadWidgetLiquidationEventMarksSettings('chart-a1b2c3'),
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
    )
  })

  it('survives a save/reload round trip per panel instance', () => {
    saveWidgetLiquidationEventMarksSettings('chart-a1b2c3', {
      minNotionalUsd: 1_000_000,
      showLong: false,
      showShort: true,
      labelThresholdUsd: 10_000_000,
    })
    saveWidgetLiquidationEventMarksSettings(
      'chart-d4e5f6',
      settings({ showLong: true, showShort: false }),
    )

    assert.deepEqual(loadWidgetLiquidationEventMarksSettings('chart-a1b2c3'), {
      minNotionalUsd: 1_000_000,
      showLong: false,
      showShort: true,
      labelThresholdUsd: 10_000_000,
    })
    assert.deepEqual(loadWidgetLiquidationEventMarksSettings('chart-d4e5f6'), {
      ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
      showLong: true,
      showShort: false,
    })
    // A never-saved panel never inherits another panel's record.
    assert.deepEqual(
      loadWidgetLiquidationEventMarksSettings('chart-000000'),
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
    )
  })

  it('sanitizes on save and on load so hand-edited storage cannot break the scale', () => {
    saveWidgetLiquidationEventMarksSettings(
      'chart-a1b2c3',
      settings({ minNotionalUsd: 0, showLong: false }),
    )
    const raw = JSON.parse(
      localStorage.getItem(WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY) ??
        '{}',
    ) as Record<string, unknown>
    assert.equal(
      (raw['chart-a1b2c3'] as LiquidationEventMarksSettings).minNotionalUsd,
      LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
    )

    localStorage.setItem(
      WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        'chart-a1b2c3': {
          minNotionalUsd: -1,
          showLong: 'no',
          showShort: false,
          labelThresholdUsd: 'nope',
        },
      }),
    )
    assert.deepEqual(loadWidgetLiquidationEventMarksSettings('chart-a1b2c3'), {
      minNotionalUsd: LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
      showLong: true,
      showShort: false,
      labelThresholdUsd: DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS.labelThresholdUsd,
    })
  })

  it('ignores malformed storage instead of throwing', () => {
    localStorage.setItem(WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY, '{not-json')
    assert.deepEqual(
      loadWidgetLiquidationEventMarksSettings('chart-a1b2c3'),
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
    )
    localStorage.setItem(WIDGET_LIQUIDATION_EVENT_MARKS_SETTINGS_STORAGE_KEY, '[]')
    assert.deepEqual(
      loadWidgetLiquidationEventMarksSettings('chart-a1b2c3'),
      DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
    )
  })
})
