import { expect, test, type Page } from '@playwright/test'
import { mockApi } from '../perf/workload.mjs'
import {
  HISTORY_PANEL,
  mockHistoryMarket,
  seedHistoryWorkspace,
} from '../perf/history-workload.mjs'

/**
 * #303: indicator panes must not draw a boundary line at their top edge.
 *
 * The line is the installed lightweight-charts pane separator row
 * (`layout.panes.separatorColor`, a 1 px `<tr>` between panes). The app now
 * paints that row with the chart background, so the row is invisible at rest in
 * every theme. Cream is used here because its chart background is a solid
 * colour: a transparent separator would still show the page colour as a line.
 *
 * The spec also pins the behaviour that must survive: the separator's hover
 * highlight, pane drag/resize, pane selection feedback, indicator pane
 * stacking and the persisted `Position: Top` choice across a reload.
 *
 * Setup mirrors the other chart app specs: one BTC Perp panel with all three
 * pane indicators, deterministic candles from the shared history workload and
 * a silent WebSocket relay. No backend is needed.
 */

const THEME_KEY = '0xdeck-theme'
const LIQUIDATIONS_SETTINGS_KEY = '0xdeck-widget-liquidations-settings'
const PANEL_ID = HISTORY_PANEL
const CREAM_CHART_BACKGROUND = 'rgb(253, 246, 227)'
const CREAM_CHART_BACKGROUND_HEX = '#fdf6e3'

type PaneRow = {
  top: number
  height: number
  plotWidth: number
  canvasCount: number
  ink: number
}

type SeparatorRow = {
  top: number
  height: number
  background: string
  hoverBackground: string
}

type ChartPanes = {
  panes: PaneRow[]
  separators: SeparatorRow[]
}

async function seedWorkspace(page: Page) {
  await seedHistoryWorkspace(page.context(), {
    indicators: ['rsi', 'rolling-vwap-distance', 'aggregated-liquidations'],
  })
  await page.addInitScript((themeKey) => {
    localStorage.setItem(themeKey, 'cream')
  }, THEME_KEY)
}

async function mockMarket(page: Page) {
  const requestLog = new Map()
  await mockApi(page, requestLog)
  await mockHistoryMarket(page, requestLog)
  await page.routeWebSocket('**/api/ws/**', () => {})
  // The liquidations pane exists without data; keep its event walk quiet.
  await page.route(
    (url) => url.pathname.includes('/liquidations/'),
    (route) => {
      const url = new URL(route.request().url())
      const body = url.pathname.endsWith('/liquidations/history')
        ? {
            exchange: 'binance',
            symbol: 'BTCUSDT',
            events: [],
            has_more: false,
            next_before: null,
            next_before_id: null,
          }
        : {
            exchange: 'binance',
            symbol: 'BTCUSDT',
            interval: '1m',
            buckets: [],
            truncated: false,
          }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    },
  )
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

async function openChart(page: Page) {
  await openApp(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cream')
  const chart = page.getByTestId('btc-perp-chart')
  await expect(chart).toBeVisible({ timeout: 30_000 })
  await expect(chart).toHaveAttribute('aria-hidden', 'false', { timeout: 30_000 })
  await expect
    .poll(async () => (await readChartPanes(page)).panes.length, { timeout: 30_000 })
    .toBe(4)
  // Candles hydrated: RSI/distance panes draw only after history is applied.
  await expect
    .poll(async () => (await readChartPanes(page)).panes[0]?.ink ?? 0, { timeout: 30_000 })
    .toBeGreaterThan(1_000)
  await page.waitForTimeout(500)
}

async function readChartPanes(page: Page): Promise<ChartPanes> {
  return page.evaluate((background) => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(root instanceof HTMLElement) || !(table instanceof HTMLTableElement)) {
      return { panes: [], separators: [] }
    }
    const rows = Array.from(table.rows)
    const isSeparator = (row: HTMLTableRowElement) => row.style.height === '1px'
    const backgroundRgb = background
      .replace('#', '')
      .match(/.{2}/g)!
      .map((value) => Number.parseInt(value, 16))

    const paneRows = rows.filter(
      (row) => !isSeparator(row) && row.getBoundingClientRect().height > 40,
    )
    const panes = paneRows.map((row) => {
      const rect = row.getBoundingClientRect()
      const plotCell = row.cells[1]
      const canvases = Array.from(plotCell?.querySelectorAll('canvas') ?? [])
      const main = canvases[0]
      let ink = 0
      for (const canvas of canvases) {
        if (!(canvas instanceof HTMLCanvasElement)) continue
        const context = canvas.getContext('2d')
        if (!context) continue
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
        for (let index = 0; index < data.length; index += 4) {
          if (
            data[index + 3] > 0 &&
            Math.abs(data[index] - backgroundRgb[0]) +
              Math.abs(data[index + 1] - backgroundRgb[1]) +
              Math.abs(data[index + 2] - backgroundRgb[2]) >
              24
          ) {
            ink += 1
          }
        }
      }
      return {
        top: rect.top,
        height: rect.height,
        plotWidth: main?.getBoundingClientRect().width ?? 0,
        canvasCount: canvases.length,
        ink,
      }
    })

    const separators = rows.filter(isSeparator).map((row) => {
      const cell = row.cells[0]
      const handle = cell?.querySelectorAll('div')[1]
      const rect = row.getBoundingClientRect()
      return {
        top: rect.top,
        height: rect.height,
        background: cell ? getComputedStyle(cell).backgroundColor : '',
        hoverBackground: handle ? getComputedStyle(handle).backgroundColor : '',
      }
    })

    return { panes, separators }
  }, CREAM_CHART_BACKGROUND_HEX)
}

