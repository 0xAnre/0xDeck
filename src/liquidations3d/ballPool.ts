import * as THREE from 'three'
import { liq3dBallRadiusPx } from '../market/liquidations3d.ts'
import type {
  Liq3dBall,
  Liq3dBallMode,
  Liq3dSide,
} from '../market/liquidations3dTypes.ts'

/**
 * One candle's ball pool: the physics container for **one real liquidation event
 * per ball** (Issue #284).
 *
 * Only price-true layouts survive from the supplied package: `pinned` hangs every
 * ball at its own execution price, `axis` does the same but additionally pulls the
 * balls onto the candle's centre axis. The supplied gravity "free" / "sorted"
 * piles placed balls by size inside the body, which would have implied a price
 * the event never traded at, so they are not ported.
 *
 * Caps are explicit: a pool accepts at most `maxBalls` distinct events and counts
 * every refused event in `cappedCount`, so the panel can report "held but not
 * drawn" instead of dropping silently.
 */

/** Axis-aligned container in un-sheared world px (the candle body, gravity along −y). */
export type PoolBounds = {
  minX: number
  maxX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
}

export type Ball = {
  id: string
  side: Liq3dSide
  /** Real USD notional; radius is ∝ ∛notional. */
  notionalUsd: number
  /** Real execution price (pinned/axis hang the ball at this level). */
  price: number
  /** Current radius (px), eased toward the size the radius scale asks for. */
  r: number
  p: THREE.Vector3
  v: THREE.Vector3
  /** Seconds since it entered the pool. */
  age: number
  target: THREE.Vector3
}

const WALL_RESTITUTION = 0.35
const BALL_RESTITUTION = 0.3
/** Physics substeps per frame for a normal pool. */
const SUBSTEPS = 4
/** A crowded pool halves its substeps: collisions are O(n²), so the cap is a cost bound. */
const CROWDED_BALLS = 48
const CROWDED_SUBSTEPS = 2
const RADIUS_EASE = 6 // 1/s
/** Gap between queued spawns, so a backfilled batch pours in instead of exploding. */
export const SPAWN_INTERVAL_S = 0.04
/** Pinned mode: vertical spring to the price level; sideways drag lets collisions spread
 *  balls around the level and then rest. */
const PIN_STIFFNESS = 90
const PIN_DAMPING = 14
const PIN_DRAG = 5 // 1/s
/** Axis mode: sideways pull (1/s²) toward the body's centre axis, so balls wrap around it. */
const AXIS_PULL = 40

export type BallUpsertResult = 'added' | 'grown' | 'duplicate' | 'capped'

export class BallPool {
  readonly balls: Ball[] = []
  private byId = new Map<string, Ball>()
  private queue: Ball[] = []
  private spawnClock = 0
  totalNotional = 0
  maxNotional = 0
  /** Distinct events this pool refused because it already held `maxBalls`. */
  private cappedIds = new Set<string>()
  /**
   * pinned: each ball floats at the height of its own execution price.
   * axis: the same, pulled in to the candle's centre axis.
   */
  mode: Liq3dBallMode = 'pinned'
  /**
   * Place queued balls at once, already settled, instead of pouring them in one
   * by one — for a closed candle that scrolls into view (pouring is for the live
   * candle and the first load).
   */
  instant = false
  /** Seconds between poured balls (a fast replay shortens it so pouring keeps up). */
  spawnInterval = SPAWN_INTERVAL_S
  /**
   * Optional per-frame physics detail cap. The scene lowers it when a zoomed-out
   * frame shows many candles: collisions are the O(n²) cost, and this is a
   * simulation-detail LOD — it never hides a candle or an event.
   */
  substepCap: number | null = null
  private readonly maxBalls: number

  constructor(maxBalls: number) {
    this.maxBalls = Math.max(1, Math.trunc(maxBalls))
  }

  get capacity(): number {
    return this.maxBalls
  }

  get size(): number {
    return this.byId.size
  }

  /** Distinct events refused by the per-candle cap (reported, never silent). */
  get cappedCount(): number {
    return this.cappedIds.size
  }

