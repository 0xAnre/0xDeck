import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LIQ3D_DISPLAY_FILTER_DEFAULT,
  isLiq3dEventEligible,
  liq3dFilterCounts,
  liq3dNoMatchingEventsNotice,
  liq3dPoolEvents,
  normalizeLiq3dDisplayFilter,
  parseLiq3dMinNotionalInput,
} from './liquidations3dFilter.ts'
import type { Liq3dBall } from './liquidations3dTypes.ts'

const BASE_MS = Date.UTC(2026, 0, 5, 12, 0, 0)

function ball(id: string, notionalUsd: number, side: 'long' | 'short', timeMs = BASE_MS): Liq3dBall {
  return {
    candleOpen: BASE_MS,
    id,
    side,
    notionalUsd,
    price: 80_000,
    timeMs,
    eventTimeFallback: false,
  }
}

describe('parseLiq3dMinNotionalInput', () => {
  it('treats empty as no minimum and accepts fractional USD', () => {
    assert.equal(parseLiq3dMinNotionalInput(''), 0)
    assert.equal(parseLiq3dMinNotionalInput('   '), 0)
    assert.equal(parseLiq3dMinNotionalInput('100000'), 100_000)
    assert.equal(parseLiq3dMinNotionalInput('100000.5'), 100_000.5)
    assert.equal(parseLiq3dMinNotionalInput('.5'), 0.5)
    assert.equal(parseLiq3dMinNotionalInput('1,000'), 1000)
  })

  it('falls back to no minimum for invalid, negative or non-finite text', () => {
    assert.equal(parseLiq3dMinNotionalInput('abc'), 0)
    assert.equal(parseLiq3dMinNotionalInput('-5'), 0)
    assert.equal(parseLiq3dMinNotionalInput('NaN'), 0)
    assert.equal(parseLiq3dMinNotionalInput('Infinity'), 0)
  })
})

describe('normalizeLiq3dDisplayFilter', () => {
  it('keeps valid values and repairs invalid ones to the safe default', () => {
    assert.deepEqual(
      normalizeLiq3dDisplayFilter({ minNotionalUsd: 100_000, side: 'long' }),
      { minNotionalUsd: 100_000, side: 'long' },
    )
    assert.deepEqual(
      normalizeLiq3dDisplayFilter({ minNotionalUsd: -1, side: 'bogus' as never }),
      LIQ3D_DISPLAY_FILTER_DEFAULT,
    )
    assert.deepEqual(normalizeLiq3dDisplayFilter(null), LIQ3D_DISPLAY_FILTER_DEFAULT)
  })
})

describe('isLiq3dEventEligible (strictly greater than the minimum)', () => {
  const at100k = { minNotionalUsd: 100_000, side: 'both' as const }

  it('excludes the exact threshold and anything below it, on both sides', () => {
    assert.equal(isLiq3dEventEligible(ball('below', 99_999.99, 'long'), at100k), false)
    assert.equal(isLiq3dEventEligible(ball('below-short', 99_999.99, 'short'), at100k), false)
    assert.equal(isLiq3dEventEligible(ball('equal', 100_000, 'long'), at100k), false)
    assert.equal(isLiq3dEventEligible(ball('equal-short', 100_000, 'short'), at100k), false)
    assert.equal(isLiq3dEventEligible(ball('above', 100_000.01, 'long'), at100k), true)
    assert.equal(isLiq3dEventEligible(ball('above-short', 100_000.01, 'short'), at100k), true)
  })

  it('filters by liquidation side, never by colour or price', () => {
    const longOnly = { minNotionalUsd: 0, side: 'long' as const }
    const shortOnly = { minNotionalUsd: 0, side: 'short' as const }
    assert.equal(isLiq3dEventEligible(ball('l', 5_000, 'long'), longOnly), true)
    assert.equal(isLiq3dEventEligible(ball('s', 5_000, 'short'), longOnly), false)
    assert.equal(isLiq3dEventEligible(ball('s', 5_000, 'short'), shortOnly), true)
    assert.equal(isLiq3dEventEligible(ball('l', 5_000, 'long'), shortOnly), false)
  })

  it('keeps every valid positive event at the default empty/0 + Both filter', () => {
    assert.equal(isLiq3dEventEligible(ball('tiny', 0.01, 'long'), LIQ3D_DISPLAY_FILTER_DEFAULT), true)
    assert.equal(isLiq3dEventEligible(ball('huge', 50_000_000, 'short'), LIQ3D_DISPLAY_FILTER_DEFAULT), true)
    assert.equal(isLiq3dEventEligible(ball('zero', 0, 'long'), LIQ3D_DISPLAY_FILTER_DEFAULT), false)
  })
})