async function moveToSeparator(page: Page, index: number) {
  const chart = page.getByTestId('btc-perp-chart')
  const box = await chart.boundingBox()
  const { separators } = await readChartPanes(page)
  const separator = separators[index]
  expect(box).not.toBeNull()
  expect(separator).toBeDefined()
  if (!box || !separator) throw new Error('separator missing')
  await page.mouse.move(box.x + Math.min(300, box.width / 2), separator.top + 0.5)
  await page.waitForTimeout(100)
}

async function moveAwayFromSeparator(page: Page) {
  const box = await page.getByTestId('btc-perp-chart').boundingBox()
  if (!box) throw new Error('chart missing')
  await page.mouse.move(box.x + Math.min(300, box.width / 2), box.y + 40)
  await page.waitForTimeout(100)
}

async function capturePlotPixels(page: Page, paneIndex: number) {
  await page.evaluate((index) => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(table instanceof HTMLTableElement)) throw new Error('table missing')
    const rows = Array.from(table.rows)
    const paneRows = rows.filter(
      (row) => row.style.height !== '1px' && row.getBoundingClientRect().height > 40,
    )
    const cell = paneRows[index]?.cells[1]
    const canvases = Array.from(cell?.querySelectorAll('canvas') ?? []) as HTMLCanvasElement[]
    ;(window as unknown as { __paneBaseline?: ImageData[] }).__paneBaseline = canvases.map(
      (canvas) => {
        const context = canvas.getContext('2d')
        if (!context) throw new Error('2d context missing')
        return context.getImageData(0, 0, canvas.width, canvas.height)
      },
    )
  }, paneIndex)
}

async function countPlotPixelChanges(page: Page, paneIndex: number): Promise<number> {
  return page.evaluate((index) => {
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(table instanceof HTMLTableElement)) throw new Error('table missing')
    const rows = Array.from(table.rows)
    const paneRows = rows.filter(
      (row) => row.style.height !== '1px' && row.getBoundingClientRect().height > 40,
    )
    const cell = paneRows[index]?.cells[1]
    const canvases = Array.from(cell?.querySelectorAll('canvas') ?? []) as HTMLCanvasElement[]
    const baseline = (window as unknown as { __paneBaseline?: ImageData[] }).__paneBaseline
    if (!baseline || baseline.length !== canvases.length) throw new Error('baseline missing')
    let changed = 0
    canvases.forEach((canvas, canvasIndex) => {
      const context = canvas.getContext('2d')
      if (!context) throw new Error('2d context missing')
      const current = context.getImageData(0, 0, canvas.width, canvas.height)
      const before = baseline[canvasIndex]
      if (before.width !== current.width || before.height !== current.height) {
        throw new Error('pane canvas resized')
      }
      for (let offset = 0; offset < current.data.length; offset += 1) {
        if (current.data[offset] !== before.data[offset]) changed += 1
      }
    })
    return changed
  }, paneIndex)
}

