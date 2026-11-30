/** Demand-driven older-history policy for the 3D Liquidations widget (Issue #284).
 *
 * A revealed window (pan/zoom/history scroll) walks as many history pages as it needs
 * until the window plus its prefetch margin is covered, the provider boundary is
 * reached, or the per-gesture bound is hit; a later view change asks again. This keeps
 * the newly exposed left side of the canvas filling with real older candles instead of
 * stopping after one page.
 */

export type Liq3dOlderPagesInput = {
  /** Oldest open time the current frame needs covered, epoch ms. */
  windowOldestMs: number
  /** Oldest candle already loaded, epoch ms. */
  loadedOldestMs: number
  candleMs: number
  /** Candles per history request. */
  pageCandles: number
  /** Candles of look-ahead kept loaded beyond the left edge. */
  prefetchCandles: number
  /** Hard cap per gesture so a pan cannot fan out without bound. */
  maxPages: number
}

/**
 * How many history pages a revealed window still needs.
 *
 * A single page used to stall (or only prefetch), so zooming out over unloaded
 * past left the left edge empty. The panel walks this many pages, then walks the
 * event history once; a further view change asks again. `0` means the loaded
 * range already covers the window plus its prefetch margin.
 */
export function liq3dOlderPagesNeeded(input: Liq3dOlderPagesInput): number {
  const { windowOldestMs, loadedOldestMs, candleMs, pageCandles, prefetchCandles, maxPages } = input
  if (!(candleMs > 0) || !(pageCandles > 0)) return 0
  if (!Number.isFinite(windowOldestMs) || !Number.isFinite(loadedOldestMs)) return 0
  // The loaded range already starts at or before the window: nothing to fetch.
  if (loadedOldestMs <= windowOldestMs) return 0
  const marginMs = Math.max(0, Math.trunc(prefetchCandles)) * candleMs
  const missingMs = loadedOldestMs - (windowOldestMs - marginMs)
  if (missingMs <= 0) return 0
  const needed = Math.ceil(missingMs / (pageCandles * candleMs))
  return Math.max(0, Math.min(Math.max(0, Math.trunc(maxPages)), needed))
}
