/**
 * Cumulative liquidation-notional line and symmetric percentage read-out.
 *
 * The liquidation-level histogram is a *current* profile: each row is the open
 * size at one liquidation price. The cumulative line answers a different
 * question — how much long or short notional sits between spot and a price —
 * so it needs its own leftward horizontal scale and a book-wide baseline. Both
 * live here, free of canvas and DOM access, so the arithmetic is unit-testable.
 *
 * Semantics (normative, mirrored in `docs/CHART-OBJECT-STANDARD.md`):
 *
 *  - "Spot" is the close of the newest applied candle on the panel. It changes
 *    as the live candle ticks; there is no separate mark-price feed.
 *  - The long line covers rows at/below spot, the short line rows above spot.
 *    Cumulative is zero at spot and grows outward, one value per drawn row,
 *    evaluated at the row's outer edge (the edge away from spot) so a row's own
 *    notional is included exactly once.
 *  - A level exactly at spot contributes to neither side (it is the zero
 *    boundary) and is still painted as a histogram bar.
 *  - An out-of-side position (a long above spot or a short below spot) is
 *    excluded from the line; it remains a bar. The line never becomes negative
 *    or decreases outward.
 *  - Notional is USD: `|size| × liquidation price`. The histogram's BTC size
 *    scale is untouched.
 *  - `cumulativeDomain` is the per-side book-wide total on the in-side half of
 *    the book, so panning/zooming never rescales the line mid-gesture. It is
 *    also the value the outermost book level reaches.
 *  - The line's width is a fixed fraction of the plot width
 *    (`LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION`), independent of the
 *    histogram's `maxWidthPercent` and of the histogram's per-row `domain`.
 *  - Symmetric read-out: for a read price `p` and spot `s`,
 *    `pct = |p - s| / s`, so the mirror is `s × (1 ± pct)`. Both sides report
 *    the same magnitude by construction. When no level sits exactly at the
 *    mirror, the nearest available level on that side is used; a distance tie
 *    goes to the lower price, then to the lexicographically smaller user id.
 */
import type { LiquidationLevelsIndex } from './liquidationLevelsIndex.ts'
import type {
  LiquidationLevelsProfile,
  LiquidationLevelsProfileRow,
} from './liquidationLevelsProfileGeometry.ts'

export type LiquidationLevelsCumulativeSide = 'long' | 'short'

/**
 * Cumulative line extent as a share of the candle pane plot width. Fixed (not a
 * setting) and independent of the histogram's `maxWidthPercent`: 60 % leaves
 * both a 25 % histogram and a full-width bar legible side by side.
 */
export const LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION = 0.6

export interface LiquidationLevelsCumulativePoint {
  side: LiquidationLevelsCumulativeSide
  /** Profile row index the point is drawn on. */
  row: number
  /** Row centre price (the point's `y`). */
  price: number
  cumulativeUsd: number
  /** `cumulativeUsd / cumulativeDomain`, clamped to 0–1. */
  fraction: number
}

export interface LiquidationLevelsCumulativeSeries {
  spot: number
  /** Long notional at/below spot, the long line's full-scale value. */
  longDomainUsd: number
  /** Short notional above spot, the short line's full-scale value. */
  shortDomainUsd: number
  /** Ascending by row (top to bottom). Empty when the side has no book value. */
  long: LiquidationLevelsCumulativePoint[]
  short: LiquidationLevelsCumulativePoint[]
}

/** Plot extent of the cumulative line in CSS pixels. */
export function liquidationLevelsCumulativeWidthPx(plotWidth: number): number {
  if (!Number.isFinite(plotWidth) || plotWidth <= 0) return 0
  return plotWidth * LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION
}

function rowCentre(row: LiquidationLevelsProfileRow): number {
  return (row.priceHigh + row.priceLow) / 2
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(1, value)
}

/**
 * Build one cumulative point per visible row on each side. The profile is
 * already the visible-band binning, so this is O(visible rows); each side adds
 * exactly one binary search for its book-wide baseline (index prefix/suffix).
 */
