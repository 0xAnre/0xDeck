import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LIQ3D_SETTING_FIELDS,
  LIQ3D_STORAGE_PREFIX,
  clampLiq3dTuningValue,
  liq3dStorageKey,
  loadLiq3dSettings,
  parseLiq3dColors,
  parseLiq3dTuning,
  readLiq3dSettings,
  saveLiq3dSettings,
  type Liq3dStorageLike,
} from './liquidations3dStorage.ts'
import { LIQ3D_DEFAULT_SETTINGS, LIQ3D_TUNING_DEFAULTS } from './liquidations3dTypes.ts'

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  const storage: Liq3dStorageLike = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
  return { storage, map }
}

describe('liq3dStorageKey', () => {
  it('uses the 0xdeck prefix and the panel instance id, never a foreign app prefix', () => {
    const key = liq3dStorageKey('3d-liquidations-a1b2c3', 'timeframe')
    assert.equal(key, '0xdeck-widget-liquidations3d-timeframe:3d-liquidations-a1b2c3')
    assert.ok(key.startsWith('0xdeck-'))
    assert.ok(!key.includes('sirius'))
    for (const field of LIQ3D_SETTING_FIELDS) {
      assert.ok(liq3dStorageKey('panel', field).startsWith(LIQ3D_STORAGE_PREFIX))
    }
  })
})

describe('loadLiq3dSettings', () => {
  it('returns the documented defaults for an unknown panel', () => {
    const { storage } = memoryStorage()
    const settings = loadLiq3dSettings('fresh-panel', storage)
    assert.equal(settings.timeframe, '5m')
    assert.equal(settings.ballMode, 'pinned')
    assert.equal(settings.stage, 'chart')
    assert.equal(settings.wickBoxes, false)
    assert.equal(settings.fadeMode, 'off')
    assert.equal(settings.softBalls, true)
    assert.deepEqual(settings.tuning, LIQ3D_TUNING_DEFAULTS)
    assert.deepEqual(settings.colors, { long: null, short: null })
    // A default object must never be the shared constant (callers mutate copies).
    assert.notEqual(settings.tuning, LIQ3D_DEFAULT_SETTINGS.tuning)
  })

  it('rejects corrupt or unsupported values instead of rendering a broken scene', () => {
    const { storage } = memoryStorage({
      '0xdeck-widget-liquidations3d-timeframe:p': '30m',
      '0xdeck-widget-liquidations3d-ball-mode:p': 'free',
      '0xdeck-widget-liquidations3d-stage:p': 'wall',
      '0xdeck-widget-liquidations3d-fade-mode:p': 'both',
      '0xdeck-widget-liquidations3d-wick-boxes:p': 'yes',
      '0xdeck-widget-liquidations3d-soft-balls:p': 'nope',
      '0xdeck-widget-liquidations3d-tuning:p': '{not json',
      '0xdeck-widget-liquidations3d-colors:p': '{"long":"red"}',
    })
    const settings = loadLiq3dSettings('p', storage)
    assert.equal(settings.timeframe, '5m')
    assert.equal(settings.ballMode, 'pinned')
    assert.equal(settings.stage, 'chart')
    assert.equal(settings.fadeMode, 'off')
    assert.equal(settings.wickBoxes, false)
    assert.equal(settings.softBalls, true)
    assert.deepEqual(settings.tuning, LIQ3D_TUNING_DEFAULTS)
    assert.deepEqual(settings.colors, { long: null, short: null })
  })

  it('keeps every panel instance isolated', () => {
    const { storage } = memoryStorage()
    saveLiq3dSettings('panel-one', { timeframe: '1h', wickBoxes: true }, storage)
    saveLiq3dSettings('panel-two', { timeframe: '4h' }, storage)
    const one = loadLiq3dSettings('panel-one', storage)
    const two = loadLiq3dSettings('panel-two', storage)
    const three = loadLiq3dSettings('panel-three', storage)
    assert.equal(one.timeframe, '1h')
    assert.equal(one.wickBoxes, true)
    assert.equal(two.timeframe, '4h')
    assert.equal(two.wickBoxes, false)
    assert.equal(three.timeframe, '5m')
  })

  it('accepts 1m as a saved timeframe without changing the default', () => {
    const { storage } = memoryStorage()
    saveLiq3dSettings('panel-1m', { timeframe: '1m' }, storage)
    assert.equal(loadLiq3dSettings('panel-1m', storage).timeframe, '1m')
    // The default for a panel that never chose a timeframe stays 5m.
    assert.equal(loadLiq3dSettings('panel-default', storage).timeframe, '5m')
  })

  it('round-trips the per-instance display filter and repairs invalid values', () => {
    const { storage } = memoryStorage()
    saveLiq3dSettings('panel-filter', { filter: { minNotionalUsd: 100_000, side: 'short' } }, storage)
    const loaded = loadLiq3dSettings('panel-filter', storage)
    assert.deepEqual(loaded.filter, { minNotionalUsd: 100_000, side: 'short' })
    // Another panel is unaffected (one store, per-instance keys).
    assert.deepEqual(loadLiq3dSettings('panel-other', storage).filter, {
      minNotionalUsd: 0,
      side: 'both',
    })
    // Hand-edited garbage falls back to the safe default instead of throwing.
    storage.setItem(liq3dStorageKey('panel-filter', 'min-notional'), 'abc')
    storage.setItem(liq3dStorageKey('panel-filter', 'side-filter'), 'sideways')
    assert.deepEqual(loadLiq3dSettings('panel-filter', storage).filter, {
      minNotionalUsd: 0,
      side: 'both',
    })
  })

  it('round-trips tuning, colours and mode toggles', () => {
    const { storage } = memoryStorage()
    saveLiq3dSettings(
      'panel',
      {
        ballMode: 'axis',
        stage: 'single',
        fadeMode: 'body',
        softBalls: false,
        wickBoxes: true,
        tuning: { ...LIQ3D_TUNING_DEFAULTS, envLight: 0.42, bodyWidth: 1.2 },
        colors: { long: '#AA1122', short: '#22bb33' },
      },
      storage,
    )
    const settings = loadLiq3dSettings('panel', storage)
    assert.equal(settings.ballMode, 'axis')
    assert.equal(settings.stage, 'single')
    assert.equal(settings.fadeMode, 'body')
    assert.equal(settings.softBalls, false)
    assert.equal(settings.wickBoxes, true)
    assert.equal(settings.tuning.envLight, 0.42)
    assert.equal(settings.tuning.bodyWidth, 1.2)
    assert.deepEqual(settings.colors, { long: '#aa1122', short: '#22bb33' })
  })

  it('survives storage that throws (private mode / quota)', () => {
    const broken: Liq3dStorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
    }
    const settings = loadLiq3dSettings('panel', broken)
    assert.equal(settings.timeframe, '5m')
    assert.doesNotThrow(() => saveLiq3dSettings('panel', { timeframe: '1h' }, broken))
    assert.equal(loadLiq3dSettings('panel', null).timeframe, '5m')
  })
})

