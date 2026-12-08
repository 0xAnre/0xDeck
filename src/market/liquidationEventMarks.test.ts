import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LIQUIDATION_EVENT_MARK_HIT_TARGET_PX,
  LIQUIDATION_EVENT_MARK_MIN_LABEL_BAR_SPACING_PX,
  buildLiquidationEventMarks,
  describeLiquidationEventMarkScale,
  formatLiquidationEventMarkNotional,
  hitTestLiquidationEventMark,
  liquidationEventMarkHitReachBars,
  liquidationEventMarkHitTarget,
  liquidationEventMarkLengthFactor,
  liquidationEventMarkLogDecades,
  liquidationEventMarkOpacity,
  liquidationEventMarkOpacityPercent,
  liquidationEventMarkPrefilterWindowMs,
  liquidationEventMarkSizeClass,
  liquidationEventMarkThicknessPx,
  type LiquidationEventMarkCandle,
} from './liquidationEventMarks.ts'
import { sliceLiquidationEventMarkEvents } from './liquidationEventMarksSeriesPrimitive.ts'
import { DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS } from './liquidationEventMarksSettings.ts'
import type {
  AggregatedLiquidationEvent,
  LiquidationSide,
} from './aggregatedLiquidations.ts'

const T0 = 1_700_000_000
const MINUTE = 60
const THRESHOLD = 100_000
const PLOT_WIDTH = 220
const BAR_SPACING = 20
const BOTTOM_PRICE = 100
const TOP_PRICE = 200
const PANE_HEIGHT = 400

function priceToY(price: number): number {
  return ((TOP_PRICE - price) / (TOP_PRICE - BOTTOM_PRICE)) * PANE_HEIGHT
}

function timeToX(time: number): number {
  return 20 + ((time - T0) / MINUTE) * BAR_SPACING
}

function candle(
  index: number,
  low: number,
  high: number,
  open = (low + high) / 2,
  close = (low + high) / 2,
): LiquidationEventMarkCandle {
  return { time: T0 + index * MINUTE, open, high, low, close }
}

let eventSequence = 0

function event(
  side: LiquidationSide,
  notional: number,
  tradeTimeSeconds: number,
  price: number,
): AggregatedLiquidationEvent {
  eventSequence += 1
  return {
    id: `event-${eventSequence}`,
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side,
    price,
    quantity: notional / price,
    notional,
    time: (tradeTimeSeconds + 1) * 1000,
    tradeTime: tradeTimeSeconds * 1000,
  }
}

function build(
  events: readonly AggregatedLiquidationEvent[],
  candles: readonly LiquidationEventMarkCandle[],
  settings: Partial<typeof DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS> = {},
  options: { barSpacing?: number; plotWidth?: number } = {},
) {
  return buildLiquidationEventMarks({
    events,
    candles,
    settings: { ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS, ...settings },
    intervalDurationSeconds: MINUTE,
    barSpacing: options.barSpacing ?? BAR_SPACING,
    plotWidth: options.plotWidth ?? PLOT_WIDTH,
    priceToY,
    timeToX,
  })
}

