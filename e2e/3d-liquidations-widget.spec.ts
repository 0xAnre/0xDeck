import { inflateSync } from 'node:zlib'
import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * Focused browser regression for the **3D Liquidations** widget (Issue #284).
 *
 * What only a browser can prove, and what this spec therefore asserts:
 *
 * - the template opens as a panel body inside the shared shell, mounts the lazy
 *   three.js chunk and **actually draws** (composited screenshot pixels: many
 *   colours, plus red long-liquidation and green short-liquidation ball pixels);
 * - the scene reports real candle/ball/resource counters for real-shaped fixture
 *   candles and normalized liquidation events (one ball per event id);
 * - a timeframe switch reaches the klines route with that interval, a second
 *   instance keeps its own settings, both instances share exactly one WebSocket
 *   per relay channel, and closing a panel removes its canvas **and** releases
 *   its WebGL context (`webglcontextlost` fires);
 * - scrolling the panel out of the viewport stops the render loop (the scene's
 *   frame counter freezes) and scrolling back resumes it.
 *
 * Fixtures are the exact REST/history payload shapes the backend serves; the
 * relay WebSockets are the real local backend's. WebGL is required for the pixel
 * assertions; a browser without a context is reported as a failure for those
 * tests (an honest blocker), while the pure and unit suites cover the data rules.
 */

const WORKSPACE_STORAGE_KEY = '0xdeck-workspace'
const PANEL_ID = '3d-liquidations-e2e'
const TIMEFRAME_STORAGE_PREFIX = '0xdeck-widget-liquidations3d-timeframe:'
const MINUTE = 60_000
/** Fixed anchor so fixture candles and events are stable across runs. */
const ANCHOR = Date.UTC(2026, 0, 5, 12, 0, 0)
/** Candles returned by the klines fixture (8 are on screen, so scrolling can reach the edge). */
const FIXTURE_CANDLES = 12

test.setTimeout(120_000)

type FixtureCandle = {
  symbol: 'BTCUSDT'
  interval: string
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  closed: boolean
}

function intervalMs(interval: string): number {
  if (interval === '15m') return 15 * MINUTE
  if (interval === '1h') return 60 * MINUTE
  if (interval === '4h') return 240 * MINUTE
  return 5 * MINUTE
}

/** Real-shaped candles ending at ANCHOR, one per interval bucket. */
function fixtureCandles(interval: string, count = FIXTURE_CANDLES): FixtureCandle[] {
  const duration = intervalMs(interval)
  return Array.from({ length: count }, (_, index) => {
    const open = 80_000 + index * 2
    return {
      symbol: 'BTCUSDT',
      interval,
      time: (ANCHOR - (count - 1 - index) * duration) / 1000,
      open,
      high: open + 120,
      low: open - 120,
      close: open + 40,
      volume: 10 + index,
      closed: index < count - 1,
    }
  })
}

/** Six real-shaped normalized events inside the newest fixture candle (3 long, 3 short). */
function fixtureEvents() {
  const newestOpen = ANCHOR - 5 * MINUTE
  return Array.from({ length: 6 }, (_, index) => {
    const tradeTime = newestOpen + index * 10_000
    return {
      exchange: 'binance',
      symbol: 'BTCUSDT',
      side: index % 2 === 0 ? 'long' : 'short',
      // The fixture candle spans low 79,900 … high 80,140, so these prices are inside it.
      price: 80_030 + index * 5,
      quantity: 0.5 + index * 0.1,
      // Source notional (not price × quantity): the widget must not recompute it.
      notional: 40_000 + index * 5_000,
      time: tradeTime + 25,
      trade_time: tradeTime,
      id: `e2e-liq-${index}`,
    }
  })
}

type WebSocketRef = import('@playwright/test').WebSocket

/** Channel key of a relay URL, e.g. `binance.usdm.btcusdt.kline.5m`. */
function relayChannel(url: string): string {
  const marker = '/api/ws/'
  const index = url.indexOf(marker)
  if (index < 0) return url
  return decodeURIComponent(url.slice(index + marker.length).split('?')[0] ?? '')
}

/**
 * Concurrent relay sockets per channel, observed from the browser side.
 *
 * The shared hub must never dial the same channel twice: the maximum concurrent
 * count per channel is the assertion (a channel may legitimately reconnect after
 * the last subscriber left, e.g. the 5m channel when the first panel switched to
 * 15m and the second panel joined at 5m).
 */
type SocketTracker = {
  channels: Set<string>
  maxConcurrent: Map<string, number>
  openConcurrent: Map<string, number>
}

function trackRelaySockets(page: Page): SocketTracker {
  const tracker: SocketTracker = {
    channels: new Set(),
    maxConcurrent: new Map(),
    openConcurrent: new Map(),
  }
  page.on('websocket', (socket: WebSocketRef) => {
    const url = socket.url()
    if (!url.includes('/api/ws/')) return
    const channel = relayChannel(url)
    tracker.channels.add(channel)
    const open = (tracker.openConcurrent.get(channel) ?? 0) + 1
    tracker.openConcurrent.set(channel, open)
    tracker.maxConcurrent.set(
      channel,
      Math.max(tracker.maxConcurrent.get(channel) ?? 0, open),
    )
    socket.on('close', () => {
      tracker.openConcurrent.set(
        channel,
        Math.max(0, (tracker.openConcurrent.get(channel) ?? 1) - 1),
      )
    })
  })
  return tracker
}

type MarketRouteLog = {
  klines: string[]
  history: string[]
}

/**
 * Seed the workspace and answer the two market reads the widget makes. A `notes`
 * filler is optional (a tall layout so the workspace can scroll the widget away).
 */
async function openLiquidationWorkspace(
  page: Page,
  options: {
    withFiller?: boolean
    relay?: 'real' | 'closed'
    candleCount?: number
    narrowCandles?: boolean
  } = {},
): Promise<{ panel: Locator; log: MarketRouteLog; sockets: SocketTracker }> {
  const log: MarketRouteLog = { klines: [], history: [] }
  const sockets = trackRelaySockets(page)

  const relay = options.relay ?? 'real'
  if (relay === 'closed') {
    // The fixed-date fixtures below describe a closed window; the real relay would
    // (correctly) push today's BTCUSDT candles on top of it. The preview evidence
    // run covers the real relay; this spec keeps its fixtures exact there.
    await page.routeWebSocket('**/api/ws/**', (webSocket) => {
      webSocket.close()
    })
  }

  await page.addInitScript(
    ([workspaceKey, panelId, withFiller, narrowCandles]) => {
      const layout = [
        {
          i: panelId,
          x: 0,
          y: 0,
          w: 20,
          h: 18,
          minW: 12,
          minH: 14,
        },
      ]
      const activePanels = [panelId]
      if (withFiller) {
        layout.push({ i: 'notes-filler', x: 0, y: 18, w: 12, h: 90, minW: 8, minH: 8 })
        activePanels.push('notes-filler')
      }
      window.localStorage.setItem(
        workspaceKey,
        JSON.stringify({ activePanels, layout, gridVersion: 3 }),
      )
      if (narrowCandles) {
        // A real persisted Tune value: narrow candles fit far more slots on screen,
        // which is the state family that exposed the position-anchored budget.
        window.localStorage.setItem(
          `0xdeck-widget-liquidations3d-tuning:${panelId}`,
          JSON.stringify({ bodyWidth: 0.2 }),
        )
      }
    },
    [WORKSPACE_STORAGE_KEY, PANEL_ID, options.withFiller === true, options.narrowCandles === true] as const,
  )

  await page.route('**/api/market/binance/usdm/btcusdt/klines**', async (route) => {
    const url = new URL(route.request().url())
    log.klines.push(`${url.pathname}${url.search}`)
    const interval = url.searchParams.get('interval') ?? '5m'
    if (url.pathname.endsWith('/history')) {
      log.history.push(`${url.pathname}${url.search}`)
      // No older candles: the panel must say so instead of inventing any.
      await route.fulfill({
        json: {
          exchange: 'binance',
          symbol: 'BTCUSDT',
          interval,
          candles: [],
          history_limit: null,
          available_from: null,
          history_unavailable: true,
        },
      })
      return
    }
    await route.fulfill({
      json: {
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval,
        candles: fixtureCandles(interval, options.candleCount ?? FIXTURE_CANDLES),
        history_limit: null,
        available_from: null,
      },
    })
  })

  await page.route(
    '**/api/market/binance/usdm/btcusdt/liquidations/history**',
    async (route) => {
      await route.fulfill({
        json: {
          exchange: 'binance',
          symbol: 'BTCUSDT',
          events: fixtureEvents(),
          has_more: false,
          next_before: null,
          next_before_id: null,
        },
      })
    },
  )

  await page.goto('/')
  const panel = page.locator('[data-liq3d-panel]').first()
  await expect(panel).toBeVisible()
  return { panel, log, sockets }
}

type Budget = {
  renderedCandles: number
  renderedBalls: number
  retainedBalls: number
  longEvents: number
  shortEvents: number
  outsideRangeEvents: number
  geometries: number
  materials: number
  textures: number
  drawCalls: number
  triangles: number
  frames: number
  frameLoadedCandles: number
  viewFirstOpen: number
  viewLastOpen: number
  cappedBalls: number
  cappedCandles: number
}

async function readBudget(panel: Locator): Promise<Budget | null> {
  const raw = await panel.getAttribute('data-liq3d-stats')
  return raw ? (JSON.parse(raw) as Budget) : null
}

async function waitForScene(panel: Locator): Promise<void> {
  await expect(panel.locator('canvas')).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(async () => (await readBudget(panel))?.frames ?? 0, {
      message: 'the WebGL scene should render frames',
      timeout: 30_000,
    })
    .toBeGreaterThan(5)
}

/** Decoded PNG (8-bit RGB/RGBA, filters 0–4): enough to prove the canvas painted. */
type DecodedImage = { width: number; height: number; channels: number; data: Buffer }

function decodePng(buffer: Buffer): DecodedImage {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat: Buffer[] = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const chunk = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      bitDepth = chunk[8]
      colorType = chunk[9]
    } else if (type === 'IDAT') {
      idat.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth}`)
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : -1
  if (channels < 0) throw new Error(`unsupported PNG colour type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(height * stride)
  let pos = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos]
    pos += 1
    const line = raw.subarray(pos, pos + stride)
    pos += stride
    const target = out.subarray(y * stride, (y + 1) * stride)
    const previous = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? target[x - channels] : 0
      const up = previous ? previous[x] : 0
      const upLeft = previous && x >= channels ? previous[x - channels] : 0
      let value = line[x]
      if (filter === 1) value = (value + left) & 0xff
      else if (filter === 2) value = (value + up) & 0xff
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 0xff
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
        value = (value + predictor) & 0xff
      } else if (filter !== 0) {
        throw new Error(`unknown PNG filter ${filter}`)
      }
      target[x] = value
    }
  }
  return { width, height, channels, data: out }
}

