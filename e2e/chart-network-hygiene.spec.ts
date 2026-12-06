import { expect, test, type Page } from '@playwright/test'
import { capturePaneCanvasText, panePaints } from './paneCanvasText'

/**
 * Network hygiene for the BTC Perp chart (Issue #238, one bucket path #300).
 *
 * Measured on `main` before this spec existed: two panels on the same symbol +
 * interval opened two `kline` and two `liquidations` sockets, requested the same
 * `daily-context` twice, and every pan/zoom restarted the
 * `liquidations/history` walk from the newest cursor (38 requests for one page
 * load with a handful of pans).
 *
 * Since Issue #300 the Aggregated Liquidations pane has **one** data path: it
 * reads `/liquidations/buckets` for the loaded candle window at every interval
 * and never pages `/liquidations/history`. Two panels on one window share the
 * read, so one live period costs one request and one loaded-window change costs
 * one request.
 *
 * The backend is mocked so the assertions are about the browser's request
 * behaviour, never about collected data.
 */
const INTERVAL = '15m'
const BAR_SECONDS = 15 * 60
const MAX_BUCKET_SLOTS = 20_000
/** Fixed, bar-aligned "now" so the fixture never depends on the wall clock. */
const NOW_SECONDS = 1_795_000_000 - (1_795_000_000 % BAR_SECONDS)
const PANEL_A = 'btc-perpetual-chart-aaa111'
const PANEL_B = 'btc-perpetual-chart-bbb222'

function candles(
  count: number,
  beforeSeconds?: number,
  exchange: 'binance' | 'hyperliquid' = 'binance',
) {
  const symbol = exchange === 'hyperliquid' ? 'BTC' : 'BTCUSDT'
  const lastOpen = beforeSeconds === undefined ? NOW_SECONDS : beforeSeconds - BAR_SECONDS
  return Array.from({ length: count }, (_, index) => {
    const time = lastOpen - (count - 1 - index) * BAR_SECONDS
    const close = 80_000 + (index % 50)
    return {
      symbol,
      interval: INTERVAL,
      time,
      open: close - 10,
      high: close + 20,
      low: close - 30,
      close,
      volume: 12.5,
      closed: true,
    }
  })
}

/**
 * Three non-empty Binance buckets on the newest candles (long only, short only
 * and both sides), so the Hyperliquid-chart test can assert the pane's *paint*,
 * not only its label (PR #309 review F3).
 */
const liquidationBuckets = [
  { time: NOW_SECONDS - 3 * BAR_SECONDS, long: 0, short: 62_500 },
  { time: NOW_SECONDS - 2 * BAR_SECONDS, long: 81_000, short: 0 },
  { time: NOW_SECONDS - BAR_SECONDS, long: 40_000, short: 12_500 },
]

/** Fixed bar colours from `src/market/aggregatedLiquidationsColors.ts`. */
const LIQUIDATION_BAR_COLORS = { long: '#ef4444', short: '#22c55e' }

type LiquidationBarInk = { long: number; short: number; panes: number }

/**
 * Exact-colour pixel counts inside the last (Bottom) chart pane. The pane is
 * canvas-only and its label is painted over the bars, so this is the pane's
 * paint evidence: a label with a primitive that drew nothing would still satisfy
 * a text-only assertion.
 */
async function readLiquidationBarInk(page: Page): Promise<LiquidationBarInk> {
  return page.evaluate((colors) => {
    const parseHex = (hex: string) => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ]
    const longColor = parseHex(colors.long)
    const shortColor = parseHex(colors.short)
    const root = document.querySelector('[data-testid="btc-perp-chart"]')
    const table = root?.querySelector('table')
    if (!(table instanceof HTMLTableElement)) {
      return { long: 0, short: 0, panes: 0 }
    }
    const paneRows = Array.from(table.rows).filter(
      (row) => row.style.height !== '1px' && row.getBoundingClientRect().height > 40,
    )
    const pane = paneRows[paneRows.length - 1]
    const canvases = Array.from(pane?.cells[1]?.querySelectorAll('canvas') ?? [])
    let long = 0
    let short = 0
    for (const canvas of canvases) {
      if (!(canvas instanceof HTMLCanvasElement)) continue
      const context = canvas.getContext('2d')
      if (!context) continue
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] === 0) continue
        if (
          data[index] === longColor[0] &&
          data[index + 1] === longColor[1] &&
          data[index + 2] === longColor[2]
        ) {
          long += 1
        } else if (
          data[index] === shortColor[0] &&
          data[index + 1] === shortColor[1] &&
          data[index + 2] === shortColor[2]
        ) {
          short += 1
        }
      }
    }
    return { long, short, panes: paneRows.length }
  }, LIQUIDATION_BAR_COLORS)
}

