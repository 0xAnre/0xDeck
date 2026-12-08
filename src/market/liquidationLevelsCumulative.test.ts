import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  buildLiquidationLevelsCumulativeSeries,
  clampLiquidationLevelsCumulativeFraction,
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

  it('scales each side by its outermost visible level, not the book total', () => {
    // The book extends past the visible band on both sides: the band's own
    // outermost level is the domain, so the line still uses its full width
    // allowance inside a normal viewport.
    const positions = [
      position('long-band-bottom', 110, 2),
      position('long-band-top', 140, 3),
      position('long-below-band', 60, 5),
      position('short-band', 180, -2),
      position('short-above-band', 260, -4),
    ]
    const series = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions),
      index: indexOf(positions),
      spot: 160,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(series)
    // The book totals are 940 long / 1 400 short; the visible domains are the
    // 640 that sits inside the band and the 360 on the short side.
    assert.equal(series.longDomainUsd, 220 + 420)
    assert.equal(series.shortDomainUsd, 360)
    assert.deepEqual(
      series.long.map((point) => [point.price, point.cumulativeUsd, point.fraction]),
      [
        [160, 0, 0],
        [139.5, 420, 420 / 640],
        [109.5, 640, 1],
      ],
    )
    assert.deepEqual(
      series.short.map((point) => [point.price, point.cumulativeUsd, point.fraction]),
      [
        [179.5, 360, 1],
        [160, 0, 0],
      ],
    )
  })

  it('keeps the book-wide baseline when spot is outside the visible band', () => {
    // Spot above the band: the band's bottom edge is the domain, so off-band
    // notional below it is not in the scale, while the notional between the
    // band's top and spot still enters at the first visible row.
    const abovePositions = [
      position('long-band-top', 200, 4),
      position('long-visible', 140, 2),
      position('long-below-band', 80, 5),
    ]
    const above = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(abovePositions),
      index: indexOf(abovePositions),
      spot: 250,
      topPrice: 220,
      bottomPrice: 100,
    })
    assert.ok(above)
    assert.equal(above.shortDomainUsd, 0)
    assert.deepEqual(above.short, [])
    assert.equal(above.longDomainUsd, 800 + 280)
    assert.deepEqual(
      above.long.map((point) => [point.price, point.cumulativeUsd, point.fraction]),
      [
        [199.5, 800, 800 / 1_080],
        [139.5, 1_080, 1],
      ],
    )
    // No zero vertex: spot is outside the band, so the line enters with the
    // baseline instead of touching the axis.
    assert.equal(above.long.some((point) => point.price === 250), false)

    // Spot below the band: mirrored, with the off-band short above the band
    // outside the scale.
    const belowPositions = [
      position('short-band-top', 200, -2),
      position('short-visible', 160, -1),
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
    assert.equal(below.longDomainUsd, 0)
    assert.deepEqual(below.long, [])
    assert.equal(below.shortDomainUsd, 400 + 160)
    assert.deepEqual(
      below.short.map((point) => [point.price, point.cumulativeUsd, point.fraction]),
      [
        [199.5, 560, 1],
        [159.5, 160, 160 / 560],
      ],
    )
    assert.equal(below.short.some((point) => point.price === 50), false)
  })

  it('rescales when the visible price band changes', () => {
    const positions = [
      position('long-110', 110, 2),
      position('long-130', 130, 1),
      position('long-150', 150, 1),
      position('short-180', 180, -1),
      position('short-200', 200, -2),
    ]
    const index = indexOf(positions)
    const wide = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions),
      index,
      spot: 160,
      topPrice: 220,
      bottomPrice: 100,
    })
    // Zoomed in: the 110 long is outside the band, so the domain shrinks with
    // the band and the outermost visible level is still at full width.
    const narrow = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions, { topPrice: 185, bottomPrice: 125 }),
      index,
      spot: 160,
      topPrice: 185,
      bottomPrice: 125,
    })
    assert.ok(wide && narrow)
    assert.equal(wide.longDomainUsd, 220 + 130 + 150)
    assert.equal(narrow.longDomainUsd, 130 + 150)
    assert.equal(wide.shortDomainUsd, 180 + 400)
    assert.equal(narrow.shortDomainUsd, 180)
    assert.equal(wide.long[wide.long.length - 1].fraction, 1)
    assert.equal(narrow.long[narrow.long.length - 1].fraction, 1)
    assert.equal(narrow.short[0].fraction, 1)
    // The narrow band really dropped the 110 row (its centre was 109.5).
    assert.equal(narrow.long.some((point) => point.price === 109.5), false)
    assert.equal(narrow.long.length, wide.long.length - 1)
    assert.ok(Math.abs(narrow.long[1].price - 150) < 0.5)
    assert.ok(Math.abs(narrow.long[2].price - 130) < 0.5)
  })

  it('never lets a non-positive price into the line', () => {
    const positions = [
      position('bad-zero', 0, 100),
      position('bad-negative', -50, 10),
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
    assert.equal(series.longDomainUsd, 280)
    assert.equal(series.shortDomainUsd, 180)
    // A zero or negative price is not a plot coordinate on the price axis.
    for (const point of [...series.long, ...series.short]) {
      assert.ok(point.price > 0, `price ${point.price} must be positive`)
    }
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
  const AXIS_X = 1_000

  it('maps 0 to the axis and the visible outermost level to the fixed width', () => {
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
    const width = liquidationLevelsCumulativeWidthPx(800)
    assert.equal(width, 800 * LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION)
    assert.equal(liquidationLevelsCumulativeWidthPx(0), 0)
    const xOf = (fraction: number) => AXIS_X - fraction * width

    // Zero sits on the axis; the domain reaches exactly the fixed allowance.
    assert.equal(xOf(series.long[0].fraction), AXIS_X)
    assert.equal(series.long[series.long.length - 1].fraction, 1)
    assert.equal(xOf(series.long[series.long.length - 1].fraction), AXIS_X - width)
    assert.equal(series.short[0].fraction, 1)
    assert.equal(xOf(series.short[0].fraction), AXIS_X - width)
    assert.equal(xOf(series.short[series.short.length - 1].fraction), AXIS_X)

    // Both sides are monotonic outward, always inside the allowance.
    const longFractions = series.long.map((point) => point.fraction)
    for (let index = 1; index < longFractions.length; index += 1) {
      assert.ok(longFractions[index] >= longFractions[index - 1])
    }
    const shortFractions = series.short.map((point) => point.fraction)
    for (let index = 1; index < shortFractions.length; index += 1) {
      assert.ok(shortFractions[index] <= shortFractions[index - 1])
    }
    for (const fraction of [...longFractions, ...shortFractions]) {
      assert.ok(fraction >= 0 && fraction <= 1)
      assert.ok(xOf(fraction) <= AXIS_X && xOf(fraction) >= AXIS_X - width)
    }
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

describe('spot boundary handling', () => {
  // Band [100, 200] over 100 one-CSS-pixel rows: each row covers exactly one
  // price unit, so spot can sit on a row edge or inside one.
  const band = { topPrice: 200, bottomPrice: 100, paneHeight: 100 }

  function seriesOf(
    positions: LiquidationLevelPosition[],
    spot: number,
  ): ReturnType<typeof buildLiquidationLevelsCumulativeSeries> {
    return buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(positions, band),
      index: indexOf(positions),
      spot,
      topPrice: 200,
      bottomPrice: 100,
    })
  }

  it('splits exactly at a row boundary when spot lies on one', () => {
    const positions = [
      position('long-120', 120, 2),
      position('long-at-spot', 150, 3),
      position('short-180', 180, -1),
    ]
    const series = seriesOf(positions, 150)
    assert.ok(series)
    // A level exactly at spot belongs to neither side.
    assert.equal(series.longDomainUsd, 240)
    assert.equal(series.shortDomainUsd, 180)
    // The row [149, 150] is long-assigned, but the level at 150 is excluded:
    // its value at the row's outer edge (149) is zero.
    assert.deepEqual(
      series.long.map((point) => [point.price, point.cumulativeUsd]),
      [
        [150, 0],
        [149.5, 0],
        [119.5, 240],
      ],
    )
    assert.equal(series.long[series.long.length - 1].fraction, 1)
    assert.deepEqual(
      series.short.map((point) => [point.price, point.cumulativeUsd]),
      [
        [179.5, 180],
        [150, 0],
      ],
    )
  })

  it('attributes a row straddling spot to one side without losing its notional', () => {
    const positions = [
      position('long-149', 149, 2),
      position('long-in-straddle', 150.2, 1),
      position('short-155', 155, -1),
    ]
    const series = seriesOf(positions, 150.4)
    assert.ok(series)
    // The row [150, 151] straddles spot; its centre (150.5) is above spot, so
    // the row is short-assigned. Its long notional is still part of the long
    // side's cumulative between spot and the next row's outer edge.
    assert.equal(series.longDomainUsd, 149 * 2 + 150.2)
    assert.deepEqual(
      series.long.map((point) => [point.price, point.cumulativeUsd]),
      [
        [150.4, 0],
        [148.5, 448.2],
      ],
    )
    // The zero vertex is the exact spot, not a row edge; the straddling row is
    // the short side's level point, one row above the long side's innermost one.
    assert.equal(series.long.length, 2)
    assert.equal(series.long[0].price, 150.4)
    assert.equal(series.long[1].row, 51)
    assert.equal(
      series.short.some((point) => point.row === 49 && point.cumulativeUsd === 0),
      true,
    )
    // Row 45 covers [154, 155] (centre 154.5); the straddling row 49 covers
    // [150, 151] (centre 150.5) and carries no short notional.
    assert.deepEqual(
      series.short.map((point) => [point.price, point.cumulativeUsd]),
      [
        [154.5, 155],
        [150.5, 0],
        [150.4, 0],
      ],
    )
    assert.equal(series.short[0].fraction, 1)
  })

  it('omits the zero vertex when spot is outside the visible band', () => {
    const positions = [
      position('long-140', 140, 2),
      position('short-180', 180, -1),
    ]
    const above = seriesOf(positions, 250)
    const below = seriesOf(positions, 50)
    assert.ok(above && below)
    // Every position is below (above) spot, so the line enters the band with
    // its baseline and never touches the axis inside the window.
    assert.equal(above.long.some((point) => point.price === 250), false)
    assert.equal(below.short.some((point) => point.price === 50), false)
    // It still spans the band: the outermost visible level is at full width.
    assert.equal(above.long[above.long.length - 1].fraction, 1)
    assert.equal(below.short[0].fraction, 1)
    assert.equal(above.long.length, 2)
    assert.equal(below.short.length, 2)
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

describe('cumulative width cap', () => {
  const VIEWPORT_WIDTHS = [320, 800, 1_920]
  const EPSILON = 1e-9
  // A book that would previously have swept across most of the plot: five
  // levels on each side of spot, with increasing notional outward.
  const widePositions = [
    position('long-105', 105, 2),
    position('long-115', 115, 1),
    position('long-125', 125, 3),
    position('long-135', 135, 1),
    position('long-145', 145, 2),
    position('short-155', 155, -1),
    position('short-165', 165, -3),
    position('short-175', 175, -2),
    position('short-185', 185, -1),
    position('short-210', 210, -2),
  ]

  function wideSeries() {
    return buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(widePositions),
      index: indexOf(widePositions),
      spot: 150,
      topPrice: 220,
      bottomPrice: 100,
    })
  }

  it('caps both sides at plotWidth / 15 at every viewport width', () => {
    const series = wideSeries()
    assert.ok(series)
    assert.equal(LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION, 1 / 15)
    for (const plotWidth of VIEWPORT_WIDTHS) {
      const width = liquidationLevelsCumulativeWidthPx(plotWidth)
      assert.equal(width, plotWidth / 15)
      assert.ok(Math.abs(width / plotWidth - 1 / 15) <= EPSILON)
      const anchor = plotWidth
      for (const points of [series.long, series.short]) {
        assert.ok(points.length >= 2)
        for (const point of points) {
          const x = anchor - point.fraction * width
          const reach = anchor - x
          assert.ok(reach >= 0)
          assert.ok(
            reach <= plotWidth / 15 + EPSILON,
            `reach ${reach} exceeds the cap at plot width ${plotWidth}`,
          )
          assert.ok(x >= 0, `x ${x} leaves the plot at width ${plotWidth}`)
        }
        // The visible-band domain still reaches the cap exactly: the cap trims
        // the old wide sweep without shrinking the scale below it.
        const outermostReach = Math.max(
          ...points.map((point) => point.fraction * width),
        )
        assert.ok(Math.abs(outermostReach - width) <= EPSILON)
      }
    }
  })

  it('saturates beyond full scale into one straight end segment', () => {
    const clamp = clampLiquidationLevelsCumulativeFraction
    assert.equal(clamp(Number.NaN), 0)
    assert.equal(clamp(Number.NEGATIVE_INFINITY), 0)
    assert.equal(clamp(-2), 0)
    assert.equal(clamp(0), 0)
    assert.equal(clamp(0.4), 0.4)
    assert.equal(clamp(1), 1)
    assert.equal(clamp(1.5), 1)
    assert.equal(clamp(8), 1)

    const plotWidth = 800
    const anchor = plotWidth
    const width = liquidationLevelsCumulativeWidthPx(plotWidth)
    // Fractions at and beyond full scale all map to the same x: the end
    // segment stays vertical instead of folding back or producing a spike.
    const xs = [0, 0.25, 1, 1.5, 3].map(
      (fraction) => anchor - clamp(fraction) * width,
    )
    assert.deepEqual(xs, [
      anchor,
      anchor - 0.25 * width,
      anchor - width,
      anchor - width,
      anchor - width,
    ])
    for (let index = 1; index < xs.length; index += 1) {
      assert.ok(xs[index] <= xs[index - 1] + EPSILON)
    }
  })

  it('is a fraction of the plot width, never of the data range', () => {
    const wide = wideSeries()
    const narrow = buildLiquidationLevelsCumulativeSeries({
      profile: profileOf(widePositions, { topPrice: 190, bottomPrice: 110 }),
      index: indexOf(widePositions),
      spot: 150,
      topPrice: 190,
      bottomPrice: 110,
    })
    assert.ok(wide && narrow)
    const reach = (
      series: NonNullable<ReturnType<typeof wideSeries>>,
      plotWidth: number,
    ) =>
      Math.max(
        ...[...series.long, ...series.short].map(
          (point) => point.fraction * liquidationLevelsCumulativeWidthPx(plotWidth),
        ),
      )

    // The same visible extremes at two viewport widths keep the exact width
    // ratio: the cap follows the plot, not the data range.
    assert.ok(Math.abs(reach(wide, 320) - 320 / 15) <= EPSILON)
    assert.ok(Math.abs(reach(wide, 800) - 800 / 15) <= EPSILON)
    assert.ok(
      Math.abs(reach(wide, 320) / reach(wide, 800) - 320 / 800) <= EPSILON,
    )

    // A data-range change at one fixed width keeps the same cap and cap x.
    assert.ok(Math.abs(reach(narrow, 800) - 800 / 15) <= EPSILON)
    const capX = 800 - liquidationLevelsCumulativeWidthPx(800)
    assert.ok(Math.abs(800 - reach(wide, 800) - capX) <= EPSILON)
    assert.ok(Math.abs(800 - reach(narrow, 800) - capX) <= EPSILON)
  })
})
