import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { mockApi } from '../perf/workload.mjs'
import { mockHistoryMarket, seedHistoryWorkspace } from '../perf/history-workload.mjs'
import { LABEL_INK_SAMPLING, type LabelInkSampling } from './platformTolerances.ts'

/**
 * Issue #317: BTC Perpetual scale label text is the theme's muted gray at 50 % alpha.
 *
 * The time axis (bottom row) and every price/value axis cell must paint their
 * label glyphs in `--muted-foreground` (mid gray on the dark themes, a darker
 * gray on Cream) rendered at 50 % opacity, instead of the previous full-strength
 * `--foreground`. The alpha is proved at the canvas level: on the dark themes the
 * chart canvas is transparent, so the glyph core is still the opaque token's RGB
 * with alpha ≈ 128, and the visible ink is that core composited over the panel
 * backdrop (asserted per theme together with the measured contrast). The
 * last-value plates keep their solid series colour and the library's
 * `generateContrastColors()` auto-contrast glyph, so this spec samples the plate
 * separately and proves it did not move to the label ink.
 *
 * Setup mirrors `e2e/chart-pane-separators.spec.ts`: one BTC Perp panel with the
 * RSI and Rolling VWAP distance panes, deterministic candles from the shared
 * history workload and a silent WebSocket relay. No backend is needed.
 */

const THEME_KEY = '0xdeck-theme'
// `SeriesPriceAxisView` derives the last-value plate from `priceLineColor` when it
// is set, so the candle pane's plate is the current-price line colour with the
// alpha stripped: the full text token, not the candle Body colour.
const PLATE_GLYPH_GRAYSCALE_THRESHOLD = 160

type Rgb = { r: number; g: number; b: number }
type Rgba = Rgb & { a: number }

type AxisSample = {
  labelInk: Rgb | null
  /** Canvas alpha of the modal label pixel: ≈128 at 50 % alpha, 255 once composited. */
  labelAlpha: number | null
  labelInkPixels: number
  plateColor: Rgb | null
  platePixels: number
  plateWidth: number
  plateHeight: number
  plateGlyph: Rgb | null
  plateGlyphPixels: number
  canvasCount: number
}

type PaneInk = {
  canvasCount: number
  ink: number
}

async function seedWorkspace(page: Page, theme: string) {
  await seedHistoryWorkspace(page.context(), {
    indicators: ['rsi', 'rolling-vwap-distance'],
  })
  await page.addInitScript(
    ({ themeKey, themeId }) => {
      localStorage.setItem(themeKey, themeId)
    },
    { themeKey: THEME_KEY, themeId: theme },
  )
}

async function mockMarket(page: Page) {
  const requestLog = new Map()
  await mockApi(page, requestLog)
  await mockHistoryMarket(page, requestLog)
  await page.routeWebSocket('**/api/ws/**', () => {})
}

async function openApp(page: Page) {
  const target = process.env.OXDECK_E2E_URL ?? '/'
  const targetPath = new URL(target, 'http://localhost').pathname
  await page.goto(target)
  if (process.env.OXDECK_E2E_URL && page.url().includes('/login')) {
    const user = process.env.OXDECK_E2E_USER
    const password = process.env.OXDECK_E2E_PASSWORD
    if (!user || !password) {
      throw new Error(
        'OXDECK_E2E_USER and OXDECK_E2E_PASSWORD are required for a gated preview URL',
      )
    }
    await page.getByLabel('Username').fill(user)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.waitForURL((url) => url.pathname.startsWith(targetPath), { timeout: 30_000 })
  }
}

/** Attach the request recorder, reload the authenticated preview, then wait for the chart. */
async function reloadIntoChart(page: Page, theme: string, requests: string[]) {
  page.on('request', (request) => {
    const url = request.url()
    if (url.startsWith('http')) requests.push(url)
  })
  await page.reload()

  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  const chart = page.getByTestId('btc-perp-chart')
  await expect(chart).toBeVisible({ timeout: 30_000 })
  await expect(chart).toHaveAttribute('aria-hidden', 'false', { timeout: 30_000 })
  await expect
    .poll(async () => (await readPaneInk(page)).length, { timeout: 30_000 })
    .toBe(3)
  await expect
    .poll(async () => (await readPaneInk(page))[0]?.ink ?? 0, { timeout: 30_000 })
    .toBeGreaterThan(1_000)
  // Let the axes paint their tick labels for the settled viewport.
  await page.waitForTimeout(500)
}