export function buildLiquidationLevelsCumulativeSeries(params: {
  profile: LiquidationLevelsProfile
  index: LiquidationLevelsIndex
  spot: number
  /** Top edge of the candle pane price band. */
  topPrice: number
  /** Bottom edge of the candle pane price band. */
  bottomPrice: number
}): LiquidationLevelsCumulativeSeries | null {
  const { profile, index, spot } = params
  if (!Number.isFinite(spot) || spot <= 0) return null
  const topPrice = Math.max(params.topPrice, params.bottomPrice)
  const bottomPrice = Math.min(params.topPrice, params.bottomPrice)
  if (!Number.isFinite(topPrice) || !Number.isFinite(bottomPrice)) return null
  const spotInsideBand = spot >= bottomPrice && spot <= topPrice
  const spotRow = () => {
    if (topPrice <= bottomPrice || profile.rowCount <= 0) return 0
    return Math.min(
      profile.rowCount - 1,
      Math.max(
        0,
        Math.floor(((topPrice - spot) / (topPrice - bottomPrice)) * profile.rowCount),
      ),
    )
  }
  if (profile.rows.length === 0) {
    return {
      spot,
      longDomainUsd: 0,
      shortDomainUsd: 0,
      long: [],
      short: [],
    }
  }

  const longDomainUsd = index.cumulativeLongUsdBelow(spot)
  const shortDomainUsd = index.cumulativeShortUsdAbove(spot)

  const longRows: LiquidationLevelsProfileRow[] = []
  const shortRows: LiquidationLevelsProfileRow[] = []
  for (const row of profile.rows) {
    if (rowCentre(row) <= spot) longRows.push(row)
    else shortRows.push(row)
  }

  const long: LiquidationLevelsCumulativePoint[] = []
  if (longDomainUsd > 0 && longRows.length > 0) {
    // Outermost (lowest-price) row first: its baseline is the book-wide total
    // minus every long position already below its outer edge. Walking inward
    // then subtracts one row's USD notional at a time — no per-row search.
    const outermost = longRows[longRows.length - 1]
    let cumulative =
      longDomainUsd - index.cumulativeLongUsdBelow(outermost.priceLow)
    for (let position = longRows.length - 1; position >= 0; position -= 1) {
      const row = longRows[position]
      if (position < longRows.length - 1) {
        cumulative -= longRows[position + 1].longUsd
      }
      const cumulativeUsd = Math.max(0, cumulative)
      long.push({
        side: 'long',
        row: row.row,
        price: rowCentre(row),
        cumulativeUsd,
        fraction: clampFraction(cumulativeUsd / longDomainUsd),
      })
    }
    long.reverse()
    // Start the line on the axis at spot: cumulative is zero there. Without
    // this vertex a line whose nearest drawn row is already some distance away
    // would appear to begin at a non-zero value. Only meaningful while spot is
    // inside the visible band; outside it the line enters at its baseline.
    if (long.length > 0 && spotInsideBand) {
      long.unshift({
        side: 'long',
        row: spotRow(),
        price: spot,
        cumulativeUsd: 0,
        fraction: 0,
      })
    }
  }

  const short: LiquidationLevelsCumulativePoint[] = []
  if (shortDomainUsd > 0 && shortRows.length > 0) {
    // Outermost (highest-price) row first for the short side.
    const outermost = shortRows[0]
    let cumulative =
      shortDomainUsd - index.cumulativeShortUsdAbove(outermost.priceHigh)
    for (let position = 0; position < shortRows.length; position += 1) {
      const row = shortRows[position]
      if (position > 0) {
        cumulative -= shortRows[position - 1].shortUsd
      }
      const cumulativeUsd = Math.max(0, cumulative)
      short.push({
        side: 'short',
        row: row.row,
        price: rowCentre(row),
        cumulativeUsd,
        fraction: clampFraction(cumulativeUsd / shortDomainUsd),
      })
    }
    if (short.length > 0 && spotInsideBand) {
      short.push({
        side: 'short',
        row: spotRow(),
        price: spot,
        cumulativeUsd: 0,
        fraction: 0,
      })
    }
  }

  return {
    spot,
    longDomainUsd,
    shortDomainUsd,
    long,
    short,
  }
}

