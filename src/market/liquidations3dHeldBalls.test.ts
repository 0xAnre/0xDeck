import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BallPool } from '../liquidations3d/ballPool.ts'
import {
  LIQ3D_DISPLAY_FILTER_DEFAULT,
  liq3dFeedPool,
  type Liq3dDisplayFilter,
} from './liquidations3dFilter.ts'
import type { Liq3dBall } from './liquidations3dTypes.ts'

/**
 * Held-event accounting (Issue #284 review P2).
 *
 * The scene's feed path (`feedPool` -> `liq3dFeedPool`) must let the pool apply the
 * 96-per-candle draw cap and count every refused distinct event, so `held` is
 * truthful on every path — initial/history load, a candle scrolled into view, a
 * stop-replay refeed and a filter rebuild — not only for live upserts.
 *
 * Before this fix the eligible list was pre-capped to 96 and fed to a 96-slot pool,
 * so `BallPool.cappedCount` could never increment and overflow was silently
 * unreported.
 */

const BASE_MS = Date.UTC(2026, 0, 5, 12, 0, 0)
const CANDLE_MS = 5 * 60_000

function ball(
  id: string,
  notionalUsd: number,
  side: 'long' | 'short' = 'long',
  timeMs = BASE_MS,
  candleOpen = BASE_MS,
): Liq3dBall {
  return { candleOpen, id, side, notionalUsd, price: 80_000, timeMs, eventTimeFallback: false }
}

function denseEvents(count: number, notionalUsd = 200_000, candleOpen = BASE_MS): Liq3dBall[] {
  return Array.from({ length: count }, (_, index) =>
    ball(`e-${index}`, notionalUsd, 'long', BASE_MS + index, candleOpen),
  )
}

function feed(pool: BallPool, events: readonly Liq3dBall[], filter = LIQ3D_DISPLAY_FILTER_DEFAULT, until = Infinity): void {
  liq3dFeedPool(pool, events, filter, until)
}

describe('held (over-cap) event accounting on the pool feed path', () => {
  it('counts the overflow when a dense candle is loaded (initial page / history feed)', () => {
    const pool = new BallPool(96)
    feed(pool, denseEvents(120))
    assert.equal(pool.size, 96)
    assert.equal(pool.cappedCount, 24)
  })

  it('counts the overflow for a candle that scrolls into view later (a fresh pool)', () => {
    const laterOpen = BASE_MS + CANDLE_MS
    const pool = new BallPool(96)
    feed(pool, denseEvents(130, 250_000, laterOpen))
    assert.equal(pool.size, 96)
    assert.equal(pool.cappedCount, 34)
  })

  it('applies the display filter before the cap and recounts on a filter rebuild', () => {
    // 150 hidden (below threshold) events plus 120 eligible ones.
    const events = [
      ...Array.from({ length: 150 }, (_, index) => ball(`small-${index}`, 1_000, 'long', BASE_MS + index)),
      ...denseEvents(120).map((entry) => ({ ...entry, id: `big-${entry.id}` })),
    ]
    const threshold: Liq3dDisplayFilter = { minNotionalUsd: 100_000, side: 'both' }
    const filtered = new BallPool(96)
    feed(filtered, events, threshold)
    assert.equal(filtered.size, 96)
    assert.equal(filtered.cappedCount, 24)
    // No hidden small event occupies a slot.
    assert.ok(filtered.balls.every((entry) => entry.id.startsWith('big-')))

    // Redistribute rebuilds a fresh pool from the retained set (lowering the filter).
    const rebuilt = new BallPool(96)
    feed(rebuilt, events, LIQ3D_DISPLAY_FILTER_DEFAULT)
    assert.equal(rebuilt.size, 96)
    assert.equal(rebuilt.cappedCount, 270 - 96)
  })

  it('counts the overflow when a replay pool is refed with all events on stop', () => {
    const events = denseEvents(120)
    const pool = new BallPool(96)
    // Replay fed only what its clock passed; the rest is still held back by time.
    feed(pool, events, LIQ3D_DISPLAY_FILTER_DEFAULT, BASE_MS + 39)
    assert.equal(pool.size, 40)
    assert.equal(pool.cappedCount, 0)
    // stopReplay() feeds the same pool to Infinity: the 96 cap applies and is counted.
    feed(pool, events)
    assert.equal(pool.size, 96)
    assert.equal(pool.cappedCount, 24)
  })

  it('never double-counts a repeated feed of the same event ids', () => {
    const events = denseEvents(120)
    const pool = new BallPool(96)
    feed(pool, events)
    feed(pool, events)
    assert.equal(pool.size, 96)
    assert.equal(pool.cappedCount, 24)
  })

  it('stops counting an event from held once it is evicted from the retained buffer', () => {
    const pool = new BallPool(96)
    feed(pool, denseEvents(120))
    assert.equal(pool.size, 96)
    assert.equal(pool.cappedCount, 24)
    // Evicting a held event removes it from both the retained set and the held count.
    assert.equal(pool.remove('e-100'), false)
    assert.equal(pool.cappedCount, 23)
    // Evicting a drawn event frees a slot but is not itself "held".
    assert.equal(pool.remove('e-0'), true)
    assert.equal(pool.size, 95)
    assert.equal(pool.cappedCount, 23)
  })
})