describe('liquidation event mark scale mapping', () => {
  it('anchors length, thickness and opacity at the threshold (1x)', () => {
    assert.equal(liquidationEventMarkLogDecades(THRESHOLD, THRESHOLD), 0)
    assert.equal(liquidationEventMarkLengthFactor(THRESHOLD, THRESHOLD), 0.25)
    assert.equal(liquidationEventMarkThicknessPx(THRESHOLD, THRESHOLD), 2)
    assert.equal(liquidationEventMarkOpacity(THRESHOLD, THRESHOLD), 0.55)
    assert.equal(liquidationEventMarkOpacityPercent(THRESHOLD, THRESHOLD), 55)
  })

  it('maps 3x, 10x and 100x threshold through the same two-decade log scale', () => {
    const three = liquidationEventMarkLogDecades(3 * THRESHOLD, THRESHOLD)
    assert.ok(Math.abs(three - Math.log10(3)) < 1e-12)
    assert.ok(
      Math.abs(
        liquidationEventMarkLengthFactor(3 * THRESHOLD, THRESHOLD) -
          (0.25 + (1.25 * Math.log10(3)) / 2),
      ) < 1e-12,
    )
    assert.ok(
      Math.abs(
        liquidationEventMarkThicknessPx(3 * THRESHOLD, THRESHOLD) -
          (2 + 2 * Math.log10(3)),
      ) < 1e-12,
    )
    assert.equal(
      liquidationEventMarkOpacityPercent(3 * THRESHOLD, THRESHOLD),
      Math.round((0.55 + 0.22 * Math.log10(3)) * 100),
    )

    assert.equal(liquidationEventMarkLengthFactor(10 * THRESHOLD, THRESHOLD), 0.875)
    assert.equal(liquidationEventMarkThicknessPx(10 * THRESHOLD, THRESHOLD), 4)
    assert.equal(liquidationEventMarkOpacityPercent(10 * THRESHOLD, THRESHOLD), 77)

    assert.equal(liquidationEventMarkLengthFactor(100 * THRESHOLD, THRESHOLD), 1.5)
    assert.equal(liquidationEventMarkThicknessPx(100 * THRESHOLD, THRESHOLD), 6)
    assert.equal(liquidationEventMarkOpacityPercent(100 * THRESHOLD, THRESHOLD), 99)
  })

  it('clamps both ends of the two-decade scale', () => {
    assert.equal(
      liquidationEventMarkLengthFactor(1_000 * THRESHOLD, THRESHOLD),
      1.5,
    )
    assert.equal(
      liquidationEventMarkThicknessPx(1_000 * THRESHOLD, THRESHOLD),
      6,
    )
    assert.equal(
      liquidationEventMarkOpacityPercent(1_000 * THRESHOLD, THRESHOLD),
      100,
    )
    // A degenerate threshold/notional pair never produces NaN geometry.
    assert.equal(liquidationEventMarkLogDecades(THRESHOLD, 0), 0)
    assert.equal(liquidationEventMarkLengthFactor(Number.NaN, THRESHOLD), 0.25)
    assert.equal(liquidationEventMarkThicknessPx(-1, THRESHOLD), 2)
  })

  it('never grows past 1.5 candle widths or 6 px thickness', () => {
    for (const ratio of [1, 2, 3, 9.9, 10, 30, 99, 100, 1_000, 1e9]) {
      const length = liquidationEventMarkLengthFactor(ratio * THRESHOLD, THRESHOLD)
      const thickness = liquidationEventMarkThicknessPx(ratio * THRESHOLD, THRESHOLD)
      assert.ok(length >= 0.25 && length <= 1.5)
      assert.ok(thickness >= 2 && thickness <= 6)
    }
  })

  it('reports the size class from the same log anchor', () => {
    assert.equal(liquidationEventMarkSizeClass(THRESHOLD, THRESHOLD), 'S')
    assert.equal(liquidationEventMarkSizeClass(3 * THRESHOLD, THRESHOLD), 'M')
    assert.equal(liquidationEventMarkSizeClass(10 * THRESHOLD, THRESHOLD), 'L')
    assert.equal(liquidationEventMarkSizeClass(30 * THRESHOLD, THRESHOLD), 'XL')
  })
})

describe('liquidation event mark filters', () => {
  it('draws an event exactly at the threshold and excludes one below it', () => {
    const at = event('long', THRESHOLD, T0 + 30, 150)
    const below = event('long', THRESHOLD - 1, T0 + 31, 151)
    const marks = build([below, at], [candle(0, 100, 200)])
    assert.equal(marks.length, 1)
    assert.equal(marks[0].eventId, at.id)
    assert.equal(marks[0].notionalUsd, THRESHOLD)
  })

  it('applies the long and short toggles independently', () => {
    const long = event('long', 200_000, T0 + 30, 140)
    const short = event('short', 200_000, T0 + 31, 160)
    const candles = [candle(0, 100, 200)]

    assert.deepEqual(
      build([long, short], candles, { showLong: true, showShort: true }).map(
        (mark) => mark.side,
      ),
      ['long', 'short'],
    )
    assert.deepEqual(
      build([long, short], candles, { showLong: true, showShort: false }).map(
        (mark) => mark.side,
      ),
      ['long'],
    )
    assert.deepEqual(
      build([long, short], candles, { showLong: false, showShort: true }).map(
        (mark) => mark.side,
      ),
      ['short'],
    )
    assert.deepEqual(
      build([long, short], candles, { showLong: false, showShort: false }),
      [],
    )
  })

  it('draws one independent mark per event, including two in one candle', () => {
    const first = event('long', 200_000, T0 + 10, 140)
    const second = event('short', 300_000, T0 + 20, 150)
    const marks = build([first, second], [candle(0, 100, 200)])
    assert.equal(marks.length, 2)
    assert.deepEqual(
      marks.map((mark) => mark.eventId),
      [first.id, second.id],
    )
  })
})