/** Pane rows (candles + indicator panes) and their non-background ink count. */
async function readPaneInk(page: Page): Promise<PaneInk[]> {
  const background = await chartBackground(page)
  return page.evaluate((bg) => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(root instanceof HTMLElement) || !(table instanceof HTMLTableElement)) return []
    const isBackground = (r: number, g: number, b: number) =>
      bg.a > 0 &&
      Math.abs(r - bg.r) <= 12 &&
      Math.abs(g - bg.g) <= 12 &&
      Math.abs(b - bg.b) <= 12
    const rows = Array.from(table.rows).filter(
      (row) => row.style.height !== '1px' && row.getBoundingClientRect().height > 40,
    )
    return rows.map((row) => {
      const canvases = Array.from(row.cells[1]?.querySelectorAll('canvas') ?? [])
      let ink = 0
      for (const canvas of canvases) {
        if (!(canvas instanceof HTMLCanvasElement)) continue
        const context = canvas.getContext('2d')
        if (!context) continue
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
        for (let index = 0; index < data.length; index += 4) {
          if (data[index + 3] > 0 && !isBackground(data[index], data[index + 1], data[index + 2])) {
            ink += 1
          }
        }
      }
      return { canvasCount: canvases.length, ink }
    })
  }, background)
}

/** The painted chart background: the candle pane's corner pixel (alpha 0 when transparent). */
async function chartBackground(page: Page): Promise<Rgba> {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(root instanceof HTMLElement) || !(table instanceof HTMLTableElement)) {
      throw new Error('chart table missing')
    }
    const row = Array.from(table.rows).find(
      (candidate) =>
        candidate.style.height !== '1px' && candidate.getBoundingClientRect().height > 40,
    )
    const canvas = row?.cells[1]?.querySelector('canvas')
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('pane canvas missing')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('2d context missing')
    const [r, g, b, a] = context.getImageData(1, 1, 1, 1).data
    return { r, g, b, a }
  })
}

/**
 * One axis cell's label ink plus its last-value plate.
 *
 * Label ink = modal exact RGBA of pixels with `alpha > 0` that are not within a
 * small distance of the painted background, so the label alpha is measured too.
 * Plate = the colour with the longest solid horizontal runs (the plate spans the
 * axis); the label histogram excludes its bounding box so the plate cannot win
 * the label vote.
 */
