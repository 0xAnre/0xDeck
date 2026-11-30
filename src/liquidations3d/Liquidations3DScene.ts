import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { resolveThemeCssColor } from '@/lib/resolveCssColor'
import { MARKET_SEMANTIC_NEGATIVE_COLOR, MARKET_SEMANTIC_POSITIVE_COLOR } from '@/market/marketSemanticColors'
import { liq3dBallPriceExtents, type Liq3dPriceExtent } from '@/market/liquidations3d'
import {
  LIQ3D_BALLS_PER_CANDLE,
  LIQ3D_INITIAL_BALL_CAPACITY,
  LIQ3D_VISIBLE_CANDLES,
  emptyLiq3dBudget,
  type Liq3dSceneBudget,
  type Liq3dSceneStats,
} from '@/market/liquidations3dRender'
import {
  LIQ3D_DISPLAY_FILTER_DEFAULT,
  isLiq3dEventEligible,
  liq3dFeedPool,
  normalizeLiq3dDisplayFilter,
  type Liq3dDisplayFilter,
} from '@/market/liquidations3dFilter'
import {
  LIQ3D_TUNING_DEFAULTS,
  type Liq3dBall,
  type Liq3dBallMode,
  type Liq3dCandle,
  type Liq3dFadeMode,
  type Liq3dStage,
  type Liq3dTuning,
} from '@/market/liquidations3dTypes'
import { clampLiq3dTuningValue } from '@/market/liquidations3dStorage'
import {
  liq3dNextBallCapacity,
  liq3dSlotPaddingSlots,
  liq3dViewRange,
} from '@/market/liquidations3dViewport'
import { BallPool, SPAWN_INTERVAL_S, type PoolBounds } from './ballPool'
import { CandleView, type CandleStyle } from './candleView'
import { absorbPanDelta } from './panAbsorb'
import { createSoftBallMaterial, setSoftBallLook } from './softBallMaterial'
import type { Liq3dViewState } from './sceneHandle'

/**
 * WebGL scene for the **3D Liquidations** widget (Issue #284).
 *
 * The look (glass candle prisms, glossy/clay balls, oblique projection, orbit,
 * wheel-scroll through time) is adapted from the user-supplied
 * `datacandle3d-widget` package. What changed, and why:
 *
 * - **Balls are real liquidation events** — one ball per event id at its own
 *   execution price, so the vertical axis is real price. The supplied gravity
 *   piles that stacked balls by size are gone; only the two price-true layouts
 *   (`pinned`, `axis`) remain.
 * - **Candles are real OHLC** from the existing Binance klines REST/WS feeds.
 *   Nothing is synthesized, and the forming candle never claims an intra-candle
 *   price path we do not have.
 * - **Replay** advances a virtual clock through the *recorded events*: a ball
 *   appears when its execution time passes, while the candle it belongs to shows
 *   its final OHLC (the UI discloses that).
 * - **Lifecycle** — the render loop and physics pause when the widget is off
 *   screen or the document is hidden, resume without losing state, and `dispose()`
 *   removes every listener, timer, geometry, material, texture and the GPU
 *   context.
 * - **Budget** — every cap is counted and reported (`stats()`), so a retained
 *   event is never silently undrawn.
 */

/** Oblique projection: depth z is drawn shifted by z·K along OBLIQUE_ANGLE. */
const OBLIQUE_K = 0.75
const OBLIQUE_ANGLE = (55 * Math.PI) / 180
const SHEAR_X = OBLIQUE_K * Math.cos(OBLIQUE_ANGLE)
const SHEAR_Y = OBLIQUE_K * Math.sin(OBLIQUE_ANGLE)

/** Candles on screen (the forming one included). */
const CHART_CANDLES = LIQ3D_VISIBLE_CANDLES
/** Smallest price range (USD, top to bottom) the vertical scale zooms into. */
const MIN_RANGE_USD = 24
/** Camera distance along +z; any value works for an orthographic camera, it just orbits. */
const CAMERA_DISTANCE = 1000
const MIN_ZOOM = 0.2
const MAX_ZOOM = 8

export type CameraView = {
  position: [number, number, number]
  target: [number, number, number]
  zoom: number
}
/** Starting camera (also where a double-click returns). */
const DEFAULT_VIEW: CameraView = {
  position: [321.82, -48.99, 945.53],
  target: [0, 0, 0],
  zoom: 0.99,
}
/** Vertical px kept free above/below the candles for labels and the header row. */
const EDGE_MARGIN_PX = 30

/** Easing (1/s) of the shared vertical scale and centre. */
const SCALE_EASE = 4
/** Easing (1/s) of the chart's horizontal position (the slide on a new candle, and scrolling). */
const SHIFT_EASE = 5
/** Replay pace: real seconds per candle (the speed control picks from this). */
export const REPLAY_SECONDS_PER_CANDLE = 6
/** A scroll rests on whole candles this long after the last wheel event. */
const SCROLL_SNAP_MS = 180
/** Plane-end cue: dash pattern (px) of the ghost, and the next-base pulse floor. */
const GHOST_DASH_PX = 4
const GHOST_GAP_PX = 4
const CAP_PULSE_MIN = 0.7
/** Overall opacity of the approaching next-candle base (edges pulse up to this). */
const NEXT_BASE_OPACITY = 0.45
const BRIDGE_FILL_OPACITY = 0.06
const BRIDGE_EDGE_OPACITY = 0.55
/** Ball pool: share of the pool's volume the balls fill, smallest ball radius (px), and the
 *  minimum pool height (× body width) so a near-doji candle still has room for balls. */
const BALL_FILL = 0.45
const BALL_MIN_R = 1.5
const BALL_MAX_R_FRAC = 0.42
const MIN_POOL_HEIGHT_FRAC = 0.6
const BALL_SCALE_EASE = 3
/** Ball tint vs. the semantic colours: a little darker and less saturated, so the glossy
 *  highlights read as light rather than washing the hue out. */
const BALL_SATURATION = 0.72
const BALL_LIGHTNESS = 0.55
/** Wick fade: how strongly a wick-price ball is shifted (+ toward the card colour, − toward
 *  black), and over how many px past the body edge it reaches that. */
const WICK_FADE_RAMP_PX = 6
const BLACK = new THREE.Color(0, 0, 0)

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

const PRICE_FORMAT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})

function formatPrice(value: number): string {
  return PRICE_FORMAT.format(value)
}

function formatChange(close: number, open: number): string {
  const diff = close - open
  const pct = open > 0 ? (diff / open) * 100 : 0
  const sign = diff >= 0 ? '+' : '-'
  return `${sign}${Math.abs(diff).toFixed(1)} · ${sign}${Math.abs(pct).toFixed(3)}%`
}

