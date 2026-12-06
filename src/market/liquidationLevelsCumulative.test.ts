import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  buildLiquidationLevelsCumulativeSeries,
  formatLiquidationLevelsCumulativeUsd,
  formatLiquidationLevelsSymmetricPercent,
  liquidationLevelsCumulativeWidthPx,
  LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION,
  resolveLiquidationLevelsSymmetricReadout,
} from './liquidationLevelsCumulative.ts'
import { createLiquidationLevelsIndex } from './liquidationLevelsIndex.ts'
import {
  buildLiquidationLevelsProfile,
  type LiquidationLevelsProfile,
} from './liquidationLevelsProfileGeometry.ts'
import type {
  LiquidationLevelBook,
  LiquidationLevelPosition,
} from './liquidationLevelsProtocol.ts'

function position(user: string, price: number, size: number): LiquidationLevelPosition {
  return { user, price, size, ts: 1 }
}

function book(positions: LiquidationLevelPosition[]): LiquidationLevelBook {
  return {
    epoch: 'e1',
    seq: 1,
    headTs: 1,
    positions: new Map(positions.map((entry) => [entry.user, entry])),
  }
}

function indexOf(positions: LiquidationLevelPosition[]) {
  const index = createLiquidationLevelsIndex()
  index.replaceBook(book(positions))
  return index
}

function profileOf(
  positions: LiquidationLevelPosition[],
  over: Partial<{ topPrice: number; bottomPrice: number; paneHeight: number }> = {},
): LiquidationLevelsProfile {
  return buildLiquidationLevelsProfile({
    positions,
    topPrice: over.topPrice ?? 220,
    bottomPrice: over.bottomPrice ?? 100,
    paneHeight: over.paneHeight ?? 120,
  })
}

