import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * Browser acceptance for the per-band Background extension of #282.
 *
 * The backend is deterministic and candles are painted in the Cream page
 * colour, so the only ink inside a band region is its nested fills and the
 * outline rows. The spec samples the real lightweight-charts canvas between
 * the three upper outlines: the outer region carries band 3 only, the middle
 * region bands 2+3, the inner region all three. That makes every assertion
 * about an individual Background observable on actual pixels, including a
 * legacy shared fill, one transparent pair while siblings stay visible, a
 * zero-distance pair, and instance/panel isolation.
 */

const APP_PATH = process.env.OXDECK_E2E_APP_PATH ?? '/'
const INTERVAL = '15m'
const BAR_SECONDS = 15 * 60
const NOW_SECONDS = 1_795_000_000 - (1_795_000_000 % BAR_SECONDS)
const PANEL_A = 'btc-perpetual-chart-bandfills282'
const PANEL_B = 'btc-perpetual-chart-bandfills282b'
const WORKSPACE_STORAGE_KEY = '0xdeck-workspace'
const THEME_STORAGE_KEY = '0xdeck-theme'
const CANDLE_COLORS_STORAGE_KEY = '0xdeck-candle-colors'
const ROLLING_VWAP_STORAGE_KEY = '0xdeck-widget-rolling-vwap-instances'
const BAND_RED = '#FF0000'
const BAND_GREEN = '#00FF00'
const BAND_BLUE = '#0000FF'
const CENTER_INK = '#111111'
const CREAM = '#FDF6E3'
const PALETTE_RED = '#F7525F'
const PALETTE_GREEN = '#4CD07D'
const PALETTE_BLUE = '#3B82F6'

type StoredInstance = {
  id: string
  enabled: boolean
  settings: Record<string, unknown>
  displaySequence: number
}

function candles(count: number, beforeSeconds?: number) {
  const lastOpen = beforeSeconds === undefined ? NOW_SECONDS : beforeSeconds - BAR_SECONDS
  return Array.from({ length: count }, (_, index) => {
    const time = lastOpen - (count - 1 - index) * BAR_SECONDS
    const close = 80_000 + (index % 20) * 2
    const rising = index % 2 === 0
    const open = rising ? close - 12 : close + 12
    return {
      symbol: 'BTCUSDT',
      interval: INTERVAL,
      time,
      open,
      high: Math.max(open, close) + 24,
      low: Math.min(open, close) - 24,
      close,
      volume: 12.5,
      closed: true,
    }
  })
}

async function mockMarket(page: Page) {
  await page.routeWebSocket(/\/api\/ws\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const interval = url.searchParams.get('interval') ?? INTERVAL
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '/api/health') return json({ status: 'ok', parquet_folder: '/data' })
    if (path.endsWith('/klines/daily-context')) {
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval,
        candles: candles(48),
        available_from: null,
      })
    }
    if (path.endsWith('/klines/history')) {
      const before = Number(url.searchParams.get('before') ?? NOW_SECONDS)
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval,
        candles: candles(48, before),
        available_from: null,
      })
    }
    if (path.endsWith('/klines')) {
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval,
        candles: candles(48),
        available_from: null,
      })
    }
    return route.fulfill({ status: 503, body: 'not mocked' })
  })
}

/**
 * Legacy pre-extension record: one shared Background and no per-band fields.
 * The outlines are seeded as pure RGB colours so their rows can be found.
 */
function legacyInstance(id: string, displaySequence: number): StoredInstance {
  return {
    id,
    enabled: true,
    displaySequence,
    settings: {
      fixedTimePeriod: { useFixedTimePeriod: false, days: 1, hours: 0, minutes: 0 },
      minBars: 10,
      multipliers: { multiplier1: 1, multiplier2: 2, multiplier3: 3 },
      bandColors: { band1: BAND_RED, band2: BAND_GREEN, band3: BAND_BLUE },
      bandOpacities: { band1: 100, band2: 100, band3: 100 },
      bandLineWidths: { band1: 2, band2: 2, band3: 2 },
      bandLineStyles: { band1: 'solid', band2: 'solid', band3: 'solid' },
      fillColor: '#A3A3A3',
      fillOpacity: 15,
      lineWidth: 2,
      lineColor: CENTER_INK,
      lineOpacity: 100,
      lineStyle: 'solid',
    },
  }
}

