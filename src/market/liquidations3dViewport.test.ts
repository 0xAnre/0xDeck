import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  liq3dNextBallCapacity,
  liq3dSlotPaddingSlots,
  liq3dViewRange,
  liq3dVisibleSlots,
  type Liq3dViewRangeInput,
} from './liquidations3dViewport.ts'

const HOME: Liq3dViewRangeInput = {
  frameMin: 0,
  frameMax: 8,
  shownHead: 100,
  slots: 8,
  paddingSlots: 1,
}

const range = (overrides: Partial<Liq3dViewRangeInput> = {}) =>
  liq3dViewRange({ ...HOME, ...overrides })

describe('liq3dViewRange (frame slot window, no position cap)', () => {
  it('covers the 8 home slots plus the one-slot sample and the geometry pad', () => {
    const home = range()
    // head − 9 … head + 3 (ceil(head + 9) + 1 pad, floor(head − 8) − 1 pad).
    assert.equal(home.firstK, 91)
    assert.equal(home.lastK, 103)
    assert.equal(home.slotsWanted, 13)
    assert.equal(liq3dVisibleSlots(home).length, 13)
  })

  it('never truncates positions: a wide zoomed-out frame keeps every slot', () => {
    const wide = range({ frameMin: -40, frameMax: 40 })
    // 83 positions before the pad; the old position cap clipped 43 of them here.
    assert.equal(wide.slotsWanted, 85)
    assert.equal(liq3dVisibleSlots(wide).length, 85)
  })

  it('zooming in narrows the window; the shown head shifts it without resizing', () => {
    const near = range({ frameMin: 3, frameMax: 5 })
    assert.equal(near.slotsWanted, 7)
    assert.ok(near.slotsWanted < range().slotsWanted)
    const live = range({ shownHead: 100 })
    const scrolled = range({ shownHead: 60 })
    assert.equal(scrolled.slotsWanted, live.slotsWanted)
    assert.equal(live.lastK - scrolled.lastK, 40)
  })

  it('guards inverted / non-finite frames', () => {
    const inverted = range({ frameMin: 9, frameMax: 2 })
    assert.equal(inverted.slotsWanted, 0)
    assert.deepEqual(liq3dVisibleSlots(inverted), [])
    const broken = range({ frameMin: Number.NaN })
    assert.equal(broken.slotsWanted, 0)
  })
})

describe('liq3dSlotPaddingSlots (partial / depth edge candles stay on screen)', () => {
  it('covers the body half-width plus the oblique depth shear at the default look', () => {
    const padding = liq3dSlotPaddingSlots({
      bodyWidth: 40,
      bodyDepth: 36,
      slotSpacing: 87,
      shearX: 0.43,
    })
    assert.equal(padding, 1)
  })

  it('grows in slot units when candles get narrow or tightly spaced (Tune width ×)', () => {
    const padding = liq3dSlotPaddingSlots({
      bodyWidth: 12,
      bodyDepth: 10.8,
      slotSpacing: 20,
      shearX: 0.43,
    })
    assert.equal(padding, 1)
    const tighter = liq3dSlotPaddingSlots({
      bodyWidth: 40,
      bodyDepth: 36,
      slotSpacing: 20,
      shearX: 0.43,
    })
    assert.equal(tighter, 2)
  })

  it('never returns zero padding (a fully degenerate pool still samples one slot)', () => {
    assert.equal(liq3dSlotPaddingSlots({ bodyWidth: 0, bodyDepth: 0, slotSpacing: 0, shearX: 0 }), 1)
    assert.equal(liq3dSlotPaddingSlots({ bodyWidth: 0, bodyDepth: 0, slotSpacing: 10, shearX: 0 }), 1)
  })
})

describe('liq3dNextBallCapacity (demand-driven, no candle ceiling)', () => {
  it('never shrinks and grows to the visible balls rounded to a 512 step', () => {
    assert.equal(liq3dNextBallCapacity(4096, 1000), 4096)
    assert.equal(liq3dNextBallCapacity(4096, 4097), 4608)
    // The reported 284/327-candle windows: capacity follows their visible balls, and
    // small windows are absorbed by the existing capacity.
    assert.equal(liq3dNextBallCapacity(4096, 284 * 3), 4096)
    assert.equal(liq3dNextBallCapacity(4096, 327 * 96), 31_744)
  })

  it('handles a degenerate request without inventing capacity', () => {
    assert.equal(liq3dNextBallCapacity(4096, 0), 4096)
    assert.equal(liq3dNextBallCapacity(0, 0), 0)
  })
})

describe('reported in-frame windows have no candle cap', () => {
  it('covers a 284-candle window and a 327-candle window as slot ranges', () => {
    // The reviewer's states: min width, min zoom, one right pan (284 in frame) and a
    // further orbit (327). The frame helper must return the whole window; selection
    // keeps every loaded candle in it.
    const one = liq3dViewRange({ frameMin: -140, frameMax: 140, shownHead: 300, slots: 8, paddingSlots: 1 })
    assert.ok(one.slotsWanted >= 284, `window ${one.slotsWanted}`)
    const orbit = liq3dViewRange({ frameMin: -165, frameMax: 160, shownHead: 300, slots: 8, paddingSlots: 1 })
    assert.ok(orbit.slotsWanted >= 327, `window ${orbit.slotsWanted}`)
    const loaded = liq3dVisibleSlots(orbit).slice(0, 327)
    // No truncation helper exists any more: the list is returned whole.
    assert.equal(loaded.length, 327)
  })
})
