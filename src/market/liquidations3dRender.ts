import type { Liq3dLegend } from './liquidations3d.ts'

/**
 * Scene budget, render caps and their notices for the 3D Liquidations widget.
 *
 * The supplied package caps its pools silently. Here every cap is a number the
 * panel can show: the widget keeps the exact loaded event state (the panel's
 * buffer is separate from the scene), and if the *drawn* scene has to cap, the
 * UI says how many events are held but not drawn. Nothing is dropped from the
 * retained state without a count.
 */

/** Candles on screen (the forming one included), matching the supplied visual. */
export const LIQ3D_VISIBLE_CANDLES = 8
/** Most candles the scene keeps views/pools for when zoomed far out. */
export const LIQ3D_MAX_RENDERED_CANDLES = 40
/**
 * Balls drawn per candle; one event is one ball, so this is an event cap too.
 * Ball collisions are O(n²) per pool, so the drawn cap is also the frame-cost
 * bound: 96 balls × 8 candles stays bounded, and anything beyond it is retained
 * (never dropped from state) and counted in the render-cap notice.
 */
export const LIQ3D_BALLS_PER_CANDLE = 96
/** Absolute instance capacity of the scene's single instanced mesh. */
export const LIQ3D_MAX_RENDERED_BALLS =
  LIQ3D_MAX_RENDERED_CANDLES * LIQ3D_BALLS_PER_CANDLE

/**
 * What one frame actually drew, plus the retained/scene resource counts.
 * Frame counters are diagnostics, not performance claims.
 */
export type Liq3dSceneBudget = {
  /** Candles with a live view and pool in the scene. */
  renderedCandles: number
  /** Balls written to the instanced mesh in the last frame. */
  renderedBalls: number
  /** Events the scene retains for every loaded candle. */
  retainedBalls: number
  /** Retained events a visible candle's pool refused because of the per-candle cap. */
  cappedBalls: number
  /** Visible candles that hit that cap. */
  cappedCandles: number
  longEvents: number
  shortEvents: number
  longNotionalUsd: number
  shortNotionalUsd: number
  /** Events whose real price is outside their own candle's high/low (drawn as-is). */
  outsideRangeEvents: number
  /** How many loaded candles that affects. */
  outsideRangeCandles: number
  /** Live WebGL resources reported by the renderer (`renderer.info.memory`). */
  geometries: number
  materials: number
  textures: number
  /** Draw calls / triangles of the last rendered frame. */
  drawCalls: number
  triangles: number
  /** Rendered frames since the scene started; it stops while the scene is paused. */
  frames: number
}

export function emptyLiq3dBudget(): Liq3dSceneBudget {
  return {
    renderedCandles: 0,
    renderedBalls: 0,
    retainedBalls: 0,
    cappedBalls: 0,
    cappedCandles: 0,
    longEvents: 0,
    shortEvents: 0,
    longNotionalUsd: 0,
    shortNotionalUsd: 0,
    outsideRangeEvents: 0,
    outsideRangeCandles: 0,
    geometries: 0,
    materials: 0,
    textures: 0,
    drawCalls: 0,
    triangles: 0,
    frames: 0,
  }
}

/** The render-cap notice; `null` when every retained visible event is drawn. */
export function liq3dBallCapNotice(budget: Liq3dSceneBudget): string | null {
  if (budget.cappedBalls <= 0) return null
  const candles = budget.cappedCandles === 1 ? '1 visible candle' : `${budget.cappedCandles} visible candles`
  return `Render cap: ${candles} can draw at most ${LIQ3D_BALLS_PER_CANDLE} events each; ${budget.cappedBalls} loaded event(s) are held but not drawn.`
}

/** Footer line with the drawn/retained counts the budget implies. */
export function liq3dRenderSummary(budget: Liq3dSceneBudget): string {
  const located =
    budget.retainedBalls === 1 ? '1 event' : `${budget.retainedBalls} events`
  return `${budget.renderedCandles} candles · ${budget.renderedBalls} balls drawn · ${located} loaded`
}

/** What the panel reads from the scene: drawn/retained counts plus the legend totals. */
export type Liq3dSceneStats = {
  budget: Liq3dSceneBudget
  legend: Liq3dLegend
}

/** `data-liq3d-stats` payload: the diagnostic surface browser checks read. */
export function liq3dBudgetSnapshot(budget: Liq3dSceneBudget): string {
  return JSON.stringify(budget)
}

export function formatLiq3dUsd(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(1)}K`
  return `$${value.toFixed(0)}`
}

/** Shared legend wording: forced order side, never "aggressive buyer". */
export const LIQ3D_LEGEND = {
  long: { label: 'Long liquidation', detail: 'forced SELL closes a long' },
  short: { label: 'Short liquidation', detail: 'forced BUY closes a short' },
} as const
