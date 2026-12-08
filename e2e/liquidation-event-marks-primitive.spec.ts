import { expect, test, type Page } from '@playwright/test'

/**
 * Real installed-lightweight-charts (5.2.x) coverage for the liquidation event
 * marks primitive (Issue #292).
 *
 * The harness seeds a real candlestick series and the production primitive. The
 * spec asserts counters over fixed windows (requests, library view passes and
 * real canvas fills) and that every painted mark's bitmap position is the raw
 * Binance execution price on the chart's own price scale (Issue #301): the two
 * seeded prices outside their candle's `low…high` band really are painted
 * outside it instead of being clamped onto the candle edge.
 */

type Stats = {
  requestUpdates: number
  viewUpdates: number
  frames: number
  fillCount: number
  textCount: number
  markFills: number
  plotWidth: number
  barSpacing: number
  eventCount: number
  markCount: number
  labelCount: number
}

type Fill = { style: string; x: number; y: number; w: number; h: number; frame: number }
type Band = { time: number; centerX: number; lowY: number; highY: number }

const RED = 'rgba(239, 68, 68,'
const GREEN = 'rgba(34, 197, 94,'
const isRed = (style: string): boolean =>
  style.startsWith(RED) || style.trim().toUpperCase() === '#EF4444'
const isGreen = (style: string): boolean =>
  style.startsWith(GREEN) || style.trim().toUpperCase() === '#22C55E'
// Candle index (and event) constants mirrored from the fixture.
const ABOVE_BAND_CANDLE = 2
const BELOW_BAND_CANDLE = 5

/** Seeded events, mirrored from `e2e/fixtures/liquidation-event-marks-primitive.ts`. */
type SeededEvent = { id: string; side: 'long' | 'short'; price: number; candle: number }
type ExpectedMark = SeededEvent & { x: number; y: number }
const SEEDED_EVENTS: readonly SeededEvent[] = [
  { id: 'above-band', side: 'long', price: 500, candle: ABOVE_BAND_CANDLE },
  { id: 'below-band', side: 'short', price: 1, candle: BELOW_BAND_CANDLE },
  { id: 'inside', side: 'long', price: 135, candle: 12 },
  { id: 'labelled', side: 'short', price: 140, candle: 20 },
]

async function openHarness(page: Page): Promise<void> {
  await page.goto('/e2e/fixtures/liquidation-event-marks-primitive.html')
  await expect
    .poll(() => page.evaluate(() => typeof window.__liquidationEventMarksHarness))
    .toBe('object')
}

async function paint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }),
  )
}

