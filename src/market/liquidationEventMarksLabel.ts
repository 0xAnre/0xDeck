/**
 * Source labelling of the Liquidation Event Marks overlay (Issue #301).
 *
 * The marks are **Binance USD-M** execution events on whichever candle exchange
 * the chart shows, so the source has to be readable wherever the object appears.
 * The chart-object standard's data-source labelling rule requires three
 * surfaces, and this module owns the shared copy for all of them so no surface
 * can drift from another:
 *
 *  1. the Indicators menu row / gear label — `Liquidation Event Marks · Binance
 *     data`, derived by `marketIndicatorListLabel` from the one venue table in
 *     `indicators.ts` (never a second hard-coded string);
 *  2. the settings dialog and the hover readout — `Binance liquidations`
 *     (`LIQUIDATION_EVENT_MARKS_SOURCE_LABEL`) plus the placement note
 *     (`LIQUIDATION_EVENT_MARKS_SOURCE_NOTE`) that explains the raw-price
 *     consequence on a Hyperliquid chart;
 *  3. the pane label painted on the chart itself — `LIQ EVT · BINANCE`
 *     (`EVT · BIN` when the pane is narrow), composed here through the shared
 *     `composePaneStatusLabel` so it uses the same font, insets, alignment and
 *     tone rules as every other pane label.
 *
 * The venue token is not repeated here: it comes from
 * `indicatorDataSourceToken('liquidation-event-marks')`, so the menu suffix, the
 * pane token and the hover copy can never name different venues.
 *
 * Pure functions and copy only — no chart, DOM or storage access.
 */
import { indicatorDataSourceToken } from './indicators.ts'
import { composePaneStatusLabel, type PaneStatusLabel } from './paneStatusLabel.ts'

/**
 * Short lowercase source wording used in the hover readout and the settings
 * dialog, e.g. `Binance liquidations`.
 */
export const LIQUIDATION_EVENT_MARKS_SOURCE_LABEL = 'Binance liquidations'

/**
 * Placement note shown in the settings dialog: the object draws on both candle
 * exchanges from one Binance store, at the raw event price, and that is accepted.
 */
export const LIQUIDATION_EVENT_MARKS_SOURCE_NOTE =
  'Sourced from Binance USD-M executions on either candle exchange. Every mark is ' +
  'drawn at its raw Binance execution price, so on a Hyperliquid chart a mark can ' +
  'sit outside the candle’s high–low band because of basis; that is expected and ' +
  'the price is never clamped, scaled or rebased.'

/**
 * Source line of the hover readout. One string for every chart exchange, so the
 * readout can never imply the marks came from the chart's own venue.
 */
export function liquidationEventMarksHoverSourceLine(): string {
  return `${LIQUIDATION_EVENT_MARKS_SOURCE_LABEL} · drawn at its raw Binance execution price`
}

/** Pane-label title of the overlay in the candle pane. */
export const LIQUIDATION_EVENT_MARKS_LABEL_TITLE = 'LIQ EVT'
/** Narrow-pane fallback title, e.g. `EVT · BIN`. */
export const LIQUIDATION_EVENT_MARKS_LABEL_TITLE_COMPACT = 'EVT'
/**
 * Label line of the overlay in the candle pane.
 *
 * The three price-level profiles own the lines 0–2 in the candle pane
 * (`PRICE_LEVEL_PAINT_ORDER`), so the marks take the next fixed line. A fixed
 * row (rather than "the first free one") keeps both label sets from moving when
 * the other indicator is toggled.
 */
export const LIQUIDATION_EVENT_MARKS_LABEL_ROW = 3

/**
 * Pane label of the overlay: `LIQ EVT · BINANCE` (`EVT · BIN` when narrow).
 *
 * The overlay has no polled read of its own to age — history is read when the
 * loaded candle window moves and live events arrive on the shared relay — so the
 * label states the title and the source and never fabricates a freshness word.
 * `composePaneStatusLabel` joins the non-empty segments, which yields the
 * two-segment form documented in the chart-object standard for this object. It
 * is composed from the current chart state on every paint, so no repaint timer
 * is needed (there is no `LIVE <n>s ago` age to advance) and the paint cost is
 * one `measureText` + one `fillText` per frame.
 */
export function liquidationEventMarksPaneLabel(): PaneStatusLabel {
  return composePaneStatusLabel({
    title: LIQUIDATION_EVENT_MARKS_LABEL_TITLE,
    titleCompact: LIQUIDATION_EVENT_MARKS_LABEL_TITLE_COMPACT,
    source: indicatorDataSourceToken('liquidation-event-marks'),
    status: '',
    tone: 'live',
  })
}