async function seedApp(page: Page, panels: Array<{ panelId: string; instances: StoredInstance[] }>) {
  await page.addInitScript(
    ({ workspaceKey, themeKey, colorsKey, rollingKey, panels: seeded }) => {
      if (window.localStorage.getItem(workspaceKey) === null) {
        window.localStorage.setItem(
          workspaceKey,
          JSON.stringify({
            activePanels: seeded.map((panel) => panel.panelId),
            layout: seeded.map((panel, index) => ({
              i: panel.panelId,
              x: index * 18,
              y: 0,
              w: 18,
              h: 18,
            })),
            gridVersion: 3,
          }),
        )
        window.localStorage.setItem(
          '0xdeck-widget-market-intervals',
          JSON.stringify(Object.fromEntries(seeded.map((panel) => [panel.panelId, '15m']))),
        )
        window.localStorage.setItem(
          '0xdeck-widget-market-exchanges',
          JSON.stringify(Object.fromEntries(seeded.map((panel) => [panel.panelId, 'binance']))),
        )
      }
      window.localStorage.setItem(themeKey, 'cream')
      if (window.localStorage.getItem(colorsKey) === null) {
        // Candles stay out of the fill probes: an opaque body/wick painted
        // above the primitive fills would erase the exact pixel the test reads.
        // The fills' z-order is pinned by the primitive and geometry tests.
        window.localStorage.setItem(
          colorsKey,
          JSON.stringify({
            rising: '#FDF6E3',
            falling: '#FDF6E3',
            body: { visible: false, rising: '#FDF6E3', falling: '#FDF6E3', opacity: 100 },
            border: { visible: false, rising: '#FDF6E3', falling: '#FDF6E3', opacity: 100 },
            wick: { visible: false, rising: '#FDF6E3', falling: '#FDF6E3', opacity: 100 },
          }),
        )
      }
      if (window.localStorage.getItem(rollingKey) === null) {
        window.localStorage.setItem(
          rollingKey,
          JSON.stringify(
            Object.fromEntries(seeded.map((panel) => [panel.panelId, panel.instances])),
          ),
        )
      }
    },
    {
      workspaceKey: WORKSPACE_STORAGE_KEY,
      themeKey: THEME_STORAGE_KEY,
      colorsKey: CANDLE_COLORS_STORAGE_KEY,
      rollingKey: ROLLING_VWAP_STORAGE_KEY,
      panels,
    },
  )
}

function indicatorsTrigger(page: Page, panelId = PANEL_A): Locator {
  return page.locator(`#${panelId}-indicators`)
}

function settingsDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Rolling VWAP settings' })
}

function colorPopover(page: Page): Locator {
  return page.locator('[data-slot="popover-content"]')
}

type BandProbe = {
  width: number
  height: number
  dpr: number
  bitmapRatio: number
  cssX: number
  cssTop: number
  rows: Record<'red' | 'green' | 'blue' | 'center', number | null>
  colors: Record<'outer3' | 'mid2' | 'inner1', [number, number, number] | null>
}

/**
 * Samples the dominant exact RGB of each nested fill region at one column.
 * A short vertical strip is used so a horizontal outline/price line cannot
 * decide the sample; fill colours are constant across the strip.
 */