describe('liquidation event mark candle membership and raw-price placement', () => {
  it('assigns each event to the candle that contains its trade time', () => {
    const candles = [candle(0, 100, 200), candle(1, 110, 190), candle(2, 120, 180)]
    const marks = build(
      [
        event('long', 200_000, T0 + 30, 150),
        event('long', 200_000, T0 + MINUTE + 30, 150),
        event('long', 200_000, T0 + 2 * MINUTE + 59, 150),
      ],
      candles,
    )
    assert.deepEqual(
      marks.map((mark) => mark.candleTime),
      [T0, T0 + MINUTE, T0 + 2 * MINUTE],
    )
  })

  it('places an event on the candle boundary into the later candle', () => {
    const candles = [candle(0, 100, 200), candle(1, 110, 190)]
    const marks = build([event('long', 200_000, T0 + MINUTE, 150)], candles)
    assert.equal(marks.length, 1)
    assert.equal(marks[0].candleTime, T0 + MINUTE)
  })

  it('draws the raw execution price, never clamped into the candle band (Issue #301)', () => {
    const candles = [candle(0, 100, 200)]
    const above = build([event('long', 200_000, T0 + 10, 250)], candles)[0]
    const below = build([event('long', 200_000, T0 + 10, 50)], candles)[0]
    const inside = build([event('long', 200_000, T0 + 10, 150)], candles)[0]

    // The mark keeps the Binance execution price even when it falls outside the
    // containing candle's `low…high` band: on a Hyperliquid chart the venues'
    // basis can put it there, and clamping would report a price that never traded.
    assert.equal(above.executionPrice, 250)
    assert.equal(above.y, priceToY(250))
    assert.notEqual(above.y, priceToY(200))
    assert.equal(below.executionPrice, 50)
    assert.equal(below.y, priceToY(50))
    assert.notEqual(below.y, priceToY(100))
    assert.equal(inside.executionPrice, 150)
    assert.equal(inside.y, priceToY(150))
    // The candle assignment is unchanged: the mark is still inside its own candle.
    assert.deepEqual(
      [above.candleTime, below.candleTime, inside.candleTime],
      [T0, T0, T0],
    )
  })

  it('places the same Binance event identically on either chart exchange', () => {
    // Placement is chart-exchange-free by construction: the mark's price is the
    // event's own price and its x is the containing candle's centre on the
    // current time scale. Only the candle band (a chart property) differs, and the
    // mark must not follow it.
    const binanceCandles = [candle(0, 100, 200)]
    const hyperliquidCandles = [candle(0, 101.5, 198.5)]
    const binanceMark = build([event('long', 200_000, T0 + 10, 205)], binanceCandles)[0]
    const hyperliquidMark = build(
      [event('long', 200_000, T0 + 10, 205)],
      hyperliquidCandles,
    )[0]

    assert.equal(binanceMark.executionPrice, 205)
    assert.equal(hyperliquidMark.executionPrice, 205)
    assert.equal(binanceMark.y, priceToY(205))
    assert.equal(hyperliquidMark.y, priceToY(205))
    assert.equal(binanceMark.centerX, hyperliquidMark.centerX)
    // Outside the Hyperliquid candle's band and still drawn there.
    assert.ok(hyperliquidMark.y < priceToY(198.5))
  })

  it('never draws an event outside the loaded candle range or with bad geometry', () => {
    const candles = [candle(0, 100, 200)]
    const marks = build(
      [
        event('long', 200_000, T0 + MINUTE, 150),
        event('long', 200_000, T0 - MINUTE, 150),
        event('long', 200_000, T0 + 10, Number.NaN),
        event('long', 200_000, T0 + 10, 0),
      ],
      candles,
    )
    assert.deepEqual(marks, [])
  })

  it('resolves the candle centre once per candle and keeps identical coordinates', () => {
    const candles = Array.from({ length: 60 }, (_, index) =>
      candle(index, 100, 200),
    )
    const events: AggregatedLiquidationEvent[] = []
    for (const current of candles) {
      for (let offset = 0; offset < 100; offset += 1) {
        // Ascending inside the candle, so the scan never restarts.
        events.push(event('long', 200_000, current.time + offset / 2, 150))
      }
    }

    let calls = 0
    const marks = buildLiquidationEventMarks({
      events,
      candles,
      settings: {
        ...DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
        // Labels off, so only the event loop converts a time to x.
        labelThresholdUsd: Number.POSITIVE_INFINITY,
      },
      intervalDurationSeconds: MINUTE,
      barSpacing: BAR_SPACING,
      // Wide enough that all 60 candles pass the on-plot rejection.
      plotWidth: 2_000,
      priceToY,
      timeToX: (time) => {
        calls += 1
        return timeToX(time)
      },
    })

    assert.equal(marks.length, events.length)
    // One conversion per candle, not one per event.
    assert.equal(calls, candles.length)
    // Byte-identical coordinates to a per-event conversion.
    assert.deepEqual(
      marks.map((mark) => mark.centerX),
      events.map((item) => {
        const index = Math.floor((item.tradeTime / 1000 - T0) / MINUTE)
        return timeToX(candles[index].time)
      }),
    )
  })

  it('draws a mark at its own event time, never at the candle open price', () => {
    const candles = [candle(0, 100, 200, 120, 180)]
    const mark = build([event('short', 200_000, T0 + 30, 105)], candles)[0]
    assert.equal(mark.executionPrice, 105)
    assert.equal(mark.y, priceToY(105))
    assert.notEqual(mark.y, priceToY(120))
  })
})

