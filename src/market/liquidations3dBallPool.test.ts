import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BallPool } from '../liquidations3d/ballPool.ts'
import { liq3dBallFromEvent } from './liquidations3d.ts'
import { parseAggregatedLiquidationEvent } from './aggregatedLiquidations.ts'

const BASE_MS = Date.UTC(2026, 0, 5, 12, 0, 0)

function ball(id: string, notional: number, price = 80_000) {
  const event = parseAggregatedLiquidationEvent({
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: 'long',
    price,
    quantity: notional / price,
    notional,
    time: BASE_MS,
    trade_time: BASE_MS,
    id,
  })
  assert.ok(event)
  return liq3dBallFromEvent(event, '5m')
}

describe('BallPool eviction (scene agrees with the panel buffer)', () => {
  it('removes an evicted event from the pool and its totals', () => {
    const pool = new BallPool(96)
    pool.instant = true
    const first = ball('a', 10_000)
    const second = ball('b', 20_000)
    assert.equal(pool.upsert(first), 'added')
    assert.equal(pool.upsert(second), 'added')
    assert.equal(pool.totalNotional, 30_000)

    assert.equal(pool.remove('a'), true)
    assert.equal(pool.remove('a'), false)
    assert.equal(pool.size, 1)
    assert.equal(pool.totalNotional, 20_000)
    assert.equal(pool.maxNotional, 20_000)
    // The removed ball is gone from the drawn set after one step.
    pool.step(0.016, {
      minX: -20, maxX: 20, minY: -100, maxY: 100, minZ: -18, maxZ: 18,
    }, 0.5, 1, 10, (price) => price - 80_000)
    assert.deepEqual(pool.balls.map((entry) => entry.id), ['b'])
  })

  it('never drops a retained event silently: the cap is counted per distinct id', () => {
    const pool = new BallPool(2)
    assert.equal(pool.upsert(ball('e1', 1_000)), 'added')
    assert.equal(pool.upsert(ball('e2', 1_000)), 'added')
    assert.equal(pool.upsert(ball('e2', 1_000)), 'duplicate')
    assert.equal(pool.upsert(ball('e3', 1_000)), 'capped')
    assert.equal(pool.upsert(ball('e3', 1_000)), 'capped')
    assert.equal(pool.cappedCount, 1)
    assert.equal(pool.size, 2)
  })
})
