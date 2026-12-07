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
 * the series default (`minMove` 0.01), and `1 / minMove` also drives the price
 * scale's tick spacing. Keeping the default leaves tick density exactly as it
 * was and changes only the label text. A fractional-tick symbol must pass its
 * own `priceFormat` instead of reusing this one.
 */
export function formatPriceLabelInteger(price: number): string {
  if (!Number.isFinite(price)) return 'n/a'
  return String(Math.round(price))
}

export const PRICE_LABEL_INTEGER_FORMAT = {
  type: 'custom',
  formatter: formatPriceLabelInteger,
} as const satisfies Partial<PriceFormatCustom>