type PixelReport = {
  width: number
  height: number
  distinctColours: number
  reddish: number
  greenish: number
}

/** Colour census of a rendered frame: distinct colours + red/green ball pixels. */
function analysePixels(image: DecodedImage): PixelReport {
  const { width, height, channels, data } = image
  const colours = new Set<string>()
  let reddish = 0
  let greenish = 0
  for (let index = 0; index < width * height; index += 1) {
    const offset = index * channels
    const r = data[offset]
    const g = data[offset + 1] ?? 0
    const b = data[offset + 2] ?? 0
    colours.add(`${r >> 3},${g >> 3},${b >> 3}`)
    // Ball colours are tinted and lit, so compare channels rather than exact values.
    if (r > 30 && r > g * 1.25 && r > b * 1.25) reddish += 1
    if (g > 30 && g > r * 1.25 && g > b * 1.25) greenish += 1
  }
  return { width, height, distinctColours: colours.size, reddish, greenish }
}

type CanvasInk = {
  width: number
  height: number
  /** Painted (bright) pixels: real WebGL ink on the default dark theme. */
  inkPixels: number
  /** Columns with at least two painted pixels — a count, not a first/last span. */
  inkColumns: number
  inkFirst: number
  inkLast: number
  /** Columns carrying a candle's vertical edge (>= 6 rows with a strong luminance step). */
  edgeColumns: number
  edgeFirst: number
  edgeLast: number
  leftGap: number
  rightGap: number
}

