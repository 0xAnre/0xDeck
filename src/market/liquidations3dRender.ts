import { LIQ3D_MAX_RETAINED_BALLS, type Liq3dLegend } from './liquidations3d.ts'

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
/**
 * Safety ceiling for the number of candle views/pools the scene will keep at once.
 *
 * It is **not** a data window and not 40: the budget is the candles the current
 * frame actually intersects (bounded by zoom and candle width), which is why a
 * zoomed-out or orbited frame can legitimately show more than 40 loaded candles.
 * This ceiling only exists so a pathological zoom/width combination cannot create
 * unbounded objects; reaching it is disclosed by the view-budget notice.
 */
export const LIQ3D_MAX_RENDERED_CANDLES = 192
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
  /**
   * Loaded candles inside the current zoomed frame that the 192-candle visible-window
   * safety ceiling dropped (0 whenever every intersecting candle has a view).
   */
  viewCappedCandles: number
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
    viewCappedCandles: 0,
  }
}

/**
 * The per-candle draw-cap notice; `null` when every retained event on the visible
 * candles is drawn. "Held" means retained but not drawn on screen — it is not an
 * eviction (those are reported separately, by the panel that owns the buffer).
 */
export function liq3dBallCapNotice(budget: Liq3dSceneBudget): string | null {
  if (budget.cappedBalls <= 0) return null
  const candles =
    budget.cappedCandles === 1
      ? '1 visible candle'
      : `${budget.cappedCandles} visible candles`
  return `Draw cap: ${candles} can draw at most ${LIQ3D_BALLS_PER_CANDLE} events each; ${budget.cappedBalls} retained event(s) are held but not drawn.`
}

/** Cumulative eviction notice for the retained buffer; `null` while nothing was evicted. */
export function liq3dEvictionNotice(
  evictedBalls: number,
  cap = LIQ3D_MAX_RETAINED_BALLS,
): string | null {
  if (evictedBalls <= 0) return null
  return `Eviction: the oldest ${evictedBalls.toLocaleString('en-US')} loaded event(s) were evicted from the ${cap.toLocaleString('en-US')}-event retention buffer; they are no longer retained or drawn.`
}

/**
 * Per-scope counts the panel shows, each labelled so the scopes cannot be read as
 * the same number: what the renderer draws, what the buffer retains, what the draw
 * cap holds back, what was evicted, and everything loaded this generation.
 */
export type Liq3dVisibleCounts = {
  /** Candles with a live view in the scene (8 on screen, up to 40 zoomed out). */
  visibleCandles: number
  /** Balls written to the instanced mesh this frame. */
  drawnBalls: number
  /** Events the scene/panel buffer currently retains. */
  retainedBalls: number
  /** Retained events a visible candle cannot draw because of the per-candle cap. */
  heldBalls: number
  /** Cumulative events evicted oldest-first from the retention buffer. */
  evictedBalls: number
  /** Cumulative unique events ingested this generation (history + live). */
  loadedBalls: number
  /**
   * Oldest→newest range the completed history walk actually covered, already
   * formatted (`12:00 → 15:30 UTC`). Absent/`null` when the walk was not completed.
   */
  historyCoverage?: string | null
}

export function liq3dCountsLine(counts: Liq3dVisibleCounts): string {
  const parts = [
    // The visible count is whatever the camera frames right now (zoom changes it),
    // never a fixed 8: 8 is only the home-layout slot count.
    `visible ${counts.visibleCandles} ${counts.visibleCandles === 1 ? 'candle' : 'candles'}`,
    `drawn ${counts.drawnBalls}`,
    `retained ${counts.retainedBalls}`,
    `held ${counts.heldBalls}`,
    `evicted ${counts.evictedBalls}`,
    `loaded ${counts.loadedBalls}`,
  ]
  if (counts.historyCoverage) parts.push(`history ${counts.historyCoverage}`)
  return parts.join(' · ')
}

/** Tooltip copy for the counts line: what each scope means. */
export const LIQ3D_COUNTS_HINT =
  'visible = candles currently drawn in the zoomed frame, including the one-slot frame margin (8 is only the home-layout slot count; the wheel or − / + changes the count, up to the visible-window safety ceiling) · drawn = balls written to the scene this frame · retained = events kept in the buffer (and scene) · held = retained but not drawn because of the 96/candle draw cap · evicted = oldest events dropped by the 20,000-event buffer cap and no longer drawn · loaded = unique events ingested into this generation (history + live; an event re-read after eviction can count again) · history = oldest→newest range the completed history walk covered'

/** Discoverable zoom/history help, shown next to the zoom controls. */
export const LIQ3D_ZOOM_HINT =
  'Plain wheel or − / + zooms: out shows more loaded candles (up to 40), in shows fewer. Horizontal or Shift+wheel scrolls history; double-click resets the view and returns to live.'

/** Notice when the visible-window safety ceiling clips candles the zoomed-out frame contains. */
export function liq3dViewBudgetNotice(budget: Liq3dSceneBudget): string | null {
  if (budget.viewCappedCandles <= 0) return null
  const total = budget.renderedCandles + budget.viewCappedCandles
  return `View safety ceiling: the visible window holds ${total} loaded candles; the newest ${budget.renderedCandles} are drawn (${LIQ3D_MAX_RENDERED_CANDLES}-candle ceiling). Zoom in to inspect the older ones — they stay retained, not discarded.`
}

/** Honest source scope: what this feed is, and what it is not. */
export const LIQ3D_SOURCE_SCOPE =
  '0xDeck recorded/imported Binance USD-M BTCUSDT forceOrder events — not a complete market-wide liquidation record; collector gaps are not backfilled.'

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