test('indicator panes hide the separator line and keep hover, selection and resize', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await seedWorkspace(page)
  await mockMarket(page)
  await openChart(page)

  const initial = await readChartPanes(page)
  expect(initial.panes).toHaveLength(4)
  expect(initial.separators).toHaveLength(3)
  for (const pane of initial.panes) {
    expect(pane.height).toBeGreaterThan(40)
    expect(pane.plotWidth).toBeGreaterThan(200)
    expect(pane.canvasCount).toBe(2)
  }
  // RSI and Rolling VWAP Distance really paint inside their panes.
  expect(initial.panes[1]?.ink ?? 0).toBeGreaterThan(100)
  expect(initial.panes[2]?.ink ?? 0).toBeGreaterThan(100)

  // No boundary line: every separator row paints the chart background.
  for (const separator of initial.separators) {
    expect(separator.height).toBe(1)
    expect(separator.background).toBe(CREAM_CHART_BACKGROUND)
    expect(separator.hoverBackground).toBe('rgba(0, 0, 0, 0)')
  }

  // Hover highlight still appears, then clears when the pointer leaves.
  await moveToSeparator(page, 0)
  const hovered = await readChartPanes(page)
  expect(hovered.separators[0]?.hoverBackground).toContain('0.24')
  expect(hovered.separators[0]?.hoverBackground).not.toBe('rgba(0, 0, 0, 0)')
  await moveAwayFromSeparator(page)
  const cleared = await readChartPanes(page)
  expect(cleared.separators[0]?.hoverBackground).toBe('rgba(0, 0, 0, 0)')

  // Pane drag/resize still works on the same separator row and preserves the
  // total plot height.
  const beforeDrag = await readChartPanes(page)
  const totalBefore = beforeDrag.panes[0]!.height + beforeDrag.panes[1]!.height
  await moveToSeparator(page, 0)
  const box = await page.getByTestId('btc-perp-chart').boundingBox()
  if (!box) throw new Error('chart missing')
  const startY = beforeDrag.separators[0]!.top + 0.5
  await page.mouse.down()
  await page.mouse.move(box.x + Math.min(300, box.width / 2), startY + 30, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(async () => (await readChartPanes(page)).panes[0]!.height - beforeDrag.panes[0]!.height)
    .toBeGreaterThan(20)
  const afterDrag = await readChartPanes(page)
  const totalAfter = afterDrag.panes[0]!.height + afterDrag.panes[1]!.height
  expect(Math.abs(totalAfter - totalBefore)).toBeLessThanOrEqual(2)
  expect(afterDrag.separators).toHaveLength(3)
  for (const separator of afterDrag.separators) {
    expect(separator.background).toBe(CREAM_CHART_BACKGROUND)
  }

  // Clicking the (empty) liquidations pane still selects it: the pane rim
  // selection feedback appears without a boundary-line separator.
  const liquidationsPaneIndex = afterDrag.panes.length - 1
  const liquidationsPane = afterDrag.panes[liquidationsPaneIndex]!
  const clickX = box.x + Math.min(300, box.width / 2)
  const clickY = liquidationsPane.top + liquidationsPane.height / 2
  await page.mouse.move(clickX, clickY)
  await page.waitForTimeout(150)
  await capturePlotPixels(page, liquidationsPaneIndex)
  await page.mouse.click(clickX, clickY)
  await expect
    .poll(() => countPlotPixelChanges(page, liquidationsPaneIndex), { timeout: 10_000 })
    .toBeGreaterThan(50)

  // Stacking still works and persists: move the liquidations pane to Top and
  // reload; the first pane is the 88 px liquidations pane again.
  await page.locator(`#${PANEL_ID}-indicators`).click()
  await page
    .getByRole('menuitem', { name: 'Aggregated Liquidations · Binance data settings' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Aggregated Liquidations settings' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('radio', { name: 'Top' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(async () => (await readChartPanes(page)).panes[0]?.height ?? 0, { timeout: 10_000 })
    .toBeGreaterThan(60)
  const topStacked = await readChartPanes(page)
  expect(topStacked.panes[0]!.height).toBeLessThan(120)
  expect(topStacked.separators).toHaveLength(3)
  for (const separator of topStacked.separators) {
    expect(separator.background).toBe(CREAM_CHART_BACKGROUND)
  }

  await page.reload()
  await expect(page.getByTestId('btc-perp-chart')).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(async () => (await readChartPanes(page)).panes.length, { timeout: 30_000 })
    .toBe(4)
  const afterReload = await readChartPanes(page)
  expect(afterReload.panes[0]!.height).toBeGreaterThan(60)
  expect(afterReload.panes[0]!.height).toBeLessThan(120)
  for (const separator of afterReload.separators) {
    expect(separator.background).toBe(CREAM_CHART_BACKGROUND)
  }
  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
    LIQUIDATIONS_SETTINGS_KEY,
  )
  expect(stored[PANEL_ID]?.position).toBe('top')
})