/** The default dark canvas background is ~16 luminance; candle paint is well above it. */
const CANVAS_INK_LUMINANCE = 26

/**
 * HUD-free WebGL ink report for a canvas-region screenshot.
 *
 * The OHLC readout is an HTML overlay inside the panel, so the caller hides it before
 * the shot: a composited label could otherwise supply the left edge and make a span
 * look like a painted strip. `edgeColumns` counts columns with real vertical candle
 * edges (a strong luminance step on both sides of the pixel), and `inkColumns` counts
 * painted columns instead of reporting a first/last span, so two stray pixels, a label
 * or a flat background cannot pass. An all-one-colour frame reports zero (the negative
 * case in the pan test).
 */
function canvasInk(image: DecodedImage): CanvasInk {
  const { width, height, channels, data } = image
  const luminance = new Float32Array(width * height)
  const columnInk = new Int32Array(width)
  const edgeRows = new Int32Array(width)
  let inkPixels = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x
      const i = p * channels
      luminance[p] =
        0.2126 * data[i] + 0.7152 * (data[i + 1] ?? 0) + 0.0722 * (data[i + 2] ?? 0)
      if (luminance[p] > CANVAS_INK_LUMINANCE) {
        inkPixels += 1
        columnInk[x] += 1
      }
      if (x >= 1 && x < width - 1 && y >= 2 && y < height - 2) {
        if (
          Math.abs(luminance[p] - luminance[p - 1]) > 26 &&
          Math.abs(luminance[p] - luminance[p + 1]) > 26
        ) {
          edgeRows[x] += 1
        }
      }
    }
  }
  let inkColumns = 0
  let inkFirst = -1
  let inkLast = -1
  let edgeColumns = 0
  let edgeFirst = -1
  let edgeLast = -1
  for (let x = 0; x < width; x += 1) {
    if (columnInk[x] >= 2) {
      inkColumns += 1
      if (inkFirst < 0) inkFirst = x
      inkLast = x
    }
    if (edgeRows[x] >= 6) {
      edgeColumns += 1
      if (edgeFirst < 0) edgeFirst = x
      edgeLast = x
    }
  }
  return {
    width,
    height,
    inkPixels,
    inkColumns,
    inkFirst,
    inkLast,
    edgeColumns,
    edgeFirst,
    edgeLast,
    leftGap: edgeFirst < 0 ? width : edgeFirst,
    rightGap: edgeLast < 0 ? width : width - 1 - edgeLast,
  }
}

