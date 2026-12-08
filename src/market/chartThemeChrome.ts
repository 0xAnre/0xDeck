import { ColorType, type ChartOptions, type DeepPartial } from 'lightweight-charts'
import { rgbaFromResolvedCssColor } from '../lib/resolveCssColor.ts'
import { btcPerpetualCrosshairOptions } from './btcPerpetualCrosshairOptions.ts'
import { chartPaneLayoutOptions } from './chartPaneChrome.ts'

/**
 * Label gray used only when the active theme does not define `--muted-foreground`
 * (all seven built-in themes do). It matches the dark themes' muted token so a
 * missing token still renders a mid gray instead of full-strength text.
 */
export const CHART_LABEL_TEXT_FALLBACK_COLOR = '#a1a1aa'

/**
 * The axis/value label ink is the theme's label gray rendered at half strength:
 * the same muted role at 50 % opacity (#317), so axis and scale text read as
 * chrome instead of as data. Keep the role exactly as it is — only the alpha is
 * added, with no new token, setting, theme or per-indicator override.
 */
export const CHART_LABEL_TEXT_OPACITY = 0.5

/**
 * Fold that alpha into the resolved label gray.
 *
 * `layout.textColor` and `PriceScaleOptions.textColor` are handed to a 2D
 * context, so the value must be a colour the canvas accepts: the resolved
 * `rgb(...)`/hex token with its alpha channel set. `color-mix()` is not used,
 * because the result is painted by the library on a canvas, and no per-theme hex
 * is introduced. A value the helper cannot parse is passed through unchanged,
 * so an unexpected token keeps the previous opaque ink instead of breaking.
 */
export function chartLabelTextColor(labelText: string): string {
  return rgbaFromResolvedCssColor(labelText, CHART_LABEL_TEXT_OPACITY)
}

export type ChartThemeChromeColors = {
  /** Chart canvas/pane background; `transparent` on the dark themes. */
  background: string
  /** Full-strength theme text: pane separator hover and the current price line only. */
  text: string
  /**
   * Theme label gray (`--muted-foreground`), still opaque in this input: the
   * axis/value-scale ink is `chartLabelTextColor(labelText)`, i.e. this role at
   * `CHART_LABEL_TEXT_OPACITY`.
   */
  labelText: string
}

/**
 * Theme chrome for the BTC Perpetual chart: canvas background, scale label text,
 * pane separators and crosshair. It is shared by chart creation and the in-session
 * theme refresh so both always apply the same chrome options.
 *
 * This object is theme chrome only. It carries no series, candle or indicator
 * colours and no label plate/box options: axis label text is deliberately the
 * theme's muted gray at 50 % alpha, while last-value/pane-value plates and the
 * crosshair labels keep their library-derived `generateContrastColors()`
 * auto-contrast text.
 */
export function chartThemeChromeOptions(
  colors: ChartThemeChromeColors,
): DeepPartial<ChartOptions> {
  return {
    layout: {
      background: { type: ColorType.Solid, color: colors.background },
      // Time-axis labels read `layout.textColor` and nothing else, so this single
      // chrome key is what turns the bottom axis labels faint gray.
      textColor: chartLabelTextColor(colors.labelText),
      // Native pane separators paint the pane background, so no boundary line
      // is drawn at an indicator pane edge (#303). The 1 px separator row and
      // its resize hit area stay; `separatorHoverColor` keeps the hover
      // highlight that the library shows while the boundary is hovered.
      panes: chartPaneLayoutOptions(colors.background, colors.text),
    },
    // Price-scale tick labels read `PriceScaleOptions.textColor` first and fall
    // back to `layout.textColor`; this explicit key keeps them the same faint gray.
    rightPriceScale: { textColor: chartLabelTextColor(colors.labelText) },
    crosshair: btcPerpetualCrosshairOptions(colors.text),
  }
}