  upsert(ball: Liq3dBall): BallUpsertResult {
    const existing = this.byId.get(ball.id)
    if (existing) {
      if (existing.notionalUsd === ball.notionalUsd && existing.price === ball.price) {
        return 'duplicate'
      }
      this.totalNotional += ball.notionalUsd - existing.notionalUsd
      existing.notionalUsd = ball.notionalUsd
      existing.price = ball.price
      existing.side = ball.side
      this.maxNotional = Math.max(this.maxNotional, ball.notionalUsd)
      return 'grown'
    }
    if (this.byId.size >= this.maxBalls) {
      this.cappedIds.add(ball.id)
      return 'capped'
    }
    const next: Ball = {
      id: ball.id,
      side: ball.side,
      notionalUsd: ball.notionalUsd,
      price: ball.price,
      r: 0,
      p: new THREE.Vector3(),
      v: new THREE.Vector3(),
      age: 0,
      target: new THREE.Vector3(),
    }
    this.byId.set(next.id, next)
    this.queue.push(next)
    this.totalNotional += next.notionalUsd
    this.maxNotional = Math.max(this.maxNotional, next.notionalUsd)
    return 'added'
  }

  /**
   * Remove one evicted event (oldest-first buffer eviction). Returns true when the
   * pool had it — the caller reports the eviction either way.
   */
  remove(id: string): boolean {
    const ball = this.byId.get(id)
    // An evicted event is no longer retained, so it must not stay counted as held.
    this.cappedIds.delete(id)
    if (!ball) return false
    this.byId.delete(id)
    const position = this.balls.indexOf(ball)
    if (position >= 0) this.balls.splice(position, 1)
    const queued = this.queue.indexOf(ball)
    if (queued >= 0) this.queue.splice(queued, 1)
    this.totalNotional -= ball.notionalUsd
    this.maxNotional = 0
    for (const remaining of this.byId.values()) {
      if (remaining.notionalUsd > this.maxNotional) this.maxNotional = remaining.notionalUsd
    }
    return true
  }

  clear(): void {
    this.balls.length = 0
    this.queue.length = 0
    this.byId.clear()
    this.totalNotional = 0
    this.maxNotional = 0
    this.cappedIds.clear()
  }

  /** `priceToY` maps a real price to world y; both layouts use it for the price level. */
  step(
    dt: number,
    bounds: PoolBounds,
    scale: number,
    minR: number,
    maxR: number,
    priceToY: (price: number) => number,
  ): void {
    if (this.instant && this.queue.length > 0) {
      this.placeQueued(bounds, scale, minR, maxR, priceToY)
    } else {
      this.spawnQueued(dt, bounds, scale, minR, maxR)
    }
    if (this.balls.length === 0 || dt <= 0) return

    const radiusStep = 1 - Math.exp(-RADIUS_EASE * dt)
    for (const ball of this.balls) {
      ball.r +=
        (liq3dBallRadiusPx(ball.notionalUsd, scale, minR, maxR) - ball.r) * radiusStep
      ball.age += dt
      // Both layouts are price-anchored: the target y is the ball's own price.
      ball.target.y = priceToY(ball.price)
    }

    const base = this.balls.length > CROWDED_BALLS ? CROWDED_SUBSTEPS : SUBSTEPS
    const substeps = Math.max(1, Math.min(base, this.substepCap ?? base))
    const h = dt / substeps
    const pinDrag = Math.exp(-PIN_DRAG * h)
    for (let s = 0; s < substeps; s += 1) {
      for (const ball of this.balls) {
        ball.v.y +=
          (PIN_STIFFNESS * (ball.target.y - ball.p.y) - PIN_DAMPING * ball.v.y) * h
        if (this.mode === 'axis') {
          ball.v.x -= AXIS_PULL * ball.p.x * h
          ball.v.z -= AXIS_PULL * ball.p.z * h
        }
        ball.v.x *= pinDrag
        ball.v.z *= pinDrag
        ball.p.y += ball.v.y * h
        ball.p.x += ball.v.x * h
        ball.p.z += ball.v.z * h
      }
      this.collideBalls()
      for (const ball of this.balls) this.collideWalls(ball, bounds)
    }
  }