async function readAxisSample(
  page: Page,
  paneIndex: number | 'time',
  background: Rgba,
  labelInkSampling: LabelInkSampling = LABEL_INK_SAMPLING,
): Promise<AxisSample | null> {
  return page.evaluate(
    ({ paneIndex: target, bg, inkSampling }) => {
      type Layer = { data: Uint8ClampedArray; width: number; height: number }
      const root = document.querySelector('[data-testid="btc-perp-chart"]')
      const table = root?.querySelector('table')
      if (!(root instanceof HTMLElement) || !(table instanceof HTMLTableElement)) return null
      const rows = Array.from(table.rows)
      const paneRows = rows.filter(
        (row) => row.style.height !== '1px' && row.getBoundingClientRect().height > 40,
      )
      const row = target === 'time' ? rows[rows.length - 1] : paneRows[target]
      if (!row) return null
      const cell = row.cells[target === 'time' ? 1 : 2]
      if (!cell) return null
      const canvases = Array.from(cell.querySelectorAll('canvas')).filter(
        (canvas): canvas is HTMLCanvasElement => canvas instanceof HTMLCanvasElement,
      )
      const layers: Layer[] = []
      for (const canvas of canvases) {
        const context = canvas.getContext('2d')
        if (!context) continue
        layers.push({
          data: context.getImageData(0, 0, canvas.width, canvas.height).data,
          width: canvas.width,
          height: canvas.height,
        })
      }
      if (layers.length === 0) return null

      const isBackground = (r: number, g: number, b: number) =>
        bg.a > 0 &&
        Math.abs(r - bg.r) <= 12 &&
        Math.abs(g - bg.g) <= 12 &&
        Math.abs(b - bg.b) <= 12

      // Longest solid runs identify the opaque last-value plate, not the glyphs.
      const minRun = 16
      const runCounts = new Map<string, number>()
      for (const layer of layers) {
        for (let y = 0; y < layer.height; y += 1) {
          let runKey: string | null = null
          let runLength = 0
          for (let x = 0; x < layer.width; x += 1) {
            const offset = (y * layer.width + x) * 4
            const opaque = layer.data[offset + 3] === 255
            const key = opaque
              ? `${layer.data[offset]},${layer.data[offset + 1]},${layer.data[offset + 2]}`
              : null
            const usable =
              key !== null &&
              !isBackground(layer.data[offset], layer.data[offset + 1], layer.data[offset + 2])
            if (usable && key === runKey) {
              runLength += 1
            } else {
              if (runKey !== null && runLength >= minRun) {
                runCounts.set(runKey, (runCounts.get(runKey) ?? 0) + runLength)
              }
              runKey = usable ? key : null
              runLength = usable ? 1 : 0
            }
          }
          if (runKey !== null && runLength >= minRun) {
            runCounts.set(runKey, (runCounts.get(runKey) ?? 0) + runLength)
          }
        }
      }
      let plateKey: string | null = null
      let plateScore = 0
      for (const [key, score] of runCounts) {
        if (score > plateScore) {
          plateKey = key
          plateScore = score
        }
      }

      // Plate bounding box (its own layer; the plate lives on one canvas).
      type Box = { layer: number; left: number; top: number; right: number; bottom: number }
      let plateBox: Box | null = null
      let platePixels = 0
      if (plateKey !== null) {
        layers.forEach((layer, layerIndex) => {
          let left = Infinity
          let top = Infinity
          let right = -1
          let bottom = -1
          let pixels = 0
          for (let y = 0; y < layer.height; y += 1) {
            for (let x = 0; x < layer.width; x += 1) {
              const offset = (y * layer.width + x) * 4
              if (layer.data[offset + 3] !== 255) continue
              const key = `${layer.data[offset]},${layer.data[offset + 1]},${layer.data[offset + 2]}`
              if (key !== plateKey) continue
              pixels += 1
              left = Math.min(left, x)
              top = Math.min(top, y)
              right = Math.max(right, x)
              bottom = Math.max(bottom, y)
            }
          }
          if (pixels > platePixels) {
            platePixels = pixels
            plateBox = { layer: layerIndex, left, top, right, bottom }
          }
        })
      }
      const box = plateBox as Box | null

      const insidePlate = (layerIndex: number, x: number, y: number) =>
        box !== null &&
        box.layer === layerIndex &&
        x >= box.left &&
        x <= box.right &&
        y >= box.top &&
        y <= box.bottom

      const labelHistogram = new Map<string, number>()
      for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
        const layer = layers[layerIndex]
        for (let y = 0; y < layer.height; y += 1) {
          for (let x = 0; x < layer.width; x += 1) {
            const offset = (y * layer.width + x) * 4
            if (layer.data[offset + 3] === 0) continue
            const r = layer.data[offset]
            const g = layer.data[offset + 1]
            const b = layer.data[offset + 2]
            if (isBackground(r, g, b)) continue
            if (insidePlate(layerIndex, x, y)) continue
            const key = `${r},${g},${b},${layer.data[offset + 3]}`
            if (plateKey !== null && key.startsWith(`${plateKey},`)) continue
            labelHistogram.set(key, (labelHistogram.get(key) ?? 0) + 1)
          }
        }
      }
      let labelKey: string | null = null
      let labelPixels = 0
      if (inkSampling === 'modal-exact-rgba') {
        // Linux baseline (#335): the modal exact RGBA is the text core.
        for (const [key, count] of labelHistogram) {
          if (count > labelPixels) {
            labelKey = key
            labelPixels = count
          }
        }
      } else {
        // macOS (#335): antialias edge pixels are more frequent than the core.
        // Coverage is alpha on the transparent dark canvas, and distance from
        // the opaque cream background, so pick the core, not an edge shade.
        let bestAlpha = -1
        let bestAlphaPixels = -1
        let darkestKey: string | null = null
        let darkestLuminance = Infinity
        for (const [key, count] of labelHistogram) {
          const [r, g, b, a] = key.split(',').map(Number)
          if (a > bestAlpha || (a === bestAlpha && count > bestAlphaPixels)) {
            bestAlpha = a
            bestAlphaPixels = count
            labelKey = key
          }
          const luminance = 0.299 * r + 0.587 * g + 0.114 * b
          if (luminance < darkestLuminance) {
            darkestLuminance = luminance
            darkestKey = key
          }
        }
        if (bg.a > 0 && darkestKey !== null) labelKey = darkestKey
        labelPixels = labelKey === null ? 0 : labelHistogram.get(labelKey) ?? 0
      }

      // Auto-contrast glyph inside the plate box: the library only draws black or white.
      let black = 0
      let white = 0
      if (box !== null) {
        const layer = layers[box.layer]
        for (let y = box.top; y <= box.bottom; y += 1) {
          for (let x = box.left; x <= box.right; x += 1) {
            const offset = (y * layer.width + x) * 4
            if (layer.data[offset + 3] !== 255) continue
            if (layer.data[offset] === 0 && layer.data[offset + 1] === 0 && layer.data[offset + 2] === 0) {
              black += 1
            }
            if (
              layer.data[offset] === 255 &&
              layer.data[offset + 1] === 255 &&
              layer.data[offset + 2] === 255
            ) {
              white += 1
            }
          }
        }
      }

      const parse = (key: string | null): Rgb | null => {
        if (key === null) return null
        const [r, g, b] = key.split(',').map(Number)
        return { r, g, b }
      }
      const alphaOf = (key: string | null): number | null => {
        if (key === null) return null
        return Number(key.split(',')[3])
      }

      return {
        labelInk: parse(labelKey),
        labelAlpha: alphaOf(labelKey),
        labelInkPixels: labelPixels,
        plateColor: parse(plateKey),
        platePixels,
        plateWidth: box ? box.right - box.left + 1 : 0,
        plateHeight: box ? box.bottom - box.top + 1 : 0,
        plateGlyph:
          black >= white && black > 0
            ? { r: 0, g: 0, b: 0 }
            : white > 0
              ? { r: 255, g: 255, b: 255 }
              : null,
        plateGlyphPixels: Math.max(black, white),
        canvasCount: canvases.length,
      }
    },
    { paneIndex, bg: background, inkSampling: labelInkSampling },
  )
}

