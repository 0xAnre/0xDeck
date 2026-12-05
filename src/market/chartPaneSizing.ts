import type { IChartApi, IPaneApi, Time } from 'lightweight-charts'

/**
 * Shared pane-height sizing for non-candle panes (RSI, Rolling VWAP distance).
 *
 * Lightweight Charts sizes panes by stretch factor
 * (`paneHeight = stretchFactor / totalStretch * plotHeight`) and seeds the
 * candle pane with 2, so a bare per-pane constant has no stable meaning. The
 * helpers below derive a stretch factor from the *other* panes' live total, so
 * a requested plot-height share stays exact for any candle baseline and stays
 * responsive to the chart size.
 */

/** Candle-pane stretch factor seeded by `createChart({ addDefaultPane })`. */
export const CANDLE_PANE_BASELINE_STRETCH_FACTOR = 2

/** Keeps a remembered (dragged) share inside a sane, non-degenerate range. */
export const CHART_PANE_MIN_HEIGHT_SHARE = 0.05

export const CHART_PANE_MAX_HEIGHT_SHARE = 0.8

export function sanitizeChartPaneHeightShare(
  share: number,
  fallbackShare: number,
): number {
  if (!Number.isFinite(share)) return fallbackShare
  return Math.min(CHART_PANE_MAX_HEIGHT_SHARE, Math.max(CHART_PANE_MIN_HEIGHT_SHARE, share))
}

/** Sum of the stretch factors of every pane currently on the chart. */
export function sumPaneStretchFactors(chart: IChartApi): number {
  return chart.panes().reduce((total, pane) => total + pane.getStretchFactor(), 0)
}

/** Stretch factor that gives one pane `share` of the plot height. */
export function computePaneStretchFactor(
  otherPaneStretchTotal: number,
  share: number,
  fallbackShare: number,
): number {
  const safeShare = sanitizeChartPaneHeightShare(share, fallbackShare)
  const otherTotal =
    Number.isFinite(otherPaneStretchTotal) && otherPaneStretchTotal > 0
      ? otherPaneStretchTotal
      : CANDLE_PANE_BASELINE_STRETCH_FACTOR
  return (otherTotal * safeShare) / (1 - safeShare)
}

/**
 * Share of the plot height a pane occupies right now, used to remember a user
 * drag across a remove/re-add cycle. `null` when the chart cannot report a
 * usable total (e.g. a single-pane chart before layout).
 */
export function paneHeightShare(
  chart: IChartApi,
  pane: IPaneApi<Time>,
): number | null {
  const total = sumPaneStretchFactors(chart)
  if (!(total > 0)) return null
  return pane.getStretchFactor() / total
}
