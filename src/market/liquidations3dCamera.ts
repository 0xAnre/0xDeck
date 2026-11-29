/**
 * Camera/framing math for the 3D Liquidations widget (Issue #284 framing scope).
 *
 * Two axes, deliberately independent:
 *
 * - **Horizontal** is time: the orthographic camera's zoom changes how many candle
 *   slots fit across the canvas (the wheel / `−` `+`, and pinch on touch). Candle
 *   spacing and the visible time window follow from it.
 * - **Vertical** is price: the fit is computed from the visible candles' real
 *   OHLC and the real prices of their events, with modest padding, and then
 *   divided by the camera zoom — so zooming the time axis never stretches or
 *   squashes the price axis, and the candles keep a readable height.
 *
 * Pure and unit-tested; the scene only applies the numbers.
 */

export type Liq3dVerticalFitInput = {
  /** Highest / lowest real price the frame must show (candles and events). */
  high: number
  low: number
  /** Half the pixel height available for the price axis (screen px). */
  halfHeightPx: number
  /** Camera zoom: screen px per world px. */
  zoom: number
  /** Modest breathing room as a fraction of the true range (0.06 = 3 % per side). */
  paddingFraction?: number
  /** Smallest range the fit will zoom into, in USD. */
  minRangeUsd?: number
}

export type Liq3dVerticalFit = {
  center: number
  /** World px per USD; multiply by `zoom` for the on-screen px per USD. */
  worldPxPerUsd: number
}

export function liq3dVerticalFit(input: Liq3dVerticalFitInput): Liq3dVerticalFit {
  const { high, low, halfHeightPx, zoom } = input
  const padding = Math.max(0, input.paddingFraction ?? 0.06)
  const minRange = Math.max(1e-6, input.minRangeUsd ?? 24)
  const center = Number.isFinite(high) && Number.isFinite(low) ? (high + low) / 2 : 0
  const trueRange = Math.abs(high - low)
  const padded = Math.max(minRange, (Number.isFinite(trueRange) ? trueRange : 0) * (1 + 2 * padding))
  const safeZoom = Number.isFinite(zoom) && zoom > 1e-6 ? zoom : 1
  const screenPxPerUsd = Math.max(1e-6, halfHeightPx) / (padded / 2)
  // Dividing by the camera zoom keeps the *screen* price height constant: the
  // horizontal wheel changes the time window only.
  return { center, worldPxPerUsd: screenPxPerUsd / safeZoom }
}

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