function grayscale(color: Rgb): number {
  return 0.299 * color.r + 0.587 * color.g + 0.114 * color.b
}

function expectNear(actual: Rgb | null, expected: Rgb, tolerance = 12) {
  expect(actual, 'color was not measured').not.toBeNull()
  if (!actual) return
  expect(Math.abs(actual.r - expected.r)).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(actual.g - expected.g)).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(actual.b - expected.b)).toBeLessThanOrEqual(tolerance)
}

function expectFar(actual: Rgb | null, other: Rgb, minimum = 40) {
  expect(actual).not.toBeNull()
  if (!actual) return
  expect(Math.abs(actual.r - other.r)).toBeGreaterThanOrEqual(minimum)
  expect(Math.abs(actual.g - other.g)).toBeGreaterThanOrEqual(minimum)
  expect(Math.abs(actual.b - other.b)).toBeGreaterThanOrEqual(minimum)
}

/** The panel backdrop behind the chart's transparent dark-theme canvas. */
async function panelBackdrop(page: Page): Promise<Rgb> {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    if (!(root instanceof HTMLElement)) throw new Error('chart root missing')
    const card = root.closest('[data-slot="card"]')
    if (!(card instanceof HTMLElement)) throw new Error('panel card missing')
    const background = getComputedStyle(card).backgroundColor
    // Resolve through a 1×1 canvas, the same colour pipeline the chart paints
    // with: a computed style can stay `oklch(...)` in this Chromium build.
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d')
    if (!context) throw new Error('2d context missing')
    context.fillStyle = '#000000'
    context.fillStyle = background
    context.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    if (a !== 255) throw new Error(`panel background is not opaque: ${background}`)
    return { r, g, b }
  })
}

/** What the eye sees: the translucent label core over the panel backdrop. */
function compositeOver(ink: Rgb, backdrop: Rgb, alpha: number): Rgb {
  const opacity = alpha / 255
  return {
    r: Math.round(ink.r * opacity + backdrop.r * (1 - opacity)),
    g: Math.round(ink.g * opacity + backdrop.g * (1 - opacity)),
    b: Math.round(ink.b * opacity + backdrop.b * (1 - opacity)),
  }
}