describe('parseLiq3dTuning / clampLiq3dTuningValue', () => {
  it('clamps out-of-range values and drops unknown keys', () => {
    const tuning = parseLiq3dTuning({
      envLight: 99,
      keyLight: -5,
      roughness: 0.5,
      ballSaturation: Number.NaN,
      unknownKnob: 3,
    })
    assert.equal(tuning.envLight, 2)
    assert.equal(tuning.keyLight, 0)
    assert.equal(tuning.roughness, 0.5)
    assert.equal(tuning.ballSaturation, LIQ3D_TUNING_DEFAULTS.ballSaturation)
    assert.ok(!('unknownKnob' in tuning))
  })

  it('never returns NaN for a non-finite slider value', () => {
    assert.equal(
      clampLiq3dTuningValue('softRim', Number.POSITIVE_INFINITY),
      LIQ3D_TUNING_DEFAULTS.softRim,
    )
    assert.equal(clampLiq3dTuningValue('softRim', Number.NaN), LIQ3D_TUNING_DEFAULTS.softRim)
  })
})

describe('parseLiq3dColors', () => {
  it('accepts only 6-digit hex colours', () => {
    assert.deepEqual(parseLiq3dColors({ long: '#ff0000', short: '#00FF00' }), {
      long: '#ff0000',
      short: '#00ff00',
    })
    assert.deepEqual(parseLiq3dColors({ long: 'rgb(1,2,3)', short: '#abc' }), {
      long: null,
      short: null,
    })
    assert.deepEqual(parseLiq3dColors(null), { long: null, short: null })
  })
})

describe('readLiq3dSettings', () => {
  it('reads through an injected reader so it stays pure', () => {
    const seen: string[] = []
    const settings = readLiq3dSettings((key) => {
      seen.push(key)
      return key.endsWith('timeframe:t') ? '15m' : null
    }, 't')
    assert.equal(settings.timeframe, '15m')
    assert.equal(seen.length, LIQ3D_SETTING_FIELDS.length)
  })
})