const seedWorkspace = `(() => {
  localStorage.setItem('0xdeck-workspace', JSON.stringify({
    version: 2,
    activeWorkspaceId: 'ws-hygiene',
    workspaces: [{
      id: 'ws-hygiene',
      activePanels: ['${PANEL_A}', '${PANEL_B}'],
      layout: [
        { i: '${PANEL_A}', x: 0, y: 0, w: 18, h: 14, minW: 9, minH: 10 },
        { i: '${PANEL_B}', x: 18, y: 0, w: 18, h: 14, minW: 9, minH: 10 },
      ],
      gridVersion: 3,
    }],
  }))
  localStorage.setItem('0xdeck-widget-market-intervals', JSON.stringify({
    '${PANEL_A}': '${INTERVAL}',
    '${PANEL_B}': '${INTERVAL}',
  }))
  const indicators = ['aggregated-liquidations']
  localStorage.setItem('0xdeck-widget-market-indicators', JSON.stringify({
    '${PANEL_A}': indicators,
    '${PANEL_B}': indicators,
  }))
})()`

test('15m: one shared bucket window per loaded window, no event walk', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(seedWorkspace)

  const marketRequests: string[] = []
  const bucketRequests: { url: string; at: number }[] = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.includes('/api/market/')) return
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    marketRequests.push(path)
    if (path.includes('/liquidations/buckets')) {
      bucketRequests.push({ url: path, at: Date.now() })
    }
  })

  // Count relay dials from the route itself: a mocked socket does not emit
  // `page.on('websocket')`. The route stays open and stays silent.
  const sockets: string[] = []
  await page.routeWebSocket(/\/api\/ws\//, (socket) => {
    sockets.push(socket.url().replace(/^ws:\/\/[^/]+/, ''))
  })

  // Match the API origin path only: a URL glob would also swallow
  //  module requests from the dev server.
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    // Candle endpoints follow the chart exchange; the liquidation bucket store
    // is always the Binance USD-M one, whatever the chart exchange is.
    const exchange = path.includes('/hyperliquid/') ? 'hyperliquid' : 'binance'
    const symbol = exchange === 'hyperliquid' ? 'BTC' : 'BTCUSDT'
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })

    if (path === '/api/health') {
      return json({ status: 'ok', parquet_folder: '/data' })
    }
    if (path.endsWith('/klines/daily-context')) {
      return json({
        exchange,
        symbol,
        interval: INTERVAL,
        candles: candles(240, undefined, exchange),
        available_from: null,
      })
    }
    if (path.endsWith('/klines/history')) {
      const before = Number(url.searchParams.get('before') ?? NOW_SECONDS)
      return json({
        exchange,
        symbol,
        interval: INTERVAL,
        candles: candles(240, before, exchange),
        available_from: null,
      })
    }
    if (path.endsWith('/liquidations/history')) {
      // Must never be requested by the pane (Issue #300). Mocked as a valid
      // empty page so the assertion, not an HTTP error, reports the regression.
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        events: [],
        has_more: false,
        next_before: null,
        next_before_id: null,
      })
    }
    if (path.endsWith('/liquidations/buckets')) {
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval: INTERVAL,
        buckets: [],
        truncated: false,
      })
    }
    return route.fulfill({ status: 503, body: 'not mocked' })
  })

  await page.goto('/')
  const charts = page.getByTestId('btc-perp-chart')
  await expect(charts.first()).toHaveAttribute('aria-hidden', 'false', { timeout: 60_000 })
  await expect(charts.nth(1)).toHaveAttribute('aria-hidden', 'false', { timeout: 60_000 })
  await page.waitForTimeout(1_500)

  const socketsPerChannel = (channel: string) =>
    sockets.filter((url) => url.endsWith(channel)).length

  // One subscription per relay channel, however many panels render it.
  expect(socketsPerChannel(`kline.${INTERVAL}`)).toBe(1)
  // The bucket path has no event feed: the pane alone opens no `liquidations`
  // socket (the event-marks overlay is a separate feature).
  expect(socketsPerChannel('liquidations')).toBe(0)

  // One daily context read for the interval (both panels share it).
  expect(
    marketRequests.filter((url) => url.includes('/klines/daily-context')),
  ).toHaveLength(1)

  // One bucket request per loaded candle window, however many panels are open:
  // the initial context page and the first history page that extends it are two
  // windows, and each is requested once for both panels instead of once each.
  const loadPhaseBuckets = [...bucketRequests]
  const loadPhaseWindows = new Set(loadPhaseBuckets.map((entry) => entry.url))
  expect(loadPhaseWindows.size).toBeGreaterThanOrEqual(1)
  expect(loadPhaseWindows.size).toBeLessThanOrEqual(2)
  // `+1` allows one live-refresh repeat of the current window inside the phase.
  // Two panels each reading both windows would be 4 requests here.
  expect(loadPhaseBuckets.length).toBeLessThanOrEqual(loadPhaseWindows.size + 1)

  // Steady state with no pan: each 5 s live tick re-reads the current window
  // once for both panels (4 requests would mean one read per panel).
  const steadyStart = Date.now()
  await page.waitForTimeout(6_000)
  const steadyBuckets = bucketRequests.filter((entry) => entry.at >= steadyStart)
  expect(steadyBuckets.length).toBeGreaterThanOrEqual(1)
  expect(steadyBuckets.length).toBeLessThanOrEqual(2)
  expect(new Set(steadyBuckets.map((entry) => entry.url)).size).toBe(1)
  expect(steadyBuckets[0].url).toBe(loadPhaseBuckets.at(-1)?.url)

  const bucketWindow = new URL(`http://deck${loadPhaseBuckets[0].url}`)
  expect(bucketWindow.searchParams.get('interval')).toBe(INTERVAL)
  const from = Number(bucketWindow.searchParams.get('from'))
  const to = Number(bucketWindow.searchParams.get('to'))
  expect(Number.isFinite(from)).toBe(true)
  expect(Number.isFinite(to)).toBe(true)
  expect(to).toBeGreaterThan(from)
  // The request body stays inside the backend's 20 000-slot fan-out cap.
  expect((to - from) / (BAR_SECONDS * 1000)).toBeLessThanOrEqual(MAX_BUCKET_SLOTS)

  const requestCount = () => marketRequests.length

  // Pan and zoom both charts: each loaded-window change may issue one bucket
  // window, and the batch stays bounded.
  for (const chart of [charts.first(), charts.nth(1)]) {
    const box = await chart.boundingBox()
    expect(box).not.toBeNull()
    if (!box) continue
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    for (let index = 0; index < 4; index += 1) {
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await page.mouse.move(cx + 280, cy, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(400)
    }
    for (let index = 0; index < 2; index += 1) {
      await page.mouse.move(cx, cy)
      await page.mouse.wheel(0, 320)
      await page.waitForTimeout(500)
    }
  }
  await page.waitForTimeout(1_500)

  // The pane never falls back to the paged event path, at any interval.
  expect(
    marketRequests.filter((url) => url.includes('/liquidations/history')),
  ).toHaveLength(0)

  // A settled window is re-read by the 5 s live refresh, never twice at once.
  const byWindow = new Map<string, number[]>()
  for (const entry of bucketRequests) {
    const times = byWindow.get(entry.url) ?? []
    times.push(entry.at)
    byWindow.set(entry.url, times)
  }
  for (const [url, times] of byWindow) {
    for (let index = 1; index < times.length; index += 1) {
      expect(
        times[index] - times[index - 1],
        `${url} requested twice inside one share window`,
      ).toBeGreaterThan(1_000)
    }
  }

  // Every pan/zoom window request stays inside the cap.
  for (const entry of bucketRequests) {
    const parsed = new URL(`http://deck${entry.url}`)
    const span =
      (Number(parsed.searchParams.get('to')) - Number(parsed.searchParams.get('from'))) /
      (BAR_SECONDS * 1000)
    expect(span).toBeLessThanOrEqual(MAX_BUCKET_SLOTS)
  }

  // One request per tick plus one per loaded-window change, not per panel and
  // not per event.
  expect(bucketRequests.length).toBeLessThanOrEqual(18)
  expect(requestCount()).toBeLessThan(40)

  // Printed so a local run (and the PR) carries the measured numbers.
  console.log(
    `[network hygiene] sockets=${sockets.length} ` +
      `liquidations/history=0 ` +
      `bucket requests=${bucketRequests.length} windows=${byWindow.size} ` +
      `market requests=${requestCount()}`,
  )
})

