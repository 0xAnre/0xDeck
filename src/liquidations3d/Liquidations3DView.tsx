import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import type { Liq3dSceneStats } from '@/market/liquidations3dRender'
import type { Liq3dSettings } from '@/market/liquidations3dTypes'
import {
  Liquidations3DScene,
  REPLAY_SECONDS_PER_CANDLE,
} from './Liquidations3DScene'
import type { Liq3dSceneHandle, Liq3dViewState } from './sceneHandle'
import './liquidations3d.css'

/**
 * The lazily loaded 3D surface. `Liquidations3DPanel` imports this module through
 * `React.lazy`, so no three.js code (and no WebGL context) exists until a
 * `3D Liquidations` panel is actually mounted.
 */

/** A press that moves less than this (px) is a click (pick a candle), not an orbit drag. */
const CLICK_SLOP_PX = 5

type Liquidations3DViewProps = {
  settings: Liq3dSettings
  /** Replay start picking: a click on a candle calls `onPickCandle`. */
  picking: boolean
  onSceneReady: (handle: Liq3dSceneHandle | null) => void
  onViewChange: (state: Liq3dViewState) => void
  onStats: (stats: Liq3dSceneStats) => void
  onPickCandle: (openTime: number) => void
  onFatalError: (message: string) => void
}

export default function Liquidations3DView(props: Liquidations3DViewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const openRef = useRef<HTMLSpanElement>(null)
  const closeRef = useRef<HTMLSpanElement>(null)
  const highRef = useRef<HTMLSpanElement>(null)
  const lowRef = useRef<HTMLSpanElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const pressRef = useRef<{ x: number; y: number } | null>(null)
  const sceneRef = useRef<Liquidations3DScene | null>(null)
  // The scene callbacks are stored in a ref (updated by an effect) so the mount
  // effect never re-runs for a callback identity change.
  const callbacksRef = useRef({
    onSceneReady: props.onSceneReady,
    onViewChange: props.onViewChange,
    onStats: props.onStats,
    onFatalError: props.onFatalError,
  })

  useEffect(() => {
    callbacksRef.current = {
      onSceneReady: props.onSceneReady,
      onViewChange: props.onViewChange,
      onStats: props.onStats,
      onFatalError: props.onFatalError,
    }
  }, [props.onFatalError, props.onSceneReady, props.onStats, props.onViewChange])

  useEffect(() => {
    const host = hostRef.current
    const open = openRef.current
    const close = closeRef.current
    const high = highRef.current
    const low = lowRef.current
    const time = timeRef.current
    if (!host || !open || !close || !high || !low || !time) return

    let scene: Liquidations3DScene
    try {
      scene = new Liquidations3DScene(
        host,
        { open, close, high, low, time },
        {
          onViewChange: (state) => callbacksRef.current.onViewChange(state),
          onStats: (stats) => callbacksRef.current.onStats(stats),
        },
      )
    } catch (error) {
      // A scene that failed to construct may still have attached a canvas:
      // clear the host instead of leaving a dead element behind.
      host.replaceChildren()
      callbacksRef.current.onFatalError(
        error instanceof Error ? error.message : 'The 3D scene could not start',
      )
      return
    }
    sceneRef.current = scene
    scene.setReplaySpeed(REPLAY_SECONDS_PER_CANDLE)
    scene.refreshTheme()

    const resizeObserver = new ResizeObserver(() => scene.resize())
    resizeObserver.observe(host)

    const handle: Liq3dSceneHandle = {
      upsertCandles: (candles) => scene.upsertCandles(candles),
      upsertBall: (ball) => scene.upsertBall(ball),
      upsertBalls: (balls) => scene.upsertBalls(balls),
      dropBalls: (balls) => scene.dropBalls(balls),
      setBallMode: (mode) => scene.setBallMode(mode),
      setStage: (stage) => scene.setStage(stage),
      setWickBoxes: (show) => scene.setWickBoxes(show),
      setBallFadeMode: (mode) => scene.setBallFadeMode(mode),
      setSoftBalls: (soft) => scene.setSoftBalls(soft),
      setTuning: (tuning) => scene.setTuning(tuning),
      resetLook: () => scene.resetLook(),
      setBallColors: (colors) => scene.setBallColors(colors),
      setDisplayFilter: (filter) => scene.setDisplayFilter(filter),
      setReplaySpeed: (secondsPerCandle) => scene.setReplaySpeed(secondsPerCandle),
      startReplay: (openTime) => scene.startReplay(openTime),
      stopReplay: () => scene.stopReplay(),
      goLive: () => scene.goLive(),
      zoomBy: (factor) => scene.zoomBy(factor),
      resetCamera: () => scene.resetCamera(),
      redistribute: () => scene.redistribute(),
      stats: () => scene.stats(),
      dispose: () => scene.dispose(),
    }
    callbacksRef.current.onSceneReady(handle)

    return () => {
      callbacksRef.current.onSceneReady(null)
      resizeObserver.disconnect()
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  // Runs after the mount effect (which creates the scene) and on every settings
  // change. Each setter is idempotent, so re-applying the whole record is cheap.
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    scene.setStage(props.settings.stage)
    scene.setBallMode(props.settings.ballMode)
    scene.setWickBoxes(props.settings.wickBoxes)
    scene.setBallFadeMode(props.settings.fadeMode)
    scene.setSoftBalls(props.settings.softBalls)
    scene.setTuning(props.settings.tuning)
    scene.setBallColors(props.settings.colors)
    scene.setDisplayFilter(props.settings.filter)
  }, [props.settings])

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden">
      <div
        ref={hostRef}
        className={cn('liq3d-stage', props.picking && 'liq3d-stage--picking')}
        aria-hidden
        onPointerDown={(event) => {
          pressRef.current = { x: event.clientX, y: event.clientY }
        }}
        onClick={(event) => {
          const press = pressRef.current
          pressRef.current = null
          if (!props.picking || !press) return
          if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP_PX) {
            return
          }
          const open = sceneRef.current?.pickCandle(event.clientX, event.clientY)
          if (open != null) props.onPickCandle(open)
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
      />
      <div
        data-liq3d-hud
        className="pointer-events-none absolute inset-0 text-[0.6875rem] tabular-nums"
      >
        <div className="absolute left-2 top-1.5 flex flex-col gap-0.5 text-muted-foreground">
          <span ref={timeRef} className="text-foreground" hidden />
          <span ref={openRef} hidden />
          <span ref={highRef} hidden />
          <span ref={lowRef} hidden />
          <span ref={closeRef} className="liq3d-readout-close text-foreground" hidden />
        </div>
      </div>
    </div>
  )
}
