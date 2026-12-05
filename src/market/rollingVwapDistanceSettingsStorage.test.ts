import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  loadWidgetRollingVwapDistanceSettings,
  saveWidgetRollingVwapDistanceSettings,
  WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
} from '../rollingVwapDistanceSettingsStorage.ts'
import { createDefaultRollingVwapDistanceSettings } from './rollingVwapDistance.ts'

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

  it('round-trips source, threshold and line style per panel instance', () => {
    saveWidgetRollingVwapDistanceSettings('panel-a', {
      sourceInstanceId: 'rvwap-a',
      thresholdPercent: 1.5,
      lineColor: '#123456',
      lineOpacity: 0,
      lineWidth: 4,
      lineStyle: 'dotted',
    })
    saveWidgetRollingVwapDistanceSettings('panel-b', {
      sourceInstanceId: null,
      thresholdPercent: 2,
      lineColor: '#ABCDEF',
      lineOpacity: 40,
      lineWidth: 2,
      lineStyle: 'solid',
    })

    assert.deepEqual(loadWidgetRollingVwapDistanceSettings('panel-a'), {
      sourceInstanceId: 'rvwap-a',
      thresholdPercent: 1.5,
      lineColor: '#123456',
      lineOpacity: 0,
      lineWidth: 4,
      lineStyle: 'dotted',
    })
    assert.deepEqual(loadWidgetRollingVwapDistanceSettings('panel-b'), {
      sourceInstanceId: null,
      thresholdPercent: 2,
      lineColor: '#ABCDEF',
      lineOpacity: 40,
      lineWidth: 2,
      lineStyle: 'solid',
    })
  })

  it('sanitises hand-edited values on read instead of failing the record', () => {
    memory.set(
      WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        'panel-a': {
          sourceInstanceId: '  ',
          thresholdPercent: -10,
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

  it('sanitises on save so storage never holds a negative threshold', () => {
    saveWidgetRollingVwapDistanceSettings('panel-a', {
      ...createDefaultRollingVwapDistanceSettings(),
      thresholdPercent: -3,
    })
    const raw = JSON.parse(
      memory.get(WIDGET_ROLLING_VWAP_DISTANCE_SETTINGS_STORAGE_KEY) ?? '{}',
    ) as Record<string, { thresholdPercent: number }>
    assert.equal(raw['panel-a'].thresholdPercent, 0)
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
