import { expect, test, type Page } from '@playwright/test'

/**
 * Real installed-lightweight-charts (5.2.x) coverage for the live
 * liquidation-level profile primitive.
 *
 * The harness imports the production primitive and counts
 * `requestUpdate()` callbacks (requests), library `updateAllViews()` calls,
 * animation frames and real canvas fill/stroke/text calls per frame. Counters
 * over fixed windows are asserted; there are no wall-clock budgets. The DPR-2
 * block reports the bitmap ratio the browser really used instead of assuming 2.
 */

type Fill = { style: string; x: number; y: number; w: number; h: number }
type LineStroke = {
  style: string
  lineWidthCss: number
  lineWidthBitmap: number
  points: Array<{ x: number; y: number }>
}
type Stats = {
  requestUpdates: number
  viewUpdates: number
  frames: number
  pixelRatio: number
  plotWidthCss: number
  paneHeightCss: number
  fillCount: number
  strokeCount: number
  framesWithFills: number
  lastFrameFills: number
  greenFills: number
  redFills: number
  textFills: number
  lastFrameTexts: number
  lastFrameText: string | null
  lastFrameFillXMax: number
  lineStrokes: number
  markerStrokes: number
  lineWidthCss: number
  profile: { height: number; top: number | null; bottom: number | null } | null
  candlePaneIndex: number
  paneCount: number
}

const GREEN = 'rgba(34, 197, 94, 0.6)'
const RED = 'rgba(239, 68, 68, 0.6)'
// Rows the fixture seeds: price 108 + 4 * i, size (i % 2 === 0 ? i + 1 : -(i + 1)).
const PRICES = [108, 112, 116, 120, 124]

/**
 * A deterministic cumulative book with both sides and a spot between them.
 * 108 / 112 are longs below spot, 120 / 124 shorts above it; 40 / 300 sit
 * outside the candle price band, so a book-wide scale would leave the outermost
 * *visible* point short of the fixed width allowance.
 */
const CUMULATIVE_BOOK: Array<[string, number, number]> = [
  ['long-far', 40, 5],
  ['long-108', 108, 1],
  ['long-112', 112, 2],
  ['short-120', 120, -3],
  ['short-124', 124, -4],
  ['short-far', 300, -6],
]
const SPOT = 116
/** Cumulative line cap as a share of the plot width (the documented 1/15). */
const ALLOWANCE = 1 / 15

const isGreen = (stroke: LineStroke): boolean =>
  /22c55e|34,\s?197,\s?94/i.test(stroke.style)
const isRed = (stroke: LineStroke): boolean =>
  /ef4444|239,\s?68,\s?68/i.test(stroke.style)

async function openHarness(page: Page): Promise<void> {
  await page.goto('/e2e/fixtures/liquidation-levels-primitive.html')
  await expect
    .poll(() => page.evaluate(() => typeof window.__liquidationLevelsHarness))
    .toBe('object')
}

async function create(page: Page, paneHeight = 400, rows = 5): Promise<void> {
  await page.evaluate(
    (input) => window.__liquidationLevelsHarness.create(input),
    { paneHeight, rows },
  )
  await paint(page)
}

/** Wait for two animation frames so the library's pending repaint ran. */
async function paint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }),
  )
}

/** Idle window measured in animation frames, not milliseconds. */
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
    () => window.__liquidationLevelsHarness.stats() as unknown as Stats,
  )
}

async function reset(page: Page): Promise<void> {
  await page.evaluate(() => window.__liquidationLevelsHarness.resetCounters())
}

/**
 * Seed the cumulative book and spot, capture the painted frame, then start
 * counting from a clean slate (the reset also clears recorded ink).
 */
