import { expect, test, type Page } from '@playwright/test'

/**
 * Real installed-lightweight-charts (5.2.x) coverage for the liquidation event
 * marks primitive (Issue #292).
 *
 * The harness seeds a real candlestick series and the production primitive. The
 * spec asserts counters over fixed windows (requests, library view passes and
 * real canvas fills) and that every painted mark's bitmap position lies inside
 * the candle `low…high` band of the chart's own price scale. There are no
 * wall-clock budgets.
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

/** Every painted mark sits inside one candle's real low…high band and bar width. */
async function expectMarksInsideCandleBands(page: Page): Promise<Fill[]> {
  const painted = await fills(page)
  const table = await bands(page)
  const barSpacing = await page.evaluate(() =>
    window.__liquidationEventMarksHarness.barSpacing(),
  )
  expect(painted.length).toBeGreaterThan(0)
  expect(table.length).toBeGreaterThan(0)
  for (const fill of painted) {
    const centerX = fill.x + fill.w / 2
    let band = table[0]
    for (const candidate of table) {
      if (Math.abs(candidate.centerX - centerX) < Math.abs(band.centerX - centerX)) {
        band = candidate
      }
    }
    expect(band.highY).toBeLessThan(band.lowY)
    expect(Math.abs(centerX - band.centerX)).toBeLessThanOrEqual(barSpacing * 0.75 + 2)
    const centerY = fill.y + fill.h / 2
    expect(centerY).toBeGreaterThanOrEqual(band.highY - 2)
    expect(centerY).toBeLessThanOrEqual(band.lowY + 2)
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
  test('paints every mark inside its candle low…high band', async ({ page }) => {
    const painted = await expectMarksInsideCandleBands(page)
    expect(painted.length).toBe(4)
    const bounds = await bands(page)
    const above = bounds[ABOVE_BAND_CANDLE]
    const below = bounds[BELOW_BAND_CANDLE]

    const clampedAbove = painted.find(
      (fill) => isRed(fill.style) && fill.y + fill.h / 2 <= above.highY + 2,
    )
    const clampedBelow = painted.find(
      (fill) =>
        isGreen(fill.style) &&
        fill.y + fill.h / 2 >= below.lowY - 2,
    )
    expect(clampedAbove, 'the above-band event is painted at the candle high').toBeTruthy()
    expect(clampedBelow, 'the below-band event is painted at the candle low').toBeTruthy()
    expect(await stats(page)).toMatchObject({
      markCount: 4,
      labelCount: 2,
    })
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
    await expectMarksInsideCandleBands(page)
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
    await expectMarksInsideCandleBands(page)
  })

  test('long and short toggles filter only their own side', async ({ page }) => {
    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ showLong: false }),
    )
    await paint(page)
    const shortOnly = await expectMarksInsideCandleBands(page)
    expect(shortOnly.every((fill) => isGreen(fill.style))).toBe(true)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({
        showLong: true,
        showShort: false,
      }),
    )
    await paint(page)
    const longOnly = await expectMarksInsideCandleBands(page)
    expect(longOnly.every((fill) => isRed(fill.style))).toBe(true)

    await reset(page)
    await page.evaluate(() =>
      window.__liquidationEventMarksHarness.setSettings({ showShort: true }),
    )
    await paint(page)
    const both = await expectMarksInsideCandleBands(page)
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
