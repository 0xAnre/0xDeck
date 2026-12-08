import type { PriceFormatCustom } from 'lightweight-charts'

/**
 * Integer price labels for the BTC-perpetual candle price scale.
 *
 * `48000.00` reads `48000` and `46751.40` rounds to `46751`: nearest integer,
 * no decimal point and no grouping separators. This is a per-series
 * `priceFormat`, never a chart-wide `localization.priceFormatter`, so it cannot
 * leak into panes that show percentages, RSI or volume.
 *
 * `minMove` is deliberately omitted: the library merges this partial format into
 * the series default (`minMove` 0.01), and `1 / minMove` drives the price scale's
 * tick spacing. Keeping the default leaves price tick positions, autoscale and
 * scale margins exactly as they were. The label text does change, and because the
 * price axis is sized from the text it renders, the axis becomes narrower and the
 * plot wider. Tick spacing is unchanged, so a price scale zoomed to a ~$1–2
 * visible range can show adjacent ticks that round to the same integer — an
 * accepted trade-off, never a reason to set `minMove: 1`. A fractional-tick
 * symbol must pass its own `priceFormat` instead of reusing this one.
 */
export function formatPriceLabelInteger(price: number): string {
  if (!Number.isFinite(price)) return 'n/a'
  return String(Math.round(price))
}

export const PRICE_LABEL_INTEGER_FORMAT = {
  type: 'custom',
  formatter: formatPriceLabelInteger,
} as const satisfies Partial<PriceFormatCustom>