export interface LiquidationLevelsSymmetricSide {
  side: LiquidationLevelsCumulativeSide
  price: number
  /** Signed percentage of spot: negative below spot, positive above. */
  signedPercent: number
  cumulativeUsd: number
}

export interface LiquidationLevelsSymmetricReadout {
  read: LiquidationLevelsSymmetricSide
  /**
   * Nearest available level at the mirrored distance on the opposite side.
   * Null when that side has no in-side level (e.g. a one-sided book) or the
   * mirror would be non-positive.
   */
  pair: LiquidationLevelsSymmetricSide | null
}

/**
 * Resolve both sides of the symmetric read-out for a hovered price band.
 *
 * `pct` uses the band centre as the read price. The cumulative values use the
 * band's outer edge so they match the line point the pointer is explaining. The
 * paired level is the nearest available level strictly on the other side of
 * spot, not necessarily at or beyond the exact mirror.
 */
export function resolveLiquidationLevelsSymmetricReadout(params: {
  index: LiquidationLevelsIndex
  spot: number
  readPriceLow: number
  readPriceHigh: number
}): LiquidationLevelsSymmetricReadout | null {
  const { index, spot } = params
  const low = Math.min(params.readPriceLow, params.readPriceHigh)
  const high = Math.max(params.readPriceLow, params.readPriceHigh)
  if (!Number.isFinite(spot) || spot <= 0) return null
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null
  const readPrice = (low + high) / 2
  if (!Number.isFinite(readPrice) || readPrice === spot) return null

  const below = readPrice < spot
  const percent = Math.abs(readPrice - spot) / spot
  if (!Number.isFinite(percent) || percent <= 0) return null

  const longDomainUsd = index.cumulativeLongUsdBelow(spot)
  const shortDomainUsd = index.cumulativeShortUsdAbove(spot)

  if (below) {
    const readCumulativeUsd = Math.max(
      0,
      longDomainUsd - index.cumulativeLongUsdBelow(low),
    )
    const mirror = spot * (1 + percent)
    const nearest = index.nearestShortAboveSpot(mirror, spot)
    const pair =
      nearest === null
        ? null
        : {
            side: 'short' as const,
            price: nearest.price,
            signedPercent: percent,
            cumulativeUsd: Math.max(
              0,
              shortDomainUsd - index.cumulativeShortUsdAbove(nearest.price),
            ),
          }
    return {
      read: {
        side: 'long',
        price: readPrice,
        signedPercent: -percent,
        cumulativeUsd: readCumulativeUsd,
      },
      pair,
    }
  }

  const readCumulativeUsd = Math.max(
    0,
    shortDomainUsd - index.cumulativeShortUsdAbove(high),
  )
  const mirror = spot * (1 - percent)
  const nearest =
    mirror > 0 ? index.nearestLongBelowSpot(mirror, spot) : null
  const pair =
    nearest === null
      ? null
      : {
          side: 'long' as const,
          price: nearest.price,
          signedPercent: -percent,
          cumulativeUsd: Math.max(
            0,
            longDomainUsd - index.cumulativeLongUsdBelow(nearest.price),
          ),
        }
  return {
    read: {
      side: 'short',
      price: readPrice,
      signedPercent: percent,
      cumulativeUsd: readCumulativeUsd,
    },
    pair,
  }
}

/** Compact USD for the read-out: `$295.0M`, `$1.2B`, `$0`. */
export function formatLiquidationLevelsCumulativeUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0'
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(1)}B`
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`
  return `$${Math.round(value)}`
}

/** Signed one-decimal percentage, e.g. `−3.4 %` / `+3.4 %`. */
export function formatLiquidationLevelsSymmetricPercent(
  signedFraction: number,
): string {
  if (!Number.isFinite(signedFraction)) return '—'
  const magnitude = Math.abs(signedFraction) * 100
  const sign = signedFraction < 0 ? '−' : '+'
  return `${sign}${magnitude.toFixed(1)} %`
}
