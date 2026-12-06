import { ColorType, type ChartOptions, type DeepPartial } from 'lightweight-charts'
import { btcPerpetualCrosshairOptions } from './btcPerpetualCrosshairOptions.ts'
import { chartPaneLayoutOptions } from './chartPaneChrome.ts'

/**
 * Label gray used only when the active theme does not define `--muted-foreground`
 * (all seven built-in themes do). It matches the dark themes' muted token so a
 * missing token still renders a mid gray instead of full-strength text.
 */
export const CHART_LABEL_TEXT_FALLBACK_COLOR = '#a1a1aa'

export type ChartThemeChromeColors = {
  /** Chart canvas/pane background; `transparent` on the dark themes. */
  background: string
  /** Full-strength theme text: pane separator hover and the current price line only. */
  text: string
  /** Theme label gray (`--muted-foreground`): axis/value scale label text. */
  labelText: string
}

/**
 * Theme chrome for the BTC Perpetual chart: canvas background, scale label text,
 * pane separators and crosshair. It is shared by chart creation and the in-session
 * theme refresh so both always apply the same chrome options.
 *
 * This object is theme chrome only. It carries no series, candle or indicator
 * colours and no label plate/box options: axis label text is deliberately the
 * theme's muted gray, while last-value/pane-value plates and the crosshair labels
 * keep their library-derived `generateContrastColors()` auto-contrast text.
 */
export function chartThemeChromeOptions(
  colors: ChartThemeChromeColors,
): DeepPartial<ChartOptions> {
  return {
    layout: {
      background: { type: ColorType.Solid, color: colors.background },
      // Time-axis labels read `layout.textColor` and nothing else, so this single
      // chrome key is what turns the bottom axis labels gray.
      textColor: colors.labelText,
      // Native pane separators paint the pane background, so no boundary line
      // is drawn at an indicator pane edge (#303). The 1 px separator row and
      // its resize hit area stay; `separatorHoverColor` keeps the hover
      // highlight that the library shows while the boundary is hovered.
      panes: chartPaneLayoutOptions(colors.background, colors.text),
    },
    // Price-scale tick labels read `PriceScaleOptions.textColor` first and fall
    // back to `layout.textColor`; this explicit key keeps them the same gray.
    rightPriceScale: { textColor: colors.labelText },
    crosshair: btcPerpetualCrosshairOptions(colors.text),
  }
}