describe('cumulative liquidation accumulation', () => {
  it('is zero at spot, grows outward and includes each row exactly once', () => {
    const positions = [
      position('long-140', 140, 2),
      position('long-120', 120, 1),
      position('long-spot', 150, 1),
      position('short-spot', 150, -1),
      position('short-160', 160, -1),
      position('short-200', 200, -2),
    ]
    const index = indexOf(positions)
    const series = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions),
      index,
      spot: 150,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(series)
    // A level exactly at spot belongs to neither side, so the 150 level is not
    // in either domain even though it still paints as a histogram bar.
    assert.equal(series.longDomainUsd, 280 + 120)
    assert.equal(series.shortDomainUsd, 160 + 400)

    // Rows: 200, 160, 150, 140, 120. The long line starts at zero on the spot
    // row and reaches the full in-side total at the outermost visible row.
    assert.deepEqual(
      series.long.map((point) => [
        point.price,
        point.cumulativeUsd,
        point.fraction,
      ]),
      [
        [150, 0, 0],
        [149.5, 0, 0],
        [139.5, 280, 0.7],
        [119.5, 400, 1],
      ],
    )
    // The short line starts at the full visible total (its outermost row), then
    // drops one row's notional at a time toward spot.
    assert.deepEqual(
      series.short.map((point) => [
        point.price,
        point.cumulativeUsd,
        point.fraction,
      ]),
      [
        [199.5, 560, 1],
        [159.5, 160, 160 / 560],
        [150, 0, 0],
      ],
    )
    for (const point of [...series.long, ...series.short]) {
      assert.ok(point.cumulativeUsd >= 0)
    }
  })

  it('keeps equal-price levels together and out-of-side positions out of the line', () => {
    const positions = [
      position('long-a', 140, 1),
      position('long-b', 140, 2),
      position('long-out-of-side', 200, 4),
      position('short-160', 160, -1),
    ]
    const index = indexOf(positions)
    const series = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions),
      index,
      spot: 150,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(series)
    assert.equal(series.longDomainUsd, 3 * 140)
    assert.equal(series.shortDomainUsd, 160)
    // The long above spot paints a bar but contributes nothing to the short
    // line and nothing to the long line's domain.
    assert.deepEqual(
      series.long.map((point) => point.cumulativeUsd),
      [0, 420],
    )
    // The row above spot also carries the out-of-side long, but only short
    // notional feeds this line, so both visible rows stay at 160 and the line
    // closes on the axis at spot.
    assert.deepEqual(
      series.short.map((point) => point.cumulativeUsd),
      [160, 160, 0],
    )
    assert.equal(
      series.long.some((point) => point.cumulativeUsd < 0),
      false,
    )
  })

  it('returns empty sides for an empty or one-sided book', () => {
    const emptyIndex = createLiquidationLevelsIndex()
    const emptySeries = buildLiquidationLevelsCumulativeSeries({
      profile: buildLiquidationLevelsProfile({
        positions: [],
        topPrice: 200,
        bottomPrice: 100,
        paneHeight: 100,
      }),
      index: emptyIndex,
      spot: 150,
      topPrice: 200,
      bottomPrice: 100,
    })
    assert.ok(emptySeries)
    assert.equal(emptySeries.longDomainUsd, 0)
    assert.equal(emptySeries.shortDomainUsd, 0)
    assert.deepEqual(emptySeries.long, [])
    assert.deepEqual(emptySeries.short, [])

    const longOnly = [position('long', 140, 2)]
    const longSeries = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(longOnly),
      index: indexOf(longOnly),
      spot: 150,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(longSeries)
    assert.equal(longSeries.longDomainUsd, 280)
    assert.deepEqual(longSeries.short, [])
    assert.equal(longSeries.long.length, 2)
    assert.deepEqual(
      longSeries.long.map((point) => point.cumulativeUsd),
      [0, 280],
    )
  })

  it('uses the book-wide baseline when spot is outside the visible band', () => {
    // Spot above the band: an off-band long below the visible window is part of
    // the scale, but the visible line starts at what is inside the band.
    const abovePositions = [
      position('long-visible', 140, 2),
      position('long-below-band', 80, 5),
      position('short-visible', 200, -4),
    ]
    const above = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(abovePositions),
      index: indexOf(abovePositions),
      spot: 250,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(above)
    assert.equal(above.longDomainUsd, 280 + 400)
    assert.equal(above.shortDomainUsd, 0)
    assert.deepEqual(above.short, [])
    assert.equal(
      above.long.find((point) => point.price === 139.5)?.cumulativeUsd,
      280,
    )
    assert.equal(above.long[0].cumulativeUsd, 0)

    // Spot below the band: an off-band short above the window is part of the
    // scale, while the visible line still starts at the in-window total.
    const belowPositions = [
      position('short-visible', 160, -1),
      position('short-far', 200, -2),
      position('short-above-band', 300, -3),
    ]
    const below = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(belowPositions),
      index: indexOf(belowPositions),
      spot: 50,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(below)
    assert.equal(below.shortDomainUsd, 160 + 400 + 900)
    assert.equal(below.longDomainUsd, 0)
    assert.deepEqual(below.long, [])
    // Visible short rows are 200 and 160; the top row's point is the in-window
    // total (the 300 short sits above the visible band).
    assert.deepEqual(
      below.short.map((point) => point.cumulativeUsd),
      [560, 160],
    )
  })

  it('rejects a missing or non-positive spot instead of inventing a line', () => {
    const positions = [position('long', 140, 1)]
    for (const spot of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      assert.equal(
        buildLiquidationLevelsCumulativeSeries({
          profile: profileOf(positions),
          index: indexOf(positions),
          spot,
          topPrice: 220,
          bottomPrice: 100,
        }),
        null,
      )
    }
  })
})