async function probeBandFills(page: Page, panelId = PANEL_A): Promise<BandProbe> {
  const targets = { red: BAND_RED, green: BAND_GREEN, blue: BAND_BLUE }
  const lookup = Object.fromEntries(
    Object.entries(targets).map(([name, hex]) => [
      name,
      [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)),
    ]),
  )
  return page.evaluate(
    (input) => {
      const container = document.querySelector(
        `[data-testid="btc-perp-chart"][data-panel-id="${input.panelId}"]`,
      )
      if (!(container instanceof HTMLElement)) throw new Error('chart container missing')
      // Compose at the library's own bitmap resolution: scaling a 1-2px band
      // stroke into a CSS-pixel canvas interpolates away its exact colour core.
      const chartCanvases = Array.from(container.querySelectorAll('canvas'))
      const baseCanvas = chartCanvases[0]
      if (!(baseCanvas instanceof HTMLCanvasElement)) throw new Error('chart canvas missing')
      const composed = document.createElement('canvas')
      composed.width = baseCanvas.width
      composed.height = baseCanvas.height
      const context = composed.getContext('2d')
      if (!context) throw new Error('2d context missing')
      context.fillStyle = input.cream
      context.fillRect(0, 0, composed.width, composed.height)
      const containerRect = container.getBoundingClientRect()
      for (const canvas of chartCanvases) {
        const rect = canvas.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        const ratioX = canvas.width / rect.width
        const ratioY = canvas.height / rect.height
        context.drawImage(
          canvas,
          Math.round((rect.left - containerRect.left) * ratioX),
          Math.round((rect.top - containerRect.top) * ratioY),
          canvas.width,
          canvas.height,
        )
      }
      const x = Math.floor(composed.width * 0.55)
      const column = context.getImageData(x, 0, 1, composed.height).data
      const matches = (index: number, rgb: number[]) =>
        Math.abs(column[index] - rgb[0]) <= 2 &&
        Math.abs(column[index + 1] - rgb[1]) <= 2 &&
        Math.abs(column[index + 2] - rgb[2]) <= 2
      const rowsFor = (rgb: number[]) => {
        const rows: number[] = []
        for (let y = 0; y < composed.height; y += 1) {
          if (matches(y * 4, rgb)) rows.push(y)
        }
        return rows
      }
      const rows: Record<string, number | null> = {}
      for (const [name, rgb] of Object.entries(input.targets)) {
        const found = rowsFor(rgb)
        rows[name] = found.length > 0 ? Math.min(...found) : null
      }
      const centerRows = rowsFor(input.center)
      rows.center =
        centerRows.length > 0
          ? (Math.min(...centerRows) + Math.max(...centerRows)) / 2
          : null

      const dominant = (yFrom: number, yTo: number) => {
        const top = Math.max(0, Math.round(yFrom))
        const bottom = Math.min(composed.height - 1, Math.round(yTo))
        if (bottom < top) return null
        const counts = new Map<string, { rgb: [number, number, number]; count: number }>()
        const data = context.getImageData(x, top, 1, bottom - top + 1).data
        for (let index = 0; index < data.length; index += 4) {
          const rgb: [number, number, number] = [data[index], data[index + 1], data[index + 2]]
          const key = rgb.join(',')
          const entry = counts.get(key)
          if (entry) entry.count += 1
          else counts.set(key, { rgb, count: 1 })
        }
        let best: { rgb: [number, number, number]; count: number } | null = null
        for (const entry of counts.values()) {
          if (best === null || entry.count > best.count) best = entry
        }
        return best?.rgb ?? null
      }
      const red = rows.red
      const green = rows.green
      const blue = rows.blue
      const center = rows.center
      const colors: Record<string, [number, number, number] | null> = {
        outer3: null,
        mid2: null,
        inner1: null,
      }
      if (blue !== null && green !== null) {
        colors.outer3 = dominant(blue + 3, green - 3)
      }
      if (green !== null && red !== null) {
        colors.mid2 = dominant(green + 3, red - 3)
      }
      if (red !== null && center !== null) {
        colors.inner1 = dominant(red + 3, center - 3)
      }
      return {
        width: composed.width,
        height: composed.height,
        dpr: window.devicePixelRatio,
        bitmapRatio: baseCanvas.width / container.clientWidth,
        cssX: containerRect.left + x,
        cssTop: containerRect.top,
        rows,
        colors,
      }
    },
    {
      panelId,
      targets: lookup,
      center: [17, 17, 17],
      cream: CREAM,
    },
  )
}

/**
 * Save applies the series presentation in place and the library schedules the
 * repaint. Read pixels only after that frame: on macOS the immediate probe
 * could still see the pre-save frame (measured: band 2's mid2 equalled band 1's
 * saved mid2, 2 of 5 repeated runs). The assertions themselves are unchanged.
 */
async function settleRepaint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => window.setTimeout(resolve, 100)),
        )
      }),
  )
}

async function waitForFills(page: Page, panelId = PANEL_A): Promise<BandProbe> {
  await expect
    .poll(
      async () => {
        try {
          const probe = await probeBandFills(page, panelId)
          return probe.colors.outer3 !== null && probe.colors.inner1 !== null
        } catch {
          return false
        }
      },
      { timeout: 45_000 },
    )
    .toBe(true)
  return probeBandFills(page, panelId)
}