  /** Every queued ball straight to a resting place at its own price level. */
  private placeQueued(
    bounds: PoolBounds,
    scale: number,
    minR: number,
    maxR: number,
    priceToY: (price: number) => number,
  ): void {
    this.instant = false // later (live) balls pour in as usual
    const placed = this.queue.splice(0)
    for (const ball of placed) {
      ball.r = liq3dBallRadiusPx(ball.notionalUsd, scale, minR, maxR)
      ball.v.set(0, 0, 0)
      ball.age = 0
      const spanX = Math.max(0, bounds.maxX - bounds.minX - 2 * ball.r)
      const spanZ = Math.max(0, bounds.maxZ - bounds.minZ - 2 * ball.r)
      ball.p.set(
        bounds.minX + ball.r + Math.random() * spanX,
        priceToY(ball.price),
        bounds.minZ + ball.r + Math.random() * spanZ,
      )
    }
    this.balls.push(...placed)
  }

  private spawnQueued(
    dt: number,
    bounds: PoolBounds,
    scale: number,
    minR: number,
    maxR: number,
  ): void {
    this.spawnClock += dt
    while (this.queue.length > 0 && this.spawnClock >= this.spawnInterval) {
      this.spawnClock -= this.spawnInterval
      const ball = this.queue.shift()
      if (!ball) break
      const r = liq3dBallRadiusPx(ball.notionalUsd, scale, minR, maxR)
      ball.r = r
      const spanX = Math.max(0, bounds.maxX - bounds.minX - 2 * r)
      const spanZ = Math.max(0, bounds.maxZ - bounds.minZ - 2 * r)
      // Dropped in from the top of the price band and pulled to its price by the spring.
      ball.p.set(
        bounds.minX + r + Math.random() * spanX,
        bounds.maxY - r,
        bounds.minZ + r + Math.random() * spanZ,
      )
      ball.v.set((Math.random() - 0.5) * 40, -40, (Math.random() - 0.5) * 40)
      this.balls.push(ball)
    }
    if (this.queue.length === 0) {
      this.spawnClock = Math.min(this.spawnClock, this.spawnInterval)
    }
  }

  private collideBalls(): void {
    const balls = this.balls
    const n = new THREE.Vector3()
    for (let i = 0; i < balls.length; i += 1) {
      const a = balls[i]
      for (let j = i + 1; j < balls.length; j += 1) {
        const b = balls[j]
        const minDist = a.r + b.r
        n.subVectors(b.p, a.p)
        const distSq = n.lengthSq()
        if (distSq >= minDist * minDist) continue
        let dist = Math.sqrt(distSq)
        if (dist < 1e-6) {
          n.set(Math.random() - 0.5, 0.1, Math.random() - 0.5)
          dist = n.length()
        }
        n.divideScalar(dist)

        // Heavier (bigger) balls move less.
        const ma = a.r * a.r * a.r
        const mb = b.r * b.r * b.r
        const total = ma + mb || 1
        const overlap = minDist - dist
        a.p.addScaledVector(n, -overlap * (mb / total))
        b.p.addScaledVector(n, overlap * (ma / total))

        const approach =
          (b.v.x - a.v.x) * n.x + (b.v.y - a.v.y) * n.y + (b.v.z - a.v.z) * n.z
        if (approach < 0) {
          const impulse = (-(1 + BALL_RESTITUTION) * approach) / total
          a.v.addScaledVector(n, -impulse * mb)
          b.v.addScaledVector(n, impulse * ma)
        }
      }
    }
  }

  /** Both layouts keep y on the price level, so only x/z collide with the body walls. */
  private collideWalls(ball: Ball, b: PoolBounds): void {
    const { p, v, r } = ball
    // A pool thinner than the ball: centre it on that axis instead of jittering.
    if (b.maxX - b.minX <= 2 * r) {
      p.x = (b.minX + b.maxX) / 2
      v.x = 0
    } else if (p.x < b.minX + r) {
      p.x = b.minX + r
      if (v.x < 0) v.x = -v.x * WALL_RESTITUTION
    } else if (p.x > b.maxX - r) {
      p.x = b.maxX - r
      if (v.x > 0) v.x = -v.x * WALL_RESTITUTION
    }
    if (b.maxZ - b.minZ <= 2 * r) {
      p.z = (b.minZ + b.maxZ) / 2
      v.z = 0
    } else if (p.z < b.minZ + r) {
      p.z = b.minZ + r
      if (v.z < 0) v.z = -v.z * WALL_RESTITUTION
    } else if (p.z > b.maxZ - r) {
      p.z = b.maxZ - r
      if (v.z > 0) v.z = -v.z * WALL_RESTITUTION
    }
  }
}
