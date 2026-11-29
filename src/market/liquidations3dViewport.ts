/**
 * Visible-candle range math for the 3D Liquidations scene (Issue #284, zoom scope).
 *
 * The scene is an orthographic camera: the plain wheel zooms it, and the candles
 * whose slots fall inside the canvas are the candles that get a view and a ball
 * pool. There is no fixed "8 candles" data window — 8 is the *home layout* slot
 * count, and the frame is sampled with a one-slot margin, so a default view
 * normally draws a few more than 8, zooming in draws fewer and zooming out draws
 * more up to the render budget. Only in-frame candles are processed; the retained
 * history behind them is untouched.
 *
 * This module is pure and mirrors the scene's exact arithmetic, so the "visible
 * count" the UI shows and the views the scene creates cannot drift apart.
 *
 * The render budget is applied to **loaded candles**, never to slot positions: a
 * zoomed-out or orbited frame mostly contains future/empty slots, and spending the
 * safety-ceiling budget on those, which starved real candles that were on screen (the reported
 * "57 candles in frame, 10 drawn" defect). `liq3dBudgetViews()` therefore takes the
 * loaded candles the frame actually intersects and keeps the newest 40 of them.
 */

export type Liq3dViewRangeInput = {
  /** Fractional slot at the left edge of the canvas, from `updateFrame()`. */
  frameMin: number
  /** Fractional slot at the right edge of the canvas. */
  frameMax: number
  /** Eased rightmost-slot candle index the layout is drawn from. */
  shownHead: number
  /**
   * Extra slot margin for candle geometry that is only partially on screen
   * (`liq3dSlotPaddingSlots`). The frame already samples one slot beyond each edge;
   * this adds the body/wick footprint of the outermost candle.
   */
  paddingSlots?: number
  /** Chart slots at the home layout (8). */
  slots: number
}

export type Liq3dViewRange = {
  /** First slot index inside the frame (including the edge padding). */
  firstK: number
  /** Last slot index inside the frame (including the edge padding). */
  lastK: number
  /** How many slot positions the frame covers (padding included). */
  slotsWanted: number
}

export function liq3dSlotPaddingSlots(input: {
  bodyWidth: number
  bodyDepth: number
  slotSpacing: number
  /** Oblique shear factor (`OBLIQUE_K * cos(OBLIQUE_ANGLE)`); depth pushes x by this. */
  shearX: number
}): number {
  const { bodyWidth, bodyDepth, slotSpacing, shearX } = input
  if (!(slotSpacing > 0)) return 1
  const footprint = Math.abs(bodyWidth) / 2 + Math.abs(shearX) * Math.abs(bodyDepth) / 2
  if (!Number.isFinite(footprint) || footprint <= 0) return 1
  // One slot for the frame sample, plus enough slots to cover a candle whose body
  // and depth are only partially on screen at the edge.
  return Math.max(1, Math.ceil(footprint / slotSpacing))
}

export function liq3dViewRange(input: Liq3dViewRangeInput): Liq3dViewRange {
  const { frameMin, frameMax, shownHead, slots } = input
  const padding = Math.max(0, Math.trunc(input.paddingSlots ?? 1))
  // Same mapping the scene uses: slot 0 is the oldest, slots − 1 the forming candle.
  const toK = (slot: number) => slot - (slots - 1) + shownHead
  const lastK = Math.ceil(toK(frameMax + 1)) + padding
  const firstK = Math.floor(toK(frameMin - 1)) - padding
  if (!Number.isFinite(lastK) || !Number.isFinite(firstK) || lastK < firstK) {
    return { firstK, lastK, slotsWanted: 0 }
  }
  return { firstK, lastK, slotsWanted: lastK - firstK + 1 }
}

export type Liq3dViewBudget = {
  /** Newest loaded candles that get a view (ascending by slot). */
  kept: number[]
  /** Loaded candles the budget had to drop (older side); 0 when everything fits. */
  clipped: number
}

/**
 * Apply the render budget to **loaded candle slots** only.
 *
 * `slots` are the slot indices of candles that really exist inside the frame
 * (ascending). Keeping the newest `maxViews` guarantees the live edge stays drawn
 * and that the empty future side of a zoomed-out frame can never consume budget.
 */
export function liq3dBudgetViews(
  slots: readonly number[],
  maxViews: number,
): Liq3dViewBudget {
  const limit = Math.max(1, Math.trunc(maxViews))
  if (slots.length <= limit) return { kept: [...slots], clipped: 0 }
  const kept = slots.slice(slots.length - limit)
  return { kept, clipped: slots.length - kept.length }
}

/** Slot indices of one range, oldest first (used by tests and diagnostics). */
export function liq3dVisibleSlots(range: Liq3dViewRange): number[] {
  const slots: number[] = []
  for (let k = range.firstK; k <= range.lastK; k += 1) slots.push(k)
  return slots
}