async function readStoredRaw(page: Page): Promise<string | null> {
  return page.evaluate((key) => window.localStorage.getItem(key), ROLLING_VWAP_STORAGE_KEY)
}

async function storedInstances(page: Page): Promise<Record<string, StoredInstance[]>> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key)
    return raw === null ? {} : (JSON.parse(raw) as Record<string, StoredInstance[]>)
  }, ROLLING_VWAP_STORAGE_KEY)
}

async function openSettings(page: Page, panelId = PANEL_A) {
  await indicatorsTrigger(page, panelId).click()
  await page.getByRole('menuitem', { name: 'Rolling VWAP 1 settings' }).click()
  await expect(settingsDialog(page)).toBeVisible()
}

async function chooseDismissal(page: Page, dismissal: 'cancel' | 'close' | 'escape' | 'outside') {
  if (dismissal === 'cancel') {
    await settingsDialog(page).getByRole('button', { name: 'Cancel' }).click()
  } else if (dismissal === 'close') {
    await settingsDialog(page).getByRole('button', { name: 'Close' }).click()
  } else if (dismissal === 'escape') {
    await page.keyboard.press('Escape')
  } else {
    await page.mouse.click(5, 5)
  }
  await expect(settingsDialog(page)).toHaveCount(0)
}

async function pickBandFillColor(
  page: Page,
  band: 1 | 2 | 3,
  swatch: 'Red vibrant' | 'Green vibrant' | 'Blue vibrant',
) {
  await page.locator(`#rolling-vwap-band${band}-fill-color`).click()
  await expect(colorPopover(page)).toBeVisible()
  await colorPopover(page).getByRole('gridcell', { name: swatch }).click()
  await page.keyboard.press('Escape')
  await expect(colorPopover(page)).toHaveCount(0)
}

async function setBandFillOpacity(page: Page, band: 1 | 2 | 3, percent: number) {
  if (!(await colorPopover(page).isVisible())) {
    await page.locator(`#rolling-vwap-band${band}-fill-color`).click()
    await expect(colorPopover(page)).toBeVisible()
  }
  const slider = page.locator(`#rolling-vwap-band${band}-fill-color-opacity`)
  await slider.focus()
  await slider.press('Home')
  for (let step = 0; step < percent; step += 1) {
    await slider.press('ArrowRight')
  }
  await expect(slider).toHaveAttribute('aria-valuenow', String(percent))
  await page.keyboard.press('Escape')
  await expect(colorPopover(page)).toHaveCount(0)
}

function rgb(value: [number, number, number] | null): string {
  return value === null ? 'none' : value.join(',')
}

