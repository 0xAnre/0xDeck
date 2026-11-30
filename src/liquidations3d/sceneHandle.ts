/**
 * The imperative surface the panel drives the lazily loaded WebGL scene with.
 *
 * This module is **type-only** and imports no three.js, so `Liquidations3DPanel`
 * can hold a handle without pulling the 3D chunk into the initial bundle: the
 * chunk is fetched only when this widget is actually mounted.
 */
import type {
  Liq3dBall,
  Liq3dBallMode,
  Liq3dCandle,
  Liq3dFadeMode,
  Liq3dStage,
  Liq3dTuning,
} from '@/market/liquidations3dTypes'
import type { Liq3dSceneStats } from '@/market/liquidations3dRender'

export type Liq3dSceneHandle = {
  /** Merge candles (history page, live forming candle, or the initial snapshot). */
  upsertCandles(candles: readonly Liq3dCandle[]): void
  /** Add or update one real liquidation event ball. */
  upsertBall(ball: Liq3dBall): void
  /** Bulk form of `upsertBall` for the retained buffer at mount. */
  upsertBalls(balls: readonly Liq3dBall[]): void
  /** Forget events the panel's retention buffer evicted (oldest-first). */
  dropBalls(balls: readonly Liq3dBall[]): void
  setBallMode(mode: Liq3dBallMode): void
  setStage(stage: Liq3dStage): void
  setWickBoxes(show: boolean): void
  setBallFadeMode(mode: Liq3dFadeMode): void
  setSoftBalls(soft: boolean): void
  setTuning(tuning: Partial<Liq3dTuning>): void
  resetLook(): void
  setBallColors(colors: { long?: string | null; short?: string | null }): void
  /** Display filter (bubbles only): minimum USD notional and liquidation side. */
  setDisplayFilter(filter: { minNotionalUsd: number; side: 'both' | 'long' | 'short' }): void
  /** Real seconds each replayed candle takes (the replay speed control). */
  setReplaySpeed(secondsPerCandle: number): void
  /** Replay the recorded events from a candle open time (ms). */
  startReplay(openTime: number): void
  stopReplay(): void
  goLive(): void
  redistribute(): void
  stats(): Liq3dSceneStats
  /** Zoom the camera by a factor (<1 shows more candles, >1 fewer). */
  zoomBy(factor: number): void
  /** Reset the camera framing and return to the live candle. */
  resetCamera(): void
  /** Tear the scene down now (the view does this on unmount as well). */
  dispose(): void
}

export type Liq3dViewState = {
  live: boolean
  replaying: boolean
  /** Open time (ms) of the rightmost drawn candle. */
  headOpen: number
  /** Open time (ms) of the leftmost drawn candle. */
  oldestOpen: number
}