async function seedCumulative(
  page: Page,
): Promise<{ stats: Stats; strokes: LineStroke[] }> {
  await page.evaluate(
    ({ book, spot }) => {
      window.__liquidationLevelsHarness.replaceBook(book)
      window.__liquidationLevelsHarness.setSpot(spot)
    },
    { book: CUMULATIVE_BOOK, spot: SPOT },
  )
  await paint(page)
  const painted = await stats(page)
  const strokes = await page.evaluate(() =>
    window.__liquidationLevelsHarness.lastFrameLineStrokes(),
  )
  await reset(page)
  return { stats: painted, strokes }
}

function expectRightAligned(bars: Fill[], plotWidth: number): void {
  expect(bars.length).toBeGreaterThan(0)
  for (const bar of bars) {
    expect(Math.abs(bar.x + bar.w - plotWidth)).toBeLessThanOrEqual(1)
    expect(bar.w).toBeGreaterThan(0)
  }
}

test.describe('liquidation level primitive — cumulative line', () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page)
    await create(page)
  })

  test('paints both sides from the axis to the visible-band allowance', async ({
    page,
  }) => {
    const { stats: seeded, strokes } = await seedCumulative(page)
    // Two lines and no marker: nothing is hovered.
    expect(strokes.length).toBe(2)
    const long = strokes.find(isGreen)
    const short = strokes.find(isRed)
    expect(long, 'a long cumulative line').toBeTruthy()
    expect(short, 'a short cumulative line').toBeTruthy()

    const plotWidth = seeded.plotWidthCss
    const allowance = plotWidth * ALLOWANCE
    const ys = await page.evaluate(
      (prices) =>
        prices.map((price) => window.__liquidationLevelsHarness.priceToY(price)),
      [108, 124, SPOT],
    )
    const [outerLongY, outerShortY, spotY] = ys

    // Spot in the middle of the band: three points per side (zero at spot, the
    // two visible levels).
    expect(long?.points.length).toBe(3)
    expect(short?.points.length).toBe(3)

    // Long: zero on the axis at spot, then the nearest level, then the
    // outermost visible level at exactly the fixed allowance.
    expect(Math.abs((long?.points[0].x ?? 0) - plotWidth)).toBeLessThanOrEqual(1)
    expect(Math.abs((long?.points[0].y ?? 0) - (spotY ?? 0))).toBeLessThanOrEqual(1)
    expect(
      Math.abs((long?.points[2].x ?? 0) - (plotWidth - allowance)),
    ).toBeLessThanOrEqual(1)
    expect(Math.abs((long?.points[2].y ?? 0) - (outerLongY ?? 0))).toBeLessThanOrEqual(1)
    // The book-wide total is larger than the visible band's, so a book-wide
    // scale would leave this point well short of the allowance.
    expect(Math.abs((long?.points[2].x ?? 0) - plotWidth)).toBeGreaterThan(allowance / 2)

    // Short: the mirror image above spot.
    expect(
      Math.abs((short?.points[0].x ?? 0) - (plotWidth - allowance)),
    ).toBeLessThanOrEqual(1)
    expect(Math.abs((short?.points[0].y ?? 0) - (outerShortY ?? 0))).toBeLessThanOrEqual(1)
    expect(Math.abs((short?.points[2].x ?? 0) - plotWidth)).toBeLessThanOrEqual(1)
    expect(Math.abs((short?.points[2].y ?? 0) - (spotY ?? 0))).toBeLessThanOrEqual(1)

    // One CSS pixel stroke on both sides, at 50 % opacity.
    for (const stroke of strokes) {
      expect(stroke.lineWidthCss).toBe(1)
      expect(stroke.style).toMatch(/^rgba\((34, 197, 94|239, 68, 68), 0\.5\)$/)
    }
  })

  test('draws no line, no marker and requests nothing on hover when the line is off', async ({
    page,
  }) => {
    await seedCumulative(page)
    await page.evaluate(() =>
      window.__liquidationLevelsHarness.setSettings({ showCumulativeLine: false }),
    )
    await paint(page)
    await reset(page)

    // The panel would not request a repaint for this hover; neither does the
    // harness (it uses the panel's own predicate).
    await page.evaluate(() => window.__liquidationLevelsHarness.hover(120))
    await paint(page)
    const hovered = await stats(page)
    expect(hovered.requestUpdates).toBe(0)
    expect(hovered.lineStrokes).toBe(0)
    expect(hovered.markerStrokes).toBe(0)

    // Force a library repaint: the histogram is untouched, the line stays off.
    await page.evaluate(() => window.__liquidationLevelsHarness.panLogical(10.5, 80.5))
    await paint(page)
    const repainted = await stats(page)
    expect(repainted.greenFills + repainted.redFills).toBeGreaterThan(0)
    expect(repainted.lineStrokes).toBe(0)
    expect(repainted.markerStrokes).toBe(0)
  })

  test('keeps the line but drops the marker and the hover request with the read-out off', async ({
    page,
  }) => {
    await seedCumulative(page)
    await page.evaluate(() =>
      window.__liquidationLevelsHarness.setSettings({ showSymmetricReadout: false }),
    )
    await paint(page)
    await reset(page)

    await page.evaluate(() => window.__liquidationLevelsHarness.hover(120))
    await paint(page)
    const hovered = await stats(page)
    expect(hovered.requestUpdates).toBe(0)

    await page.evaluate(() => window.__liquidationLevelsHarness.panLogical(10.5, 80.5))
    await paint(page)
    const repainted = await stats(page)
    expect(repainted.lineStrokes).toBe(2)
    expect(repainted.markerStrokes).toBe(0)
  })

  test('marks the paired level only while it is inside the visible band', async ({
    page,
  }) => {
    const seeded = await seedCumulative(page)
    await page.evaluate(() => window.__liquidationLevelsHarness.hover(120))
    await paint(page)
    const inside = await stats(page)
    expect(inside.requestUpdates).toBe(1)
    expect(inside.markerStrokes).toBe(1)
    const marker = await page.evaluate(() =>
      window.__liquidationLevelsHarness
        .lastFrameLineStrokes()
        .filter(
          (stroke) => stroke.points.length === 2 && stroke.points[0].y === stroke.points[1].y,
        ),
    )
    const markerY = await page.evaluate(
      (price) => window.__liquidationLevelsHarness.priceToY(price),
      120,
    )
    expect(Math.abs((marker[0]?.points[0].y ?? -1) - (markerY ?? 0))).toBeLessThanOrEqual(1)
    // A 10 CSS px tick ending on the axis.
    expect(
      Math.abs((marker[0]?.points[1].x ?? 0) - inside.plotWidthCss),
    ).toBeLessThanOrEqual(1)
    expect(
      Math.abs((marker[0]?.points[0].x ?? 0) - (inside.plotWidthCss - 10)),
    ).toBeLessThanOrEqual(1)

    // Outside the visible band: one request (the pair changed), no mark.
    const outside = (seeded.stats.profile?.top ?? 0) + 5
    await reset(page)
    await page.evaluate(
      (price) => window.__liquidationLevelsHarness.hover(price),
      outside,
    )
    await paint(page)
    const offBand = await stats(page)
    expect(offBand.requestUpdates).toBe(1)
    expect(offBand.lineStrokes).toBe(2)
    expect(offBand.markerStrokes).toBe(0)
  })

  test('stays quiescent at idle with the line on', async ({ page }) => {
    await seedCumulative(page)
    await idleFrames(page, 30)
    const idle = await stats(page)
    expect(idle.requestUpdates).toBe(0)
    expect(idle.viewUpdates).toBe(0)
    expect(idle.fillCount).toBe(0)
    expect(idle.lineStrokes).toBe(0)
  })

  test('dispose stops scheduling and painting the line', async ({ page }) => {
    await seedCumulative(page)
    await page.evaluate(() => window.__liquidationLevelsHarness.dispose())
    await reset(page)
    await page.evaluate(() => {
      const harness = window.__liquidationLevelsHarness
      harness.replaceBook([
        ['long', 110, 2],
        ['short', 130, -2],
      ])
      harness.setSpot(120)
      harness.hover(130)
      harness.panLogical(5.5, 60.5)
    })
    await paint(page)
    const detached = await stats(page)
    expect(detached.requestUpdates).toBe(0)
    expect(detached.lineStrokes).toBe(0)
    expect(detached.fillCount).toBe(0)
  })
})