describe('liquidation event mark labels', () => {
  const candles = [candle(0, 100, 200), candle(1, 100, 200), candle(2, 100, 200)]

  it('labels only events at or above the label threshold', () => {
    const marks = build(
      [
        event('long', 6_000_000, T0 + 10, 120),
        event('long', 5_000_000, T0 + MINUTE + 10, 150),
        event('long', 4_999_999, T0 + 2 * MINUTE + 10, 180),
      ],
      candles,
      { labelThresholdUsd: 5_000_000 },
    )
    assert.deepEqual(
      marks.map((mark) => mark.label?.text ?? null),
      ['$6M', '$5M', null],
    )
  })

  it('labels every drawn mark when the threshold is zero', () => {
    const marks = build(
      [
        event('long', 100_000, T0 + 10, 120),
        event('long', 100_000, T0 + MINUTE + 10, 150),
        event('long', 100_000, T0 + 2 * MINUTE + 10, 180),
      ],
      candles,
      { labelThresholdUsd: 0 },
    )
    assert.deepEqual(
      marks.map((mark) => mark.label?.text ?? null),
      ['$100k', '$100k', '$100k'],
    )
  })

  it('falls back to the below slot when the right-above label collides', () => {
    const marks = build(
      [
        event('long', 100_000, T0 + 10, 150),
        event('long', 100_000, T0 + MINUTE + 10, 150),
      ],
      [candle(0, 100, 200), candle(1, 100, 200)],
      { labelThresholdUsd: 100_000 },
    )
    assert.equal(marks.length, 2)
    assert.ok(marks[0].label)
    assert.ok(marks[1].label)
    assert.equal(marks[0].label?.align, 'left')
    assert.ok(marks[0].label!.y < marks[0].y)
    // Same row one candle to the right: the right-above slot is taken, so the
    // second label uses the right-below slot instead of overprinting.
    assert.equal(marks[1].label?.align, 'left')
    assert.ok(marks[1].label!.y > marks[1].y)
  })

  it('drops only the label when every slot collides with a candle body', () => {
    const marks = build(
      [event('long', 100_000, T0 + 10, 150)],
      [
        candle(0, 100, 200, 150, 150),
        // A tall neighbouring body covers both right-hand label slots.
        candle(1, 100, 200, 160, 140),
      ],
      { labelThresholdUsd: 100_000 },
    )
    assert.equal(marks.length, 1)
    assert.equal(marks[0].label, null)
  })

  it('drops only the label when every slot is clipped by the plot edge', () => {
    const marks = build(
      [event('long', 100_000, T0 + 10, 150)],
      [candle(0, 100, 200)],
      { labelThresholdUsd: 100_000 },
      { plotWidth: 40 },
    )
    assert.equal(marks.length, 1)
    assert.equal(marks[0].label, null)
  })

  it('suppresses persistent labels below the minimum legible bar spacing', () => {
    const marks = build(
      [event('long', 6_000_000, T0 + 10, 150)],
      [candle(0, 100, 200)],
      { labelThresholdUsd: 100_000 },
      { barSpacing: LIQUIDATION_EVENT_MARK_MIN_LABEL_BAR_SPACING_PX - 1 },
    )
    assert.equal(marks.length, 1)
    assert.equal(marks[0].label, null)
  })

  it('keeps marks when the visible range has no candles or bad spacing', () => {
    assert.deepEqual(build([event('long', 200_000, T0, 150)], []), [])
    assert.deepEqual(
      build([event('long', 200_000, T0, 150)], [candle(0, 100, 200)], {}, { barSpacing: 0 }),
      [],
    )
    assert.deepEqual(
      build([event('long', 200_000, T0, 150)], [candle(0, 100, 200)], {}, { plotWidth: 0 }),
      [],
    )
  })
})