describe('liq3dPoolEvents (96 cap applies after the filter)', () => {
  it('never lets filtered low-notional or opposite-side events occupy pool slots', () => {
    // 150 filtered events (below threshold or wrong side) arrive before 3 eligible ones.
    const events: Liq3dBall[] = []
    for (let index = 0; index < 150; index += 1) {
      events.push(ball(`small-${index}`, 1_000 + index, 'long', BASE_MS + index))
    }
    events.push(ball('big-1', 250_000, 'long', BASE_MS + 200))
    events.push(ball('big-2', 300_000, 'short', BASE_MS + 201))
    events.push(ball('big-3', 400_000, 'long', BASE_MS + 202))
    const filter = { minNotionalUsd: 100_000, side: 'both' as const }
    const pool = liq3dPoolEvents(events, filter, Infinity, 96)
    assert.deepEqual(pool.map((entry) => entry.id), ['big-1', 'big-2', 'big-3'])
  })

  it('caps the eligible list itself when there are more eligible events than slots', () => {
    const events = Array.from({ length: 120 }, (_, index) =>
      ball(`e-${index}`, 200_000, 'long', BASE_MS + index),
    )
    const capped = liq3dPoolEvents(events, { minNotionalUsd: 0, side: 'both' }, Infinity, 96)
    assert.equal(capped.length, 96)
    // Oldest-first, so the newest overflow is what a cap with no eviction would drop.
    assert.equal(capped[0].id, 'e-0')
    assert.equal(capped[95].id, 'e-95')
  })

  it('honours the replay time bound and keeps execution order', () => {
    const events = [
      ball('late', 200_000, 'long', BASE_MS + 3_000),
      ball('early', 200_000, 'long', BASE_MS + 1_000),
      ball('mid', 200_000, 'long', BASE_MS + 2_000),
    ]
    const upToMid = liq3dPoolEvents(events, { minNotionalUsd: 0, side: 'both' }, BASE_MS + 2_000, 96)
    assert.deepEqual(upToMid.map((entry) => entry.id), ['early', 'mid'])
  })
})

describe('liq3dFilterCounts / no-match notice', () => {
  const balls = [
    ball('a', 250_000, 'long'),
    ball('b', 120_000, 'short'),
    ball('c', 5_000, 'long'),
    ball('d', 100_000, 'short'),
  ]

  it('separates displayed and hidden retained events with their notionals', () => {
    const counts = liq3dFilterCounts(balls, { minNotionalUsd: 100_000, side: 'both' })
    assert.equal(counts.retainedEvents, 4)
    assert.equal(counts.eligibleEvents, 2)
    assert.equal(counts.filteredEvents, 2)
    assert.equal(counts.eligibleLong, 1)
    assert.equal(counts.eligibleShort, 1)
    assert.equal(counts.eligibleLongNotionalUsd, 250_000)
    assert.equal(counts.eligibleShortNotionalUsd, 120_000)
    assert.equal(counts.filteredLong, 1)
    assert.equal(counts.filteredShort, 1)
  })

  it('reports a no-matching state only when retained events exist but none show', () => {
    const counts = liq3dFilterCounts(balls, { minNotionalUsd: 1_000_000, side: 'both' })
    assert.equal(counts.eligibleEvents, 0)
    assert.match(
      liq3dNoMatchingEventsNotice(counts, { minNotionalUsd: 1_000_000, side: 'both' }) ?? '',
      /No retained events match the display filter above \$1,000,000/,
    )
    assert.equal(
      liq3dNoMatchingEventsNotice(
        { retainedEvents: 0, eligibleEvents: 0 },
        { minNotionalUsd: 1_000_000, side: 'both' },
      ),
      null,
    )
    assert.equal(
      liq3dNoMatchingEventsNotice(
        { retainedEvents: 4, eligibleEvents: 2 },
        { minNotionalUsd: 0, side: 'both' },
      ),
      null,
    )
  })
})