function channelLuminance(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(color: Rgb): number {
  return (
    0.2126 * channelLuminance(color.r) +
    0.7152 * channelLuminance(color.g) +
    0.0722 * channelLuminance(color.b)
  )
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const high = Math.max(relativeLuminance(a), relativeLuminance(b))
  const low = Math.min(relativeLuminance(a), relativeLuminance(b))
  return (high + 0.05) / (low + 0.05)
}

/**
 * The half-strength label appearance of one theme: the opaque token, the modal
 * canvas pixel (RGB + alpha), the ink it renders as over the panel backdrop and
 * that ink's measured contrast on the backdrop.
 */
type ExpectedLabelInk = {
  token: Rgb
  canvasInk: Rgb
  canvasAlpha: number
  rendered: Rgb
  contrastOnBackdrop: number
}

async function screenshotPath(name: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const directory =
    process.env.OXDECK_E2E_SCREENSHOT_DIR ?? join(tmpdir(), `oxdeck-e2e-issue-317-${stamp}`)
  mkdirSync(directory, { recursive: true })
  return join(directory, name)
}

/** Every loaded asset must stay under the protected preview prefix. */
function requestsOutsidePreview(requests: string[]): string[] {
  const rawPrefix = process.env.OXDECK_E2E_URL
  if (!rawPrefix) return []
  const prefix = new URL(rawPrefix)
  return requests.filter((url) => {
    const parsed = new URL(url)
    if (parsed.pathname.startsWith('/api/')) return false
    // A cross-origin asset is outside the preview even though it cannot start
    // with the preview prefix, so check the origin before the prefix.
    if (parsed.origin !== prefix.origin) return true
    return !url.startsWith(prefix.href)
  })
}

/**
 * Shared per-theme assertions: the muted gray at 50 % alpha on every axis,
 * unchanged solid plates.
 */
async function expectHalfStrengthLabelChrome(
  page: Page,
  expected: ExpectedLabelInk,
  fullText: Rgb,
  plateColor: Rgb,
): Promise<AxisSample[]> {
  const background = await chartBackground(page)
  const backdrop = await panelBackdrop(page)

  const timeAxis = await readAxisSample(page, 'time', background)
  console.log('time-axis', JSON.stringify(timeAxis))
  expect(timeAxis).not.toBeNull()
  // The expected token/alpha are unchanged on both platforms: only the
  // platform's label-ink sampling rule differs (see platformTolerances.ts).
  expectNear(timeAxis!.labelInk, expected.canvasInk)
  expectFar(timeAxis!.labelInk, fullText)
  expect(Math.abs((timeAxis!.labelAlpha ?? 0) - expected.canvasAlpha)).toBeLessThanOrEqual(4)

  const samples: AxisSample[] = []
  for (const paneIndex of [0, 1, 2]) {
    const sample = await readAxisSample(page, paneIndex, background)
    console.log(`price-axis pane ${paneIndex}`, JSON.stringify(sample))
    expect(sample).not.toBeNull()
    // Same assertion and same token/alpha on Linux and macOS; macOS samples
    // the core instead of the modal antialias pixel (measured in #335).
    expectNear(sample!.labelInk, expected.canvasInk)
    expectFar(sample!.labelInk, fullText)
    expect(Math.abs((sample!.labelAlpha ?? 0) - expected.canvasAlpha)).toBeLessThanOrEqual(4)
    samples.push(sample!)
  }

  // The visible ink is the canvas pixel composited over the panel backdrop: the
  // muted token at 50 % alpha there, not the opaque token and not full text.
  const rendered = compositeOver(
    timeAxis!.labelInk ?? expected.canvasInk,
    backdrop,
    timeAxis!.labelAlpha ?? expected.canvasAlpha,
  )
  console.log('label ink', JSON.stringify({ backdrop, rendered }))
  expectNear(rendered, expected.rendered, 3)
  expectFar(rendered, expected.token)
  const measuredContrast = contrastRatio(rendered, backdrop)
  console.log('label ink contrast on backdrop', measuredContrast.toFixed(2))
  expect(Math.abs(measuredContrast - expected.contrastOnBackdrop)).toBeLessThanOrEqual(0.05)
  // Half strength is still legible, and stays below the opaque 4.5:1 it replaced.
  expect(measuredContrast).toBeGreaterThanOrEqual(2)
  expect(measuredContrast).toBeLessThan(4.5)

  // The candle pane's last-value plate keeps its existing source (the stripped
  // current-price-line colour = full text) and its library auto-contrast
  // black/white glyph — it is not the label ink.
  const candlePlate = samples[0]!
  expect(candlePlate.plateColor).not.toBeNull()
  expectNear(candlePlate.plateColor, plateColor)
  expect(candlePlate.plateWidth).toBeGreaterThan(10)
  expect(candlePlate.plateHeight).toBeGreaterThan(5)
  const expectedGlyph =
    grayscale(candlePlate.plateColor!) > PLATE_GLYPH_GRAYSCALE_THRESHOLD
      ? { r: 0, g: 0, b: 0 }
      : { r: 255, g: 255, b: 255 }
  expect(candlePlate.plateGlyph).toEqual(expectedGlyph)
  expect(candlePlate.plateGlyphPixels).toBeGreaterThan(0)
  // The plate is opaque (alpha 255) and its glyph stays black or white, so it
  // never picks up the label alpha or the label ink.
  expect(candlePlate.plateColor).not.toEqual(expected.rendered)
  expect(Math.abs(grayscale(candlePlate.plateGlyph!) - grayscale(expected.rendered))).toBeGreaterThan(40)

  // Three panes (candles + RSI + Rolling VWAP distance), each painting inside itself.
  const panes = await readPaneInk(page)
  expect(panes).toHaveLength(3)
  for (const pane of panes) {
    expect(pane.canvasCount).toBe(2)
    expect(pane.ink).toBeGreaterThan(100)
  }

  return samples
}

function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

test('neutral: time and value axis labels use the muted gray at 50 %; plates unchanged', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const errors = collectErrors(page)
  await seedWorkspace(page, 'neutral')
  await mockMarket(page)
  await openApp(page)

  const requests: string[] = []
  await reloadIntoChart(page, 'neutral', requests)
  await expectHalfStrengthLabelChrome(
    page,
    {
      token: { r: 161, g: 161, b: 161 },
      // The neutral chart canvas is transparent, so the glyph core keeps the
      // token's RGB and carries the 50 % alpha (128) instead.
      canvasInk: { r: 161, g: 161, b: 161 },
      canvasAlpha: 128,
      // Over the neutral card rgb(23,23,23): 2.68:1 on the backdrop.
      rendered: { r: 92, g: 92, b: 92 },
      contrastOnBackdrop: 2.68,
    },
    { r: 250, g: 250, b: 250 },
    { r: 250, g: 250, b: 250 },
  )

  const screenshot = await screenshotPath('neutral.png')
  await page.screenshot({ path: screenshot })
  console.log('neutral screenshot', screenshot)

  console.log('preview requests recorded', requests.length)
  expect(requestsOutsidePreview(requests)).toEqual([])
  if (process.env.OXDECK_E2E_URL) {
    expect(requests.some((url) => url.startsWith(new URL(process.env.OXDECK_E2E_URL!).href))).toBe(
      true,
    )
  }

  expect(errors).toEqual([])
})

