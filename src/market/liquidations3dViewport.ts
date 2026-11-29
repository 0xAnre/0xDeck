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
 */

export type Liq3dViewRangeInput = {
  /** Fractional slot at the left edge of the canvas, from `updateFrame()`. */
  frameMin: number
  /** Fractional slot at the right edge of the canvas. */
  frameMax: number
  /** Eased rightmost-slot candle index the layout is drawn from. */
  shownHead: number
  /** Most views/pools the scene keeps at once (`LIQ3D_MAX_RENDERED_CANDLES`). */
  maxViews: number
  /** Chart slots at the home layout (8). */
  slots: number
}

export type Liq3dViewRange = {
  /** First slot index (candle order) the scene keeps a view for. */
  firstK: number
  /** Last slot index the frame reaches. */
  lastK: number
  /**
   * First slot the frame itself asks for, before the render budget clips the older
   * side. `wantedFirstK < firstK` means the budget dropped candles the frame showed.
   */
  wantedFirstK: number
  /** How many slot positions the frame asks for (margin included). */
  slotsWanted: number
  /** Slot positions the render budget clipped away (0 when everything fits). */
  clippedSlots: number
}

export function liq3dViewRange(input: Liq3dViewRangeInput): Liq3dViewRange {
  const { frameMin, frameMax, shownHead, maxViews, slots } = input
  const maxViewsSafe = Math.max(1, Math.trunc(maxViews))
  // Same mapping the scene uses: slot 0 is the oldest, slots − 1 the forming candle.
  const toK = (slot: number) => slot - (slots - 1) + shownHead
  const lastK = Math.ceil(toK(frameMax + 1))
  const wantedFirstK = Math.floor(toK(frameMin - 1))
  if (
    !Number.isFinite(lastK) ||
    !Number.isFinite(wantedFirstK) ||
    lastK < wantedFirstK
  ) {
    return {
      firstK: wantedFirstK,
      lastK,
      wantedFirstK,
      slotsWanted: 0,
      clippedSlots: 0,
    }
  }
  const firstK = Math.max(wantedFirstK, lastK - maxViewsSafe + 1)
  return {
    firstK,
    lastK,
    wantedFirstK,
    slotsWanted: lastK - wantedFirstK + 1,
    clippedSlots: Math.max(0, firstK - wantedFirstK),
  }
}

/** Slot indices of one range, oldest first (used by tests and diagnostics). */
export function liq3dVisibleSlots(range: Liq3dViewRange): number[] {
  const slots: number[] = []
  for (let k = range.firstK; k <= range.lastK; k += 1) slots.push(k)
  return slots
}