describe('liquidation event mark hover and text helpers', () => {
  it('hits the top-most painted mark and ignores empty space', () => {
    const first = event('long', 200_000, T0 + 10, 150)
    const second = event('short', 900_000, T0 + 11, 150)
    const marks = build([first, second], [candle(0, 100, 200)])
    assert.equal(marks.length, 2)
    const top = marks[marks.length - 1]
    assert.equal(hitTestLiquidationEventMark(marks, top.centerX, top.y)?.eventId, top.eventId)
    assert.equal(hitTestLiquidationEventMark(marks, 1_000, 1_000), null)

    const near = hitTestLiquidationEventMark(
      marks,
      top.centerX,
      top.y + top.thicknessPx / 2 + 1,
      2,
    )
    assert.equal(near?.eventId, top.eventId)
    assert.equal(
      hitTestLiquidationEventMark(
        marks,
        top.centerX,
        top.y + top.thicknessPx / 2 + 10,
        2,
      ),
      null,
    )
  })

  it('gives a sub-pixel mark a pointer target independent of its paint', () => {
    // 2 px bar spacing: the mark paints sub-pixel wide and ~2 px tall, which is
    // exactly the default-1m case the readout has to stay reachable in.
    const marks = buildLiquidationEventMarks({
      events: [event('long', 120_000, T0 + 10, 150)],
      candles: [candle(0, 100, 200)],
      settings: DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
      intervalDurationSeconds: MINUTE,
      barSpacing: 2,
      plotWidth: PLOT_WIDTH,
      priceToY,
      timeToX: (time) => 40 + ((time - T0) / MINUTE) * 2,
    })
    assert.equal(marks.length, 1)
    const mark = marks[0]
    assert.ok(mark.lengthPx < 1)
    assert.ok(mark.thicknessPx < LIQUIDATION_EVENT_MARK_HIT_TARGET_PX)

    const target = liquidationEventMarkHitTarget(mark)
    assert.ok(target.right - target.left >= LIQUIDATION_EVENT_MARK_HIT_TARGET_PX)
    assert.ok(target.bottom - target.top >= LIQUIDATION_EVENT_MARK_HIT_TARGET_PX)

    // Beyond the painted rect (and the 2 px tolerance), still inside the target.
    assert.equal(hitTestLiquidationEventMark(marks, mark.centerX + 4, mark.y)?.eventId, mark.eventId)
    assert.equal(hitTestLiquidationEventMark(marks, mark.centerX, mark.y - 4)?.eventId, mark.eventId)
    // Outside the target: the crosshair and the candles stay untouched.
    assert.equal(hitTestLiquidationEventMark(marks, mark.centerX + 6, mark.y), null)
    assert.equal(hitTestLiquidationEventMark(marks, mark.centerX, mark.y - 6), null)
  })

  it('resolves the nearest mark when targets overlap and ties to the top-most', () => {
    // Two candles two pixels apart: their 10 px targets overlap heavily.
    const marks = buildLiquidationEventMarks({
      events: [event('long', 120_000, T0 + 10, 150), event('short', 200_000, T0 + 70, 150)],
      candles: [candle(0, 100, 200), candle(1, 100, 200)],
      settings: DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
      intervalDurationSeconds: MINUTE,
      barSpacing: 2,
      plotWidth: PLOT_WIDTH,
      priceToY,
      timeToX: (time) => 40 + ((time - T0) / MINUTE) * 2,
    })
    assert.equal(marks.length, 2)
    const [first, second] = marks
    assert.equal(second.centerX - first.centerX, 2)

    assert.equal(hitTestLiquidationEventMark(marks, first.centerX, first.y)?.eventId, first.eventId)
    assert.equal(hitTestLiquidationEventMark(marks, second.centerX, second.y)?.eventId, second.eventId)
    // Half a pixel from one and 1.5 px from the other: the nearer rect wins.
    assert.equal(hitTestLiquidationEventMark(marks, first.centerX + 0.5, first.y)?.eventId, first.eventId)
    assert.equal(hitTestLiquidationEventMark(marks, second.centerX - 0.5, second.y)?.eventId, second.eventId)
    // Exactly between the two = exact tie: the last drawn (top-most) mark.
    assert.equal(hitTestLiquidationEventMark(marks, first.centerX + 1, first.y)?.eventId, second.eventId)
    // Outside both targets (5 px half-width), nothing is stolen from the chart.
    assert.equal(hitTestLiquidationEventMark(marks, first.centerX - 9, first.y), null)
  })

  it('keeps the crosshair pre-filter reach consistent with the target', () => {
    // The reach is the target half-width in bars, rounded up.
    assert.equal(liquidationEventMarkHitReachBars(2), 3)
    assert.equal(liquidationEventMarkHitReachBars(20), 1)
    assert.equal(liquidationEventMarkHitReachBars(0.5), 10)
    assert.equal(liquidationEventMarkHitReachBars(0), 0)
    assert.equal(liquidationEventMarkHitReachBars(Number.NaN), 0)
    for (const spacing of [0.4, 0.58, 1, 2, 3, 9, 20, 60]) {
      const reach = liquidationEventMarkHitReachBars(spacing)
      const maxPaintedHalf = (spacing * 1.5) / 2
      const halfTarget = Math.max(maxPaintedHalf + 2, LIQUIDATION_EVENT_MARK_HIT_TARGET_PX / 2)
      assert.ok(reach * spacing >= halfTarget, `reach for ${spacing} px/bar covers its target`)
    }
  })

  it('restarts the candle scan when the caller order regresses', () => {
    const late = event('short', 200_000, T0 + 130, 150)
    const early = event('long', 120_000, T0 + 10, 150)
    const marks = build([late, early], [candle(0, 100, 200), candle(1, 100, 200), candle(2, 100, 200)])
    assert.equal(marks.length, 2)
    assert.deepEqual(
      marks.map((mark) => mark.candleTime).sort((a, b) => a - b),
      [T0, T0 + 2 * MINUTE],
    )
  })

  it('formats compact notionals and the hover scale description', () => {
    assert.equal(formatLiquidationEventMarkNotional(6_200_000), '$6.2M')
    assert.equal(formatLiquidationEventMarkNotional(100_000), '$100k')
    assert.equal(formatLiquidationEventMarkNotional(999), '$999')
    assert.equal(formatLiquidationEventMarkNotional(1_000_000_000), '$1B')
    assert.equal(formatLiquidationEventMarkNotional(Number.NaN), '$0')

    const mark = build([event('long', 6_000_000, T0 + 10, 150)], [candle(0, 100, 200)])[0]
    const description = describeLiquidationEventMarkScale(mark)
    assert.equal(description, 'XL · ×1.36 candle · 5.6 px · 94%')
  })
})

