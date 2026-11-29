import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  liq3dViewRange,
  liq3dVisibleSlots,
  type Liq3dViewRangeInput,
} from './liquidations3dViewport.ts'

const HOME: Liq3dViewRangeInput = {
  frameMin: 0,
  frameMax: 8,
  shownHead: 100,
  maxViews: 40,
  slots: 8,
}

function range(overrides: Partial<Liq3dViewRangeInput> = {}) {
  return liq3dViewRange({ ...HOME, ...overrides })
}

describe('liq3dViewRange (what a zoom actually shows)', () => {
  it('home layout frames the 8 slots plus a one-slot margin on each side', () => {
    const home = range()
    // head − 8 … head + 2 = 11 slot positions; the old "8 visible" label was wrong.
    assert.equal(home.wantedFirstK, 92)
    assert.equal(home.lastK, 102)
    assert.equal(home.slotsWanted, 11)
    assert.equal(home.clippedSlots, 0)
    assert.equal(liq3dVisibleSlots(home).length, 11)
  })

  it('zooming out asks for more candles (monotonic) up to the render budget', () => {
    const home = range()
    const wide = range({ frameMin: -12, frameMax: 20 })
    assert.ok(wide.slotsWanted > home.slotsWanted)
    assert.equal(wide.clippedSlots, 0)

    const clamped = range({ frameMin: -40, frameMax: 40 })
    assert.equal(clamped.slotsWanted, 83)
    // 83 in-frame positions, 40 kept: the older 43 are clipped and reported.
    assert.equal(clamped.clippedSlots, 43)
    assert.equal(liq3dVisibleSlots(clamped).length, 40)
    assert.equal(clamped.lastK - clamped.firstK + 1, 40)
  })

  it('zooming in asks for fewer candles', () => {
    const near = range({ frameMin: 3, frameMax: 5 })
    assert.equal(near.slotsWanted, 5)
    assert.equal(near.clippedSlots, 0)
    assert.ok(near.slotsWanted < range().slotsWanted)
  })

  it('keeps only the newest slot positions when the budget clips', () => {
    const clamped = range({ frameMin: -40, frameMax: 40 })
    // Clipping drops the older side; the right (live) edge is always kept.
    // frameMax 40 → the right edge is head + ceil(41 − 7) = head + 34.
    assert.equal(clamped.lastK, HOME.shownHead + 34)
    assert.ok(clamped.firstK > clamped.wantedFirstK)
  })

  it('never returns a negative or zero-width slot range', () => {
    assert.equal(range({ maxViews: 0 }).clippedSlots >= 0, true)
    assert.equal(liq3dVisibleSlots(range({ maxViews: 1 })).length, 1)
    const inverted = range({ frameMin: 9, frameMax: 2 })
    assert.equal(inverted.slotsWanted, 0)
    assert.deepEqual(liq3dVisibleSlots(inverted), [])
    const broken = range({ frameMin: Number.NaN })
    assert.equal(broken.slotsWanted, 0)
  })

  it('is driven by the shown head, so history scrolling keeps the same width', () => {
    const atLive = range({ shownHead: 100 })
    const scrolled = range({ shownHead: 60 })
    assert.equal(scrolled.slotsWanted, atLive.slotsWanted)
    assert.equal(atLive.lastK - scrolled.lastK, 40)
  })
})
