import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  loadWidgetRollingVwapDistanceSettings,
  saveWidgetRollingVwapDistanceSettings,
  WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
} from '../rollingVwapDistanceSettingsStorage.ts'
import {
  createDefaultRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from './rollingVwapDistance.ts'
import { createDefaultRollingVwapSettings } from './rollingVwapSettings.ts'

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
  memory.clear()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (globalThis as any).localStorage
})

describe('rollingVwapDistanceSettingsStorage', () => {
  it('returns defaults for an unknown panel', () => {
    assert.deepEqual(
      loadWidgetRollingVwapDistanceSettings('panel-a'),
      createDefaultRollingVwapDistanceSettings(),
    )
  })

  it('round-trips source, both levels, glow and line style per panel instance', () => {
    saveWidgetRollingVwapDistanceSettings('panel-a', {
      sourceInstanceId: 'rvwap-a',
      standardWindowSource: false,
      standardWindowSettings: createDefaultRollingVwapSettings(),
      upperLevelPercent: 1.5,
      lowerLevelPercent: -0.5,
      thresholdGlow: false,
      lineColor: '#123456',
      lineOpacity: 0,
      lineWidth: 4,
      lineStyle: 'dotted',
    })
    saveWidgetRollingVwapDistanceSettings('panel-b', {
      sourceInstanceId: null,
      standardWindowSource: true,
      standardWindowSettings: {
        ...createDefaultRollingVwapSettings(),
        fixedTimePeriod: { useFixedTimePeriod: true, days: 0, hours: 1, minutes: 30 },
        minBars: 25,
      },
      upperLevelPercent: 2,
      lowerLevelPercent: 0,
      thresholdGlow: true,
      lineColor: '#ABCDEF',
      lineOpacity: 40,
      lineWidth: 2,
      lineStyle: 'solid',
    })

    const panelA = loadWidgetRollingVwapDistanceSettings('panel-a')
    assert.equal(panelA.sourceInstanceId, 'rvwap-a')
    assert.equal(panelA.standardWindowSource, false)
    assert.equal(panelA.upperLevelPercent, 1.5)
    assert.equal(panelA.lowerLevelPercent, -0.5)
    assert.equal(panelA.thresholdGlow, false)
    assert.equal(panelA.lineColor, '#123456')
    assert.equal(panelA.lineOpacity, 0)
    assert.equal(panelA.lineWidth, 4)
    assert.equal(panelA.lineStyle, 'dotted')

    const panelB = loadWidgetRollingVwapDistanceSettings('panel-b')
    assert.equal(panelB.sourceInstanceId, null)
    assert.equal(panelB.standardWindowSource, true)
    assert.deepEqual(panelB.standardWindowSettings.fixedTimePeriod, {
      useFixedTimePeriod: true,
      days: 0,
      hours: 1,
      minutes: 30,
    })
    assert.equal(panelB.standardWindowSettings.minBars, 25)
    assert.equal(panelB.upperLevelPercent, 2)
    assert.equal(panelB.lowerLevelPercent, 0)
    assert.equal(panelB.thresholdGlow, true)
  })

  it('migrates an earlier unsigned preview record into signed levels', () => {
    memory.set(
      WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        'panel-a': {
          sourceInstanceId: 'rvwap-a',
          upperThresholdPercent: 1.5,
          lowerThresholdPercent: 0.5,
          lineColor: '#123456',
          lineOpacity: 60,
          lineWidth: 1,
          lineStyle: 'solid',
        },
      }),
    )
    const migrated = loadWidgetRollingVwapDistanceSettings('panel-a')
    assert.equal(migrated.upperLevelPercent, 1.5)
    assert.equal(migrated.lowerLevelPercent, -0.5)
    assert.equal(migrated.sourceInstanceId, 'rvwap-a')
    assert.equal(migrated.lineOpacity, 60)
  })

  it('migrates a legacy single-threshold record on read', () => {
    memory.set(
      WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        'panel-a': {
          sourceInstanceId: 'rvwap-a',
          thresholdPercent: 3.5,
          lineColor: '#123456',
          lineOpacity: 60,
          lineWidth: 1,
          lineStyle: 'solid',
        },
      }),
    )
    const migrated = loadWidgetRollingVwapDistanceSettings('panel-a')
    assert.equal(migrated.upperLevelPercent, 3.5)
    assert.equal(migrated.lowerLevelPercent, -3.5)
    assert.equal(migrated.thresholdGlow, true)
    assert.equal(migrated.standardWindowSource, false)
    assert.deepEqual(migrated.standardWindowSettings, createDefaultRollingVwapSettings())
    assert.equal(migrated.sourceInstanceId, 'rvwap-a')
    assert.equal(migrated.lineOpacity, 60)
  })

  it('sanitises hand-edited values on read instead of failing the record', () => {
    memory.set(
      WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        'panel-a': {
          sourceInstanceId: '  ',
          upperLevelPercent: -10,
          lowerLevelPercent: 'x',
          thresholdGlow: 'yes',
          lineColor: 'nope',
          lineOpacity: 200,
          lineWidth: 7,
          lineStyle: 'zigzag',
        },
      }),
    )
    assert.deepEqual(
      loadWidgetRollingVwapDistanceSettings('panel-a'),
      createDefaultRollingVwapDistanceSettings(),
    )
  })

  it('sanitises on save so storage never holds a pair that is not anchored at zero', () => {
    saveWidgetRollingVwapDistanceSettings('panel-a', {
      ...createDefaultRollingVwapDistanceSettings(),
      upperLevelPercent: 0.1,
      lowerLevelPercent: 4,
    })
    const raw = JSON.parse(
      memory.get(WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY) ?? '{}',
    ) as Record<string, RollingVwapDistanceSettings>
    assert.ok(raw['panel-a'].upperLevelPercent >= 0)
    assert.ok(raw['panel-a'].lowerLevelPercent <= 0)
  })

  it('returns defaults for corrupt storage', () => {
    memory.set(WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY, '{not json')
    assert.deepEqual(
      loadWidgetRollingVwapDistanceSettings('panel-a'),
      createDefaultRollingVwapDistanceSettings(),
    )
    memory.set(WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY, '[]')
    assert.deepEqual(
      loadWidgetRollingVwapDistanceSettings('panel-a'),
      createDefaultRollingVwapDistanceSettings(),
    )
  })
})