/**
 * Issue #306: Aggregated Liquidations is offered on a Hyperliquid chart, and its
 * data path is unchanged — the pane still reads only the Binance USD-M bucket
 * store. It never opens a Hyperliquid liquidation read or a `liquidations`
 * socket, its menu row states the source, and so does the pane itself: the pane
 * used to paint bars only, so a Hyperliquid chart showed Binance bars with
 * nothing saying so (PR #309 review F1).
 */
test('hyperliquid chart: Aggregated Liquidations reads only Binance buckets', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.addInitScript(`(() => {
    localStorage.setItem('0xdeck-workspace', JSON.stringify({
      version: 2,
      activeWorkspaceId: 'ws-hyperliquid',
      workspaces: [{
        id: 'ws-hyperliquid',
        activePanels: ['${PANEL_A}'],
        layout: [{ i: '${PANEL_A}', x: 0, y: 0, w: 36, h: 18, minW: 9, minH: 10 }],
        gridVersion: 3,
      }],
    }))
    localStorage.setItem('0xdeck-widget-market-exchanges', JSON.stringify({
      '${PANEL_A}': 'hyperliquid',
    }))
    localStorage.setItem('0xdeck-widget-market-intervals', JSON.stringify({
      '${PANEL_A}': '${INTERVAL}',
    }))
    localStorage.setItem('0xdeck-widget-market-indicators', JSON.stringify({
      '${PANEL_A}': ['aggregated-liquidations'],
    }))
  })()`)

  const paneCanvas = await capturePaneCanvasText(page)

  const marketRequests: string[] = []
  const bucketRequests: string[] = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.includes('/api/market/')) return
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    marketRequests.push(path)
    if (path.includes('/liquidations/buckets')) bucketRequests.push(path)
  })

  const sockets: string[] = []
  await page.routeWebSocket(/\/api\/ws\//, (socket) => {
    sockets.push(socket.url().replace(/^ws:\/\/[^/]+/, ''))
  })

  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const exchange = path.includes('/hyperliquid/') ? 'hyperliquid' : 'binance'
    const symbol = exchange === 'hyperliquid' ? 'BTC' : 'BTCUSDT'
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })

    if (path === '/api/health') {
      return json({ status: 'ok', parquet_folder: '/data' })
    }
    if (path.endsWith('/klines/daily-context')) {
      return json({
        exchange,
        symbol,
        interval: INTERVAL,
        candles: candles(240, undefined, exchange),
        available_from: null,
      })
    }
    if (path.endsWith('/klines/history')) {
      const before = Number(url.searchParams.get('before') ?? NOW_SECONDS)
      return json({
        exchange,
        symbol,
        interval: INTERVAL,
        candles: candles(240, before, exchange),
        available_from: null,
      })
    }
    if (path.endsWith('/liquidations/history')) {
      // Must never be requested by the pane. Mocked as a valid empty page so
      // the assertion, not an HTTP error, reports the regression.
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        events: [],
        has_more: false,
        next_before: null,
        next_before_id: null,
      })
    }
    if (path.endsWith('/liquidations/buckets')) {
      return json({
        exchange: 'binance',
        symbol: 'BTCUSDT',
        interval: INTERVAL,
        buckets: liquidationBuckets,
        truncated: false,
      })
    }
    return route.fulfill({ status: 503, body: 'not mocked' })
  })

  await page.goto('/')
  await expect(page.getByTestId('btc-perp-chart').first()).toHaveAttribute(
    'aria-hidden',
    'false',
    { timeout: 60_000 },
  )
  await page.waitForTimeout(1_500)

  // The indicator is offered on the Hyperliquid chart and its row states the
  // Binance data source.
  await page.locator(`#${PANEL_A}-indicators`).click()
  const row = page
    .getByRole('menu')
    .getByText('Aggregated Liquidations · Binance data', { exact: true })
    .locator('xpath=../..')
  await expect(row).toBeVisible()
  await expect(row.getByRole('menuitem', { name: /Show object|Hide object/ })).toBeEnabled()
  await page.keyboard.press('Escape')

  // One Binance bucket path, no event walk, no Hyperliquid liquidation read and
  // no `liquidations` socket on a Hyperliquid chart.
  expect(bucketRequests.length).toBeGreaterThanOrEqual(1)
  for (const url of bucketRequests) {
    expect(url).toContain('/market/binance/usdm/btcusdt/liquidations/buckets')
    expect(url).not.toContain('/hyperliquid/')
  }
  expect(
    marketRequests.filter((url) => url.includes('/liquidations/history')),
  ).toHaveLength(0)
  expect(
    marketRequests.filter(
      (url) => url.includes('/hyperliquid/') && url.includes('liquidations'),
    ),
  ).toHaveLength(0)
  expect(sockets.filter((url) => url.endsWith('liquidations'))).toHaveLength(0)
  expect(sockets.filter((url) => url.includes(`kline.${INTERVAL}`)).length).toBe(1)

  // The pane states its Binance source on the chart body, not only in the menu:
  // `AGG LIQ · BINANCE · LIVE <n>s ago`, painted right-aligned at the top of the
  // pane. The pane is canvas-only, so the canvas recording is the evidence.
  await expect
    .poll(
      () => panePaints(paneCanvas, /^AGG LIQ · BINANCE · (LIVE \d+s ago|SYNCING)$/),
      { timeout: 30_000 },
    )
    .toBe(true)
  // It never claims the chart's own exchange.
  expect(
    (await paneCanvas.texts()).some((text) => /^AGG LIQ · HYPERLIQUID/.test(text)),
  ).toBe(false)
  // The pane really paints the Binance bars, not only their label: the fixed
  // long/short bar colours are present as pixels inside the Aggregated
  // Liquidations pane (PR #309 review F3). The non-empty fixture above gives it
  // long-only, short-only and two-sided buckets.
  await expect
    .poll(
      async () => {
        const ink = await readLiquidationBarInk(page)
        return ink.long > 20 && ink.short > 20
      },
      { timeout: 30_000 },
    )
    .toBe(true)
  const barInk = await readLiquidationBarInk(page)
  expect(barInk.panes, 'candle pane + Aggregated Liquidations pane').toBe(2)
  expect(barInk.long, 'long-liquidation bar pixels').toBeGreaterThan(20)
  expect(barInk.short, 'short-liquidation bar pixels').toBeGreaterThan(20)

  // The age is composed at paint time (PR #309 review M1): a stored label froze
  // at `LIVE 0s ago`, so no second value could ever appear. The canvas recorder
  // keeps every *distinct* painted string, and this page has no live kline
  // socket, so the only thing that can advance the age is the pane's own
  // per-second repaint.
  const paintedLiveAges = async () =>
    (await paneCanvas.texts())
      .map((text) => /^AGG LIQ \u00b7 BINANCE \u00b7 LIVE (\d+)s ago$/.exec(text)?.[1])
      .filter((age) => age !== undefined)
  await expect
    .poll(async () => new Set(await paintedLiveAges()).size, {
      message: "the pane paints more than one live age",
      timeout: 20_000,
    })
    .toBeGreaterThan(1)

  // A failing bucket read changes no data, so the pane has to reach `STALE` on
  // its own repaints instead of claiming a fresh read forever.
  await page.route(/\/liquidations\/buckets/, (route) => route.abort())
  await expect
    .poll(() => panePaints(paneCanvas, /^AGG LIQ \u00b7 BINANCE \u00b7 STALE \d+s$/), {
      message: "the pane stops claiming a live read when the buckets stop applying",
      timeout: 40_000,
    })
    .toBe(true)

  // Printed so a local run (and the PR) carries the text actually painted.
  console.log(
    `[hyperliquid liquidations] pane labels=${JSON.stringify(
      (await paneCanvas.texts()).filter((text) => text.startsWith('AGG LIQ')),
    )}`,
  )

  console.log(
    `[hyperliquid liquidations] sockets=${sockets.length} ` +
      `bucket requests=${bucketRequests.length} ` +
      `market requests=${marketRequests.length} ` +
      `bar ink=${JSON.stringify(barInk)}`,
  )
})
