import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * Focused browser regression for the **3D Liquidations** widget (Issue #284).
 *
 * What only a browser can prove here:
 *
 * - the template really appears in the Widgets menu and opens as a panel body
 *   inside the shared shell (not a second title bar);
 * - the lazy three.js chunk mounts a canvas inside that panel and the scene
 *   reports drawn/retained counts for real fixture candles and **real-shaped**
 *   liquidation events (no synthetic market: the fixtures below are the exact
 *   REST/history payloads the backend serves);
 * - two instances keep independent settings, and closing a panel removes its
 *   canvas (the scene, its listeners and its WebGL context go with it).
 *
 * The relay WebSockets are left alone: with no backend the panel shows its
 * "offline" badges, which is a legitimate state and not what this spec measures.
 * WebGL is required to draw; a headless browser without a context skips with a
 * reason instead of failing, and the preview verification records the renderer,
 * DPR and ball/frame counters separately.
 */

const WORKSPACE_STORAGE_KEY = '0xdeck-workspace'
const PANEL_ID = '3d-liquidations-e2e'
const TIMEFRAME_STORAGE_PREFIX = '0xdeck-widget-liquidations3d-timeframe:'
const MINUTE = 60_000
/** Fixed anchor so the fixture candles are stable across runs. */
const ANCHOR = Date.UTC(2026, 0, 5, 12, 0, 0)

const INTERVAL_MS: Record<string, number> = {
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '1h': 60 * MINUTE,
  '4h': 240 * MINUTE,
}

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

/** 200 real-shaped candles ending at the anchor, one per interval bucket. */
function fixtureCandles(interval: string): FixtureCandle[] {
  const duration = INTERVAL_MS[interval] ?? 5 * MINUTE
  const count = 200
  return Array.from({ length: count }, (_, index) => {
    // Keep the newest candle at ANCHOR so every fixture bucket is predictable.
    const time = (ANCHOR - (count - 1 - index) * duration) / 1000
    const open = 80_000 + index * 2
    return {
      symbol: 'BTCUSDT',
      interval,
      time,
      open,
      high: open + 120,
      low: open - 120,
      close: open + 40,
      volume: 10 + index,
      closed: index < count - 1,
    }
  })
}

/** Six real-shaped normalized liquidation events inside the newest fixture candle. */
function fixtureEvents() {
  const duration = 5 * MINUTE
  const newestOpen = ANCHOR - duration
  return Array.from({ length: 6 }, (_, index) => {
    const tradeTime = newestOpen + index * 10_000
    return {
      exchange: 'binance',
      symbol: 'BTCUSDT',
      side: index % 2 === 0 ? 'long' : 'short',
      price: 80_400 - index * 15,
      quantity: 0.5 + index * 0.1,
      notional: 40_000 + index * 5_000,
      time: tradeTime + 25,
      trade_time: tradeTime,
      id: `e2e-liq-${index}`,
    }
  })
}

/** Seed one `3d-liquidations` panel and answer the two market reads it makes. */
async function openLiquidationWorkspace(page: Page) {
  const klineRequests: string[] = []
  await page.addInitScript(
    ([workspaceKey, panelId]) => {
      window.localStorage.setItem(
        workspaceKey,
        JSON.stringify({ activePanels: [panelId], layout: [], gridVersion: 3 }),
      )
    },
    [WORKSPACE_STORAGE_KEY, PANEL_ID] as const,
  )

  await page.route('**/api/market/binance/usdm/btcusdt/klines**', async (route) => {
    const url = new URL(route.request().url())
    klineRequests.push(`${url.pathname}${url.search}`)
    const interval = url.searchParams.get('interval') ?? '5m'
    if (url.pathname.endsWith('/history')) {
      // No older candles available: the panel must say so, not invent any.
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
        candles: fixtureCandles(interval),
        history_limit: null,
        available_from: null,
      },
    })
  })

  await page.route(
    '**/api/market/binance/usdm/btcusdt/liquidations/history**',
    async (route) => {
      const events = fixtureEvents()
      await route.fulfill({
        json: {
          exchange: 'binance',
          symbol: 'BTCUSDT',
          events,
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
  return { panel, klineRequests }
}

function readBudget(panel: Locator) {
  return panel.getAttribute('data-liq3d-stats').then((raw) => {
    if (!raw) return null
    return JSON.parse(raw) as {
      renderedCandles: number
      renderedBalls: number
      retainedBalls: number
      longEvents: number
      shortEvents: number
      geometries: number
      materials: number
      textures: number
    }
  })
}

test.describe('3D Liquidations widget', () => {
  test('renders real fixture candles and one ball per real liquidation event', async ({
    page,
  }) => {
    const { panel } = await openLiquidationWorkspace(page)

    const canvas = panel.locator('canvas')
    const unavailable = panel.getByText('WebGL unavailable')
    await expect(canvas.or(unavailable)).toBeVisible()
    test.skip(await unavailable.isVisible(), 'this browser has no WebGL context')

    // Six real events become six balls; nothing is aggregated into fake windows.
    await expect
      .poll(async () => (await readBudget(panel))?.retainedBalls ?? 0, {
        message: 'the scene should retain every fixture liquidation event',
      })
      .toBe(6)
    const budget = await readBudget(panel)
    expect(budget?.longEvents).toBe(3)
    expect(budget?.shortEvents).toBe(3)
    expect(budget?.renderedCandles).toBeGreaterThan(0)
    expect(budget?.renderedBalls).toBeGreaterThan(0)
    expect(budget?.geometries).toBeGreaterThan(0)

    // The readout is the real candle close, in the app's price formatting.
    await expect(panel.locator('span.liq3d-readout-close')).toHaveText(/80,\d{3}\.\d/)

    // Long vs short are named by forced side, not by aggressor side.
    await expect(panel.getByText(/Long liquidation \(forced SELL closes a long\)/)).toBeVisible()
    await expect(panel.getByText(/Short liquidation \(forced BUY closes a short\)/)).toBeVisible()
  })

  test('keeps two instances independent and removes the canvas on close', async ({
    page,
  }) => {
    const { panel, klineRequests } = await openLiquidationWorkspace(page)

    const canvas = panel.locator('canvas')
    const unavailable = panel.getByText('WebGL unavailable')
    await expect(canvas.or(unavailable)).toBeVisible()
    test.skip(await unavailable.isVisible(), 'this browser has no WebGL context')

    // Timeframe is body-owned: 15m must reach the kline route with that interval.
    await panel.locator('[data-slot="toggle-group-item"]', { hasText: '15m' }).click()
    await expect
      .poll(() => klineRequests.some((request) => request.includes('interval=15m')))
      .toBe(true)

    // A second instance from the Widgets menu gets its own panel and canvas.
    await page.getByRole('button', { name: 'Widget ekle' }).click()
    await page.getByRole('menuitem', { name: '3D Liquidations' }).click()
    await expect(page.locator('[data-liq3d-panel]')).toHaveCount(2)

    // The second panel keeps the default 5m: the first one's change is instance-scoped.
    const storedFrames = await page.evaluate((prefix) => {
      const keys = Object.keys(window.localStorage).filter((key) => key.startsWith(prefix))
      return keys.map((key) => [key, window.localStorage.getItem(key)])
    }, TIMEFRAME_STORAGE_PREFIX)
    expect(storedFrames).toHaveLength(1)
    expect(storedFrames[0]?.[1]).toBe('15m')

    // Closing a panel disposes its scene: its canvas leaves the document.
    await page.locator('[data-liq3d-panel]').first().hover()
    await page
      .locator('[data-liq3d-panel]')
      .first()
      .locator('xpath=ancestor::*[contains(@class,"group/panel")][1]')
      .getByRole('button', { name: '3D Liquidations panelini kapat' })
      .click()
    await expect(page.locator('[data-liq3d-panel]')).toHaveCount(1)
    await expect(page.locator('[data-liq3d-panel] canvas')).toHaveCount(1)
  })
})
