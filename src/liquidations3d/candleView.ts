import * as THREE from 'three'
import type { Liq3dCandle } from '@/market/liquidations3dTypes'

/**
 * One glass candle: box body, wick line with pin heads, optional wick prisms.
 * The geometry is driven entirely by the candle's **real** OHLC; nothing here
 * derives prices from liquidation events.
 */
const PRICE_EASE = 9
const WICK_BOX_FILL_OPACITY = 0.05
const WICK_BOX_EDGE_OPACITY = 0.3

export type CandleStyle = {
  bodyWidth: number
  bodyDepth: number
  /** Real price → world y (shared by every candle on the chart). */
  toY: (price: number) => number
  showWickBoxes: boolean
  up: THREE.Color
  down: THREE.Color
  wickBox: THREE.Color
}

/** World-y extents of a laid-out candle (body, wick tips, open level). */
export type CandleExtents = {
  openY: number
  closeY: number
  bodyTop: number
  bodyBottom: number
  highY: number
  lowY: number
  isUp: boolean
}

function unitSegments(points: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geometry
}

export class CandleView {
  kline: Liq3dCandle
  /** Shown (eased) prices: the live forming candle animates toward the last candle. */
  shownClose: number
  shownHigh: number
  shownLow: number
  /** Centre x (the scene moves every candle together as the chart slides or scrolls). */
  x: number
  /** Ball size scale (px per ∛USD) for this candle's pool, eased per frame. */
  ballScale = 0

  readonly group = new THREE.Group()
  private bodyFill: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>
  private bodyEdges: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>
  private wick: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private wickDots: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>[]
  private wickBoxes: {
    fill: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>
    edges: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>
  }[]

  /** `growFromOpen`: start flat on the open plane (a fresh forming candle) instead of full size. */
  constructor(kline: Liq3dCandle, x: number, growFromOpen: boolean) {
    this.kline = kline
    this.shownClose = growFromOpen ? kline.open : kline.close
    this.shownHigh = growFromOpen ? kline.open : kline.high
    this.shownLow = growFromOpen ? kline.open : kline.low
    this.x = x
    this.group.position.x = x

    this.bodyFill = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.08,
        depthTest: false,
        depthWrite: false,
      }),
    )
    this.bodyEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ depthTest: false }),
    )
    // Wick: two vertical segments on the body's centre axis (x = z = 0).
    this.wick = new THREE.LineSegments(
      unitSegments(new Array(12).fill(0)),
      new THREE.LineBasicMaterial({ depthTest: false }),
    )
    this.wickDots = [0, 1].map(
      () =>
        new THREE.Mesh(
          new THREE.CircleGeometry(2.5, 16),
          new THREE.MeshBasicMaterial({ depthTest: false }),
        ),
    )
    this.wickBoxes = [0, 1].map(() => ({
      fill: new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: WICK_BOX_FILL_OPACITY,
          depthTest: false,
          depthWrite: false,
        }),
      ),
      edges: new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
        new THREE.LineBasicMaterial({
          transparent: true,
          opacity: WICK_BOX_EDGE_OPACITY,
          depthTest: false,
        }),
      ),
    }))

    this.bodyFill.renderOrder = 2
    this.bodyEdges.renderOrder = 3
    this.wick.renderOrder = 3
    this.group.add(this.bodyFill, this.bodyEdges, this.wick)
    for (const dot of this.wickDots) {
      dot.renderOrder = 4
      this.group.add(dot)
    }
    for (const box of this.wickBoxes) {
      box.fill.renderOrder = 2
      box.edges.renderOrder = 2
      this.group.add(box.fill, box.edges)
    }
  }

  get openTime(): number {
    return this.kline.openTime
  }

  /** Ease shown prices toward the real candle; put the candle at x. */
  animate(dt: number, x: number): void {
    const priceStep = 1 - Math.exp(-PRICE_EASE * dt)
    this.shownClose += (this.kline.close - this.shownClose) * priceStep
    this.shownHigh += (this.kline.high - this.shownHigh) * priceStep
    this.shownLow += (this.kline.low - this.shownLow) * priceStep
    this.x = x
    this.group.position.x = x
  }

  extents(toY: (price: number) => number): CandleExtents {
    const openY = toY(this.kline.open)
    const closeY = toY(this.shownClose)
    return {
      openY,
      closeY,
      bodyTop: Math.max(closeY, openY),
      bodyBottom: Math.min(closeY, openY),
      highY: Math.max(toY(this.shownHigh), closeY, openY),
      lowY: Math.min(toY(this.shownLow), closeY, openY),
      isUp: this.kline.close >= this.kline.open,
    }
  }

  layout(style: CandleStyle): CandleExtents {
    const ext = this.extents(style.toY)
    const { bodyTop, bodyBottom, highY, lowY } = ext
    const bodyHeight = Math.max(1, bodyTop - bodyBottom)
    const color = ext.isUp ? style.up : style.down

    this.bodyFill.scale.set(style.bodyWidth, bodyHeight, style.bodyDepth)
    this.bodyEdges.scale.copy(this.bodyFill.scale)
    this.bodyFill.position.y = (bodyTop + bodyBottom) / 2
    this.bodyEdges.position.y = this.bodyFill.position.y
    this.bodyFill.material.color.copy(color)
    this.bodyEdges.material.color.copy(color)
    this.wick.material.color.copy(color)

    const positions = this.wick.geometry.getAttribute('position') as THREE.BufferAttribute
    positions.setXYZ(0, 0, bodyTop, 0)
    positions.setXYZ(1, 0, highY, 0)
    positions.setXYZ(2, 0, bodyBottom, 0)
    positions.setXYZ(3, 0, lowY, 0)
    positions.needsUpdate = true

    // Pin heads sit at the wick tips (high / low).
    const [topDot, bottomDot] = this.wickDots
    topDot.position.set(0, highY, 0)
    bottomDot.position.set(0, lowY, 0)
    topDot.material.color.copy(color)
    bottomDot.material.color.copy(color)

    const [upperBox, lowerBox] = this.wickBoxes
    this.placeWickBox(upperBox, bodyTop, highY, style)
    this.placeWickBox(lowerBox, lowY, bodyBottom, style)
    return ext
  }

  dispose(): void {
    this.group.removeFromParent()
    this.bodyFill.geometry.dispose()
    this.bodyFill.material.dispose()
    this.bodyEdges.geometry.dispose()
    this.bodyEdges.material.dispose()
    this.wick.geometry.dispose()
    this.wick.material.dispose()
    for (const dot of this.wickDots) {
      dot.geometry.dispose()
      dot.material.dispose()
    }
    for (const box of this.wickBoxes) {
      box.fill.geometry.dispose()
      box.fill.material.dispose()
      box.edges.geometry.dispose()
      box.edges.material.dispose()
    }
  }

  private placeWickBox(
    box: (typeof this.wickBoxes)[number],
    bottom: number,
    top: number,
    style: CandleStyle,
  ): void {
    const height = top - bottom
    const show = style.showWickBoxes && height > 0.5
    box.fill.visible = show
    box.edges.visible = show
    if (!show) return
    box.fill.material.color.copy(style.wickBox)
    box.edges.material.color.copy(style.wickBox)
    for (const part of [box.fill, box.edges]) {
      part.scale.set(style.bodyWidth, height, style.bodyDepth)
      part.position.y = (top + bottom) / 2
    }
  }
}
