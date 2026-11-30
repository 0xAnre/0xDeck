/**
 * Shared types and tuning defaults for the **3D Liquidations** widget (Issue #284).
 *
 * This module is deliberately free of three.js and of the DOM: the WebGL scene,
 * the panel and the data adapter all import it, and the pure unit tests run it
 * under `node --test` (`npm run test:market`).
 *
 * Semantics that the rest of the widget depends on:
 *
 * - `Liq3dCandle` is a **real** Binance USD-M `BTCUSDT` candle. All times are
 *   epoch **milliseconds**; the candle body/wick is never derived from
 *   liquidation events.
 * - `Liq3dBall` is exactly **one real liquidation event**: its `id` is the
 *   relay's stable event id, `notionalUsd` is the source's positive USD
 *   notional (never price × notional again), and `price` is the real forced
 *   order's average execution price. The ball is drawn at that price.
 * - `side` is the **liquidation** side, not the aggressor side: a `long`
 *   liquidation is the forced SELL that closes a long, a `short` liquidation is
 *   the forced BUY that closes a short.
 */
import type { LiquidationSide } from './aggregatedLiquidations.ts'
import type { Liq3dDisplayFilter } from './liquidations3dFilter.ts'
import { LIQ3D_DISPLAY_FILTER_DEFAULT } from './liquidations3dFilter.ts'

/**
 * Candle buckets this widget can render. A subset of the chart intervals; the
 * backend has served `1m` klines and the shared relay all along, so adding it needs
 * no backend change.
 */
export const LIQ3D_TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h'] as const

export type Liq3dTimeframe = (typeof LIQ3D_TIMEFRAMES)[number]

/** The only feed the widget claims: the existing backend's Binance USD-M BTCUSDT data. */
export const LIQ3D_EXCHANGE = 'binance' as const
export const LIQ3D_SYMBOL = 'BTCUSDT' as const

export type Liq3dSide = LiquidationSide

/**
 * Ball layouts that keep a ball at its real execution price.
 *
 * The supplied package also shipped gravity "free" / "sorted" piles. Those
 * layouts stack balls by size inside the candle body and therefore encode *no*
 * price, which would contradict "ball height = real execution price", so they
 * are intentionally not ported (see `docs/WIDGET-GUIDE.md`).
 */
export const LIQ3D_BALL_MODES = ['pinned', 'axis'] as const

export type Liq3dBallMode = (typeof LIQ3D_BALL_MODES)[number]

/** Chart of the last candles, or the single forming candle. */
export type Liq3dStage = 'chart' | 'single'

export type Liq3dFadeMode = 'off' | 'wick' | 'body'

/** One real candle, epoch milliseconds. */
export type Liq3dCandle = {
  /** Candle open time: the UTC bucket start, epoch milliseconds. */
  openTime: number
  /** Last millisecond of the candle (`openTime + duration - 1`). */
  closeTime: number
  open: number
  high: number
  low: number
  close: number
}

/** One real liquidation event, ready for the scene. */
export type Liq3dBall = {
  /** Open time (ms) of the candle bucket that contains `timeMs`. */
  candleOpen: number
  /** Stable identity: the relay event id, identical across history/live/reconnect. */
  id: string
  side: Liq3dSide
  /** Positive USD notional of the liquidation, straight from the normalized event. */
  notionalUsd: number
  /** Real execution price of the forced order (`ap`), in USD. */
  price: number
  /** Execution time used for replay ordering, epoch milliseconds. */
  timeMs: number
  /**
   * True when the stored row has no distinct trade time (`trade_time === time`).
   * Imported rows fall back to the event time; a live row can legitimately have
   * both equal too, so this is disclosed, never used as an "import" label.
   */
  eventTimeFallback: boolean
}

/**
 * Visual tuning knobs (the supplied package's "Tune" panel, minus the palette
 * overrides that wrote to `<html>`). Values are absolute, not deltas.
 */
export type Liq3dTuning = {
  /** Room environment light (scene.environmentIntensity) — the main PBR fill. */
  envLight: number
  keyLight: number
  /** PBR ball roughness (0 glossy … 1 matte). */
  roughness: number
  /** Soft shader: overall brightness, shadow-side lift, rim and highlight strength. */
  softExposure: number
  softGround: number
  softRim: number
  softSpec: number
  /** Multipliers on the ball colours' saturation / lightness. */
  ballSaturation: number
  ballLightness: number
  /** Wick balls (Fade on): + blends toward the card colour, − toward black. */
  wickFade: number
  /** Candle body width × (x only, depth unchanged). */
  bodyWidth: number
}

export const LIQ3D_TUNING_RANGES: Record<
  keyof Liq3dTuning,
  { min: number; max: number; step: number; label: string }
> = {
  envLight: { min: 0, max: 2, step: 0.01, label: 'Ambient (env)' },
  keyLight: { min: 0, max: 3, step: 0.01, label: 'Key light' },
  roughness: { min: 0, max: 1, step: 0.01, label: 'Roughness' },
  softExposure: { min: 0.5, max: 1.8, step: 0.01, label: 'Soft brightness' },
  softGround: { min: 0.4, max: 1.2, step: 0.01, label: 'Soft shadow lift' },
  softRim: { min: 0, max: 1, step: 0.01, label: 'Soft rim' },
  softSpec: { min: 0, max: 0.6, step: 0.01, label: 'Soft highlight' },
  ballSaturation: { min: 0, max: 2, step: 0.01, label: 'Ball saturation ×' },
  ballLightness: { min: 0.4, max: 1.6, step: 0.01, label: 'Ball lightness ×' },
  wickFade: { min: -1, max: 1, step: 0.01, label: 'Wick balls light/dark' },
  bodyWidth: { min: 0.2, max: 1.5, step: 0.01, label: 'Candle width ×' },
}

/** The look the scene starts from; `resetLook()` returns to exactly these values. */
export const LIQ3D_TUNING_DEFAULTS: Liq3dTuning = {
  envLight: 1,
  keyLight: 1.2,
  roughness: 0.35,
  softExposure: 1.15,
  softGround: 0.62,
  softRim: 0.28,
  softSpec: 0.14,
  ballSaturation: 1,
  ballLightness: 1,
  wickFade: 0.5,
  bodyWidth: 1,
}

export const LIQ3D_TUNING_KEYS = Object.keys(LIQ3D_TUNING_RANGES) as (keyof Liq3dTuning)[]

/** Per-instance overrides; `null` means "use the theme/market semantic colour". */
export type Liq3dColors = {
  long: string | null
  short: string | null
}

export const LIQ3D_DEFAULT_COLORS: Liq3dColors = { long: null, short: null }

/** Everything the widget persists per panel instance. */
export type Liq3dSettings = {
  timeframe: Liq3dTimeframe
  /**
   * Display filter (bubbles only): minimum source USD notional and liquidation side.
   * It never affects candles, the raw buffer or the backend.
   */
  filter: Liq3dDisplayFilter
  ballMode: Liq3dBallMode
  stage: Liq3dStage
  wickBoxes: boolean
  fadeMode: Liq3dFadeMode
  softBalls: boolean
  tuning: Liq3dTuning
  colors: Liq3dColors
}

export const LIQ3D_DEFAULT_SETTINGS: Liq3dSettings = {
  timeframe: '5m',
  filter: LIQ3D_DISPLAY_FILTER_DEFAULT,
  ballMode: 'pinned',
  stage: 'chart',
  wickBoxes: false,
  fadeMode: 'off',
  softBalls: true,
  tuning: LIQ3D_TUNING_DEFAULTS,
  colors: LIQ3D_DEFAULT_COLORS,
}