describe('cumulative scale independence', () => {
  it('maps 0 to the axis and the per-side book total to the fixed width', () => {
    const positions = [
      position('long', 140, 2),
      position('short', 180, -1),
    ]
    const series = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions),
      index: indexOf(positions),
      spot: 160,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(series)
    assert.equal(series.long[series.long.length - 1].fraction, 1)
    assert.equal(series.short[0].fraction, 1)
    assert.equal(
      liquidationLevelsCumulativeWidthPx(800),
      800 * LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION,
    )
    assert.equal(liquidationLevelsCumulativeWidthPx(0), 0)
  })

  it('does not read the histogram domain or max-width setting', () => {
    const positions = [
      position('long', 140, 2),
      position('short', 180, -1),
    ]
    const profile = profileOf(positions)
    const index = indexOf(positions)
    const before = buildLiquidationLevelsCumulativeSeries({
      profile,
      index,
      spot: 160,
      topPrice: 220,
      bottomPrice: 100,
    })
    const rescaled: LiquidationLevelsProfile = {
      ...profile,
      domain: profile.domain * 1_000,
      rows: profile.rows.map((row) => ({
        ...row,
        longFraction: 0.001,
        shortFraction: 0.001,
      })),
    }
    const after = buildLiquidationLevelsCumulativeSeries({
      profile: rescaled,
      index,
      spot: 160,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.deepEqual(after, before)
  })
})

describe('symmetric percentage read-out', () => {
  it('pairs an exact mirror with identical magnitude percentages', () => {
    const positions = [
      position('long-90', 90, 1),
      position('long-95', 95, 2),
      position('short-110', 110, -1),
      position('short-112', 112, -2),
    ]
    const readout = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf(positions),
      spot: 100,
      readPriceLow: 89.5,
      readPriceHigh: 90.5,
    })
    assert.ok(readout)
    assert.equal(readout.read.side, 'long')
    assert.equal(readout.read.price, 90)
    assert.equal(readout.read.signedPercent, -0.1)
    assert.equal(readout.read.cumulativeUsd, 90 + 190)
    assert.ok(readout.pair)
    assert.equal(readout.pair.side, 'short')
    assert.equal(readout.pair.price, 110)
    assert.equal(readout.pair.signedPercent, 0.1)
    assert.equal(readout.pair.cumulativeUsd, 110)
    assert.equal(
      Math.abs(readout.read.signedPercent),
      Math.abs(readout.pair.signedPercent),
    )
  })

  it('falls back to the nearest level, preferring the lower price on a tie', () => {
    const tie = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf([
        position('long-90', 90, 1),
        position('short-109', 109, -1),
        position('short-111', 111, -1),
      ]),
      spot: 100,
      readPriceLow: 89.5,
      readPriceHigh: 90.5,
    })
    assert.ok(tie?.pair)
    assert.equal(tie.pair.price, 109)

    const closer = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf([
        position('long-90', 90, 1),
        position('short-108', 108, -1),
        position('short-112', 112, -1),
      ]),
      spot: 100,
      readPriceLow: 89.5,
      readPriceHigh: 90.5,
    })
    assert.ok(closer?.pair)
    assert.equal(closer.pair.price, 108)
  })

  it('uses a paired level outside the visible band and its book-wide cumulative', () => {
    const readout = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf([
        position('long-90', 90, 1),
        position('short-far', 300, -3),
      ]),
      spot: 100,
      readPriceLow: 89.5,
      readPriceHigh: 90.5,
    })
    assert.ok(readout?.pair)
    assert.equal(readout.pair.price, 300)
    assert.equal(readout.pair.cumulativeUsd, 900)
    // The read side still comes from the book-wide long baseline.
    assert.equal(readout.read.cumulativeUsd, 90)
  })

  it('mirrors a read level above spot onto the long side', () => {
    const readout = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf([
        position('long-90', 90, 1),
        position('short-112', 112, -1),
      ]),
      spot: 100,
      readPriceLow: 111.5,
      readPriceHigh: 112.5,
    })
    assert.ok(readout)
    assert.equal(readout.read.side, 'short')
    assert.equal(readout.read.signedPercent, 0.12)
    assert.equal(readout.read.cumulativeUsd, 112)
    assert.ok(readout.pair)
    assert.equal(readout.pair.side, 'long')
    // The nearest long below spot is 90, even though the exact mirror is 88.
    assert.equal(readout.pair.price, 90)
    assert.equal(readout.pair.signedPercent, -0.12)
    assert.equal(readout.pair.cumulativeUsd, 90)
  })

  it('reports no pair for a one-sided book or an exact-spot read', () => {
    const oneSided = resolveLiquidationLevelsSymmetricReadout({
      index: indexOf([position('long-90', 90, 1)]),
      spot: 100,
      readPriceLow: 89.5,
      readPriceHigh: 90.5,
    })
    assert.ok(oneSided)
    assert.equal(oneSided.read.cumulativeUsd, 90)
    assert.equal(oneSided.pair, null)

    assert.equal(
      resolveLiquidationLevelsSymmetricReadout({
        index: indexOf([position('long-90', 90, 1)]),
        spot: 100,
        readPriceLow: 99.5,
        readPriceHigh: 100.5,
      }),
      null,
    )
  })
})

describe('cumulative formatting', () => {
  it('formats compact USD and signed one-decimal percentages', () => {
    assert.equal(formatLiquidationLevelsCumulativeUsd(0), '$0')
    assert.equal(formatLiquidationLevelsCumulativeUsd(295_400_000), '$295.4M')
    assert.equal(formatLiquidationLevelsCumulativeUsd(1_200_000_000), '$1.2B')
    assert.equal(formatLiquidationLevelsCumulativeUsd(1_250), '$1.3K')
    assert.equal(formatLiquidationLevelsSymmetricPercent(-0.034), '−3.4 %')
    assert.equal(formatLiquidationLevelsSymmetricPercent(0.034), '+3.4 %')
  })
})
