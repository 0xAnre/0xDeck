/**
 * Price index over the live liquidation-price book.
 *
 * The book holds tens of thousands of open positions, so neither the paint path
 * nor hover may walk it. `LiquidationLevelsIndex` keeps the positions in a
 * price-sorted array that is rebuilt lazily, at most once per read after the
 * book changed (snapshot or delta), and answers "which positions are inside
 * this visible price range" with a binary search. The paint path is therefore
 * bounded by the rows it draws and the positions inside the visible price band,
 * not by the whole book and not by loaded candle history.
 *
 * A rebuild is price-domain derived state on stream updates, which the project
 * performance contract explicitly allows; no coordinate or screen position is
 * cached here.
 */
import type {
  LiquidationLevelBook,
  LiquidationLevelPosition,
  LiquidationLevelsApplyOutcome,
} from './liquidationLevelsProtocol.ts'

export interface LiquidationLevelsTotals {
  count: number
  long: number
  short: number
}

export interface LiquidationLevelsIndex {
  /** Positions currently in the book. */
  size(): number
  /**
   * Long notional, in USD (`|size| × liquidation price`), at prices strictly
   * below `price`. Built with the same lazy price-domain rebuild as the sorted
   * array, so the cumulative line answers its book-wide baseline in O(log n)
   * instead of walking the book.
   */
  cumulativeLongUsdBelow(price: number): number
  /**
   * Short notional, in USD (`|size| × liquidation price`), at prices strictly
   * above `price`. Exact-price positions are excluded (the spot boundary owns
   * neither side), so a level exactly at spot contributes to neither line.
   */
  cumulativeShortUsdAbove(price: number): number
  /**
   * Nearest long position below `spot` to `target`, or null. Distance ties go
   * to the lower price, then to the lexicographically smaller user id, so the
   * symmetric read-out's fallback is deterministic. O(log n).
   */
  nearestLongBelowSpot(
    target: number,
    spot: number,
  ): LiquidationLevelPosition | null
  /**
   * Nearest short position above `spot` to `target`, or null. Same distance
   * tie-break as {@link nearestLongBelowSpot}. O(log n).
   */
  nearestShortAboveSpot(
    target: number,
    spot: number,
  ): LiquidationLevelPosition | null
  /** Absolute size per side across the whole book, counted on rebuild. */
  totals(): LiquidationLevelsTotals
  /** Positions inside `[min, max]`, ascending by price. */
  positionsInRange(
    min: number,
    max: number,
  ): readonly LiquidationLevelPosition[]
  /**
   * Lazy iterator over `[min, max]`, ascending by price. The paint path uses
   * this so a wide viewport never materializes the whole visible slice first.
   */
  iterateRange(min: number, max: number): Iterable<LiquidationLevelPosition>
  /** Replace the whole book (snapshot, or the feed going away). */
  replaceBook(book: LiquidationLevelBook | null): void
  /** Apply a reducer outcome; duplicate/reset outcomes change nothing here. */
  applyOutcome(outcome: LiquidationLevelsApplyOutcome | null): void
  /** Monotonic revision of the indexed contents. */
  revision(): number
  clear(): void
}

