import type { LayoutPanesOptions } from 'lightweight-charts'
import { rgbaFromResolvedCssColor } from '../lib/resolveCssColor.ts'

/**
 * Native pane chrome shared by every pane-based indicator (#303).
 *
 * Lightweight Charts draws a 1 px separator row between panes and paints that
 * row with `layout.panes.separatorColor`. Painting it with the chart background
 * makes the row invisible at rest in every theme — including Cream, where the
 * chart pane is a solid colour — without changing the row height, the pane
 * geometry or the separator's resize hit area. The library's hover overlay
 * keeps `separatorHoverColor`, so hovering the boundary still highlights it.
 */
export const CHART_PANE_SEPARATOR_HOVER_OPACITY = 0.24

export function chartPaneLayoutOptions(
  background: string,
  textColor: string,
): LayoutPanesOptions {
  return {
    enableResize: true,
    separatorColor: background,
    separatorHoverColor: rgbaFromResolvedCssColor(
      textColor,
      CHART_PANE_SEPARATOR_HOVER_OPACITY,
    ),
  }
}