/** ≈ the default 1 m zoom the review measured: a mark paints ~0.75 px wide. */
const PREFILTER_BAR_SPACING = 3
const PLOT_LEFT = 20

/**
 * Mirrors the panel's crosshair effect: the pointer resolves to the candle open
 * under it (`param.time`), then the pre-filter slices the buffer for that candle.
 * `legacy` re-implements the pre-R7 arithmetic (a bar count added to seconds) so
 * a test can prove it would have failed before the interval conversion.
 */
function panelPrefilter(
  events: readonly AggregatedLiquidationEvent[],
  pointerX: number,
  options: {
    barSpacing?: number
    intervalSeconds?: number
    legacy?: boolean
  } = {},
): AggregatedLiquidationEvent[] {
  const spacing = options.barSpacing ?? PREFILTER_BAR_SPACING
  const interval = options.intervalSeconds ?? MINUTE
  const rawTime = T0 + ((pointerX - PLOT_LEFT) / spacing) * interval
  // `coordinateToTime` reports `ceil(coordinateToFloatIndex(x))`, so the candle
  // under the pointer snaps forward; model the library with `Math.ceil`.
  const referenceTimeSeconds = T0 + Math.ceil((rawTime - T0) / interval) * interval
  if (options.legacy === true) {
    const reachBars = liquidationEventMarkHitReachBars(spacing)
    return sliceLiquidationEventMarkEvents(
      events,
      (referenceTimeSeconds - 2 - reachBars) * 1000,
      (referenceTimeSeconds + 3 + reachBars) * 1000 + interval * 1000,
    )
  }
  const { fromMs, toMs } = liquidationEventMarkPrefilterWindowMs({
    referenceTimeSeconds,
    barSpacing: spacing,
    intervalSeconds: interval,
  })
  return sliceLiquidationEventMarkEvents(events, fromMs, toMs)
}