function readCssVar(el: HTMLElement, name: string): string {
  return getComputedStyle(el).getPropertyValue(name)
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

function unitSegments(points: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geometry
}

function ballTint(base: THREE.Color): THREE.Color {
  const hsl = { h: 0, s: 0, l: 0 }
  // Adjust in sRGB so "darker / less saturated" matches what the eye sees.
  base.getHSL(hsl, THREE.SRGBColorSpace)
  return new THREE.Color().setHSL(
    hsl.h,
    hsl.s * BALL_SATURATION,
    hsl.l * BALL_LIGHTNESS,
    THREE.SRGBColorSpace,
  )
}

/**
 * Orthographic camera with an oblique shear in view space: x' = x − SHEAR_X·d, y' = y − SHEAR_Y·d.
 * d is the depth relative to the orbit target measured along the *horizontal* view direction
 * (the view axis with world-up removed), so world-vertical lines get no shift and stay vertical
 * on screen however the camera is orbited or tilted. Re-applied whenever three (or OrbitControls
 * zoom) rebuilds the projection.
 */
class ObliqueOrthographicCamera extends THREE.OrthographicCamera {
  /** Linear part of the view-space shear; its inverse keeps the balls round. */
  readonly shear = new THREE.Matrix4()
  readonly unshear = new THREE.Matrix4()
  private shearFull = new THREE.Matrix4()
  private tiltY = Number.NaN
  private tiltZ = Number.NaN

  /** Rebuild the shear for the current orbit (call after the camera moves). */
  updateShear(): void {
    this.updateMatrixWorld()
    // World up in view space is (0, uy, uz) — OrbitControls never rolls the camera.
    const e = this.matrixWorldInverse.elements
    const uy = e[5]
    const uz = e[6]
    if (uy === this.tiltY && uz === this.tiltZ) return
    this.tiltY = uy
    this.tiltZ = uz
    // Horizontal depth axis A = (0, −uz, uy); d = A·(p − target), target at view (0, 0, −D).
    const D = CAMERA_DISTANCE
    this.shear.set(
      1, SHEAR_X * uz, -SHEAR_X * uy, 0,
      0, 1 + SHEAR_Y * uz, -SHEAR_Y * uy, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    )
    this.unshear.copy(this.shear).invert()
    this.shearFull.copy(this.shear)
    this.shearFull.elements[12] = -SHEAR_X * uy * D
    this.shearFull.elements[13] = -SHEAR_Y * uy * D
    this.updateProjectionMatrix()
  }

  updateProjectionMatrix(): void {
    super.updateProjectionMatrix()
    // Undefined while the base constructor runs (fields are not initialised yet).
    if (!this.shearFull) return
    this.projectionMatrix.multiply(this.shearFull)
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
  }
}

export type Liquidations3DLabels = {
  open: HTMLElement
  close: HTMLElement
  high: HTMLElement
  low: HTMLElement
  /** Date / time (UTC) of the candle the readout shows; only while scrolled back. */
  time: HTMLElement
}

export type Liquidations3DCallbacks = {
  onViewChange: (state: Liq3dViewState) => void
  onStats: (stats: Liq3dSceneStats) => void
}

type ThemeColors = {
  up: THREE.Color
  down: THREE.Color
  plane: THREE.Color
  cap: THREE.Color
  /** Long-liquidation ball colour (forced SELL). */
  ballLong: THREE.Color
  /** Short-liquidation ball colour (forced BUY). */
  ballShort: THREE.Color
  /** The card background: faded (wick) balls blend toward it. */
  stage: THREE.Color
}

type Band = {
  fill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  edges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
}

/** Stats are pushed at most this often, so physics frames never drive React state. */
const STATS_INTERVAL_MS = 500

export class Liquidations3DScene {
  private container: HTMLElement
  /** Where wheel events are caught (capture): the canvas host, so a panel drag never steals them. */
  private wheelTarget: HTMLElement
  private labels: Liquidations3DLabels
  private callbacks: Liquidations3DCallbacks
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera: ObliqueOrthographicCamera
  /** Per-frame ball correction: undoes the projection shear in world space. */
  private roundBalls = new THREE.Matrix4()
  private viewRotation = new THREE.Matrix4()
  private world = new THREE.Group()

  /** Open-price bridges, one per candle plus the forming candle → next base; grown on demand. */
  private bridges: Band[] = []
  /** Dashed band from the forming candle to the right edge: the time still to come. */
  private ghost: THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>
  /** Next candle's base: rides in from the right and lands on the forming candle at the close. */
  private nextBaseEdges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private nextBaseFill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  /** Balls, every candle in one instanced mesh (positions offset by each candle's x). */
  private ballMesh: THREE.InstancedMesh<
    THREE.SphereGeometry,
    THREE.MeshPhysicalMaterial | THREE.ShaderMaterial
  >
  /** Demand-driven instanced-ball capacity (grows to the visible balls). */
  private ballCapacity = LIQ3D_INITIAL_BALL_CAPACITY
  private glossMaterial: THREE.MeshPhysicalMaterial
  private softMaterial: THREE.ShaderMaterial
  private softBalls = true
  private ballFadeMode: Liq3dFadeMode = 'off'
  private fadedColor = new THREE.Color()
  private tuning: Liq3dTuning = { ...LIQ3D_TUNING_DEFAULTS }
  private longColorOverride: string | null = null
  private shortColorOverride: string | null = null
  /** Soft studio reflections for the glossy balls (only PBR materials sample it). */
  private envMap: THREE.Texture | null = null
  private ambient: THREE.AmbientLight
  private keyLight: THREE.DirectionalLight
  private ballMatrix = new THREE.Matrix4()
  private ballPos = new THREE.Vector3()

  /** Every loaded candle, by open time (history pages + live). */
  private klines = new Map<number, Liq3dCandle>()
  /** Every loaded event, per candle open time; a candle's pool is built from it on screen. */
  private ballData = new Map<number, Map<string, Liq3dBall>>()
  /** Real price envelope of the loaded events per candle (fits the vertical scale). */
  private ballExtents = new Map<number, Liq3dPriceExtent>()
  private retainedCount = 0
  private longEvents = 0
  private shortEvents = 0
  private longNotional = 0
  private shortNotional = 0
  /** Display filter (bubbles only) and its eligibility counters over the retained set. */
  private filter: Liq3dDisplayFilter = LIQ3D_DISPLAY_FILTER_DEFAULT
  private eligibleLong = 0
  private eligibleShort = 0
  private eligibleLongNotional = 0
  private eligibleShortNotional = 0
  private eligibleCount = 0
  private drawnBalls = 0
  /** Replay: virtual clock (ms) running from the picked candle's open up to now; null = off. */
  private replay: { clock: number } | null = null
  private replaySecPerCandle = REPLAY_SECONDS_PER_CANDLE
  /** Per replay candle: the clock its pool has already been fed up to. */
  private replayFedUntil = new Map<number, number>()
  private pickVec = new THREE.Vector3()
  /** Slots (fractional) at the canvas's left / right edge for the current camera. */
  private frame = { min: 0, max: CHART_CANDLES }
  private intervalMs = 0
  private latestOpen: number | null = null
  /** A candle that just opened live: its view grows from the open plane. */
  private freshOpen: number | null = null
  /** Scroll target as a candle index (open / interval) of the rightmost slot; null = live. */
  private viewHead: number | null = null
  /** Eased rightmost-slot candle index everything is laid out from. */
  private shownHead = Number.NaN
  private snapTimer: number | null = null
  /** Loaded candles the current padded frame intersects (selection size). */
  private frameLoadedCandles = 0
  /**
   * Last orbit-controls target (full x/y/z). Every pan translation is absorbed:
   * the gesture becomes a **time scroll** (and a no-op vertically) instead of
   * dragging the whole candle strip out of the canvas.
   */
  private lastTarget: THREE.Vector3 | null = null
  /** Real visible price range (USD) the last vertical fit covered. */
  private fitRangeUsd = 0
  /** The first candles shown pour their balls in; later ones (scrolled in) appear settled. */
  private initialPour = true
  /** On-screen candles only, oldest first, with their ball pools. */
  private views: CandleView[] = []
  private pools = new Map<number, BallPool>()
  private ballMode: Liq3dBallMode = 'pinned'
  private showWickBoxes = false
  private stage: Liq3dStage = 'chart'
  private colors: ThemeColors
  private width = 1
  private height = 1
  private bodyWidth = 30
  private bodyDepth = 27
  private slotSpacing = 1
  /** Chart: x of the forming candle's slot (CHART_CANDLES − 1); the others line up left of it. */
  private formingSlotX = 0
  /** Next-base centre x at the candle's start: one slot right of the forming candle. */
  private nextBaseStart = 0
  /** Single mode: half-length of the open plane (reaches past both edges at the view angle). */
  private planeHalf = 1
  private controls: OrbitControls
  private pxPerUsd = 1
  private centerPrice = 0

  private raf = 0
  private lastFrameMs = 0
  private disposed = false
  /** False while the widget is off screen or the document is hidden: rAF is not scheduled. */
  private active = true
  private visible = true
  private documentVisible = true
  private intersection: IntersectionObserver | null = null
  private themeObserver: MutationObserver | null = null
  private lastStatsMs = 0
  private lastStatsKey = ''
  private frames = 0

  constructor(
    container: HTMLElement,
    labels: Liquidations3DLabels,
    callbacks: Liquidations3DCallbacks,
  ) {
    this.container = container
    this.labels = labels
    this.callbacks = callbacks

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setClearColor(0x000000, 0)
    container.appendChild(this.renderer.domElement)

    this.camera = new ObliqueOrthographicCamera(-1, 1, 1, -1, -10000, 10000)
    this.camera.position.set(0, 0, CAMERA_DISTANCE)
    this.camera.lookAt(0, 0, 0)
    this.camera.position.set(...DEFAULT_VIEW.position)
    this.camera.zoom = DEFAULT_VIEW.zoom

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.12
    this.controls.screenSpacePanning = true
    this.controls.minZoom = MIN_ZOOM
    this.controls.maxZoom = MAX_ZOOM
    this.controls.target.set(...DEFAULT_VIEW.target)
    this.controls.update()
    this.controls.saveState()
    this.renderer.domElement.addEventListener('dblclick', this.resetView)
    // On the whole widget (the overlay's labels too), in capture: runs before
    // OrbitControls' own wheel zoom on the canvas, so it can claim the event.
    this.wheelTarget = container
    this.wheelTarget.addEventListener('wheel', this.onWheel, { capture: true, passive: false })

    this.scene.add(this.world)

    this.colors = this.readColors()

    this.ghost = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        dashSize: GHOST_DASH_PX,
        gapSize: GHOST_GAP_PX,
        transparent: true,
        opacity: 0.7,
        depthTest: false,
      }),
    )
    this.nextBaseEdges = new THREE.LineSegments(
      unitSegments([
        -0.5, 0, 0.5, 0.5, 0, 0.5,
        0.5, 0, 0.5, 0.5, 0, -0.5,
        0.5, 0, -0.5, -0.5, 0, -0.5,
        -0.5, 0, -0.5, -0.5, 0, 0.5,
      ]),
      new THREE.LineBasicMaterial({ transparent: true, depthTest: false }),
    )
    this.nextBaseFill = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.04,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    )
    this.ghost.renderOrder = 1
    this.nextBaseFill.renderOrder = 1
    this.nextBaseEdges.renderOrder = 1
    this.world.add(this.ghost, this.nextBaseFill, this.nextBaseEdges)

    // Glossy lacquered look: a clear coat over a slightly rough base.
    this.glossMaterial = new THREE.MeshPhysicalMaterial({
      roughness: LIQ3D_TUNING_DEFAULTS.roughness,
      metalness: 0,
      clearcoat: 0.6,
      clearcoatRoughness: 0.06,
      envMapIntensity: 0.1,
    })
    this.softMaterial = createSoftBallMaterial()
    this.ballCapacity = LIQ3D_INITIAL_BALL_CAPACITY
    this.ballMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 24, 16),
      this.glossMaterial,
      this.ballCapacity,
    )
    this.ballMesh.count = 0
    this.ballMesh.frustumCulled = false
    this.ballMesh.renderOrder = 2
    this.scene.add(this.ballMesh)
    // The room environment is a nicety, not a prerequisite: a browser that cannot
    // build the PMREM texture still gets a lit, usable scene instead of a failed one.
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer)
      this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
      pmrem.dispose()
      this.scene.environment = this.envMap
    } catch {
      this.envMap = null
    }
    this.ambient = new THREE.AmbientLight(0xffffff, 0.25)
    this.keyLight = new THREE.DirectionalLight(0xffffff, LIQ3D_TUNING_DEFAULTS.keyLight)
    this.keyLight.position.set(-1, 2, 3)
    this.scene.add(this.ambient, this.keyLight)

    this.applyMaterial()
    this.applyColors()
    this.resize()
    this.observeActivity()
    // Off screen / hidden at mount: no frame is scheduled until it becomes active.
    this.active = false
    this.setActive(this.visible && this.documentVisible)
  }

  // ---------------------------------------------------------------- data

  /** Add or update real candles (history pages and the live candle, any order). */
  upsertCandles(candles: readonly Liq3dCandle[]): void {
    for (const kline of candles) {
      this.intervalMs = kline.closeTime + 1 - kline.openTime
      this.klines.set(kline.openTime, kline)
      if (this.latestOpen == null || kline.openTime > this.latestOpen) {
        // A candle opening live grows from its open plane; the first data just appears.
        if (this.latestOpen != null && !this.replay) this.freshOpen = kline.openTime
        this.latestOpen = kline.openTime
        if (this.viewHead == null) this.notifyView()
      }
    }
  }

  /** One real liquidation event: keep it, and grow/add its ball on screen. */
  upsertBall(ball: Liq3dBall): void {
    let windows = this.ballData.get(ball.candleOpen)
    if (!windows) {
      windows = new Map()
      this.ballData.set(ball.candleOpen, windows)
    }
    if (windows.has(ball.id)) return
    windows.set(ball.id, ball)
    this.retainedCount += 1
    if (ball.side === 'long') {
      this.longEvents += 1
      this.longNotional += ball.notionalUsd
    } else {
      this.shortEvents += 1
      this.shortNotional += ball.notionalUsd
    }
    if (isLiq3dEventEligible(ball, this.filter)) {
      this.eligibleCount += 1
      if (ball.side === 'long') {
        this.eligibleLong += 1
        this.eligibleLongNotional += ball.notionalUsd
      } else {
        this.eligibleShort += 1
        this.eligibleShortNotional += ball.notionalUsd
      }
    }
    const extent = this.ballExtents.get(ball.candleOpen)
    if (!extent) {
      this.ballExtents.set(ball.candleOpen, {
        min: ball.price,
        max: ball.price,
        count: 1,
      })
    } else {
      extent.min = Math.min(extent.min, ball.price)
      extent.max = Math.max(extent.max, ball.price)
      extent.count += 1
    }
    // Ineligible events (display filter) stay retained but never enter a pool, so the
    // per-candle draw cap is spent on eligible events only.
    if (!isLiq3dEventEligible(ball, this.filter)) return
    // A replay owns the forming candle and later ones: an event is drawn when the
    // replay clock passes it, and a late event that is already due is fed right away.
    const forming = this.formingOpen()
    if (this.replay && forming != null) {
      if (ball.candleOpen > forming) return
      if (ball.candleOpen === forming && ball.timeMs > this.replay.clock) return
    }
    this.pools.get(ball.candleOpen)?.upsert(ball)
  }

  upsertBalls(balls: readonly Liq3dBall[]): void {
    for (const ball of balls) this.upsertBall(ball)
  }

  /**
   * Evict events the panel's retention buffer dropped (oldest-first).
   *
   * The scene must forget them too: otherwise "retained" would keep growing without
   * bound, the legend would count events the panel no longer holds, and an evicted
   * ball could still be drawn. Each affected candle's price envelope is recomputed so
   * the vertical scale stops making room for events that are gone.
   */
  dropBalls(balls: readonly Liq3dBall[]): void {
    if (balls.length === 0) return
    const touched = new Set<number>()
    for (const ball of balls) {
      const windows = this.ballData.get(ball.candleOpen)
      if (!windows || !windows.delete(ball.id)) continue
      this.retainedCount -= 1
      if (ball.side === 'long') {
        this.longEvents -= 1
        this.longNotional -= ball.notionalUsd
      } else {
        this.shortEvents -= 1
        this.shortNotional -= ball.notionalUsd
      }
      if (isLiq3dEventEligible(ball, this.filter)) {
        this.eligibleCount -= 1
        if (ball.side === 'long') {
          this.eligibleLong -= 1
          this.eligibleLongNotional -= ball.notionalUsd
        } else {
          this.eligibleShort -= 1
          this.eligibleShortNotional -= ball.notionalUsd
        }
      }
      this.pools.get(ball.candleOpen)?.remove(ball.id)
      touched.add(ball.candleOpen)
    }
    for (const open of touched) this.recomputeBallExtent(open)
  }

  /** Rebuild one candle's real price envelope from the events it still retains. */
  private recomputeBallExtent(open: number): void {
    const windows = this.ballData.get(open)
    if (!windows || windows.size === 0) {
      this.ballData.delete(open)
      this.ballExtents.delete(open)
      return
    }
    const extent: Liq3dPriceExtent = { min: Infinity, max: -Infinity, count: 0 }
    for (const ball of windows.values()) {
      if (ball.price < extent.min) extent.min = ball.price
      if (ball.price > extent.max) extent.max = ball.price
      extent.count += 1
    }
    this.ballExtents.set(open, extent)
  }

  /** The candle (open time) under a screen point, or null when none is near. */
  pickCandle(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (clientY < rect.top || clientY > rect.bottom) return null
    const px = clientX - rect.left
    let best: number | null = null
    let bestDist = this.slotSpacing * this.camera.zoom * 0.6
    for (const view of this.views) {
      // World-vertical lines stay vertical on screen, so the candle's axis is one screen x.
      this.pickVec.set(view.x, 0, 0).project(this.camera)
      const dist = Math.abs(((this.pickVec.x + 1) / 2) * rect.width - px)
      if (dist < bestDist) {
        bestDist = dist
        best = view.openTime
      }
    }
    return best
  }

  // ---------------------------------------------------------------- replay

  /** Replay the recorded events from `open` (a loaded candle) up to now, then carry on live. */
  startReplay(open: number): void {
    if (!this.klines.has(open) || this.intervalMs <= 0) return
    if (this.snapTimer != null) window.clearTimeout(this.snapTimer)
    this.replay = { clock: open }
    this.viewHead = null
    this.replayFedUntil.clear()
    this.disposeViews()
    this.shownHead = Number.NaN
    this.freshOpen = null
    this.initialPour = false
    this.notifyView()
  }

  /** End a replay now: every candle gets all its balls and the chart is live again. */
  stopReplay(): void {
    if (!this.replay) return
    this.replay = null
    this.replayFedUntil.clear()
    if (this.latestOpen != null) this.freshOpen = this.latestOpen
    for (const [open, pool] of this.pools) {
      pool.spawnInterval = SPAWN_INTERVAL_S
      this.feedPool(pool, open, Infinity)
    }
    this.notifyView()
  }

  /** Real seconds each replayed candle takes (the speed control calls this). */
  setReplaySpeed(secondsPerCandle: number): void {
    if (!Number.isFinite(secondsPerCandle) || secondsPerCandle <= 0) return
    this.replaySecPerCandle = secondsPerCandle
    const pool = this.replay ? this.pools.get(this.formingOpen() ?? -1) : undefined
    if (pool) pool.spawnInterval = this.replaySpawnInterval()
  }

  /** The clock candles are drawn at: the replay's while one runs, else the wall clock. */
  now(): number {
    return this.replay ? this.replay.clock : Date.now()
  }

  /** Pour every shown candle's balls in again from the start of its price band. */
  redistribute(): void {
    this.replayFedUntil.clear()
    const forming = this.formingOpen()
    for (const view of this.views) {
      const pool = this.newPool()
      const until =
        this.replay && view.openTime === forming ? this.replay.clock : Infinity
      this.feedPool(pool, view.openTime, until)
      this.pools.set(view.openTime, pool)
    }
  }

  /** Scroll by `candles` (negative = back in time); stops at the oldest loaded candle and at live. */
  scrollBy(candles: number): void {
    if (this.stage === 'single' || this.replay || this.latestOpen == null || this.intervalMs <= 0) {
      return
    }
    const latest = this.latestOpen / this.intervalMs
    const next = THREE.MathUtils.clamp(
      (this.viewHead ?? latest) + candles,
      this.minHead(),
      latest,
    )
    this.viewHead = next >= latest - 1e-6 ? null : next
    if (this.snapTimer != null) window.clearTimeout(this.snapTimer)
    this.snapTimer = window.setTimeout(this.snapScroll, SCROLL_SNAP_MS)
    this.notifyView()
  }

  /** Back to following the live candle. */
  goLive(): void {
    if (this.viewHead == null) return
    this.viewHead = null
    this.notifyView()
  }

  // ---------------------------------------------------------------- look

  /** Chart of the last candles (true) or the single forming candle (false). */
  setStage(stage: Liq3dStage): void {
    if (stage === this.stage) return
    this.stage = stage
    this.disposeViews()
    this.viewHead = null
    this.shownHead = Number.NaN
    this.resize()
    this.notifyView()
  }

  /** Soft shader look for the balls (painterly wrap light, rim, gentle highlight). */
  setSoftBalls(soft: boolean): void {
    if (soft === this.softBalls) return
    this.softBalls = soft
    this.applyMaterial()
  }

  setBallMode(mode: Liq3dBallMode): void {
    this.ballMode = mode
    for (const pool of this.pools.values()) pool.mode = mode
  }

  setWickBoxes(show: boolean): void {
    this.showWickBoxes = show
  }

  setBallFadeMode(mode: Liq3dFadeMode): void {
    this.ballFadeMode = mode
  }

  /** Current tuning knobs (the Tune panel reads these). */
  getTuning(): Liq3dTuning {
    return { ...this.tuning }
  }

  /** Override tuning knobs live. */
  setTuning(tuning: Partial<Liq3dTuning>): void {
    let resize = false
    for (const key of Object.keys(tuning) as (keyof Liq3dTuning)[]) {
      const value = tuning[key]
      if (value === undefined) continue
      const next = clampLiq3dTuningValue(key, value)
      if (key === 'bodyWidth' && next !== this.tuning.bodyWidth) resize = true
      this.tuning[key] = next
    }
    if (resize) this.resize()
    this.applyTuning()
  }

  /** Drop every tuning / colour override: back to the documented defaults. */
  resetLook(): void {
    this.tuning = { ...LIQ3D_TUNING_DEFAULTS }
    this.longColorOverride = null
    this.shortColorOverride = null
    this.resize()
    this.applyMaterial()
    this.refreshTheme()
  }

  /** Current long / short ball colours as sRGB hex (for the colour pickers). */
  getBallColors(): { long: string; short: string } {
    const palette = this.paletteColors()
    return {
      long: this.longColorOverride ?? `#${palette.ballLong.getHexString(THREE.SRGBColorSpace)}`,
      short: this.shortColorOverride ?? `#${palette.ballShort.getHexString(THREE.SRGBColorSpace)}`,
    }
  }

  /** Colour-picker override: balls take the picked colour; null restores the semantic colour. */
  setBallColors(colors: { long?: string | null; short?: string | null }): void {
    if (colors.long !== undefined) this.longColorOverride = colors.long || null
    if (colors.short !== undefined) this.shortColorOverride = colors.short || null
    this.refreshTheme()
  }

  /**
   * Change the display filter (minimum USD notional / liquidation side).
   *
   * Presentation only: retained events, replay data and candles are untouched, so a
   * lowered threshold restores already-retained bubbles immediately (no fetch). The
   * visible pools are rebuilt from the retained buffer with the new predicate, so the
   * per-candle 96 cap counts eligible events only.
   */
  setDisplayFilter(filter: Partial<Liq3dDisplayFilter>): void {
    const next = normalizeLiq3dDisplayFilter({ ...this.filter, ...filter })
    if (next.minNotionalUsd === this.filter.minNotionalUsd && next.side === this.filter.side) {
      return
    }
    this.filter = next
    this.recountEligibility()
    this.redistribute()
    this.notifyView()
  }

  /** Recompute the eligible counters over the retained buffer (O(retained), on change only). */
  private recountEligibility(): void {
    this.eligibleLong = 0
    this.eligibleShort = 0
    this.eligibleLongNotional = 0
    this.eligibleShortNotional = 0
    this.eligibleCount = 0
    for (const windows of this.ballData.values()) {
      for (const ball of windows.values()) {
        if (!isLiq3dEventEligible(ball, this.filter)) continue
        this.eligibleCount += 1
        if (ball.side === 'long') {
          this.eligibleLong += 1
          this.eligibleLongNotional += ball.notionalUsd
        } else {
          this.eligibleShort += 1
          this.eligibleShortNotional += ball.notionalUsd
        }
      }
    }
  }

  /** Re-read palette variables after a theme switch. */
  refreshTheme(): void {
    this.colors = this.readColors()
    this.applyColors()
  }

  // ---------------------------------------------------------------- lifecycle

  /** Called by the view on every ResizeObserver tick. */
  resize(): void {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.width = w
    this.height = h
    this.renderer.setSize(w, h, false)
    this.camera.left = -w / 2
    this.camera.right = w / 2
    this.camera.top = h / 2
    this.camera.bottom = -h / 2
    this.camera.updateProjectionMatrix()

    const gz = () => this.bodyDepth / 2
    if (this.stage === 'chart') {
      const fullSpacing = w / (CHART_CANDLES + 1)
      this.formingSlotX = -w / 2 + fullSpacing * (CHART_CANDLES - 0.5)
      this.slotSpacing = fullSpacing * this.tuning.bodyWidth
      this.bodyWidth = THREE.MathUtils.clamp(Math.min(fullSpacing * 0.5, h * 0.24), 8, 120)
    } else {
      this.slotSpacing = w
      this.bodyWidth = THREE.MathUtils.clamp(Math.min(w * 0.16, h * 0.24), 24, 120)
    }
    // The width knob only changes x, the depth stays — a slimmer, flatter prism.
    this.bodyDepth = this.bodyWidth * 0.9
    this.bodyWidth = Math.max(3, this.bodyWidth * this.tuning.bodyWidth)
    // Sheared front/back edges shift by ±(depth/2)·SHEAR_X, so add that to still reach the edges.
    const shearPad = gz() * SHEAR_X
    this.planeHalf = w / 2 + shearPad
    this.nextBaseStart =
      this.stage === 'chart'
        ? Math.min(this.slotX(CHART_CANDLES), w / 2 - this.bodyWidth / 2 - shearPad - 6)
        : Math.max(0, w / 2 - this.bodyWidth / 2 - shearPad - 10)

    // Ghost is built in px (not scaled) so the dash pattern stays a fixed on-screen size.
    const z = gz()
    const [g0, g1] =
      this.stage === 'chart'
        ? [0, w / 2 + shearPad - this.slotX(CHART_CANDLES - 1)]
        : [-this.planeHalf, this.planeHalf]
    this.ghost.geometry.dispose()
    this.ghost.geometry = unitSegments([g0, 0, z, g1, 0, z, g0, 0, -z, g1, 0, -z])
    this.ghost.computeLineDistances()
  }

  /** Diagnostics: what is drawn, what is retained, and the live GPU resource counts. */
  stats(): Liq3dSceneStats {
    const budget: Liq3dSceneBudget = emptyLiq3dBudget()
    budget.renderedCandles = this.views.length
    budget.frameLoadedCandles = this.frameLoadedCandles
    budget.viewFirstOpen = this.views.length > 0 ? this.views[0].openTime : 0
    budget.viewLastOpen = this.views.length > 0 ? this.views[this.views.length - 1].openTime : 0
    budget.screenPxPerUsd = this.pxPerUsd * this.camera.zoom
    budget.priceRangeUsd = this.fitRangeUsd
    budget.renderedBalls = this.drawnBalls
    budget.retainedBalls = this.retainedCount
    let cappedBalls = 0
    let cappedCandles = 0
    for (const pool of this.pools.values()) {
      if (pool.cappedCount <= 0) continue
      cappedBalls += pool.cappedCount
      cappedCandles += 1
    }
    budget.cappedBalls = cappedBalls
    budget.cappedCandles = cappedCandles
    budget.longEvents = this.longEvents
    budget.shortEvents = this.shortEvents
    budget.eligibleBalls = this.eligibleCount
    budget.filteredBalls = Math.max(0, this.retainedCount - this.eligibleCount)
    budget.longNotionalUsd = this.longNotional
    budget.shortNotionalUsd = this.shortNotional
    const outside = this.countOutsideRange()
    budget.outsideRangeEvents = outside.events
    budget.outsideRangeCandles = outside.candles
    const resources = this.countSceneResources()
    budget.geometries = resources.geometries
    budget.materials = resources.materials
    budget.textures = resources.textures
    const render = this.renderer.info.render
    budget.drawCalls = render.calls
    budget.triangles = render.triangles
    budget.frames = this.frames
    return {
      budget,
      legend: {
        long: {
          side: 'long',
          events: this.eligibleLong,
          notionalUsd: this.eligibleLongNotional,
        },
        short: {
          side: 'short',
          events: this.eligibleShort,
          notionalUsd: this.eligibleShortNotional,
        },
        events: this.eligibleLong + this.eligibleShort,
        notionalUsd: this.eligibleLongNotional + this.eligibleShortNotional,
      },
    }
  }

  /**
   * Events priced outside their own candle's high/low. They are drawn at their real
   * price (the vertical scale fits their envelope), so the panel reports the count
   * instead of moving, clamping or hiding them. Counted only when stats are
   * published (twice a second), never per frame. This mirrors the pure, unit-tested
   * `liq3dBallsOutsideCandleRange` rule; the scene walks its own maps to avoid
   * materialising arrays for a 20k-event buffer.
   */
  private countOutsideRange(): { events: number; candles: number } {
    let events = 0
    let candles = 0
    for (const [open, balls] of this.ballData) {
      const candle = this.klines.get(open)
      if (!candle || balls.size === 0) continue
      let outside = 0
      for (const ball of balls.values()) {
        if (ball.price < candle.low || ball.price > candle.high) outside += 1
      }
      if (outside > 0) {
        events += outside
        candles += 1
      }
    }
    return { events, candles }
  }

  /**
   * Live scene resources: unique geometries/materials/textures reachable from the
   * scene graph. This is the leak signal a timeframe switch or a closed panel must
   * not grow (the renderer's own `info.memory` counts GPU textures/geometries, but
   * not materials, so the traversal is the authoritative count).
   */
  private countSceneResources(): {
    geometries: number
    materials: number
    textures: number
  } {
    const geometries = new Set<string>()
    const materials = new Set<string>()
    const textures = new Set<string>()
    if (this.envMap) textures.add(this.envMap.uuid)
    this.scene.traverse((object) => {
      const renderable = object as unknown as {
        geometry?: THREE.BufferGeometry
        material?: THREE.Material | THREE.Material[]
      }
      if (renderable.geometry) geometries.add(renderable.geometry.uuid)
      const material = renderable.material
      if (!material) return
      for (const entry of Array.isArray(material) ? material : [material]) {
        materials.add(entry.uuid)
        for (const value of Object.values(entry as unknown as Record<string, unknown>)) {
          if (value instanceof THREE.Texture) textures.add(value.uuid)
        }
      }
    })
    return {
      geometries: geometries.size,
      materials: materials.size,
      textures: textures.size,
    }
  }

  /**
   * Zoom the camera by `factor` (plain-wheel equivalent), clamped to the scene's zoom
   * range. More candles become visible as the camera zooms out; only in-frame candles
   * get views/pools, so this never reloads or re-processes the retained history.
   */
  zoomBy(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return
    const next = THREE.MathUtils.clamp(this.camera.zoom * factor, MIN_ZOOM, MAX_ZOOM)
    if (Math.abs(next - this.camera.zoom) < 1e-6) return
    this.camera.zoom = next
    this.camera.updateProjectionMatrix()
    this.controls.update()
    this.updateFrame()
    this.notifyView()
  }

  /** Back to the default camera framing and the live candle (button equivalent of double-click). */
  resetCamera(): void {
    this.controls.reset()
    this.lastTarget = null
    this.goLive()
    this.updateFrame()
    this.notifyView()
  }

  /**
   * Turn camera **pan translation** into a time scroll and keep the strip anchored.
   *
   * OrbitControls moves the camera *and* the target along the camera's world
   * right/up vectors, and those carry a depth (z) component at this oblique orbit.
   * Undoing only x/y therefore left a residual z translation that walked the candle
   * strip up/right out of the canvas. Here the **full** 3D translation is undone from
   * both (their offset, i.e. the view direction, is unchanged), and the horizontal
   * part - its projection on the camera's world right vector - becomes a `viewHead`
   * shift: the strip stays in the canvas while older candles enter from the left.
   * Vertical pan projects to zero on that vector, so it is anchored (no drift), and
   * orbit / zoom never move the target, so neither is absorbed as a pan.
   */
  private absorbPan(): void {
    const target = this.controls.target
    if (this.lastTarget === null) {
      this.lastTarget = target.clone()
      return
    }
    // Read the camera's world right column after the controls update: it is the
    // direction the pan translation actually followed.
    this.camera.updateMatrixWorld()
    const e = this.camera.matrixWorld.elements
    const absorbed = absorbPanDelta(
      this.camera.position,
      target,
      this.lastTarget,
      { x: e[0], y: e[1], z: e[2] },
      this.slotSpacing,
    )
    if (!absorbed) return
    this.camera.position.set(absorbed.position.x, absorbed.position.y, absorbed.position.z)
    target.set(absorbed.target.x, absorbed.target.y, absorbed.target.z)
    this.lastTarget.copy(target)
    if (this.stage !== 'chart' || this.intervalMs <= 0 || this.replay) return
    const latest = this.latestOpen == null ? null : this.latestOpen / this.intervalMs
    if (latest === null) return
    // Dragging the strip right (target moves left, slots < 0) walks backwards in time.
    const next = THREE.MathUtils.clamp(
      (this.viewHead ?? latest) + absorbed.slots,
      this.minHead(),
      latest,
    )
    this.viewHead = next >= latest - 1e-6 ? null : next
    this.notifyView()
  }

  /** Pause/resume the render loop (widget off screen, workspace inactive, document hidden). */
  setActive(active: boolean): void {
    if (this.disposed) return
    if (active === this.active) return
    this.active = active
    if (active) {
      this.lastFrameMs = performance.now()
      this.scheduleFrame()
    } else {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.intersection?.disconnect()
    this.intersection = null
    this.themeObserver?.disconnect()
    document.removeEventListener('visibilitychange', this.onDocumentVisibility)
    this.renderer.domElement.removeEventListener('dblclick', this.resetView)
    this.wheelTarget.removeEventListener('wheel', this.onWheel, { capture: true })
    if (this.snapTimer != null) window.clearTimeout(this.snapTimer)
    this.snapTimer = null
    this.controls.dispose()
    this.disposeViews()
    for (const band of this.bridges) this.disposeBand(band)
    this.bridges = []
    this.ghost.geometry.dispose()
    this.ghost.material.dispose()
    this.nextBaseEdges.geometry.dispose()
    this.nextBaseEdges.material.dispose()
    this.nextBaseFill.geometry.dispose()
    this.nextBaseFill.material.dispose()
    this.ballMesh.geometry.dispose()
    this.ballMesh.dispose()
    this.glossMaterial.dispose()
    this.softMaterial.dispose()
    this.envMap?.dispose()
    this.renderer.dispose()
    // Release the GPU context explicitly: a timeframe switch or a closed panel must
    // not leave a WebGL context (browsers cap them) behind.
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  // ---------------------------------------------------------------- internals

  private get slotCount(): number {
    return this.stage === 'chart' ? CHART_CANDLES : 1
  }

  /** Slot centre x. Chart: 0 = oldest, CHART_CANDLES − 1 = forming, CHART_CANDLES = next base. */
  private slotX(slot: number): number {
    if (this.stage !== 'chart') return slot * this.width
    return this.formingSlotX + this.slotSpacing * (slot - (CHART_CANDLES - 1))
  }

  /** Lowest scroll target: the oldest loaded candle in the leftmost slot. */
  private minHead(): number {
    const latest = (this.latestOpen ?? 0) / this.intervalMs
    let oldest: number | null = null
    for (const open of this.klines.keys()) {
      if (oldest === null || open < oldest) oldest = open
    }
    if (oldest === null) return latest
    return Math.min(latest, Math.ceil(oldest / this.intervalMs) + CHART_CANDLES - 1)
  }

  /** Rightmost-slot candle index the chart is heading to. */
  private headTarget(): number {
    const forming = (this.formingOpen() ?? 0) / this.intervalMs
    return this.stage === 'chart' && this.viewHead != null && !this.replay
      ? this.viewHead
      : forming
  }

  /** The forming candle's open: the live one, or the one the replay clock is in. */
  private formingOpen(): number | null {
    if (!this.replay || this.intervalMs <= 0) return this.latestOpen
    return Math.floor(this.replay.clock / this.intervalMs) * this.intervalMs
  }

  /**
   * The candle as drawn now: its real OHLC. A replay does not rebuild an
   * intra-candle price path (the liquidation feed cannot provide one), it only
   * hides candles that have not opened yet at the replay clock.
   */
  private klineAt(open: number): Liq3dCandle | undefined {
    const kline = this.klines.get(open)
    if (!kline) return undefined
    if (!this.replay) return kline
    const forming = this.formingOpen()
    if (forming != null && open > forming) return undefined
    return kline
  }

  /** Advance the replay clock; move on to the next candle (skipping gaps); end at now. */
  private advanceReplay(dt: number): void {
    const replay = this.replay
    if (!replay || this.intervalMs <= 0) return
    replay.clock += (dt * this.intervalMs) / this.replaySecPerCandle
    const open = this.formingOpen()
    if (open != null && !this.klines.has(open)) {
      // A gap in the record: jump to the next stored candle.
      let next = Infinity
      for (const key of this.klines.keys()) {
        if (key > open && key < next) next = key
      }
      if (Number.isFinite(next)) replay.clock = next
    }
    if (replay.clock >= Date.now()) {
      this.stopReplay()
    }
  }

  /**
   * Feed only the events whose execution time the replay clock just passed, so a
   * replay frame never re-sorts a candle's whole event list.
   */
  private feedReplayPool(pool: BallPool, open: number, until: number): void {
    const fed = this.replayFedUntil.get(open)
    if (fed !== undefined && until <= fed) return
    const updates = [...(this.ballData.get(open)?.values() ?? [])]
      .filter(
        (ball) =>
          ball.timeMs <= until &&
          (fed === undefined || ball.timeMs > fed) &&
          isLiq3dEventEligible(ball, this.filter),
      )
      .sort((a, b) => a.timeMs - b.timeMs || (a.id < b.id ? -1 : 1))
    for (const ball of updates) pool.upsert(ball)
    this.replayFedUntil.set(open, until)
  }

  private replaySpawnInterval(): number {
    return Math.min(SPAWN_INTERVAL_S, this.replaySecPerCandle / 200)
  }

  private newPool(): BallPool {
    const pool = new BallPool(LIQ3D_BALLS_PER_CANDLE)
    pool.mode = this.ballMode
    return pool
  }

  /**
   * Give a pool the candle's eligible balls whose execution time is at/before `until`.
   *
   * The display filter and the replay bound select first; the pool's own capacity
   * applies the 96-draw cap and **counts** every refused event (`cappedCount`), so a
   * dense candle reports `held` instead of silently dropping the overflow. Pre-capping
   * the list here made that counter structurally unreachable.
   */
  private feedPool(pool: BallPool, open: number, until: number): void {
    liq3dFeedPool(pool, this.ballData.get(open)?.values() ?? [], this.filter, until)
  }

  private snapScroll = (): void => {
    this.snapTimer = null
    if (this.viewHead == null || this.latestOpen == null) return
    const latest = this.latestOpen / this.intervalMs
    const snapped = Math.min(latest, Math.max(this.minHead(), Math.round(this.viewHead)))
    this.viewHead = snapped >= latest ? null : snapped
    this.notifyView()
  }

  private notifyView(): void {
    if (this.latestOpen == null || this.intervalMs <= 0) return
    const head = Math.round(this.headTarget()) * this.intervalMs
    this.callbacks.onViewChange({
      live: this.viewHead == null && !this.replay,
      replaying: this.replay != null,
      headOpen: head,
      oldestOpen: head - Math.ceil(CHART_CANDLES - 1 - this.frame.min) * this.intervalMs,
    })
  }

  /**
   * Horizontal swipe or shift+wheel scrolls through time; plain wheel stays camera zoom. A
   * horizontal swipe is always claimed, even when it cannot scroll, so the browser never takes
   * it as a back / forward gesture.
   */
  private onWheel = (event: WheelEvent): void => {
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
    if (!horizontal && !event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    if (this.stage !== 'chart' || this.replay) return
    let delta = horizontal ? event.deltaX : event.deltaY
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16
    else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= this.width
    this.scrollBy(delta / this.slotSpacing)
  }

  /** Slot of a candle under the current (eased) head: chart CHART_CANDLES − 1 = head. */
  private slotOfOpen(open: number): number {
    const k = open / this.intervalMs
    if (this.stage !== 'chart') return k - (this.formingOpen() ?? 0) / this.intervalMs
    return CHART_CANDLES - 1 - (this.shownHead - k)
  }

  /**
   * Keep a view (and ball pool) for exactly the candles on screen or half in at an edge: create
   * the ones that scrolled / slid in, dispose the ones that left.
   */
  private syncViews(dt: number): void {
    if (this.latestOpen == null || this.intervalMs <= 0) return
    const target = this.headTarget()
    // A long jump (e.g. back to live) skips ahead instead of sweeping past every candle between.
    if (!Number.isFinite(this.shownHead)) this.shownHead = target
    else if (Math.abs(target - this.shownHead) > CHART_CANDLES) {
      this.shownHead = target - Math.sign(target - this.shownHead) * CHART_CANDLES
    }
    this.shownHead += (target - this.shownHead) * (1 - Math.exp(-SHIFT_EASE * dt))
    if (Math.abs(target - this.shownHead) < 1e-4) this.shownHead = target

    const wanted = new Set<number>()
    if (this.stage === 'chart') {
      // The frame (plus a geometry-derived edge pad) can hold far more slot positions
      // than candles: a zoomed-out or orbited view is mostly future/empty slots. The
      // budget must therefore be spent on **loaded candles the frame intersects**, not
      // on positions — otherwise real on-screen candles were silently hidden.
      const paddingSlots = liq3dSlotPaddingSlots({
        bodyWidth: this.bodyWidth,
        bodyDepth: this.bodyDepth,
        slotSpacing: this.slotSpacing,
        shearX: SHEAR_X,
      })
      const range = liq3dViewRange({
        frameMin: this.frame.min,
        frameMax: this.frame.max,
        shownHead: this.shownHead,
        paddingSlots,
        slots: CHART_CANDLES,
      })
      const loaded: number[] = []
      for (let k = range.firstK; k <= range.lastK; k += 1) {
        const open = k * this.intervalMs
        if (this.klineAt(open)) loaded.push(k)
      }
      // Every loaded candle this frame intersects is drawn: culling is geometric
      // only, never a count budget on candles.
      // No cap: every loaded candle the padded frame intersects is drawn.
      for (const k of loaded) wanted.add(k * this.intervalMs)
      this.frameLoadedCandles = loaded.length
    } else {
      this.frameLoadedCandles = 0
      const forming = this.formingOpen()
      if (forming != null && this.klineAt(forming)) wanted.add(forming)
    }

    const kept: CandleView[] = []
    for (const view of this.views) {
      if (wanted.has(view.openTime)) {
        kept.push(view)
        wanted.delete(view.openTime)
      } else {
        view.dispose()
        this.pools.delete(view.openTime)
      }
    }
    const forming = this.formingOpen()
    for (const open of wanted) {
      const kline = this.klineAt(open)
      if (!kline) continue
      const grow = open === this.freshOpen
      const view = new CandleView(kline, this.slotX(this.slotOfOpen(open)), grow)
      this.world.add(view.group)
      kept.push(view)
      const pool = this.newPool()
      if (this.replay && open === forming) {
        // The replay drops this candle's balls in itself as its clock passes them.
        pool.spawnInterval = this.replaySpawnInterval()
      } else {
        pool.instant = !this.initialPour && !grow
        this.feedPool(pool, open, Infinity)
      }
      this.pools.set(open, pool)
    }
    this.freshOpen = null
    if (kept.length > 0) this.initialPour = false
    kept.sort((a, b) => a.openTime - b.openTime)
    this.views = kept
    for (const view of this.views) {
      view.kline = this.klineAt(view.openTime) ?? view.kline
      view.animate(dt, this.slotX(this.slotOfOpen(view.openTime)))
    }
    // Replay: balls of the forming candle whose execution time has passed.
    const replayPool = this.replay && forming != null ? this.pools.get(forming) : undefined
    if (replayPool && forming != null && this.replay) {
      replayPool.spawnInterval = this.replaySpawnInterval()
      this.feedReplayPool(replayPool, forming, this.replay.clock)
    }
  }

  private disposeViews(): void {
    for (const view of this.views) view.dispose()
    this.views = []
    this.pools.clear()
    this.replayFedUntil.clear()
  }

  private readColors(): ThemeColors {
    const colors = this.paletteColors()
    for (const ball of [colors.ballLong, colors.ballShort]) {
      if (this.tuning.ballSaturation === 1 && this.tuning.ballLightness === 1) break
      const hsl = { h: 0, s: 0, l: 0 }
      ball.getHSL(hsl, THREE.SRGBColorSpace)
      ball.setHSL(
        hsl.h,
        THREE.MathUtils.clamp(hsl.s * this.tuning.ballSaturation, 0, 1),
        THREE.MathUtils.clamp(hsl.l * this.tuning.ballLightness, 0, 1),
        THREE.SRGBColorSpace,
      )
    }
    colors.stage = this.readStageColor()
    return colors
  }

  /** The card background, for fading balls toward it. */
  private readStageColor(): THREE.Color {
    const host = this.container.parentElement ?? this.container
    const raw = getComputedStyle(host).backgroundColor
    try {
      if (raw && raw !== 'rgba(0, 0, 0, 0)') return new THREE.Color(raw)
    } catch {
      // fall through to the token
    }
    return this.tokenColor(host, '--card', '#151b23')
  }

  private tokenColor(el: HTMLElement, name: string, fallback: string): THREE.Color {
    return new THREE.Color(resolveThemeCssColor(readCssVar(el, name), fallback))
  }

  private paletteColors(): ThemeColors {
    const el = this.container
    const long = this.longColorOverride ?? MARKET_SEMANTIC_NEGATIVE_COLOR
    const short = this.shortColorOverride ?? MARKET_SEMANTIC_POSITIVE_COLOR
    return {
      // Candle direction keeps the app's existing up/down tokens.
      up: this.tokenColor(el, '--up', '#22c55e'),
      down: this.tokenColor(el, '--down', '#ef4444'),
      plane: this.tokenColor(el, '--muted-foreground', '#6b7280'),
      cap: this.tokenColor(el, '--foreground', '#e6edf3'),
      // Ball colour is the liquidation side: long = forced SELL (red), short = forced BUY (green).
      ballLong: ballTint(new THREE.Color(long)),
      ballShort: ballTint(new THREE.Color(short)),
      stage: new THREE.Color(),
    }
  }

  /** Default: dark glossy lacquer over the room environment. */
  private applyMaterial(): void {
    setSoftBallLook(this.softMaterial)
    this.ballMesh.material = this.softBalls ? this.softMaterial : this.glossMaterial
    const material = this.glossMaterial
    material.clearcoat = 0.6
    material.clearcoatRoughness = 0.06
    material.sheen = 0
    material.envMapIntensity = 0.1
    material.needsUpdate = true
    this.applyTuning()
  }

  /** Apply the current tuning values to the materials, lights and soft-shader uniforms. */
  private applyTuning(): void {
    const u = this.softMaterial.uniforms
    this.scene.environmentIntensity = this.tuning.envLight
    this.ambient.intensity = 0.25
    this.keyLight.intensity = this.tuning.keyLight
    this.keyLight.position.set(-1, 2, 3)
    this.glossMaterial.roughness = this.tuning.roughness
    u.uExposure.value = this.tuning.softExposure
    ;(u.uGround.value as THREE.Color).setRGB(
      this.tuning.softGround,
      this.tuning.softGround * 0.955,
      this.tuning.softGround,
    )
    u.uRim.value = this.tuning.softRim
    u.uSpec.value = this.tuning.softSpec
  }

  private applyColors(): void {
    for (const band of this.bridges) {
      band.fill.material.color.copy(this.colors.plane)
      band.edges.material.color.copy(this.colors.plane)
    }
    this.ghost.material.color.copy(this.colors.plane)
    this.nextBaseEdges.material.color.copy(this.colors.cap)
    this.nextBaseFill.material.color.copy(this.colors.cap)
  }

  /** Vertical px available above and below the chart's centre line. */
  private availableHalfHeight(): number {
    const bandHalf = (this.bodyDepth / 2) * SHEAR_Y
    return Math.max(20, this.height / 2 - bandHalf - EDGE_MARGIN_PX)
  }

  /**
   * Centre price and px/USD that fit every shown candle high/low **and** the real
   * prices of its events, so an event outside the candle's range is still drawn at
   * its true price instead of being clamped or cut off.
   */
  private targetScale(): { center: number; scale: number } {
    let high = -Infinity
    let low = Infinity
    for (const view of this.views) {
      const slot = this.slotOfOpen(view.openTime)
      if (slot < this.frame.min || slot > this.frame.max) continue
      high = Math.max(high, view.kline.high, view.shownHigh)
      low = Math.min(low, view.kline.low, view.shownLow)
      const extent = this.ballExtents.get(view.openTime)
      if (extent) {
        high = Math.max(high, extent.max)
        low = Math.min(low, extent.min)
      }
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      this.fitRangeUsd = 0
      return { center: 0, scale: 1 }
    }
    this.fitRangeUsd = Math.max(0, high - low)
    const forming = this.views[this.views.length - 1]
    if (this.stage !== 'chart' && forming) {
      // Single: the open plane stays on the widget's centre line.
      const open = forming.kline.open
      const half = Math.max(MIN_RANGE_USD / 2, high - open, open - low)
      return { center: open, scale: this.availableHalfHeight() / half }
    }
    const range = Math.max(MIN_RANGE_USD, high - low)
    return { center: (high + low) / 2, scale: (2 * this.availableHalfHeight()) / range }
  }

  private scheduleFrame(): void {
    if (this.disposed || !this.active || this.raf !== 0) return
    this.raf = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    this.raf = 0
    if (this.disposed || !this.active) return
    const dt = Math.min(0.1, Math.max(0, (now - this.lastFrameMs) / 1000))
    this.lastFrameMs = now
    this.controls.update()
    this.absorbPan()
    this.update(dt)
    this.renderer.render(this.scene, this.camera)
    this.frames += 1
    this.publishStats(now)
    this.scheduleFrame()
  }

  /** Push the budget/legend at most every STATS_INTERVAL_MS, so a physics frame never updates React. */
  private publishStats(now: number): void {
    if (now - this.lastStatsMs < STATS_INTERVAL_MS) return
    this.lastStatsMs = now
    const stats = this.stats()
    const key = [
      stats.budget.renderedCandles,
      stats.budget.renderedBalls,
      stats.budget.retainedBalls,
      stats.budget.cappedBalls,
      stats.budget.longEvents,
      stats.budget.shortEvents,
      Math.round(stats.budget.longNotionalUsd),
      Math.round(stats.budget.shortNotionalUsd),
      stats.budget.outsideRangeEvents,
      stats.budget.outsideRangeCandles,
      stats.budget.eligibleBalls,
      stats.budget.filteredBalls,
      stats.budget.geometries,
      stats.budget.materials,
      stats.budget.textures,
      stats.budget.drawCalls,
      Math.floor(stats.budget.frames / 10),
    ].join('|')
    if (key === this.lastStatsKey) return
    this.lastStatsKey = key
    this.callbacks.onStats(stats)
  }

  /** Which slots the canvas edges fall on, for the current orbit / zoom / pan. */
  private updateFrame(): void {
    const prevMin = Math.floor(this.frame.min)
    this.camera.updateShear()
    // World-vertical lines stay vertical on screen, so screen x is linear in world x (at z = 0).
    const ndc0 = this.pickVec.set(0, 0, 0).project(this.camera).x
    const ndcPerSlot =
      this.pickVec.set(this.slotSpacing, 0, 0).project(this.camera).x - ndc0
    if (this.stage !== 'chart' || !(Math.abs(ndcPerSlot) > 1e-4)) {
      this.frame = { min: 0, max: CHART_CANDLES }
    } else {
      const slotAt = (ndc: number) =>
        (ndc - ndc0) / ndcPerSlot -
        this.formingSlotX / this.slotSpacing +
        (CHART_CANDLES - 1)
      const a = slotAt(-1)
      const b = slotAt(1)
      this.frame = { min: Math.min(a, b), max: Math.max(a, b) }
    }
    // More of the past came into frame (zoomed out, panned): maybe load older candles.
    if (Math.floor(this.frame.min) < prevMin) this.notifyView()
  }

  private update(dt: number): void {
    this.updateFrame()
    this.advanceReplay(dt)
    this.syncViews(dt)
    // The readout shows the rightmost slot's candle (the forming one while live).
    const headOpen =
      this.latestOpen == null ? null : Math.round(this.headTarget()) * this.intervalMs
    const formingOpen = this.formingOpen()
    const readout =
      headOpen == null
        ? undefined
        : (this.klineAt(headOpen) ??
          (formingOpen == null ? undefined : this.klineAt(formingOpen)))
    const live = (this.viewHead == null || this.stage !== 'chart') && !this.replay
    for (const [name, label] of Object.entries(this.labels)) {
      label.hidden = !readout || (name === 'time' && live)
    }
    this.ghost.visible = false
    this.nextBaseEdges.visible = false
    this.nextBaseFill.visible = false
    if (readout) this.updateLabels(readout)
    if (this.views.length === 0) {
      this.drawnBalls = 0
      this.ballMesh.count = 0
      for (const band of this.bridges) band.fill.visible = band.edges.visible = false
      return
    }

    const target = this.targetScale()
    const scaleStep = 1 - Math.exp(-SCALE_EASE * dt)
    this.centerPrice += (target.center - this.centerPrice) * scaleStep
    this.pxPerUsd += (target.scale - this.pxPerUsd) * scaleStep
    const toY = (price: number) => (price - this.centerPrice) * this.pxPerUsd

    const style: CandleStyle = {
      bodyWidth: this.bodyWidth,
      bodyDepth: this.bodyDepth,
      toY,
      showWickBoxes: this.showWickBoxes,
      up: this.colors.up,
      down: this.colors.down,
      wickBox: this.colors.plane,
    }

    // Each candle's bridge: a band at its open, from the previous candle (or the edge).
    let neededBalls = 0
    for (const view of this.views) {
      const pool = this.pools.get(view.openTime)
      if (pool) neededBalls += Math.min(pool.size, LIQ3D_BALLS_PER_CANDLE)
    }
    this.ensureBallCapacity(neededBalls)
    let bandIndex = 0
    let ballCount = 0
    // Spheres would come out sheared by the oblique projection: pre-apply its inverse (in world
    // space, for the current orbit) so they still render round.
    this.camera.updateShear()
    this.viewRotation.extractRotation(this.camera.matrixWorldInverse)
    this.roundBalls
      .copy(this.viewRotation)
      .transpose()
      .multiply(this.camera.unshear)
      .multiply(this.viewRotation)
    for (const view of this.views) {
      const ext = view.layout(style)
      const prevX = this.stage === 'chart' ? view.x - this.slotSpacing : -this.planeHalf
      this.placeBand(bandIndex, prevX, view.x, ext.openY)
      bandIndex += 1
      ballCount = this.updateBalls(
        dt,
        view,
        ext.bodyTop,
        ext.bodyBottom,
        ext.isUp,
        toY,
        ballCount,
      )
    }
    this.drawnBalls = ballCount
    this.ballMesh.count = ballCount
    this.ballMesh.instanceMatrix.needsUpdate = true
    if (this.ballMesh.instanceColor) this.ballMesh.instanceColor.needsUpdate = true

    // The forming candle's next base, its band and the ghost: only while it is on screen.
    const forming = this.views[this.views.length - 1]
    if (forming.openTime !== formingOpen) {
      for (let i = bandIndex; i < this.bridges.length; i += 1) {
        this.bridges[i].fill.visible = this.bridges[i].edges.visible = false
      }
      return
    }
    const remaining = this.remainingFraction(forming.kline)
    const formingX = forming.x
    const baseX =
      formingX + (this.nextBaseStart - this.slotX(this.slotCount - 1)) * remaining
    // Chart: the next base rides a band at the live close (the next candle's open).
    const nextOpenY = this.stage === 'chart' ? toY(forming.shownClose) : toY(forming.kline.open)
    if (this.stage === 'chart') {
      this.placeBand(bandIndex, formingX, Math.max(formingX, baseX - this.bodyWidth / 2), nextOpenY)
      bandIndex += 1
    } else {
      this.placeBand(0, -this.planeHalf, Math.max(formingX, baseX - this.bodyWidth / 2), nextOpenY)
    }
    for (let i = bandIndex; i < this.bridges.length; i += 1) {
      this.bridges[i].fill.visible = this.bridges[i].edges.visible = false
    }

    this.ghost.visible = remaining < 1
    this.ghost.position.set(this.stage === 'chart' ? formingX : 0, nextOpenY, 0)

    this.nextBaseEdges.visible = true
    this.nextBaseFill.visible = true
    for (const part of [this.nextBaseEdges, this.nextBaseFill]) {
      part.scale.set(this.bodyWidth, 1, this.bodyDepth)
      part.position.set(baseX, nextOpenY, 0)
    }
    // Pulse peaks on each wall-clock second, in step with the countdown text.
    const phase = (Date.now() % 1000) / 1000
    const pulse = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2)
    this.nextBaseEdges.material.opacity =
      NEXT_BASE_OPACITY * (CAP_PULSE_MIN + (1 - CAP_PULSE_MIN) * pulse)
  }

  private remainingFraction(kline: Liq3dCandle): number {
    const endMs = kline.closeTime + 1
    const durationMs = endMs - kline.openTime
    if (durationMs <= 0) return 0
    return THREE.MathUtils.clamp((endMs - this.now()) / durationMs, 0, 1)
  }

  /** Horizontal band (plane fill + front/back edges) from x0 to x1 at height y. */
  private placeBand(index: number, x0: number, x1: number, y: number): void {
    while (this.bridges.length <= index) this.bridges.push(this.createBand())
    const band = this.bridges[index]
    const span = x1 - x0
    const show = span > 0.5
    band.fill.visible = show
    band.edges.visible = show
    if (!show) return
    for (const part of [band.fill, band.edges]) {
      part.scale.set(span, 1, this.bodyDepth)
      part.position.set((x0 + x1) / 2, y, 0)
    }
  }

  private createBand(): Band {
    const band: Band = {
      fill: new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: BRIDGE_FILL_OPACITY,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      ),
      edges: new THREE.LineSegments(
        unitSegments([-0.5, 0, 0.5, 0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, -0.5]),
        new THREE.LineBasicMaterial({
          transparent: true,
          opacity: BRIDGE_EDGE_OPACITY,
          depthTest: false,
        }),
      ),
    }
    band.fill.renderOrder = 0
    band.edges.renderOrder = 1
    band.fill.material.color.copy(this.colors.plane)
    band.edges.material.color.copy(this.colors.plane)
    this.world.add(band.fill, band.edges)
    return band
  }

  private disposeBand(band: Band): void {
    band.fill.removeFromParent()
    band.fill.geometry.dispose()
    band.fill.material.dispose()
    band.edges.removeFromParent()
    band.edges.geometry.dispose()
    band.edges.material.dispose()
  }

  /**
   * Pool = the candle's real price band (body union its events' prices), never
   * shorter than MIN_POOL_HEIGHT_FRAC × body width. Ball size scale is set so the
   * balls fill ~BALL_FILL of that band's volume, capped so the biggest ball still
   * fits. Writes this candle's balls into the instanced mesh from `start`.
   */
  private updateBalls(
    dt: number,
    view: CandleView,
    bodyTop: number,
    bodyBottom: number,
    isUp: boolean,
    toY: (price: number) => number,
    start: number,
  ): number {
    const pool = this.pools.get(view.openTime)
    if (!pool) return start
    view.ballScale = this.stepPool(
      dt,
      pool,
      view.ballScale,
      bodyTop,
      bodyBottom,
      isUp,
      toY,
      view.kline.open,
      view.openTime,
    )

    let i = start
    for (const ball of pool.balls) {
      if (i >= this.ballCapacity) break
      this.ballPos.set(view.x + ball.p.x, ball.p.y, ball.p.z)
      const r = Math.max(0.01, ball.r)
      this.ballMatrix.makeScale(r, r, r).premultiply(this.roundBalls).setPosition(this.ballPos)
      this.ballMesh.setMatrixAt(i, this.ballMatrix)
      const base = ball.side === 'long' ? this.colors.ballLong : this.colors.ballShort
      let color = base
      if (this.ballFadeMode !== 'off') {
        const t = this.fadeRamp(toY(ball.price), bodyTop, bodyBottom)
        if (t > 0) {
          const target = this.tuning.wickFade >= 0 ? this.colors.stage : BLACK
          color = this.fadedColor
            .copy(base)
            .lerp(target, Math.abs(this.tuning.wickFade) * t)
        }
      }
      this.ballMesh.setColorAt(i, color)
      i += 1
    }
    return i
  }

  /**
   * Grow the instanced ball mesh to the balls the visible window actually draws.
   * Capacity is demand-driven (no candle-count ceiling) and rounded up so a zoom or
   * pan does not reallocate every frame.
   */
  private ensureBallCapacity(needed: number): void {
    if (needed <= this.ballCapacity) return
    const next = liq3dNextBallCapacity(this.ballCapacity, needed)
    const mesh = new THREE.InstancedMesh(
      this.ballMesh.geometry,
      this.ballMesh.material,
      next,
    )
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    this.scene.remove(this.ballMesh)
    this.ballMesh.dispose()
    this.ballMesh = mesh
    this.scene.add(mesh)
    this.ballCapacity = next
  }

  /** Step one candle's pool and return the new radius scale. */
  private stepPool(
    dt: number,
    pool: BallPool,
    scale: number,
    bodyTop: number,
    bodyBottom: number,
    isUp: boolean,
    toY: (price: number) => number,
    open: number,
    openTime: number,
  ): number {
    const openY = toY(open)
    const extent = this.ballExtents.get(openTime)
    const priceTop = extent ? toY(extent.max) : bodyTop
    const priceBottom = extent ? toY(extent.min) : bodyBottom
    const minPool = this.bodyWidth * MIN_POOL_HEIGHT_FRAC
    // The band a ball may occupy: the real candle range plus any real event price
    // outside it, and never less than one minimum pool height around the open.
    const bounds: PoolBounds = {
      minX: -this.bodyWidth / 2,
      maxX: this.bodyWidth / 2,
      minZ: -this.bodyDepth / 2,
      maxZ: this.bodyDepth / 2,
      minY: Math.min(bodyBottom, priceBottom, isUp ? openY : openY - minPool),
      maxY: Math.max(bodyTop, priceTop, isUp ? openY + minPool : openY),
    }
    const poolHeight = Math.max(1, bounds.maxY - bounds.minY)
    const maxR = BALL_MAX_R_FRAC * Math.min(this.bodyWidth, this.bodyDepth, poolHeight)
    const { totalNotional, maxNotional } = pool
    let targetScale = scale
    if (totalNotional > 0 && maxNotional > 0) {
      const volume = this.bodyWidth * this.bodyDepth * poolHeight
      const fillScale = Math.cbrt((BALL_FILL * volume) / ((4 / 3) * Math.PI * totalNotional))
      targetScale = Math.min(fillScale, maxR / Math.cbrt(maxNotional))
    }
    const next =
      scale <= 0
        ? targetScale
        : scale + (targetScale - scale) * (1 - Math.exp(-BALL_SCALE_EASE * dt))
    // Physics detail LOD for a crowded zoomed-out frame: fewer substeps, same balls.
    pool.substepCap = this.views.length > 64 ? 1 : null
    // Pool coordinates are local to the candle (x about its centre); y is shared world y.
    pool.step(dt, bounds, next, BALL_MIN_R, maxR, toY)
    return next
  }

  /**
   * 0–1 ramp for how faded a ball priced at screen-y `y` is: 'wick' ramps up over
   * WICK_FADE_RAMP_PX past the body edge, 'body' ramps up over the same px inside it.
   */
  private fadeRamp(y: number, bodyTop: number, bodyBottom: number): number {
    if (this.ballFadeMode === 'wick') {
      const outside = Math.max(0, y - bodyTop, bodyBottom - y)
      return Math.min(1, outside / WICK_FADE_RAMP_PX)
    }
    if (this.ballFadeMode === 'body') {
      const inside = Math.min(bodyTop - y, y - bodyBottom)
      return Math.max(0, Math.min(1, inside / WICK_FADE_RAMP_PX))
    }
    return 0
  }

  /** Price readout (overlay) for the shown candle; text only touched on change. */
  private updateLabels(kline: Liq3dCandle): void {
    const isUp = kline.close >= kline.open
    const { open: openEl, close: closeEl, high: highEl, low: lowEl, time: timeEl } = this.labels
    setText(timeEl, TIME_FORMAT.format(kline.openTime))
    setText(openEl, `O ${formatPrice(kline.open)}`)
    setText(highEl, `H ${formatPrice(kline.high)}`)
    setText(lowEl, `L ${formatPrice(kline.low)}`)
    setText(closeEl, `${formatPrice(kline.close)}  ${formatChange(kline.close, kline.open)}`)
    closeEl.classList.toggle('up', isUp)
    closeEl.classList.toggle('down', !isUp)
  }

  private observeActivity(): void {
    if (typeof IntersectionObserver !== 'undefined') {
      this.intersection = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        this.visible = entry.isIntersecting
        this.setActive(this.visible && this.documentVisible)
      })
      this.intersection.observe(this.container)
    }
    if (typeof document !== 'undefined') {
      this.documentVisible = document.visibilityState !== 'hidden'
      document.addEventListener('visibilitychange', this.onDocumentVisibility)
    }
    this.themeObserver = new MutationObserver(() => this.refreshTheme())
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    })
  }

  private onDocumentVisibility = (): void => {
    this.documentVisible = document.visibilityState !== 'hidden'
    this.setActive(this.visible && this.documentVisible)
  }

  /** Back to the default camera and the live candle (double-click on the canvas). */
  private resetView = (): void => {
    this.controls.reset()
    this.lastTarget = null
    this.goLive()
  }

  /** Ball/price extents of the currently loaded events (diagnostics + tests). */
  getBallPriceExtents(): ReadonlyMap<number, Liq3dPriceExtent> {
    return this.ballExtents
  }

  /** Pure helper kept for the panel: the extents of a ball list. */
  static priceExtents(balls: readonly Liq3dBall[]): Map<number, Liq3dPriceExtent> {
    return liq3dBallPriceExtents(balls)
  }
}
