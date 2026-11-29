import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  liq3dOlderPagesNeeded,
  liq3dVerticalFit,
} from './liquidations3dCamera.ts'

const MINUTE = 60_000

describe('liq3dVerticalFit (price axis independent of the time zoom)', () => {
  it('keeps the on-screen price height constant while the horizontal zoom changes', () => {
    const atOne = liq3dVerticalFit({ high: 80_600, low: 79_400, halfHeightPx: 200, zoom: 1 })
    const zoomedOut = liq3dVerticalFit({ high: 80_600, low: 79_400, halfHeightPx: 200, zoom: 0.25 })
    // screen px per USD = world px per USD × zoom
    assert.ok(Math.abs(atOne.worldPxPerUsd * 1 - zoomedOut.worldPxPerUsd * 0.25) < 1e-9)
    assert.equal(atOne.center, 80_000)
    assert.equal(zoomedOut.center, 80_000)
  })

  it('applies modest padding around the true range', () => {
    const fit = liq3dVerticalFit({
      high: 80_100,
      low: 79_900,
      halfHeightPx: 100,
      zoom: 1,
      paddingFraction: 0.06,
    })
    // range 200 → padded 224 (6 % per side) → screen scale 100 / 112.
    assert.ok(Math.abs(fit.worldPxPerUsd - 100 / 112) < 1e-9)
  })

  it('never zooms into less than the minimum range and tolerates flat/degenerate input', () => {
    const flat = liq3dVerticalFit({ high: 80_000, low: 80_000, halfHeightPx: 100, zoom: 1, minRangeUsd: 24 })
    assert.ok(Number.isFinite(flat.worldPxPerUsd) && flat.worldPxPerUsd > 0)
    const broken = liq3dVerticalFit({ high: Number.NaN, low: 1, halfHeightPx: 100, zoom: 0 })
    assert.equal(broken.center, 0)
    assert.ok(Number.isFinite(broken.worldPxPerUsd))
  })
})

describe('liq3dOlderPagesNeeded (demand-driven history)', () => {
  const base = {
    candleMs: 5 * MINUTE,
    pageCandles: 60,
    prefetchCandles: 30,
    maxPages: 8,
  }

  it('requests nothing when the loaded range already covers window + prefetch', () => {
    const windowOldest = 1_000 * 5 * MINUTE
    assert.equal(
      liq3dOlderPagesNeeded({ ...base, windowOldestMs: windowOldest, loadedOldestMs: windowOldest }),
      0,
    )
    assert.equal(
      liq3dOlderPagesNeeded({
        ...base,
        windowOldestMs: windowOldest,
        loadedOldestMs: windowOldest - 30 * 5 * MINUTE,
      }),
      0,
    )
  })

  it('walks as many pages as the revealed window needs, within the per-gesture bound', () => {
    const windowOldest = 0
    const loadedOldest = 200 * 5 * MINUTE
    // 200 candles uncovered, 60 per page → 4 pages.
    assert.equal(liq3dOlderPagesNeeded({ ...base, windowOldestMs: windowOldest, loadedOldestMs: loadedOldest }), 4)
    // A very deep window is capped for one gesture; the next view change continues.
    assert.equal(
      liq3dOlderPagesNeeded({
        ...base,
        windowOldestMs: 0,
        loadedOldestMs: 5_000 * 5 * MINUTE,
      }),
      8,
    )
  })

  it('never returns a negative or unbounded count', () => {
    assert.equal(
      liq3dOlderPagesNeeded({ ...base, windowOldestMs: 100, loadedOldestMs: 50 }),
      0,
    )
    assert.equal(
      liq3dOlderPagesNeeded({ ...base, maxPages: 0, windowOldestMs: 0, loadedOldestMs: MINUTE }),
      0,
    )
  })
})
