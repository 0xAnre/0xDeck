import type { CandlestickSeriesPartialOptions } from 'lightweight-charts'
import { btcPerpetualCurrentPriceLineOptions } from './btcPerpetualCurrentPriceLineOptions.ts'
import { candleCandlestickSeriesOptions, type CandleColors } from './candleColors.ts'
import { PRICE_LABEL_INTEGER_FORMAT } from './priceLabelFormat.ts'

/**
 * Candle-series options that always carry the integer BTC-perp price labels.
 *
 * The panel writes the candle series twice: once at `chart.addSeries(CandlestickSeries, …)`
 * and once in the in-session appearance refresh (`applyOptions`). Both option sets are
 * built here instead of inline, so a pure unit test can prove that neither path loses
 * `priceFormat` (a regression that would otherwise only surface as decimals on the price
 * axis and the last-value plate in the browser).
 */
export type BtcPerpetualCandleSeriesOptions = CandlestickSeriesPartialOptions & {
  priceFormat: typeof PRICE_LABEL_INTEGER_FORMAT
}

/** Creation options: candle colours, current-price line chrome, integer price labels. */
export function btcPerpetualCandleSeriesCreateOptions(
  colors: CandleColors,
  resolvedThemeForeground: string,
): BtcPerpetualCandleSeriesOptions {
  return {
    ...candleCandlestickSeriesOptions(colors),
    ...btcPerpetualCurrentPriceLineOptions(resolvedThemeForeground),
    priceFormat: PRICE_LABEL_INTEGER_FORMAT,
  }
}

/**
 * Appearance-refresh options: the same candle colours and integer labels.
 *
 * The current-price line keys are deliberately absent: a theme change owns that line and
 * applies it separately, so a colour refresh never rewrites its colour.
 */
export function btcPerpetualCandleSeriesColorOptions(
  colors: CandleColors,
): BtcPerpetualCandleSeriesOptions {
  return {
    ...candleCandlestickSeriesOptions(colors),
    priceFormat: PRICE_LABEL_INTEGER_FORMAT,
  }
}
