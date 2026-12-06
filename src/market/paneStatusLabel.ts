/**
 * Shared canvas chrome for chart pane status labels (Issue #306).
 *
 * A pane that paints a title/status line states it with this one painter: the
 * three live price-level profiles in the candle pane and the Aggregated
 * Liquidations pane use the same font, insets, alignment, top offset, stacking
 * step and tone colours, so a pane never grows a second label style. The same
 * `measureText` fit check decides when the data-source token degrades, so one
 * pane can never clip a source that another pane keeps.
 *
 * The label states the **data source**, not the chart's own exchange: an
 * indicator whose numbers come from another venue is readable on the chart with
 * the Indicators menu closed. Presentation only — no data, geometry or storage
 * is involved.
 */
import {
  MARKET_STYLE_PALETTE,
  marketStyleColorWithOpacity,
} from './marketStylePalette.ts'
import type { MarketSourceToken } from './indicators.ts'

export const PANE_STATUS_LABEL_FONT_CSS = 10
/** Vertical step between stacked labels in one pane. */
export const PANE_STATUS_LABEL_LINE_HEIGHT_CSS = 12
/** Pane-top offset of the first label line's text box. */
export const PANE_STATUS_LABEL_TOP_CSS = 4
/** The label is right-aligned this far inside the pane's plot edge. */
export const PANE_STATUS_LABEL_RIGHT_INSET_CSS = 4
/** Width the label must leave free on the axis side, so it never touches it. */
export const PANE_STATUS_LABEL_LEFT_INSET_CSS = 8
/**
 * Staleness window of a polled pane, in ms: three 5 s live-refresh periods
 * (`AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS`). Past it the pane stops
 * claiming a fresh read, which also covers a failing read because the age keeps
 * growing without one.
 */
export const PANE_STATUS_LABEL_STALE_AFTER_MS = 15_000
/**
 * Repaint cadence of a pane label whose status carries an age (`LIVE <n>s ago`,
 * `STALE <n>s`): one second, the label's own age granularity. The label is
 * composed per paint, so a polled pane requests one repaint per this period.
 * Without it the age would only advance when some other chart change happened
 * to redraw the pane, and a failing read (which changes no data) would never
 * surface as `STALE`.
 */
export const PANE_STATUS_LABEL_REFRESH_MS = 1_000

export type PaneStatusTone = 'live' | 'stale' | 'pending'

export type PaneStatusLabel = {
  /** Full label, e.g. `LEV LIQ · HYPERLIQUID · LIVE 2s ago`. */
  text: string
  /** Narrow-pane variant with the short tokens, e.g. `LEV LIQ · HL · LIVE 2s ago`. */
  compactText: string
  tone: PaneStatusTone
}

/**
 * Compose one pane label from its title, data source and status wording.
 *
 * The source segment is unconditional when the pane does not read the chart's
 * own candles; only the *token length* changes between `text` and `compactText`.
 */
export function composePaneStatusLabel(params: {
  /** Pane title, e.g. `SL`, `LEV LIQ` or `AGG LIQ`. */
  title: string
  /** Narrow-pane title, e.g. `LIQ`; defaults to `title`. */
  titleCompact?: string
  /** Data-source token, or `null` when the pane reads the chart's own candles. */
  source: MarketSourceToken | null
  /** Status wording, e.g. `LIVE 2s ago`, `STALE 42s`, `SYNCING`. */
  status: string
  tone: PaneStatusTone
}): PaneStatusLabel {
  const join = (title: string, source: string | null) =>
    [title, source, params.status].filter((part) => part !== null && part !== '').join(' · ')
  return {
    text: join(params.title, params.source?.label ?? null),
    compactText: join(params.titleCompact ?? params.title, params.source?.compactLabel ?? null),
    tone: params.tone,
  }
}

/**
 * Status word + tone for a pane whose feed is polled rather than streamed
 * (Aggregated Liquidations reads one bucket window per live-refresh period).
 *
 * It uses the L4 profiles' own vocabulary: `SYNCING` until the first response
 * for the current chart state applied, then `LIVE <age>s ago`, and `STALE
 * <age>s` once the last successful read is older than `staleAfterMs`.
 */
export function polledPaneStatus(params: {
  /** Wall-clock time of the last applied response, `null` = none yet. */
  lastAppliedAt: number | null
  nowMs: number
  staleAfterMs?: number
}): { status: string; tone: PaneStatusTone } {
  if (params.lastAppliedAt === null) return { status: 'SYNCING', tone: 'pending' }
  const ageMs = Math.max(0, params.nowMs - params.lastAppliedAt)
  const ageSeconds = Math.round(ageMs / 1000)
  const staleAfterMs = params.staleAfterMs ?? PANE_STATUS_LABEL_STALE_AFTER_MS
  if (ageMs > staleAfterMs) return { status: `STALE ${ageSeconds}s`, tone: 'stale' }
  return { status: `LIVE ${ageSeconds}s ago`, tone: 'live' }
}

/**
 * Paint one pane status label into a bitmap-space pane canvas.
 *
 * Right-aligned at the pane's plot edge `PANE_STATUS_LABEL_RIGHT_INSET_CSS`
 * inside it, top-aligned at `PANE_STATUS_LABEL_TOP_CSS` and stacked by `row`.
 * The full text is measured against the pane's usable width: when it does not
 * fit, the compact text (short source token) is painted instead, so a narrow
 * pane loses title characters only when even the compact form cannot fit — the
 * data source itself is never dropped.
 */
export function paintPaneStatusLabel(params: {
  context: CanvasRenderingContext2D
  horizontalPixelRatio: number
  verticalPixelRatio: number
  /** Pane plot width in bitmap pixels (the price scale is excluded). */
  bitmapWidth: number
  label: PaneStatusLabel
  /** Stacked label line, 0 = the top line. */
  row?: number
}): void {
  const { context, horizontalPixelRatio, verticalPixelRatio, bitmapWidth, label } = params
  const row = params.row ?? 0
  if (!(bitmapWidth > 0)) return
  const plotWidthCss = bitmapWidth / horizontalPixelRatio
  const availableCss =
    plotWidthCss - PANE_STATUS_LABEL_LEFT_INSET_CSS - PANE_STATUS_LABEL_RIGHT_INSET_CSS
  context.font = `${PANE_STATUS_LABEL_FONT_CSS * verticalPixelRatio}px system-ui, sans-serif`
  context.textAlign = 'right'
  context.textBaseline = 'top'
  // Tone colours stay exactly as the profile labels painted them before the
  // source segment existed: a live reading is the palette light role, every
  // other state the medium one, both at 90 %.
  context.fillStyle =
    label.tone === 'live'
      ? marketStyleColorWithOpacity(MARKET_STYLE_PALETTE.light, 90)
      : marketStyleColorWithOpacity(MARKET_STYLE_PALETTE.medium, 90)
  // `measureText` reports in bitmap units for the font applied above, so the
  // fit check compares like with like (CSS width, never a bitmap/CSS mismatch).
  const fits =
    availableCss > 0 &&
    context.measureText(label.text).width / horizontalPixelRatio <= availableCss
  context.fillText(
    fits ? label.text : label.compactText,
    Math.round((plotWidthCss - PANE_STATUS_LABEL_RIGHT_INSET_CSS) * horizontalPixelRatio),
    Math.round(
      (PANE_STATUS_LABEL_TOP_CSS + row * PANE_STATUS_LABEL_LINE_HEIGHT_CSS) *
        verticalPixelRatio,
    ),
  )
}
