/**
 * Camera-relative pan absorption for the 3D Liquidations scene.
 *
 * OrbitControls pans by translating the camera **and** its target together along the
 * camera's right/up **world** vectors. In the default oblique orbit those vectors
 * have a depth component (right ≈ (0.946, 0, −0.321), up ≈ (0.016, 0.998, 0.046)), so
 * undoing only x/y leaves a residual z translation that walks the candle strip
 * up/right out of the canvas while the render counters still report drawn candles.
 *
 * This module keeps the correction pure and unit-testable:
 *
 * - the **full** 3D translation is undone from camera and target together, so the
 *   camera→target offset (the view direction) is unchanged;
 * - the horizontal gesture — its projection on the camera's world right vector —
 *   becomes a signed candle-slot scroll (negative = older). A vertical pan is
 *   orthogonal to the right vector, so it is anchored instead of drifting.
 *
 * Orbit (left-drag) rotates the camera without moving the target and zoom changes
 * `camera.zoom` only, so neither is mistaken for a pan.
 */

export type PanVec3 = { x: number; y: number; z: number }

export type PanAbsorbResult = {
  /** The translation OrbitControls applied to camera and target this frame. */
  delta: PanVec3
  /** Camera position with the whole translation undone. */
  position: PanVec3
  /** Controls target with the whole translation undone (the view direction is preserved). */
  target: PanVec3
  /** Signed candle slots the horizontal gesture scrolls: negative = older history. */
  slots: number
}

/**
 * Undo one frame of OrbitControls pan translation and convert it to a time scroll.
 *
 * Returns `null` when the target did not move this frame (orbit, zoom, idle), so a
 * caller can skip all work without allocations. `right` is the camera's unit world
 * right vector (world-matrix column 0); `slotSpacing` is the world distance between
 * adjacent candle slots.
 */
export function absorbPanDelta(
  position: PanVec3,
  target: PanVec3,
  lastTarget: PanVec3,
  right: PanVec3,
  slotSpacing: number,
): PanAbsorbResult | null {
  const delta = {
    x: target.x - lastTarget.x,
    y: target.y - lastTarget.y,
    z: target.z - lastTarget.z,
  }
  if (delta.x === 0 && delta.y === 0 && delta.z === 0) return null
  // Projecting on the right vector keeps the dragged screen distance and drops the
  // vertical component (right ⟂ up), unlike a bare x delta.
  const slots =
    Number.isFinite(slotSpacing) && slotSpacing > 0
      ? (delta.x * right.x + delta.y * right.y + delta.z * right.z) / slotSpacing
      : 0
  return {
    delta,
    position: { x: position.x - delta.x, y: position.y - delta.y, z: position.z - delta.z },
    target: { x: target.x - delta.x, y: target.y - delta.y, z: target.z - delta.z },
    slots,
  }
}
