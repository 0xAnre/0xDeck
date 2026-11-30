import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { liq3dOlderPagesNeeded } from './liquidations3dHistoryDemand.ts'

const MINUTE = 60_000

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