/** Marks for a 21-candle 1 m window at the default-zoom bar spacing. */
function plotMarks(
  events: readonly AggregatedLiquidationEvent[],
  options: { barSpacing?: number } = {},
) {
  const spacing = options.barSpacing ?? PREFILTER_BAR_SPACING
  return buildLiquidationEventMarks({
    events,
    candles: Array.from({ length: 21 }, (_, index) => candle(index, 100, 200)),
    settings: DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
    intervalDurationSeconds: MINUTE,
    barSpacing: spacing,
    plotWidth: PLOT_WIDTH,
    priceToY,
    timeToX: (time) => PLOT_LEFT + ((time - T0) / MINUTE) * spacing,
  })
}

describe('liquidation event mark crosshair pre-filter', () => {
  it('converts the pointer reach from bars to seconds with the candle interval', () => {
    const reference = T0 + 10 * MINUTE
    const reachBars = liquidationEventMarkHitReachBars(PREFILTER_BAR_SPACING)
    // 3 px bar spacing: the 10 px target reaches 2 bars each way.
    assert.equal(reachBars, 2)
    for (const interval of [MINUTE, 5 * MINUTE, 3600]) {
      const { fromMs, toMs } = liquidationEventMarkPrefilterWindowMs({
        referenceTimeSeconds: reference,
        barSpacing: PREFILTER_BAR_SPACING,
        intervalSeconds: interval,
      })
      // ±2/+3 candles, plus the reach in seconds, plus one interval of tail.
      assert.equal(fromMs, (reference - 2 * interval - reachBars * interval) * 1000)
      assert.equal(
        toMs,
        (reference + 3 * interval + reachBars * interval + interval) * 1000,
      )
      // Each side widens by reachBars × intervalSeconds — 120 s at 1 m, not the
      // ≈ 2 s the bug produced by adding the bar count to a seconds value.
      assert.equal(reference * 1000 - fromMs, (2 + reachBars) * interval * 1000)
      assert.equal(toMs - reference * 1000, (3 + reachBars + 1) * interval * 1000)
    }
    const oneMinute = liquidationEventMarkPrefilterWindowMs({
      referenceTimeSeconds: reference,
      barSpacing: PREFILTER_BAR_SPACING,
      intervalSeconds: MINUTE,
    })
    assert.ok(reference * 1000 - oneMinute.fromMs >= 120_000)
    assert.ok(oneMinute.toMs - reference * 1000 >= 120_000)
  })

  it('collapses to an empty window for an unusable interval or reference time', () => {
    for (const intervalSeconds of [0, -60, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { fromMs, toMs } = liquidationEventMarkPrefilterWindowMs({
        referenceTimeSeconds: T0,
        barSpacing: PREFILTER_BAR_SPACING,
        intervalSeconds,
      })
      assert.ok(toMs <= fromMs, `interval ${intervalSeconds} yields no window`)
    }
    const { fromMs, toMs } = liquidationEventMarkPrefilterWindowMs({
      referenceTimeSeconds: Number.NaN,
      barSpacing: PREFILTER_BAR_SPACING,
      intervalSeconds: MINUTE,
    })
    assert.ok(toMs <= fromMs)
  })

  it('answers an isolated mark across its whole 10 px target at the default zoom', () => {
    // One event in the whole buffer: the reviewer's quiet $114,863-scale window.
    // Before the conversion the pre-filter emptied right of the mark, so the
    // right half of the documented target silently did nothing.
    const events = [event('short', 114_863, T0 + 4 * MINUTE + 29, 150)]
    const marks = plotMarks(events)
    assert.equal(marks.length, 1)
    const mark = marks[0]
    assert.ok(mark.thicknessPx < LIQUIDATION_EVENT_MARK_HIT_TARGET_PX)

    // 7×7 over ±12 px (step 4) = 49 probes: the review's coarse grid.
    const grid = [-12, -8, -4, 0, 4, 8, 12]
    let gridHits = 0
    for (const dx of grid) {
      for (const dy of grid) {
        const hit = hitTestLiquidationEventMark(marks, mark.centerX + dx, mark.y + dy)
        if (hit === null) continue
        // The pre-filter is a superset of the target: it may keep events the
        // target rejects, never drop one it accepts.
        const near = panelPrefilter(events, mark.centerX + dx)
        assert.ok(near.length > 0, `pre-filter keeps the mark at dx ${dx}, dy ${dy}`)
        assert.equal(near[0].id, events[0].id)
        gridHits += 1
      }
    }
    // 3 of 7 columns (−4, 0, +4) × 3 rows = 9 of 49: a square target, not a half.
    assert.equal(gridHits, 9)

    // 9×9 at 1 px offsets −4…+4 = 81 probes, every one inside the target.
    let denseHits = 0
    for (let dx = -4; dx <= 4; dx += 1) {
      for (let dy = -4; dy <= 4; dy += 1) {
        assert.equal(
          hitTestLiquidationEventMark(marks, mark.centerX + dx, mark.y + dy)?.eventId,
          mark.eventId,
          `dense probe dx ${dx}, dy ${dy}`,
        )
        assert.equal(panelPrefilter(events, mark.centerX + dx).length, 1)
        denseHits += 1
      }
    }
    assert.equal(denseHits, 81)

    // 1 px x extent sweep: the target is 11 px wide (−5…+5) and every accepted
    // point keeps the event.
    for (let dx = -8; dx <= 8; dx += 1) {
      const hit = hitTestLiquidationEventMark(marks, mark.centerX + dx, mark.y)
      assert.equal(hit !== null, Math.abs(dx) <= 5, `x extent at dx ${dx}`)
      if (hit !== null) {
        assert.ok(panelPrefilter(events, mark.centerX + dx).length > 0)
      }
    }
    // 1 px y extent sweep: the target is 10 px tall, nothing wider.
    for (let dy = -8; dy <= 8; dy += 1) {
      assert.equal(
        hitTestLiquidationEventMark(marks, mark.centerX, mark.y + dy) !== null,
        Math.abs(dy) <= LIQUIDATION_EVENT_MARK_HIT_TARGET_PX / 2,
        `y extent at dy ${dy}`,
      )
    }
  })

  it('keeps an event that lands late in candle T while the pointer is early in T+1', () => {
    const events = [event('short', 180_000, T0 + 10 * MINUTE + 59, 150)]
    const marks = plotMarks(events)
    const mark = marks[0]
    // 2 s into the next candle: 0.15 px right of the mark's own x.
    const pointerX = PLOT_LEFT + ((11 * MINUTE + 2) / MINUTE) * PREFILTER_BAR_SPACING
    assert.equal(
      hitTestLiquidationEventMark(marks, pointerX, mark.y)?.eventId,
      mark.eventId,
    )
    assert.equal(panelPrefilter(events, pointerX).length, 1)
    // The same window from the snapped candle open the panel receives.
    const window = liquidationEventMarkPrefilterWindowMs({
      referenceTimeSeconds: T0 + 11 * MINUTE,
      barSpacing: PREFILTER_BAR_SPACING,
      intervalSeconds: MINUTE,
    })
    assert.ok(events[0].tradeTime >= window.fromMs)
    assert.ok(events[0].tradeTime <= window.toMs)
  })

  it('keeps a one-event buffer at every probe offset its target accepts', () => {
    // The exact regression the review asked for: one event per probe, pointer
    // offsets −5…+5 px, event seconds across the candle. Every accepted offset
    // must survive the pre-filter, and the legacy arithmetic must drop at least
    // one of them — otherwise this test would not reproduce R7.
    for (const second of [0, 15, 30, 45, 59]) {
      const events = [event('long', 250_000, T0 + 10 * MINUTE + second, 150)]
      const marks = plotMarks(events)
      assert.equal(marks.length, 1, `event at second ${second} paints one mark`)
      const mark = marks[0]
      let accepted = 0
      let legacyDropped = 0
      for (let offset = -5; offset <= 5; offset += 1) {
        const pointerX = mark.centerX + offset
        assert.equal(
          hitTestLiquidationEventMark(marks, pointerX, mark.y)?.eventId,
          mark.eventId,
          `second ${second}, offset ${offset} is inside the target`,
        )
        accepted += 1
        assert.equal(
          panelPrefilter(events, pointerX).length,
          1,
          `second ${second}, offset ${offset} survives the pre-filter`,
        )
        if (panelPrefilter(events, pointerX, { legacy: true }).length === 0) {
          legacyDropped += 1
        }
      }
      assert.equal(accepted, 11)
      assert.ok(
        legacyDropped > 0,
        `second ${second} must reproduce the legacy drop inside the target`,
      )
    }
  })
})
