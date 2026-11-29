import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  liq3dBudgetViews,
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

describe('liq3dBudgetViews (budget on loaded candles, never on empty future slots)', () => {
  it('draws all 10 real candles of a 57-position future-heavy frame (the reported 57/10)', () => {
    // 57 slot positions in frame with only 10 loaded candles: under the old
    // position-anchored budget the empty future side consumed views and candles
    // that were on screen went missing.
    const frame: Liq3dViewRangeInput = { frameMin: -47.95, frameMax: 35.95, shownHead: 30, slots: 8, paddingSlots: 1 }
    const slots = liq3dVisibleSlots(liq3dViewRange(frame))
    assert.equal(slots.length, 89)
    const loaded = slots.slice(-10) // newest 10 loaded candles, the rest future/empty
    const budget = liq3dBudgetViews(loaded, 192)
    assert.equal(budget.kept.length, 10)
    assert.equal(budget.clipped, 0)
  })

  it('keeps all 57 loaded candles of a frame (no 40-candle data cap)', () => {
    const slots = Array.from({ length: 57 }, (_, index) => index)
    const budget = liq3dBudgetViews(slots, 192)
    assert.equal(budget.kept.length, 57)
    assert.equal(budget.clipped, 0)
    assert.equal(budget.kept[0], 0)
    assert.equal(budget.kept[56], 56)
  })

  it('only the safety ceiling clips, and it clips the oldest', () => {
    const slots = Array.from({ length: 200 }, (_, index) => index)
    const budget = liq3dBudgetViews(slots, 192)
    assert.equal(budget.kept.length, 192)
    assert.equal(budget.kept[0], 8)
    assert.equal(budget.kept[191], 199)
    assert.equal(budget.clipped, 8)
  })

  it('leaves small frames untouched and clamps a degenerate cap', () => {
    assert.deepEqual(liq3dBudgetViews([4, 5, 6], 40), { kept: [4, 5, 6], clipped: 0 })
    assert.deepEqual(liq3dBudgetViews([], 40), { kept: [], clipped: 0 })
    assert.deepEqual(liq3dBudgetViews([7, 8], 0), { kept: [8], clipped: 1 })
  })
})
