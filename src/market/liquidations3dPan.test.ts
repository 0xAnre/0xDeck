import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { absorbPanDelta, type PanVec3 } from '../liquidations3d/panAbsorb.ts'

/**
 * Focused proof for the 3D Liquidations right-drag pan (Issue #284 review P1).
 *
 * OrbitControls pans the camera **and** its target along the camera's world
 * right/up vectors; at the default oblique orbit both carry a depth (z) component.
 * The scene used to undo only x/y, which left that z translation in the camera and
 * target and walked the candle strip out of the canvas. These tests pin the pure
 * correction: the full 3D delta is undone, the camera→target offset (view direction)
 * is unchanged, and only the horizontal gesture becomes an older/newer time scroll.
 */

/** Exact default orbit from the scene (camera position / target). */
const CAMERA: PanVec3 = { x: 321.82, y: -48.99, z: 945.53 }
const TARGET: PanVec3 = { x: 0, y: 0, z: 0 }
/** World distance between candle slots at the default framing of the e2e panel. */
const SLOT_SPACING = 84.8

function normalize(v: PanVec3): PanVec3 {
  const length = Math.hypot(v.x, v.y, v.z)
  return { x: v.x / length, y: v.y / length, z: v.z / length }
}

function cross(a: PanVec3, b: PanVec3): PanVec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }
}

const forward = normalize({
  x: TARGET.x - CAMERA.x,
  y: TARGET.y - CAMERA.y,
  z: TARGET.z - CAMERA.z,
})
/** Camera world right = world-matrix column 0: cross(forward, worldUp). */
const RIGHT = normalize(cross(forward, { x: 0, y: 1, z: 0 }))
/** Camera world up = cross(right, forward); exactly perpendicular to RIGHT. */
const UP = normalize(cross(RIGHT, forward))

function panDelta(along: PanVec3, distance: number): PanVec3 {
  return { x: along.x * distance, y: along.y * distance, z: along.z * distance }
}

function offset(position: PanVec3, target: PanVec3): PanVec3 {
  return { x: position.x - target.x, y: position.y - target.y, z: position.z - target.z }
}

function assertClose(actual: number, expected: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${label}: expected ${expected}, got ${actual}`,
  )
}

describe('absorbPanDelta (right-drag pan becomes a time scroll, not a camera drift)', () => {
  it('has a non-zero z component in the raw pan delta (the failure this fixes)', () => {
    const delta = panDelta(RIGHT, -141.4) // 140 px drag at the default zoom
    assert.ok(Math.abs(delta.z) > 40, `delta.z should be large, got ${delta.z}`)
  })

  it('undoes the full 3D translation from camera and target, so nothing is left to drift', () => {
    const delta = panDelta(RIGHT, -141.4)
    const target: PanVec3 = { x: TARGET.x + delta.x, y: TARGET.y + delta.y, z: TARGET.z + delta.z }
    const position: PanVec3 = {
      x: CAMERA.x + delta.x,
      y: CAMERA.y + delta.y,
      z: CAMERA.z + delta.z,
    }
    const result = absorbPanDelta(position, target, TARGET, RIGHT, SLOT_SPACING)
    assert.ok(result)
    assertClose(result.delta.z, delta.z, 'raw delta z')
    // Every component is put back, including z: no residual translation in either.
    assertClose(result.target.x, TARGET.x, 'target x')
    assertClose(result.target.y, TARGET.y, 'target y')
    assertClose(result.target.z, TARGET.z, 'target z')
    assertClose(result.position.x, CAMERA.x, 'camera x')
    assertClose(result.position.y, CAMERA.y, 'camera y')
    assertClose(result.position.z, CAMERA.z, 'camera z')
  })

  it('preserves the camera→target offset (view direction) exactly', () => {
    const delta = panDelta(RIGHT, 137)
    const before = offset(CAMERA, TARGET)
    const result = absorbPanDelta(
      { x: CAMERA.x + delta.x, y: CAMERA.y + delta.y, z: CAMERA.z + delta.z },
      { x: TARGET.x + delta.x, y: TARGET.y + delta.y, z: TARGET.z + delta.z },
      TARGET,
      RIGHT,
      SLOT_SPACING,
    )
    assert.ok(result)
    const after = offset(result.position, result.target)
    assertClose(after.x, before.x, 'offset x')
    assertClose(after.y, before.y, 'offset y')
    assertClose(after.z, before.z, 'offset z')
  })

  it('turns a right-drag into negative slots (older candles) by the dragged distance', () => {
    const distance = 141.4
    const delta = panDelta(RIGHT, -distance)
    const result = absorbPanDelta(
      { x: CAMERA.x + delta.x, y: CAMERA.y + delta.y, z: CAMERA.z + delta.z },
      { x: TARGET.x + delta.x, y: TARGET.y + delta.y, z: TARGET.z + delta.z },
      TARGET,
      RIGHT,
      SLOT_SPACING,
    )
    assert.ok(result)
    assert.ok(result.slots < 0, `right drag must move to older history, got ${result.slots}`)
    assertClose(result.slots, -distance / SLOT_SPACING, 'slot scroll')
  })

  it('anchors a vertical pan (no time scroll) and still undoes its 3D translation', () => {
    const delta = panDelta(UP, 141.4)
    const result = absorbPanDelta(
      { x: CAMERA.x + delta.x, y: CAMERA.y + delta.y, z: CAMERA.z + delta.z },
      { x: TARGET.x + delta.x, y: TARGET.y + delta.y, z: TARGET.z + delta.z },
      TARGET,
      RIGHT,
      SLOT_SPACING,
    )
    assert.ok(result)
    assert.ok(Math.abs(result.slots) < 1e-9, `vertical pan must not scroll, got ${result.slots}`)
    assertClose(result.target.z, TARGET.z, 'vertical target z')
  })

  it('ignores orbit / zoom / idle frames (target unchanged) and zero slot spacing safely', () => {
    assert.equal(absorbPanDelta(CAMERA, TARGET, TARGET, RIGHT, SLOT_SPACING), null)
    const delta = panDelta(RIGHT, -141.4)
    const moved = absorbPanDelta(
      { x: CAMERA.x + delta.x, y: CAMERA.y + delta.y, z: CAMERA.z + delta.z },
      { x: TARGET.x + delta.x, y: TARGET.y + delta.y, z: TARGET.z + delta.z },
      TARGET,
      RIGHT,
      0,
    )
    assert.ok(moved)
    assert.equal(moved.slots, 0)
  })
})