test.describe('liquidation level primitive — DPR 1', () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page)
    await create(page)
  })

  test('settles to zero requests and zero paints when idle', async ({ page }) => {
    await reset(page)
    await idleFrames(page, 30)
    const idle = await stats(page)
    expect(idle.requestUpdates).toBe(0)
    expect(idle.fillCount).toBe(0)
    expect(idle.viewUpdates).toBe(0)
  })

  test('paints green long and red short bars on one leftward scale', async ({
    page,
  }) => {
    const painted = await stats(page)
    expect(painted.greenFills).toBeGreaterThan(0)
    expect(painted.redFills).toBeGreaterThan(0)
    expect(painted.lastFrameText).toContain('LEV LIQ')
    const bars = await page.evaluate(() => window.__liquidationLevelsHarness.lastFrameBars())
    expectRightAligned(bars, painted.plotWidthCss)

    // Same magnitude ⇒ same length on either side (shared scale, not per side).
    const pricesAndSizes = [
      [108, 1],
      [112, -2],
      [116, 3],
      [120, -4],
      [124, 5],
    ] as const
    const maxWidth = painted.plotWidthCss * 0.25
    for (const [price, size] of pricesAndSizes) {
      const expectedWidth = (Math.abs(size) / 5) * maxWidth
      const matching = bars.filter(
        (bar) => bar.style === (size > 0 ? GREEN : RED),
      )
      expect(matching.length).toBeGreaterThan(0)
      const widths = matching.map((bar) => bar.w)
      expect(widths.some((width) => Math.abs(width - expectedWidth) <= 1.5)).toBe(true)
      expect(price).toBeGreaterThan(0)
    }
  })

  test('price rows follow the candle price scale exactly', async ({ page }) => {
    const aligned = await page.evaluate(
      (prices) => {
        const harness = window.__liquidationLevelsHarness
        const bars = harness.lastFrameBars()
        const paneHeight = harness.stats().paneHeightCss
        return prices.map((price) => {
          const y = harness.priceToY(price)
          const inPane = y !== null && y >= 0 && y < paneHeight
          const hit = bars.find(
            (bar) => inPane && bar.y <= (y as number) && (y as number) < bar.y + bar.h,
          )
          return {
            price,
            y,
            inPane,
            hit: hit !== undefined,
            delta: hit === undefined ? null : Math.abs(hit.y - (y as number)),
          }
        })
      },
      PRICES,
    )
    const onScreen = aligned.filter((row) => row.inPane)
    expect(onScreen.length).toBeGreaterThan(0)
    for (const row of onScreen) {
      expect(row.hit, `a bar row must cover price ${row.price}`).toBe(true)
      expect(row.delta ?? 99).toBeLessThanOrEqual(1)
    }
    for (const row of aligned.filter((entry) => !entry.inPane)) {
      expect(row.hit, `off-screen price ${row.price} must not paint`).toBe(false)
    }
  })

  test('a pan repaints through the library without requesting from the view', async ({
    page,
  }) => {
    await reset(page)
    await page.evaluate(() =>
      window.__liquidationLevelsHarness.panLogical(10.5, 80.5),
    )
    await paint(page)
    const panned = await stats(page)
    expect(panned.requestUpdates).toBe(0)
    expect(panned.fillCount).toBeGreaterThan(0)
    expect(panned.lastFrameText).toContain('LEV LIQ')
    expectRightAligned(
      await page.evaluate(() => window.__liquidationLevelsHarness.lastFrameBars()),
      panned.plotWidthCss,
    )

    // A fractional logical pan that changes auto-scale keeps the rows aligned.
    await reset(page)
    await page.evaluate(() =>
      window.__liquidationLevelsHarness.panLogical(37.25, 120.75),
    )
    await paint(page)
    const aligned = await page.evaluate((prices) => {
      const harness = window.__liquidationLevelsHarness
      const bars = harness.lastFrameBars()
      return prices.map((price) => {
        const y = harness.priceToY(price)
        return bars.some((bar) => y !== null && bar.y <= y && y < bar.y + bar.h)
      })
    }, PRICES)
    expect(aligned.every(Boolean)).toBe(true)
  })

  test('a manual price scale moves the rows and hides out-of-range rows', async ({
    page,
  }) => {
    await page.evaluate(() => window.__liquidationLevelsHarness.setPriceRange(112, 116))
    await paint(page)
    const zoomed = await page.evaluate(
      (prices) => {
        const harness = window.__liquidationLevelsHarness
        const bars = harness.lastFrameBars()
        const paneHeight = harness.stats().paneHeightCss
        return prices.map((price) => {
          const y = harness.priceToY(price)
          const inRange = y !== null && y >= 0 && y < paneHeight
          const hit = bars.some(
            (bar) => inRange && bar.y <= (y as number) && (y as number) < bar.y + bar.h,
          )
          return { price, inRange, hit }
        })
      },
      PRICES,
    )
    // The library clamps a manual price range, so the test never assumes the
    // requested numbers; it asserts the rows follow whatever scale is real.
    expect(zoomed.some((row) => row.inRange)).toBe(true)
    for (const row of zoomed) {
      if (row.inRange) {
        expect(row.hit, `visible price ${row.price} must have a row`).toBe(true)
      } else {
        expect(row.hit).toBe(false)
      }
    }
    await page.evaluate(() => window.__liquidationLevelsHarness.autoScale())
    await paint(page)
  })

  test('resize re-anchors the bars and rebuilds the rows', async ({ page }) => {
    const before = await stats(page)
    await page.evaluate(() => window.__liquidationLevelsHarness.resize(600, 300))
    await paint(page)
    const after = await stats(page)
    expect(after.plotWidthCss).not.toBe(before.plotWidthCss)
    expect(after.paneHeightCss).toBeLessThan(before.paneHeightCss)
    expectRightAligned(
      await page.evaluate(() => window.__liquidationLevelsHarness.lastFrameBars()),
      after.plotWidthCss,
    )
  })

  test('stays in the candle pane when a second pane exists', async ({ page }) => {
    await page.evaluate(() => window.__liquidationLevelsHarness.addSecondPane())
    await paint(page)
    const panes = await stats(page)
    expect(panes.paneCount).toBe(2)
    expect(panes.candlePaneIndex).toBe(0)

    const before = await page.evaluate(() => ({
      bars: window.__liquidationLevelsHarness.lastFrameBars(),
      width: window.__liquidationLevelsHarness.plotWidth(),
    }))
    // Changing the other pane's price scale must not move the profile.
    await page.evaluate(() => window.__liquidationLevelsHarness.setOtherPaneRange(1, 2))
    await page.evaluate(() => window.__liquidationLevelsHarness.panLogical(20, 90))
    await paint(page)
    const after = await page.evaluate(() => ({
      bars: window.__liquidationLevelsHarness.lastFrameBars(),
      width: window.__liquidationLevelsHarness.plotWidth(),
    }))
    expect(after.width).toBe(before.width)
    expect(after.bars.map((bar) => bar.style).sort()).toEqual(
      before.bars.map((bar) => bar.style).sort(),
    )
    expectRightAligned(after.bars, after.width)
  })

  test('selection strokes the painted rows and disabling clears them', async ({
    page,
  }) => {
    await reset(page)
    await page.evaluate(() => window.__liquidationLevelsHarness.setSelected(true))
    await paint(page)
    const selected = await stats(page)
    expect(selected.strokeCount).toBeGreaterThan(0)
    expect(selected.requestUpdates).toBe(1)

    await page.evaluate(() => window.__liquidationLevelsHarness.setSelected(false))
    await page.evaluate(() => window.__liquidationLevelsHarness.setEnabled(false))
    // Force library repaints after disabling: no profile ink may appear again.
    await reset(page)
    await page.evaluate(() => window.__liquidationLevelsHarness.panLogical(5.5, 60.5))
    await paint(page)
    const disabled = await stats(page)
    expect(disabled.fillCount).toBe(0)
    expect(disabled.strokeCount).toBe(0)
    expect(disabled.textFills).toBe(0)
  })

  test('keeps the rows price-aligned on a pane taller than the row cap', async ({
    page,
  }) => {
    await openHarness(page)
    await create(page, 2_600, 5)
    const tall = await stats(page)
    expect(tall.paneHeightCss).toBeGreaterThan(2_000)
    expect(tall.plotWidthCss).toBeGreaterThan(100)
    const bars = await page.evaluate(() => window.__liquidationLevelsHarness.lastFrameBars())
    expect(bars.length).toBeGreaterThan(0)
    const aligned = await page.evaluate(
      (prices) => {
        const harness = window.__liquidationLevelsHarness
        const bars = harness.lastFrameBars()
        const paneHeight = harness.stats().paneHeightCss
        return prices.map((price) => {
          const y = harness.priceToY(price)
          const inPane = y !== null && y >= 0 && y < paneHeight
          const hit = bars.find(
            (bar) => inPane && bar.y <= (y as number) && (y as number) < bar.y + bar.h,
          )
          return { price, inPane, hit: hit !== undefined }
        })
      },
      PRICES,
    )
    const onScreen = aligned.filter((row) => row.inPane)
    expect(onScreen.length).toBeGreaterThan(0)
    for (const row of onScreen) {
      expect(row.hit, `price ${row.price} must stay on its row on a tall pane`).toBe(true)
    }
  })

  test('keeps the honest status label when the visible window is empty', async ({
    page,
  }) => {
    await openHarness(page)
    await create(page, 400, 0)
    const empty = await stats(page)
    expect(empty.greenFills + empty.redFills).toBe(0)
    expect(empty.textFills).toBeGreaterThan(0)
    expect(empty.lastFrameText).toContain('LEV LIQ')
  })

  test('degrades the source token in a narrow pane instead of clipping it', async ({
    page,
  }) => {
    await openHarness(page)
    await create(page)
    // 220 px chart: the plot area can no longer hold
    // `LEV LIQ · HYPERLIQUID · LIVE 1s ago`, so the shared pane-label painter
    // falls back to the compact token. This measures the real canvas
    // `measureText` in the browser, not a stub.
    await page.evaluate(() => window.__liquidationLevelsHarness.resize(220, 300))
    await paint(page)
    const narrow = await stats(page)
    expect(narrow.textFills).toBeGreaterThan(0)
    expect(narrow.lastFrameText).toContain('LEV LIQ · HL · ')
    expect(narrow.lastFrameText).not.toContain('HYPERLIQUID')

    // Narrower than the compact label itself: still the compact label, so the
    // data source is never dropped just because the pane got too small.
    await page.evaluate(() => window.__liquidationLevelsHarness.resize(120, 300))
    await paint(page)
    const veryNarrow = await stats(page)
    expect(veryNarrow.lastFrameText).toContain(' · HL · ')
  })

  test('an external data change requests exactly one paint', async ({ page }) => {
    await reset(page)
    await page.evaluate(() =>
      window.__liquidationLevelsHarness.replaceBook([
        ['0x1', 110, 2],
        ['0x2', 121, -2],
      ]),
    )
    await paint(page)
    const changed = await stats(page)
    expect(changed.requestUpdates).toBe(1)
    const bars = await page.evaluate(() => window.__liquidationLevelsHarness.lastFrameBars())
    expect(bars.length).toBe(2)
    expectRightAligned(bars, changed.plotWidthCss)
  })
})