export function createLiquidationLevelsIndex(): LiquidationLevelsIndex {
  let book: LiquidationLevelBook | null = null
  let sorted: LiquidationLevelPosition[] = []
  let dirty = false
  let totalsCache: LiquidationLevelsTotals = { count: 0, long: 0, short: 0 }
  /**
   * Positions with a usable liquidation price (`0 < price < ∞`) and a finite
   * size, ascending by price. The cumulative line's sums and its nearest-level
   * queries read only this array, so a malformed record can never enter a
   * prefix/suffix or be returned as a mirror price. The histogram still reads
   * `sorted`, so its existing treatment of such records is unchanged.
   */
  let priced: LiquidationLevelPosition[] = []
  /** Prefix of long USD notional; entry `i` covers priced `[0, i)`. */
  let longPrefixUsd: number[] = [0]
  /** Suffix of short USD notional; entry `i` covers priced `[i, n)`. */
  let shortSuffixUsd: number[] = [0]
  /** Side-filtered ascending arrays for the nearest-level query. */
  let longSide: LiquidationLevelPosition[] = []
  let shortSide: LiquidationLevelPosition[] = []
  let revision = 0

  function ensureSorted(): void {
    if (!dirty) return
    dirty = false
    const values = book === null ? [] : [...book.positions.values()]
    values.sort((a, b) => a.price - b.price)
    sorted = values
    let long = 0
    let short = 0
    for (const position of values) {
      if (position.size > 0) long += position.size
      else short -= position.size
    }
    totalsCache = { count: values.length, long, short }

    // Cumulative-line baselines: USD notional at the position's liquidation
    // price, so the line is a notional value, not a BTC amount. A non-positive
    // or non-finite price cannot be a liquidation price, so such a record is
    // excluded from every cumulative structure instead of entering a sum as
    // zero or breaking the binary search that reads it. Exact-price boundaries
    // stay strict: a level exactly at spot belongs to neither side.
    priced = values.filter(
      (position) =>
        Number.isFinite(position.price) &&
        position.price > 0 &&
        Number.isFinite(position.size),
    )
    const usd = (position: LiquidationLevelPosition) =>
      Math.abs(position.size) * position.price
    longPrefixUsd = new Array(priced.length + 1)
    longPrefixUsd[0] = 0
    for (let index = 0; index < priced.length; index += 1) {
      const position = priced[index]
      longPrefixUsd[index + 1] =
        longPrefixUsd[index] + (position.size > 0 ? usd(position) : 0)
    }
    shortSuffixUsd = new Array(priced.length + 1)
    shortSuffixUsd[priced.length] = 0
    for (let index = priced.length - 1; index >= 0; index -= 1) {
      const position = priced[index]
      shortSuffixUsd[index] =
        shortSuffixUsd[index + 1] + (position.size < 0 ? usd(position) : 0)
    }
    longSide = priced.filter((position) => position.size > 0)
    shortSide = priced.filter((position) => position.size < 0)
  }

  /** First index whose price is >= `price`. */
  function lowerBound(price: number): number {
    return lowerBoundIn(sorted, price, 0, sorted.length)
  }

  /** First index in `[start, end)` whose price is >= `price`. */
  function lowerBoundIn(
    values: readonly LiquidationLevelPosition[],
    price: number,
    start: number,
    end: number,
  ): number {
    let low = start
    let high = end
    while (low < high) {
      const middle = (low + high) >>> 1
      if (values[middle].price < price) low = middle + 1
      else high = middle
    }
    return low
  }

  /** First index in `[start, end)` whose price is > `price`. */
  function upperBoundIn(
    values: readonly LiquidationLevelPosition[],
    price: number,
    start: number,
    end: number,
  ): number {
    let low = start
    let high = end
    while (low < high) {
      const middle = (low + high) >>> 1
      if (values[middle].price <= price) low = middle + 1
      else high = middle
    }
    return low
  }

  /** Deterministic nearest level in one side array slice. */
  function nearestIn(
    values: readonly LiquidationLevelPosition[],
    target: number,
    start: number,
    end: number,
  ): LiquidationLevelPosition | null {
    if (end <= start) return null
    const insertion = lowerBoundIn(values, target, start, end)
    let best: LiquidationLevelPosition | null = null
    const consider = (candidate: LiquidationLevelPosition | undefined) => {
      if (!candidate) return
      if (best === null) {
        best = candidate
        return
      }
      const distance = Math.abs(candidate.price - target)
      const bestDistance = Math.abs(best.price - target)
      // The mirror price is derived from a percentage, so two mathematically
      // equal distances can differ by a few float ulps; compare within a
      // scale-relative tolerance instead of turning that noise into a side
      // choice. A real tie still prefers the lower price, then the user id.
      const tolerance = 1e-9 * Math.max(1, Math.abs(target))
      if (Math.abs(distance - bestDistance) <= tolerance) {
        if (
          candidate.price < best.price ||
          (candidate.price === best.price && candidate.user < best.user)
        ) {
          best = candidate
        }
      } else if (distance < bestDistance) {
        best = candidate
      }
    }
    // Lower price first: an equal-distance tie keeps the lower-priced level.
    // Never read past `end`: the slice is a spot-bounded side, not the array.
    if (insertion - 1 >= start) consider(values[insertion - 1])
    if (insertion < end) consider(values[insertion])
    return best
  }

  function nextBook(next: LiquidationLevelBook | null): void {
    book = next
    dirty = true
    revision += 1
  }

  return {
    size() {
      return book?.positions.size ?? 0
    },
    cumulativeLongUsdBelow(price) {
      // NaN cannot answer a range query; an infinite bound is still meaningful.
      if (Number.isNaN(price)) return 0
      ensureSorted()
      return longPrefixUsd[lowerBoundIn(priced, price, 0, priced.length)]
    },
    cumulativeShortUsdAbove(price) {
      if (Number.isNaN(price)) return 0
      ensureSorted()
      return shortSuffixUsd[upperBoundIn(priced, price, 0, priced.length)]
    },
    nearestLongBelowSpot(target, spot) {
      if (!Number.isFinite(target) || !Number.isFinite(spot)) return null
      ensureSorted()
      const limit = lowerBoundIn(longSide, spot, 0, longSide.length)
      return nearestIn(longSide, target, 0, limit)
    },
    nearestShortAboveSpot(target, spot) {
      if (!Number.isFinite(target) || !Number.isFinite(spot)) return null
      ensureSorted()
      // Strictly above spot: a level exactly at the spot boundary is excluded.
      const start = upperBoundIn(shortSide, spot, 0, shortSide.length)
      return nearestIn(shortSide, target, start, shortSide.length)
    },
    totals() {
      ensureSorted()
      return totalsCache
    },
    positionsInRange(min, max) {
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return []
      ensureSorted()
      if (sorted.length === 0) return []
      const start = lowerBound(min)
      if (start >= sorted.length) return []
      let end = start
      while (end < sorted.length && sorted[end].price <= max) end += 1
      return end === start ? [] : sorted.slice(start, end)
    },
    iterateRange(min, max) {
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return []
      ensureSorted()
      if (sorted.length === 0) return []
      const start = lowerBound(min)
      if (start >= sorted.length) return []
      return {
        *[Symbol.iterator]() {
          for (let index = start; index < sorted.length; index += 1) {
            const position = sorted[index]
            if (position.price > max) return
            yield position
          }
        },
      }
    },
    replaceBook(next) {
      nextBook(next)
    },
    applyOutcome(outcome) {
      if (!outcome) return
      if (outcome.status === 'snapshot' || outcome.status === 'delta') {
        nextBook(outcome.book)
        return
      }
      if (outcome.status === 'reset') {
        // The book cannot be trusted any more: the feed reconnects for a fresh
        // snapshot, and a stale profile must never stay on screen meanwhile.
        nextBook(null)
      }
    },
    revision() {
      return revision
    },
    clear() {
      book = null
      sorted = []
      dirty = false
      totalsCache = { count: 0, long: 0, short: 0 }
      priced = []
      longPrefixUsd = [0]
      shortSuffixUsd = [0]
      longSide = []
      shortSide = []
      revision += 1
    },
  }
}