test('cream: labels use the darker cream gray at 50 %; plates unchanged', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = collectErrors(page)
  await seedWorkspace(page, 'cream')
  await mockMarket(page)
  await openApp(page)

  const requests: string[] = []
  await reloadIntoChart(page, 'cream', requests)
  await expectHalfStrengthLabelChrome(
    page,
    {
      token: { r: 103, g: 87, b: 75 },
      // The cream chart background is opaque, so the canvas pixel is already the
      // 50 % blend of the token over rgb(253,246,227) and carries full alpha.
      canvasInk: { r: 178, g: 167, b: 151 },
      canvasAlpha: 255,
      rendered: { r: 178, g: 167, b: 151 },
      contrastOnBackdrop: 2.2,
    },
    { r: 47, g: 36, b: 28 },
    { r: 47, g: 36, b: 28 },
  )

  const chartBackgroundToken = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--chart-background').trim(),
  )
  expect(chartBackgroundToken).toBe('#fdf6e3')

  const screenshot = await screenshotPath('cream.png')
  await page.screenshot({ path: screenshot })
  console.log('cream screenshot', screenshot)

  console.log('preview requests recorded', requests.length)
  expect(requestsOutsidePreview(requests)).toEqual([])
  if (process.env.OXDECK_E2E_URL) {
    expect(requests.some((url) => url.startsWith(new URL(process.env.OXDECK_E2E_URL!).href))).toBe(
      true,
    )
  }

  expect(errors).toEqual([])
})