test.describe('Rolling VWAP per-band Background (#282 extension)', () => {
  test('legacy shared Background renders identically before/after a no-op Save and reload', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await seedApp(page, [{ panelId: PANEL_A, instances: [legacyInstance('rv-legacy', 1)] }])
    await mockMarket(page)
    await page.goto(APP_PATH)
    await expect(indicatorsTrigger(page)).toBeVisible()
    const seededRaw = await readStoredRaw(page)
    const before = await waitForFills(page)
    expect(before.colors.outer3).not.toBeNull()
    // Nested fills compound: one, two and three 15 % layers are three colors.
    expect(new Set([before.colors.outer3, before.colors.mid2, before.colors.inner1].map(rgb)).size).toBe(3)
    // Loading is a read: the pre-extension record is not rewritten.
    expect(await readStoredRaw(page)).toBe(seededRaw)

    await openSettings(page)
    // There is no general Background control any more; each band owns one.
    await expect(settingsDialog(page).locator('#rolling-vwap-fill-color')).toHaveCount(0)
    for (const band of [1, 2, 3]) {
      await expect(
        settingsDialog(page).locator(`#rolling-vwap-band${band}-fill-color`),
      ).toBeVisible()
    }
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)

    const afterNoop = await probeBandFills(page)
    expect(afterNoop.colors).toEqual(before.colors)
    const stored = (await storedInstances(page))[PANEL_A][0]
    expect(stored.settings.fillColor).toBe('#A3A3A3')
    expect(stored.settings.fillOpacity).toBe(15)
    expect(stored.settings.bandFillColors).toEqual({
      band1: '#A3A3A3',
      band2: '#A3A3A3',
      band3: '#A3A3A3',
    })
    expect(stored.settings.bandFillOpacities).toEqual({ band1: 15, band2: 15, band3: 15 })

    const savedRaw = await readStoredRaw(page)
    await page.reload()
    await expect(indicatorsTrigger(page)).toBeVisible()
    const reloaded = await waitForFills(page)
    expect(reloaded.colors).toEqual(before.colors)
    expect(await readStoredRaw(page)).toBe(savedRaw)
    console.log(
      `#282 fills legacy dpr=${before.dpr} bitmapRatio=${before.bitmapRatio.toFixed(3)} ` +
        `outer3=${rgb(before.colors.outer3)} mid2=${rgb(before.colors.mid2)} inner1=${rgb(before.colors.inner1)}`,
    )
  })

  test('edits one band Background at a time; draft dismissals and mode switches keep state', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    await seedApp(page, [{ panelId: PANEL_A, instances: [legacyInstance('rv-bands', 1)] }])
    await mockMarket(page)
    await page.goto(APP_PATH)
    await expect(indicatorsTrigger(page)).toBeVisible()
    const baseline = await waitForFills(page)
    const rawBaseline = await readStoredRaw(page)

    for (const dismissal of ['cancel', 'close', 'escape', 'outside'] as const) {
      await openSettings(page)
      await setBandFillOpacity(page, 1, 40)
      await chooseDismissal(page, dismissal)
      expect(await readStoredRaw(page)).toBe(rawBaseline)
      const after = await probeBandFills(page)
      expect(after.colors).toEqual(baseline.colors)
    }

    // Band 1 is the innermost fill: its own region changes, the outer regions
    // that band 1 does not reach stay pixel-identical.
    await openSettings(page)
    await pickBandFillColor(page, 1, 'Red vibrant')
    await setBandFillOpacity(page, 1, 40)
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    const band1Saved = await probeBandFills(page)
    expect(band1Saved.colors.inner1).not.toEqual(baseline.colors.inner1)
    expect(band1Saved.colors.outer3).toEqual(baseline.colors.outer3)
    expect(band1Saved.colors.mid2).toEqual(baseline.colors.mid2)
    let stored = (await storedInstances(page))[PANEL_A][0]
    expect(stored.settings.bandFillColors).toEqual({
      band1: PALETTE_RED,
      band2: '#A3A3A3',
      band3: '#A3A3A3',
    })
    expect(stored.settings.bandFillOpacities).toEqual({ band1: 40, band2: 15, band3: 15 })

    // Band 2 changes the middle + inner regions, never the outer band-3-only region.
    await openSettings(page)
    await pickBandFillColor(page, 2, 'Green vibrant')
    await setBandFillOpacity(page, 2, 20)
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    const band2Saved = await probeBandFills(page)
    expect(band2Saved.colors.outer3).toEqual(baseline.colors.outer3)
    expect(band2Saved.colors.mid2).not.toEqual(band1Saved.colors.mid2)
    expect(band2Saved.colors.inner1).not.toEqual(band1Saved.colors.inner1)
    stored = (await storedInstances(page))[PANEL_A][0]
    // Editing band 2 did not touch band 1's Background.
    expect((stored.settings.bandFillColors as Record<string, string>).band1).toBe(PALETTE_RED)
    expect((stored.settings.bandFillOpacities as Record<string, number>).band1).toBe(40)
    expect((stored.settings.bandFillColors as Record<string, string>).band2).toBe(PALETTE_GREEN)
    expect((stored.settings.bandFillOpacities as Record<string, number>).band2).toBe(20)

    // Band 3 at 0 %: only its fill disappears; its outline and the sibling fills stay.
    await openSettings(page)
    await pickBandFillColor(page, 3, 'Blue vibrant')
    await setBandFillOpacity(page, 3, 0)
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    const band3Zero = await probeBandFills(page)
    expect(band3Zero.colors.outer3).toEqual([253, 246, 227])
    expect(band3Zero.rows.blue).not.toBeNull()
    expect(band3Zero.colors.mid2).not.toEqual(band2Saved.colors.mid2)
    expect(band3Zero.colors.inner1).not.toEqual(band2Saved.colors.inner1)
    stored = (await storedInstances(page))[PANEL_A][0]
    expect((stored.settings.bandFillOpacities as Record<string, number>).band3).toBe(0)
    expect((stored.settings.bandFillOpacities as Record<string, number>).band2).toBe(20)

    // Restore band 3 at 25 %: the outer region paints its own color again.
    await openSettings(page)
    await setBandFillOpacity(page, 3, 25)
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    const band3On = await probeBandFills(page)
    expect(band3On.colors.outer3).not.toEqual([253, 246, 227])
    expect(new Set([rgb(band3On.colors.outer3), rgb(band3On.colors.mid2)]).size).toBe(2)

    // Switching to Percentage mode with increasing distances keeps every fill.
    await openSettings(page)
    await settingsDialog(page).locator('#rolling-vwap-band-type').click()
    await page.getByRole('option', { name: 'Percentage of VWAP', exact: true }).click()
    await settingsDialog(page).locator('#rolling-vwap-band1-percentage').fill('1')
    await settingsDialog(page).locator('#rolling-vwap-band2-percentage').fill('2')
    await settingsDialog(page).locator('#rolling-vwap-band3-percentage').fill('3')
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    const percentageMode = await waitForFills(page)
    expect(percentageMode.colors).toEqual(band3On.colors)
    stored = (await storedInstances(page))[PANEL_A][0]
    expect(stored.settings.bandType).toBe('percentage')
    expect(stored.settings.bandFillColors).toEqual({
      band1: PALETTE_RED,
      band2: PALETTE_GREEN,
      band3: PALETTE_BLUE,
    })
    expect(stored.settings.bandFillOpacities).toEqual({ band1: 40, band2: 20, band3: 25 })

    const beforeReloadRaw = await readStoredRaw(page)
    await page.reload()
    await expect(indicatorsTrigger(page)).toBeVisible()
    const reloaded = await waitForFills(page)
    expect(reloaded.colors).toEqual(band3On.colors)
    expect(await readStoredRaw(page)).toBe(beforeReloadRaw)
  })

  test('per-band fills stay isolated between panels and a zero-distance pair draws no fill', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await seedApp(page, [
      { panelId: PANEL_A, instances: [legacyInstance('rv-a', 1)] },
      { panelId: PANEL_B, instances: [legacyInstance('rv-b', 1)] },
    ])
    await mockMarket(page)
    await page.goto(APP_PATH)
    await expect(indicatorsTrigger(page)).toBeVisible()
    await expect(indicatorsTrigger(page, PANEL_B)).toBeVisible()
    const panelABaseline = await waitForFills(page, PANEL_A)
    const panelBBaseline = await waitForFills(page, PANEL_B)
    const panelBRaw = await readStoredRaw(page)

    await openSettings(page, PANEL_A)
    await pickBandFillColor(page, 1, 'Red vibrant')
    await setBandFillOpacity(page, 1, 40)
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)

    const panelAAfter = await probeBandFills(page, PANEL_A)
    const panelBAfter = await probeBandFills(page, PANEL_B)
    expect(panelAAfter.colors.inner1).not.toEqual(panelABaseline.colors.inner1)
    expect(panelBAfter.colors).toEqual(panelBBaseline.colors)
    // Only the edited panel was written; the sibling panel keeps its legacy bytes.
    const stored = await storedInstances(page)
    expect((stored[PANEL_A][0].settings.bandFillColors as Record<string, string>).band1).toBe(
      PALETTE_RED,
    )
    // Panel B was never edited, so its pre-extension record keeps no per-band
    // fields at all (loading it is still a read).
    expect(stored[PANEL_B][0].settings.bandFillColors).toBeUndefined()
    expect(stored[PANEL_B][0].settings.bandFillOpacities).toBeUndefined()
    const raw = await readStoredRaw(page)
    expect(JSON.parse(raw ?? '{}')[PANEL_B]).toEqual(JSON.parse(panelBRaw ?? '{}')[PANEL_B])

    // A zero-distance pair removes its outline and fill, siblings stay visible.
    await openSettings(page, PANEL_A)
    await settingsDialog(page).locator('#rolling-vwap-band3-multiplier').fill('0')
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)
    await settleRepaint(page)
    await expect
      .poll(async () => (await probeBandFills(page, PANEL_A)).rows.blue)
      .toBeNull()
    const zeroPair = await probeBandFills(page, PANEL_A)
    expect(zeroPair.rows.red).not.toBeNull()
    expect(zeroPair.rows.green).not.toBeNull()
    expect(zeroPair.colors.inner1).not.toBeNull()
  })
})