test.describe('3D Liquidations widget', () => {
  test('draws real fixture candles with one ball per real liquidation event', async ({
    page,
  }) => {
    const { panel } = await openLiquidationWorkspace(page, { relay: 'closed' })
    await waitForScene(panel)

    // Six real events become six balls; nothing is aggregated into fake windows.
    await expect
      .poll(async () => (await readBudget(panel))?.retainedBalls ?? 0, {
        message: 'the scene should retain every fixture liquidation event',
      })
      .toBe(6)
    // …and they are drawn, not only retained.
    await expect
      .poll(async () => (await readBudget(panel))?.renderedBalls ?? 0, {
        message: 'all six fixture balls should be drawn',
      })
      .toBe(6)

    const budget = await readBudget(panel)
    expect(budget?.longEvents).toBe(3)
    expect(budget?.shortEvents).toBe(3)
    expect(budget?.outsideRangeEvents).toBe(0)
    expect(budget?.renderedCandles).toBeGreaterThan(0)
    expect(budget?.geometries).toBeGreaterThan(0)
    expect(budget?.materials).toBeGreaterThan(0)
    expect(budget?.drawCalls).toBeGreaterThan(0)
    expect(budget?.triangles).toBeGreaterThan(0)

    // Real candle close rendered by the scene readout (80,438.0 for the fixture).
    await expect(panel.locator('span.liq3d-readout-close')).toHaveText(/80,062\.0/)

    // Long/short are named by the forced side, not by an aggressor side.
    await expect(panel.getByText(/Long liquidation \(forced SELL closes a long\)/)).toBeVisible()
    await expect(panel.getByText(/Short liquidation \(forced BUY closes a short\)/)).toBeVisible()

    // Pixel proof: the composited canvas frame has many colours and both ball hues.
    // A canvas without preserveDrawingBuffer can be captured a frame before the
    // compositor shows the scene, so the capture is retried while the render loop is
    // provably running; the assertion itself stays strict.
    let pixels = analysePixels(decodePng(await panel.locator('canvas').screenshot()))
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (pixels.distinctColours > 40 && pixels.reddish > 40 && pixels.greenish > 40) break
      await page.waitForTimeout(400)
      pixels = analysePixels(decodePng(await panel.locator('canvas').screenshot()))
    }
    expect(pixels.width).toBeGreaterThan(200)
    expect(pixels.height).toBeGreaterThan(80)
    expect(
      pixels.distinctColours,
      `rendered colours (red ${pixels.reddish}, green ${pixels.greenish})`,
    ).toBeGreaterThan(40)
    expect(pixels.reddish).toBeGreaterThan(40)
    expect(pixels.greenish).toBeGreaterThan(40)

    // Scroll-back reaches the fixture edge and asks the history route; the panel
    // reports the provider floor instead of inventing older candles.
    await panel.locator('canvas').hover()
    await page.mouse.wheel(-4_000, 0)
    await expect.poll(async () => (await readBudget(panel))?.frames ?? 0).toBeGreaterThan(6)
    await expect
      .poll(async () => panel.getByText(/No older Binance candles are available/).isVisible())
      .toBe(true)
  })

  test('keeps two instances independent, shares one socket per channel and frees the context on close', async ({
    page,
  }) => {
    const { panel, log, sockets } = await openLiquidationWorkspace(page)
    await waitForScene(panel)

    // Timeframe is body-owned: 15m must reach the kline route with that interval.
    await panel.locator('[data-slot="toggle-group-item"]', { hasText: /^15m$/ }).click()
    await expect
      .poll(() => log.klines.some((request) => request.includes('interval=15m')))
      .toBe(true)

    await page.getByRole('button', { name: 'Widget ekle' }).click()
    await page.getByRole('menuitem', { name: '3D Liquidations' }).click()
    await expect(page.locator('[data-liq3d-panel]')).toHaveCount(2)

    // Both panels share the relay: no channel ever has two concurrent sockets,
    // never one socket per panel (the first panel is on 15m, the second on 5m).
    await expect
      .poll(() =>
        ['binance.usdm.btcusdt.kline.15m', 'binance.usdm.btcusdt.kline.5m', 'binance.usdm.btcusdt.liquidations'].every(
          (channel) => sockets.channels.has(channel),
        ),
      )
      .toBe(true)
    for (const channel of sockets.channels) {
      expect(sockets.maxConcurrent.get(channel), `concurrent sockets on ${channel}`).toBe(1)
    }

    // The second instance keeps the default 5m: the first one's switch is instance-scoped.
    const stored = await page.evaluate((prefix) => {
      return Object.keys(window.localStorage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => [key, window.localStorage.getItem(key)] as const)
    }, TIMEFRAME_STORAGE_PREFIX)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.[1]).toBe('15m')

    // Watch every canvas for context release before closing.
    await page.evaluate(() => {
      const target = window as Window & { __liq3dLost?: number }
      target.__liq3dLost = 0
      for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
        '[data-liq3d-panel] canvas',
      )) {
        canvas.addEventListener('webglcontextlost', () => {
          target.__liq3dLost = (target.__liq3dLost ?? 0) + 1
        })
      }
    })

    // Close the newer panel first, then the seeded one. Overlapping panels are a
    // supported layout, so a neighbour's resize handle may sit over a close button;
    // the click is dispatched on the button itself (React handles it normally).
    const closeButtons = page.getByRole('button', { name: '3D Liquidations panelini kapat' })
    await closeButtons.last().dispatchEvent('click')
    await expect(page.locator('[data-liq3d-panel]')).toHaveCount(1)
    await closeButtons.first().dispatchEvent('click')
    await expect(page.locator('[data-liq3d-panel]')).toHaveCount(0)
    await expect(page.locator('[data-liq3d-panel] canvas')).toHaveCount(0)

    // `dispose()` calls forceContextLoss(), so both removed scenes released their GPU context.
    await expect
      .poll(async () =>
        page.evaluate(() => (window as Window & { __liq3dLost?: number }).__liq3dLost ?? 0),
      )
      .toBe(2)
  })

  test('1m buckets real events into their own minute candle and survives a fast switch back', async ({
    page,
  }) => {
    const { panel, log } = await openLiquidationWorkspace(page, { relay: 'closed' })
    await waitForScene(panel)

    await panel.locator('[data-slot="toggle-group-item"]', { hasText: /^1m$/ }).click()
    await expect
      .poll(() => log.klines.some((request) => request.includes('interval=1m')))
      .toBe(true)

    // The six fixture events sit in one 12-minute window and their 1m buckets are
    // 11:55:00…11:55:50, so a 1m chart keeps all six in a single candle and draws them.
    await expect
      .poll(async () => (await readBudget(panel))?.retainedBalls ?? 0, {
        message: '1m generation should retain the fixture events',
      })
      .toBe(6)
    await expect
      .poll(async () => (await readBudget(panel))?.renderedBalls ?? 0)
      .toBe(6)
    const minute = await readBudget(panel)
    expect(minute?.renderedCandles).toBeGreaterThan(0)
    expect(minute?.cappedBalls).toBe(0)

    // Fast switch back to 5m: the old generation is aborted, never merged.
    await panel.locator('[data-slot="toggle-group-item"]', { hasText: /^5m$/ }).click()
    await expect
      .poll(() => log.klines.some((request) => request.includes('interval=5m')))
      .toBe(true)
    await expect
      .poll(async () => (await readBudget(panel))?.retainedBalls ?? 0)
      .toBe(6)

    // The counts line labels every scope; the loaded/retained split is explicit.
    await expect(
      panel.getByText(/visible \d+ candles · drawn \d+ · retained 6 · held 0 · evicted 0 · loaded 6/),
    ).toBeVisible()
  })

  test('a dense candle draws at most 96 balls and discloses the held events', async ({ page }) => {
    const injected = 120
    await page.routeWebSocket('**/api/ws/**', (webSocket) => {
      if (!webSocket.url().includes('liquidations')) return
      setTimeout(() => {
        const tradeTime = ANCHOR - 5 * MINUTE
        for (let index = 0; index < injected; index += 1) {
          webSocket.send(
            JSON.stringify({
              type: 'event',
              channel: 'binance.usdm.btcusdt.liquidations',
              timestamp: new Date().toISOString(),
              payload: {
                exchange: 'binance',
                symbol: 'BTCUSDT',
                side: index % 2 === 0 ? 'long' : 'short',
                price: 80_040,
                quantity: 0.1,
                notional: 8_000,
                time: tradeTime + index,
                trade_time: tradeTime + index,
                id: `dense-${index}`,
              },
            }),
          )
        }
      }, 2_500)
    })
    const { panel } = await openLiquidationWorkspace(page)
    await waitForScene(panel)

    // Six history events + 120 live events share one candle: 96 are drawn, 30 held.
    await expect
      .poll(async () => (await readBudget(panel))?.retainedBalls ?? 0, {
        message: 'every dense event should be retained',
      })
      .toBe(injected + 6)
    // Balls are deliberately poured in (not instant), so wait for the pool to fill.
    await expect
      .poll(async () => (await readBudget(panel))?.renderedBalls ?? 0, {
        message: 'the dense candle should fill its 96-ball draw budget',
        timeout: 20_000,
      })
      .toBe(96)
    const budget = await readBudget(panel)
    expect(budget?.cappedBalls).toBe(30)
    expect(budget?.cappedCandles).toBe(1)
    await expect(panel.getByText(/Draw cap: 1 visible candle can draw at most 96 events/)).toBeVisible()
    await expect(panel.getByText(/30 retained event\(s\) are held but not drawn/)).toBeVisible()
  })

  test('every loaded candle in the zoomed/panned window is drawn (no candle ceiling)', async ({
    page,
  }) => {
    // Reviewer state family: Tune candle-width 0.2 + wheel MIN_ZOOM + right pan/orbit,
    // where 284/327 loaded candles are inside the frame.
    const { panel, log } = await openLiquidationWorkspace(page, {
      relay: 'closed',
      candleCount: 300,
      narrowCandles: true,
    })
    await waitForScene(panel)
    await expect
      .poll(async () => (await readBudget(panel))?.renderedBalls ?? 0)
      .toBe(6)

    const plainKlineRequests = () =>
      log.klines.filter((request) => !request.includes('/history')).length
    const plainBefore = plainKlineRequests()
    const interval = 5 * MINUTE

    /** Rendered set == the loaded candles the frame intersects (not just a count). */
    const assertCompleteWindow = async (label: string) => {
      const budget = await readBudget(panel)
      expect(budget, label).not.toBeNull()
      const drawn = budget?.renderedCandles ?? -1
      const inFrame = budget?.frameLoadedCandles ?? -2
      expect(drawn, `${label}: drawn vs in-frame loaded`).toBe(inFrame)
      if (drawn > 0) {
        const first = budget?.viewFirstOpen ?? 0
        const last = budget?.viewLastOpen ?? 0
        // Contiguous fixtures: the drawn open-time span must equal the drawn count,
        // so no candle inside the rendered span was skipped.
        expect((last - first) / interval + 1, `${label}: drawn span`).toBe(drawn)
        expect(last - first).toBeGreaterThan(0)
      }
      return budget
    }

    const initial = await assertCompleteWindow('initial')
    expect(initial?.frameLoadedCandles ?? 0).toBeGreaterThan(40)
    await expect(panel.getByText(/View safety ceiling/)).toHaveCount(0)

    await panel.locator('canvas').hover()
    for (let step = 0; step < 12; step += 1) await page.mouse.wheel(0, 240)
    // OrbitControls damping keeps widening the frame for a moment; wait for it to settle.
    await expect
      .poll(async () => (await readBudget(panel))?.frameLoadedCandles ?? 0, {
        message: 'the zoomed-out window should hold a large loaded set',
        timeout: 20000,
      })
      .toBeGreaterThan(100)
    const zoomedOut = await assertCompleteWindow('max zoom-out')
    // Comfortably past the old 40-candle cap, with nothing clipped.
    expect(zoomedOut?.renderedCandles ?? 0).toBeGreaterThan(40)

    // One right-drag pan (OrbitControls pan gesture) at min zoom + min width.
    const box = await panel.locator('canvas').boundingBox()
    if (box) {
      const cx = box.x + box.width * 0.5
      const cy = box.y + box.height * 0.5
      await page.mouse.move(cx, cy)
      await page.mouse.down({ button: 'right' })
      for (let step = 1; step <= 8; step += 1) await page.mouse.move(cx + step * 14, cy)
      await page.mouse.up({ button: 'right' })
      await page.waitForTimeout(900)
    }
    const panned = await assertCompleteWindow('right pan')
    expect(panned?.frameLoadedCandles ?? 0).toBeGreaterThanOrEqual(
      zoomedOut?.frameLoadedCandles ?? 0,
    )

    // Orbit (left drag) pulls the window further over the loaded history.
    if (box) {
      const cx = box.x + box.width * 0.5
      const cy = box.y + box.height * 0.5
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      for (let step = 1; step <= 8; step += 1) await page.mouse.move(cx + step * 12, cy + step * 4)
      await page.mouse.up()
      await page.waitForTimeout(900)
    }
    const orbited = await assertCompleteWindow('orbit')
    expect(orbited?.frameLoadedCandles ?? 0).toBeGreaterThan(100)

    // Two wheel-in notches: still complete, just a smaller window.
    for (let step = 0; step < 2; step += 1) await page.mouse.wheel(0, -240)
    await page.waitForTimeout(900)
    const zoomedIn = await assertCompleteWindow('two zoom-in notches')
    expect(zoomedIn?.frameLoadedCandles ?? 0).toBeLessThan(orbited?.frameLoadedCandles ?? 0)

    // A camera change is not a data change: no refetch, no re-walk, same events.
    expect(plainKlineRequests()).toBe(plainBefore)
    expect((await readBudget(panel))?.retainedBalls).toBe(initial?.retainedBalls)
  })

  test('right-drag pans time and keeps the painted strip on the canvas (HUD-free pixels)', async ({
    page,
  }) => {
    // Exact review geometry: 1440x900 viewport, seeded panel w20/h18 => 763x213 canvas.
    const { panel, log } = await openLiquidationWorkspace(page, {
      relay: 'closed',
      candleCount: 48,
    })
    await waitForScene(panel)
    await expect
      .poll(async () => (await readBudget(panel))?.renderedBalls ?? 0)
      .toBe(6)

    // The readout is an HTML overlay: hide it so every measured pixel is WebGL paint.
    await panel.locator('[data-liq3d-hud]').evaluate((element) => {
      ;(element as HTMLElement).style.display = 'none'
    })
    // A WebGL backbuffer without preserveDrawingBuffer can be read on a frame where it
    // has already been presented/cleared, so retry a few presented frames. A really
    // empty canvas never reaches the ink gate and the assertions below fail on it.
    const shot = async () => {
      let last: CanvasInk | null = null
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
        )
        last = canvasInk(decodePng(await panel.locator('canvas').screenshot()))
        if (last.inkPixels > 3_000) return last
        await page.waitForTimeout(120)
      }
      return last as CanvasInk
    }

    const home = await shot()
    const homeBudget = await readBudget(panel)
    expect(home.width, 'seeded panel canvas width').toBeGreaterThan(700)
    expect(home.height, 'seeded panel canvas height').toBeGreaterThan(180)
    // Home paints a real strip: many candle-edge columns, not a HUD-supplied span.
    // (The dashed plane ghost alone can light a few pixels in every column, so the
    // painted-pixel and candle-edge counts - not a first/last span - are the proof.)
    expect(home.edgeColumns, 'home candle edges').toBeGreaterThan(8)
    expect(home.edgeFirst).toBeGreaterThanOrEqual(0)
    expect(home.edgeLast).toBeLessThan(home.width)
    expect(home.inkPixels, 'home painted pixels').toBeGreaterThan(2_000)

    // Negative case: the same metric on an empty (solid) canvas reports no ink at all,
    // so "painted" can never be satisfied by the background alone.
    await page.evaluate(
      ({ width, height }) => {
        const blank = document.createElement('div')
        blank.id = 'liq3d-empty-canvas-control'
        Object.assign(blank.style, {
          position: 'fixed',
          left: '0',
          top: '0',
          width: `${width}px`,
          height: `${height}px`,
          background: '#101014',
          zIndex: '2147483647',
        })
        document.body.appendChild(blank)
      },
      { width: home.width, height: home.height },
    )
    const blank = canvasInk(
      decodePng(await page.locator('#liq3d-empty-canvas-control').screenshot()),
    )
    await page.locator('#liq3d-empty-canvas-control').evaluate((element) => element.remove())
    expect(blank.inkPixels, 'an empty canvas has no ink').toBe(0)
    expect(blank.inkColumns).toBe(0)
    expect(blank.edgeColumns).toBe(0)

    const plainBefore = log.klines.filter((request) => !request.includes('/history')).length
    const box = await panel.locator('canvas').boundingBox()
    if (!box) throw new Error('canvas box missing')
    // 140 px right-drag in ten 14 px moves, then a 1.8 s settle: the review gesture.
    const dragRight = async () => {
      const cx = box.x + box.width * 0.5
      const cy = box.y + box.height * 0.5
      await page.mouse.move(cx, cy)
      await page.mouse.down({ button: 'right' })
      for (let step = 1; step <= 10; step += 1) {
        await page.mouse.move(cx + step * 14, cy)
        await page.waitForTimeout(12)
      }
      await page.mouse.up({ button: 'right' })
      await page.waitForTimeout(1800)
    }

    // The strip is anchored in screen space: dragging time moves which candles are in
    // the slots, never where the slots are painted. At home the slots right of the
    // forming candle are empty, so scrolling fills that margin instead of losing it.
    const expectStripStays = (ink: CanvasInk, label: string) => {
      expect(ink.edgeFirst, `${label}: left edge on canvas`).toBeGreaterThanOrEqual(0)
      expect(ink.leftGap, `${label}: left gap near home`).toBeLessThanOrEqual(home.leftGap + 40)
      expect(ink.edgeLast, `${label}: right edge on canvas`).toBeLessThan(home.width)
      expect(ink.edgeLast, `${label}: strip reaches the home right edge`).toBeGreaterThanOrEqual(
        home.edgeLast - 10,
      )
      expect(ink.edgeColumns, `${label}: candle edges`).toBeGreaterThan(home.edgeColumns * 0.6)
      expect(ink.inkPixels, `${label}: painted pixels`).toBeGreaterThan(1_000)
      expect(ink.edgeColumns, `${label}: not an empty canvas`).toBeGreaterThan(0)
    }

    for (let drag = 0; drag < 6; drag += 1) await dragRight()
    const afterSix = await shot()
    expectStripStays(afterSix, 'after six drags')
    const sixBudget = await readBudget(panel)
    expect(sixBudget?.renderedCandles ?? 0).toBeGreaterThan(0)
    expect(sixBudget?.renderedCandles ?? 0).toBe(sixBudget?.frameLoadedCandles ?? -1)
    expect(sixBudget?.viewFirstOpen ?? 0).toBeLessThan(homeBudget?.viewFirstOpen ?? 0)

    for (let drag = 6; drag < 12; drag += 1) await dragRight()
    const afterTwelve = await shot()
    expectStripStays(afterTwelve, 'after twelve drags')
    const twelveBudget = await readBudget(panel)
    expect(twelveBudget?.renderedCandles ?? 0).toBeGreaterThan(0)
    expect(twelveBudget?.renderedCandles ?? 0).toBe(twelveBudget?.frameLoadedCandles ?? -1)
    // Twelve drags really walked the window backwards through the loaded history.
    expect(
      (homeBudget?.viewFirstOpen ?? 0) - (twelveBudget?.viewFirstOpen ?? 0),
      'window moved older',
    ).toBeGreaterThanOrEqual(8 * 5 * MINUTE)

    // Panning is time navigation, not a refetch: no plain klines request, no duplicate page.
    expect(log.klines.filter((request) => !request.includes('/history')).length).toBe(
      plainBefore,
    )
    expect(new Set(log.history).size, 'no duplicate history page').toBe(log.history.length)
  })

  test('stops rendering while the panel is off screen and resumes when it returns', async ({
    page,
  }) => {
    const { panel } = await openLiquidationWorkspace(page, {
      withFiller: true,
      relay: 'closed',
    })
    await waitForScene(panel)

    const framesOnScreen = (await readBudget(panel))?.frames ?? 0
    await page.waitForTimeout(700)
    const framesLater = (await readBudget(panel))?.frames ?? 0
    expect(framesLater).toBeGreaterThan(framesOnScreen + 5)

    // Scroll the widget out of the viewport: the render loop must stop.
    await page.locator('main').evaluate((element) => {
      element.scrollTop = 1_400
    })
    await page.waitForTimeout(600)
    const frozenAt = (await readBudget(panel))?.frames ?? 0
    await page.waitForTimeout(900)
    expect((await readBudget(panel))?.frames ?? -1).toBe(frozenAt)

    // Back on screen: the same scene resumes from its preserved state.
    await page.locator('main').evaluate((element) => {
      element.scrollTop = 0
    })
    await expect
      .poll(async () => (await readBudget(panel))?.frames ?? 0, {
        message: 'the render loop should resume when the panel is visible again',
      })
      .toBeGreaterThan(frozenAt + 5)
    expect((await readBudget(panel))?.retainedBalls).toBe(6)
  })
})