async function idleFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(
    (frames) =>
      new Promise<void>((resolve) => {
        let remaining = frames
        const step = () => {
          remaining -= 1
          if (remaining <= 0) resolve()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    count,
  )
}

async function stats(page: Page): Promise<Stats> {
  return page.evaluate(
    () => window.__liquidationEventMarksHarness.stats() as unknown as Stats,
  )
}

async function reset(page: Page): Promise<void> {
  await page.evaluate(() => window.__liquidationEventMarksHarness.resetCounters())
}

async function fills(page: Page): Promise<Fill[]> {
  return page.evaluate(() => window.__liquidationEventMarksHarness.lastFrameMarkFills())
}

async function bands(page: Page): Promise<Band[]> {
  return page.evaluate(() => window.__liquidationEventMarksHarness.bands())
}

/** One seeded event mapped to the pixel it must occupy on the real chart. */
async function expectedMarks(page: Page): Promise<ExpectedMark[]> {
  return page.evaluate((events) => {
    const harness = window.__liquidationEventMarksHarness
    const marks: ExpectedMark[] = []
    for (const event of events) {
      const y = harness.priceToY(event.price)
      const x = harness.candleCenterX(event.candle)
      if (y === null || x === null) continue
      marks.push({ ...event, x, y })
    }
    return marks
  }, SEEDED_EVENTS as unknown as SeededEvent[])
}

/**
 * Every painted mark sits at its seeded event's raw price and candle column.
 *
 * The match is by side colour plus the nearest expected pixel, so an off-plot
 * candle that the visible-window slice drops never makes a subset of the marks
 * fail. Both off-band events must map to their own out-of-band pixel: a clamped
 * mark would land on the candle edge and miss its expected price.
 */
async function expectMarksAtRawPrices(page: Page): Promise<Fill[]> {
  const painted = await fills(page)
  expect(painted.length).toBeGreaterThan(0)
  const expected: ExpectedMark[] = await expectedMarks(page)
  expect(expected.length).toBe(SEEDED_EVENTS.length)
  const barSpacing = await page.evaluate(() =>
    window.__liquidationEventMarksHarness.barSpacing(),
  )

  for (const fill of painted) {
    const centerX = fill.x + fill.w / 2
    const centerY = fill.y + fill.h / 2
    const sameSide = expected.filter((item) =>
      item.side === 'long' ? isRed(fill.style) : isGreen(fill.style),
    )
    expect(sameSide.length).toBeGreaterThan(0)
    let best = sameSide[0]
    for (const candidate of sameSide) {
      const distance = Math.abs(candidate.y - centerY) + Math.abs(candidate.x - centerX)
      const bestDistance = Math.abs(best.y - centerY) + Math.abs(best.x - centerX)
      if (distance < bestDistance) best = candidate
    }
    // The price channel is the raw execution price on the price scale, and the
    // time channel is the containing candle's centre.
    expect(Math.abs(centerY - best.y)).toBeLessThanOrEqual(2)
    expect(Math.abs(centerX - best.x)).toBeLessThanOrEqual(barSpacing * 0.75 + 2)
    expect(fill.h).toBeGreaterThanOrEqual(2)
    expect(fill.w).toBeGreaterThanOrEqual(1)
  }
  return painted
}

test.beforeEach(async ({ page }) => {
  await openHarness(page)
  await page.evaluate(() => window.__liquidationEventMarksHarness.create())
  await paint(page)
})

test.describe('liquidation event marks primitive — real library', () => {
  test('paints every mark at its raw Binance price, outside the candle band when they differ', async ({
    page,
  }) => {
    const painted = await expectMarksAtRawPrices(page)
    expect(painted.length).toBe(4)
    const bounds = await bands(page)
    const above = bounds[ABOVE_BAND_CANDLE]
    const below = bounds[BELOW_BAND_CANDLE]
    const expected = await expectedMarks(page)
    const priceY = (id: string): number => {
      const value = expected.find((item) => item.id === id)?.y
      expect(value, `${id} must map to a price coordinate`).toBeDefined()
      return value as number
    }

    // The above-band event is painted **above** its candle's high and the
    // below-band one **below** its low: raw placement, never clamped to the edge.
    const aboveFill = painted.find((fill) => Math.abs(fill.y + fill.h / 2 - priceY('above-band')) <= 2)
    const belowFill = painted.find((fill) => Math.abs(fill.y + fill.h / 2 - priceY('below-band')) <= 2)
    expect(aboveFill, 'the above-band event is painted at its raw price').toBeTruthy()
    expect(belowFill, 'the below-band event is painted at its raw price').toBeTruthy()
    expect(aboveFill!.y + aboveFill!.h / 2).toBeLessThan(above.highY - 2)
    expect(belowFill!.y + belowFill!.h / 2).toBeGreaterThan(below.lowY + 2)
    expect(await stats(page)).toMatchObject({
      markCount: 4,
      labelCount: 2,
    })
  })

  test('states the Binance source on the chart itself', async ({ page }) => {
    await reset(page)
    await page.evaluate(() => window.__liquidationEventMarksHarness.setSettings({}))
    await paint(page)
    const labels = await page.evaluate(() =>
      window.__liquidationEventMarksHarness.lastFramePaneLabels(),
    )
    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) {
      expect(label.text).toBe('LIQ EVT · BINANCE')
      expect(label.text).not.toContain('HYPERLIQUID')
    }
  })

  test('settles to zero requests and zero paints when idle', async ({ page }) => {
    await reset(page)
    await idleFrames(page, 24)
    const idle = await stats(page)
    expect(idle.requestUpdates).toBe(0)
    expect(idle.viewUpdates).toBe(0)
    expect(idle.fillCount).toBe(0)
    expect(idle.textCount).toBe(0)
  })

  test('a pan repaints through the library without a primitive request', async ({
    page,
  }) => {
    await page.evaluate(() => window.__liquidationEventMarksHarness.panLogical(4, 20))
    await reset(page)
    await paint(page)
    const panned = await stats(page)
    expect(panned.requestUpdates).toBe(0)
    expect(panned.fillCount).toBeGreaterThan(0)
    await expectMarksAtRawPrices(page)
  })

  test('a threshold change repaints without touching the event buffer', async ({
    page,
  }) => {
    const before = await stats(page)
    expect(before.markCount).toBe(4)
    expect(before.eventCount).toBe(4)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ minNotionalUsd: 1_000_000 }),
    )
    await paint(page)
    const after = await stats(page)
    expect(after.requestUpdates).toBe(1)
    expect(after.eventCount).toBe(4)
    expect(after.markCount).toBe(2)
    expect(after.markFills).toBe(2)
    await expectMarksAtRawPrices(page)
  })

  test('long and short toggles filter only their own side', async ({ page }) => {
    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ showLong: false }),
    )
    await paint(page)
    const shortOnly = await expectMarksAtRawPrices(page)
    expect(shortOnly.every((fill) => isGreen(fill.style))).toBe(true)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({
        showLong: true,
        showShort: false,
      }),
    )
    await paint(page)
    const longOnly = await expectMarksAtRawPrices(page)
    expect(longOnly.every((fill) => isRed(fill.style))).toBe(true)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ showShort: true }),
    )
    await paint(page)
    const both = await expectMarksAtRawPrices(page)
    expect(both.some((fill) => isRed(fill.style))).toBe(true)
    expect(both.some((fill) => isGreen(fill.style))).toBe(true)
  })

  test('persistent labels follow the fixed label threshold only', async ({ page }) => {
    const labelTexts = async () =>
      page.evaluate(() => window.__liquidationEventMarksHarness.lastFrameTexts())

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ labelThresholdUsd: 5_000_000 }),
    )
    await paint(page)
    const defaultLabels = await labelTexts()
    expect(defaultLabels.map((text) => text.text).sort()).toEqual(['$50M', '$6M'])

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ labelThresholdUsd: 60_000_000 }),
    )
    await paint(page)
    expect(await labelTexts()).toEqual([])
    // Marks stay drawn and hoverable without labels.
    expect((await stats(page)).markCount).toBe(4)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ labelThresholdUsd: 0 }),
    )
    await paint(page)
    expect((await labelTexts()).length).toBe(4)
  })

  test('dispose stops scheduling and painting', async ({ page }) => {
    await page.evaluate(() => window.__liquidationEventMarksHarness.dispose())
    await reset(page)
    await page.evaluate(() => window.__liquidationEventMarksHarness.panLogical(8, 24))
    await paint(page)
    const disposed = await stats(page)
    expect(disposed.requestUpdates).toBe(0)
    expect(disposed.fillCount).toBe(0)
  })
})
