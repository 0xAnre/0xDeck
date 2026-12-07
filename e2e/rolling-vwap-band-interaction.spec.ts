import { expect, test, type Page } from '@playwright/test'

/**
 * Real app UI coverage for the consolidated Rolling VWAP band primitive (#262).
 *
 * The band outlines are canvas geometry, so this spec finds a drawn band pixel
 * by color, clicks it like a user, and verifies the selection halo, the shared
 * settings dialog, `Esc` / outside-press dismissal, the header hide/show/delete
 * rows and settings persistence across reload — all through the normal app
 * shell. The Rolling instance is seeded with distinctive band colors so the
 * pixel scan cannot confuse a band with candles, markers or another series.
 *
 * The pixel is not "the first band-colored pixel": an outline is a 2 px stroke,
 * so its top-most exact-color pixel is the antialiased edge of a run that is
 * often near-vertical, where a press leaves the halo probe's ink count
 * unchanged. The click target is the interior row of a thin run — a
 * near-horizontal stroke crossing that column — because `bandColumnInk` counts
 * ink rows in the columns 8 px either side of the press.
 *
 * Two guards keep the press on this band. The target is chosen clear of the
 * native centre line, because the shared hit test probes that line before the
 * band primitive: the seeded magenta centre line is found by channel dominance
 * (an exact RGB match finds antialiased pixels only by accident) and its own
 * test proves the guard rejects real centre ink and real near-centre band
 * pixels. It is chosen clear of every other seeded object's ink too, because
 * the hit test resolves one object per press, so a band inside another object's
 * shared hit radius selects that object instead.
 */

const WORKSPACE_STORAGE_KEY = '0xdeck-workspace'
const THEME_STORAGE_KEY = '0xdeck-theme'
const ROLLING_VWAP_STORAGE_KEY = '0xdeck-widget-rolling-vwap-instances'
const PANEL_ID = 'btc-perpetual-chart-e2e'
const BAND_RED = '#FF0000'
const BAND_GREEN = '#00FF00'
const BAND_BLUE = '#0000FF'
/**
 * Seeded native centre-line colour: saturated magenta. Its 1 px stroke is
 * antialiased, so the scan identifies it by channel dominance instead of an
 * exact RGB match: an exact ±2 match of the former `#111111` line found 2 pane
 * pixels and 1364 price-scale label pixels, i.e. it never matched the line the
 * clearance guard exists for (measured in the composed pane, 686×216).
 */
const CENTER_LINE = '#FF00FF'
/** Red and blue must lead green by this much for a pixel to count as centre ink. */
const CENTER_INK_DOMINANCE = 40
/** The shared overlay hit radius (`DEFAULT_HIT_RADIUS_PX` in `chartObjectSeriesLineHit`). */
const OVERLAY_HIT_RADIUS_PX = 6
/**
 * `chartObjectSettingsHitTest` resolves the native centre line first and the
 * band primitive second, so a click within the shared hit radius of the centre
 * line selects the centre, never the band. A band pixel is only a valid click
 * target when this much room separates it from the centre line.
 */
const CENTER_LINE_CLEARANCE_PX = OVERLAY_HIT_RADIUS_PX + 4
/**
 * A band outline is a 2 px stroke and antialiasing spreads it over 2–5 px in a
 * column. A run this thin is the stroke crossing that column near-horizontally,
 * the only shape whose interior changes the `bandColumnInk` count when the halo
 * is added. Measured on the live 4σ fixture: the first exact-colour pixel (the
 * row-major scan's answer) sat in a 3 px run and its column ink went 9 → 19 when
 * pressed; the stroke interior sat in the same 3 px run and went 5 → 16. On the
 * failing render reported in the Issue, the first pixel's ink stayed at 3 while
 * a press 3 px into the stroke measured 8 and selected.
 */
const BAND_STROKE_MIN_PX = 2
const BAND_STROKE_MAX_PX = 5
/** `bandColumnInk`'s ink rule: the band's own channel leads the other two by this much. */
const BAND_INK_DOMINANCE = 25
/**
 * The native centre line is a 1 px stroke, so one column crosses it in 1–3 rows
 * once antialiasing is counted. A wider run is a glyph stem or the magenta plate
 * of the line's last-value label, neither of which is the line itself.
 */
const CENTER_LINE_MAX_STROKE_PX = 3
/**
 * Share of the measured pane width that must carry centre ink: the span proof
 * that replaces a fixed 200 px. Coverage of the pane, not one contiguous run,
 * because candles hide the line in long stretches — the former `span > 200`
 * precondition failed on renders where that longest stretch measured 36 px.
 * Measured on the live pane (626 px wide): 625 of 626 columns carry centre ink
 * on the 4σ/9σ fixture, and the price-scale label rows a glyph-only detector
 * would pick span ≈99 px.
 */
const CENTER_LINE_MIN_DRAWN_RATIO = 0.5
/**
 * Ink tolerance for a *deselected* band. `bandColumnInk` sums the two columns
 * 8 px either side of the press, and a 2 px stroke covers 2–4 rows in each of
 * them depending on sub-pixel coverage. A live tick re-renders the same drawn
 * band with more coverage (measured in one test-3 run: the same deselected band
 * read 4 rows and then 6), so the "halo is gone" comparisons allow this much
 * drift.
 */
const BAND_INK_DRIFT_PX = 3
/**
 * Ink the selection halo must add on its own, and the floor that keeps the two
 * verdicts apart. The halo is painted 5 px outside the 2 px stroke on either
 * side, which measured **+8 to +17** rows of `bandColumnInk` (6 → 14 / 6 → 15 in
 * the review and here; 7 → 17, 5 → 15 and 9 → 26 on the other fixtures).
 *
 * The floor is deliberately above `BAND_INK_DRIFT_PX`, not the bare +2 it
 * replaced: with "present" at `> bare + 2` and "gone" at `<= bare + 3` a delta
 * of exactly +3 — which live-tick drift can produce on its own — satisfied both,
 * so the pair could no longer tell a small halo from a re-render. Requiring
 * `> bare + BAND_INK_DRIFT_PX + 4` (>= +8) versus `<= bare + BAND_INK_DRIFT_PX`
 * (<= +3) leaves 4 rows between the two verdicts, so no measured delta can
 * satisfy both.
 */
const BAND_HALO_MIN_DELTA_PX = BAND_INK_DRIFT_PX + 4

type StoredInstance = {
  id: string
  enabled: boolean
  settings: Record<string, unknown>
}

function instance(
  id: string,
  colors: { band1: string; band2: string; band3: string },
  multipliers: [number, number, number] = [1, 0, 0],
): StoredInstance {
  return {
    id,
    enabled: true,
    settings: {
      fixedTimePeriod: { useFixedTimePeriod: false, days: 1, hours: 0, minutes: 0 },
      minBars: 20,
      multipliers: {
        multiplier1: multipliers[0],
        multiplier2: multipliers[1],
        multiplier3: multipliers[2],
      },
      bandColors: colors,
      bandOpacities: { band1: 100, band2: 100, band3: 100 },
      bandLineWidths: { band1: 2, band2: 2, band3: 2 },
      bandLineStyles: { band1: 'solid', band2: 'solid', band3: 'solid' },
      fillColor: '#A3A3A3',
      fillOpacity: 0,
      lineWidth: 1,
      lineColor: CENTER_LINE,
      lineOpacity: 100,
      lineStyle: 'solid',
    },
  }
}

async function seedWorkspace(page: Page, instances: StoredInstance[]): Promise<void> {
  await page.addInitScript(
    ([workspaceKey, themeKey, instancesKey, panelId, seeded]) => {
      // Seed once per storage context: a reload must read the app's saved state,
      // not re-seed over it.
      if (window.localStorage.getItem(workspaceKey) === null) {
        window.localStorage.setItem(
          workspaceKey,
          JSON.stringify({ activePanels: [panelId], layout: [], gridVersion: 3 }),
        )
      }
      // The halo/ink probes rely on the light Cream surface (#FDF6E3).
      window.localStorage.setItem(themeKey, 'cream')
      if (window.localStorage.getItem(instancesKey) === null) {
        window.localStorage.setItem(
          instancesKey,
          JSON.stringify({ [panelId]: seeded }),
        )
      }
    },
    [
      WORKSPACE_STORAGE_KEY,
      THEME_STORAGE_KEY,
      ROLLING_VWAP_STORAGE_KEY,
      PANEL_ID,
      instances,
    ] as const,
  )
}

function indicatorsTrigger(page: Page) {
  return page.locator(`#${PANEL_ID}-indicators`)
}

function settingsDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Rolling VWAP settings' })
}

/** `#RRGGBB` -> `[r, g, b]`, the channel triple the pixel probes compare against. */
function colorChannels(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
}

type BandPixel = { cssX: number; cssY: number; bitmapX: number; bitmapY: number }

type CenterLinePixel = BandPixel & {
  /** Thickness (px) of the centre-ink run in this column: a 1 px stroke, not a glyph stem. */
  stroke: number
  /** Pane columns (px) that carry centre ink; occlusion-only gaps do not hide the line. */
  drawnColumns: number
  /** Measured pane width (px) the drawn span is compared with. */
  paneWidth: number
  /** Distance (px) from this pixel to the reconstructed centre line in its column. */
  distance: number
  /** The clearance guard's verdict: `false` means the guard rejects this pixel. */
  clear: boolean
}

type BandScan = {
  /** Band-coloured pixels found in the scan region. */
  candidates: number
  /** Candidates the clearance guard skipped because the centre line was too close. */
  rejected: number
  /** Candidates the guard accepted. */
  accepted: number
  /** Smallest distance (px) from any candidate to the centre line in its column. */
  nearest: number
  /**
   * Widest-margin pressable stroke interior; `null` when no candidate is both
   * clear of the centre line and clear of every rival object's ink.
   */
  target: BandPixel | null
  /** Distance (px) of `target` to the centre line; `Infinity` when there is no target. */
  targetDistance: number
  /** Thickness (px) of the band stroke `target` sits in. */
  targetStroke: number
  /** Offset (px) of `target` from that stroke's top edge; the interior, never the edge. */
  targetOffset: number
  /** Distance (px) to the nearest rival object's ink; `Infinity` when there is no rival. */
  targetRivalClearance: number
  /** A proven centre-line pixel; `null` when no clearance was requested. */
  centerPixel: CenterLinePixel | null
}

/**
 * Scans the composed chart pane for a pressable pixel of the `hex` band and
 * classifies every band-colored candidate against the native centre line.
 *
 * The press target is the interior row of a thin band-ink run — a stroke that
 * crosses the column near-horizontally — rather than the first exact-color
 * pixel, which is the antialiased edge of whatever run the scan meets first.
 * `targetStroke`/`targetOffset` report that measured geometry, so a caller can
 * assert the pixel is the stroke's own body and not its edge.
 *
 * With a `clearance` above 0 the centre line is found by channel dominance (see
 * `CENTER_LINE`), reconstructed as one y per column — every column's own ink,
 * interpolated across columns where candles or a band cover it — so a candidate
 * in an occluded column still gets a real distance instead of an infinite one.
 * A candidate whose column sits within `clearance` px of that line is rejected:
 * a click there would resolve the native centre, which the shared hit test
 * probes first. `rivals` are the seeded colors of the pane's other chart
 * objects; a candidate with rival ink inside the shared hit radius is rejected
 * too, because that press resolves the rival object (measured on the 4σ/9σ
 * fixture: a red band pixel 5 px from the green band opened `Rolling VWAP 2`).
 */
async function scanBand(
  page: Page,
  hex: string,
  clearance: number,
  rivals: readonly string[] = [],
): Promise<BandScan> {
  const rgb = colorChannels(hex)
  const rivalRgb = rivals.map(colorChannels)
  return page.evaluate(
    ({
      target,
      dominance,
      clearance,
      rivalTargets,
      inkDominance,
      strokeMin,
      strokeMax,
      radius,
      centerMaxStroke,
    }) => {
      const container = document.querySelector('[data-testid="btc-perp-chart"]')
      if (!(container instanceof HTMLElement)) throw new Error('chart container missing')
      const composed = document.createElement('canvas')
      composed.width = container.clientWidth
      composed.height = container.clientHeight
      const context = composed.getContext('2d')
      if (!context) throw new Error('2d context missing')
      context.fillStyle = '#FDF6E3'
      context.fillRect(0, 0, composed.width, composed.height)
      const containerRect = container.getBoundingClientRect()
      const layers: Array<{ left: number; top: number; width: number; height: number }> = []
      for (const canvas of container.querySelectorAll('canvas')) {
        const rect = canvas.getBoundingClientRect()
        const layer = {
          left: Math.round(rect.left - containerRect.left),
          top: Math.round(rect.top - containerRect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
        layers.push(layer)
        context.drawImage(canvas, layer.left, layer.top, layer.width, layer.height)
      }
      const width = composed.width
      const height = composed.height
      const data = context.getImageData(0, 0, width, height).data
      const isCenterInk = (x: number, y: number) => {
        const index = (y * width + x) * 4
        const red = data[index]
        const green = data[index + 1]
        const blue = data[index + 2]
        return red >= 120 && blue >= 120 && green + dominance <= Math.min(red, blue)
      }
      const matchesBand = (x: number, y: number) => {
        const index = (y * width + x) * 4
        return (
          Math.abs(data[index] - target[0]) <= 2 &&
          Math.abs(data[index + 1] - target[1]) <= 2 &&
          Math.abs(data[index + 2] - target[2]) <= 2
        )
      }
      const matchesRival = (x: number, y: number) => {
        if (x < 0 || x >= width || y < 0 || y >= height) return false
        const index = (y * width + x) * 4
        return rivalTargets.some(
          (rival) =>
            Math.abs(data[index] - rival[0]) <= 2 &&
            Math.abs(data[index + 1] - rival[1]) <= 2 &&
            Math.abs(data[index + 2] - rival[2]) <= 2,
        )
      }
      // `bandColumnInk`'s ink rule: the band's own channel leads the other two.
      // The seeded colors and the grey candles keep this band-specific.
      const bandChannel = target.indexOf(Math.max(...target))
      const isBandInk = (x: number, y: number) => {
        if (x < 0 || x >= width || y < 0 || y >= height) return false
        const index = (y * width + x) * 4
        const values = [data[index], data[index + 1], data[index + 2]]
        const value = values[bandChannel]
        const others = values.filter((_, position) => position !== bandChannel)
        return value > 120 && value - Math.max(...others) > inkDominance
      }
      // The candle pane is the widest, tallest layer; the price scale and the
      // time scale are separate layers and hold no centre-line ink.
      const pane = layers
        .filter((layer) => layer.width >= width * 0.5)
        .sort((first, second) => second.height - first.height)[0]
      if (pane === undefined) throw new Error('candle pane missing')
      const paneLeft = pane.left
      const paneRight = Math.min(width, pane.left + pane.width)

      const buildCenterLine = (): { line: number[]; knownColumns: number[] } => {
        const knownColumns: number[] = []
        const knownRows: number[] = []
        for (let x = paneLeft; x < paneRight; x += 1) {
          let sum = 0
          let count = 0
          for (let y = 0; y < height; y += 1) {
            if (!isCenterInk(x, y)) continue
            sum += y
            count += 1
          }
          if (count === 0) continue
          knownColumns.push(x)
          knownRows.push(sum / count)
        }
        if (knownColumns.length === 0) {
          throw new Error('native centre line ink not found: cannot prove a click is clear of it')
        }
        const line: number[] = new Array(width)
        let cursor = 0
        for (let x = 0; x < width; x += 1) {
          if (x <= knownColumns[0]) {
            line[x] = knownRows[0]
            continue
          }
          const lastKnown = knownColumns.length - 1
          if (x >= knownColumns[lastKnown]) {
            line[x] = knownRows[lastKnown]
            continue
          }
          while (knownColumns[cursor + 1] < x) cursor += 1
          const leftX = knownColumns[cursor]
          const rightX = knownColumns[cursor + 1]
          const leftY = knownRows[cursor]
          const rightY = knownRows[cursor + 1]
          line[x] = leftY + ((rightY - leftY) * (x - leftX)) / (rightX - leftX)
        }
        return { line, knownColumns }
      }
      const built = clearance > 0 ? buildCenterLine() : null
      const centerLine = built === null ? null : built.line
      const centerDistance = (x: number, y: number) =>
        centerLine === null ? Number.POSITIVE_INFINITY : Math.abs(centerLine[x] - y)

      let candidates = 0
      let rejected = 0
      let accepted = 0
      let nearest = Number.POSITIVE_INFINITY
      for (let y = 0; y < Math.floor(height * 0.85); y += 1) {
        for (let x = Math.floor(width * 0.1); x < Math.floor(width * 0.75); x += 1) {
          if (!matchesBand(x, y)) continue
          candidates += 1
          const distance = centerDistance(x, y)
          if (distance < nearest) nearest = distance
          if (distance <= clearance) {
            rejected += 1
            continue
          }
          accepted += 1
        }
      }

      // Band ink runs in one column. A stroke crossing this column
      // near-horizontally shows one run of 2–5 px; a steep segment spreads over
      // many rows, and its edge pixel is the one whose press the halo probe
      // cannot see.
      const inkRuns = (x: number): Array<{ top: number; bottom: number }> => {
        const runs: Array<{ top: number; bottom: number }> = []
        let start = -1
        for (let y = 0; y < height; y += 1) {
          if (isBandInk(x, y)) {
            if (start === -1) start = y
            continue
          }
          if (start !== -1) {
            runs.push({ top: start, bottom: y - 1 })
            start = -1
          }
        }
        if (start !== -1) runs.push({ top: start, bottom: height - 1 })
        return runs
      }
      const crossesRow = (x: number, y: number, tolerance = 0) =>
        inkRuns(x).some((run) => y + tolerance >= run.top && y - tolerance <= run.bottom)
      // How far the nearest rival object's ink is. The seeded colors are drawn
      // at full opacity, so an exact match finds the rival stroke itself. The
      // search reaches three hit radii, so a clear target reports where the rival
      // actually is instead of only "nothing inside the radius".
      const rivalReach = radius * 3
      const rivalDistance = (x: number, y: number): number => {
        let best = Number.POSITIVE_INFINITY
        for (let dy = -rivalReach; dy <= rivalReach; dy += 1) {
          for (let dx = -rivalReach; dx <= rivalReach; dx += 1) {
            const squared = dx * dx + dy * dy
            if (squared > rivalReach * rivalReach || squared >= best * best) continue
            if (!matchesRival(x + dx, y + dy)) continue
            best = Math.sqrt(squared)
          }
        }
        return best
      }

      // The widest-margin press target, not the first acceptable one. The hit
      // test resolves a single object per press and probes instances last-first,
      // so a pixel inside a rival's hit radius selects the rival (measured: a
      // press 3.6 px from the 9σ band opened Rolling VWAP 2 and the red halo never
      // appeared). Keeping the candidate farthest from the rival leaves room for a
      // live candle to shift the drawing by a few px without moving the press onto
      // it; equal margins keep the first candidate in scan order.
      let targetPixel: BandPixel | null = null
      let targetDistance = Number.POSITIVE_INFINITY
      let targetStroke = 0
      let targetOffset = 0
      let targetRivalClearance = Number.POSITIVE_INFINITY
      for (let x = Math.floor(width * 0.1); x < Math.floor(width * 0.75); x += 1) {
        for (const run of inkRuns(x)) {
          const stroke = run.bottom - run.top + 1
          if (stroke < strokeMin || stroke > strokeMax) continue
          // The interior row of the run: never the run's antialiased edge.
          const y = run.top + Math.round((stroke - 1) / 2)
          if (y >= Math.floor(height * 0.85)) continue
          // Full stroke coverage, so the press lands on the band's own color.
          if (!matchesBand(x, y)) continue
          // The stroke continues either side, so the press is on a drawn line
          // and not on the tip of one.
          if (!crossesRow(x - 1, y, 1) || !crossesRow(x + 1, y, 1)) continue
          // The stroke also crosses the two columns `bandColumnInk` samples 8 px
          // away, so the halo that press adds is measurable at that short window
          // (a steep segment would sit outside it and hide the selection).
          if (!crossesRow(x - 8, y, 2) || !crossesRow(x + 8, y, 2)) continue
          const distance = centerDistance(x, y)
          if (distance <= clearance) continue
          const rivalClearance = rivalDistance(x, y)
          if (rivalClearance <= radius) continue
          if (targetPixel !== null && rivalClearance <= targetRivalClearance) continue
          targetPixel = {
            cssX: containerRect.left + x,
            cssY: containerRect.top + y,
            bitmapX: x,
            bitmapY: y,
          }
          targetDistance = distance
          targetStroke = stroke
          targetOffset = y - run.top
          targetRivalClearance = rivalClearance
        }
      }

      // A known centre-line pixel: the middle of a *thin* run in a column whose
      // ink follows the reconstruction, i.e. a column where the drawn 1 px stroke
      // is present and unoccluded. The former detector took the pane row with the
      // most centre ink, which is a render-dependent row — a heavy occlusion of
      // the line left only a 36 px contiguous stretch there. The line's proof is
      // instead its own drawn length: how many pane columns carry centre ink,
      // compared with the measured pane width.
      let centerPixel: CenterLinePixel | null = null
      if (centerLine !== null) {
        const centerRuns = (x: number): Array<{ top: number; bottom: number }> => {
          const runs: Array<{ top: number; bottom: number }> = []
          let start = -1
          for (let y = 0; y < height; y += 1) {
            if (isCenterInk(x, y)) {
              if (start === -1) start = y
              continue
            }
            if (start !== -1) {
              runs.push({ top: start, bottom: y - 1 })
              start = -1
            }
          }
          if (start !== -1) runs.push({ top: start, bottom: height - 1 })
          return runs
        }
        const thinRunOnLine = (x: number): { top: number; bottom: number } | null => {
          const onLine = centerRuns(x).filter(
            (run) => Math.abs((run.top + run.bottom) / 2 - centerLine[x]) <= 1,
          )
          if (onLine.length !== 1) return null
          const stroke = onLine[0].bottom - onLine[0].top + 1
          return stroke <= centerMaxStroke ? onLine[0] : null
        }
        const drawnColumns = built === null ? 0 : built.knownColumns.length
        for (let x = paneLeft + Math.floor((paneRight - paneLeft) / 3); x < paneRight; x += 1) {
          const run = thinRunOnLine(x)
          if (run === null) continue
          const y = run.top + Math.floor((run.bottom - run.top) / 2)
          const distance = centerDistance(x, y)
          centerPixel = {
            cssX: containerRect.left + x,
            cssY: containerRect.top + y,
            bitmapX: x,
            bitmapY: y,
            stroke: run.bottom - run.top + 1,
            drawnColumns,
            paneWidth: paneRight - paneLeft,
            distance,
            clear: distance > clearance,
          }
          break
        }
      }

      return {
        candidates,
        rejected,
        accepted,
        nearest,
        target: targetPixel,
        targetDistance,
        targetStroke,
        targetOffset,
        targetRivalClearance,
        centerPixel,
      }
    },
    {
      target: rgb,
      dominance: CENTER_INK_DOMINANCE,
      clearance,
      rivalTargets: rivalRgb,
      inkDominance: BAND_INK_DOMINANCE,
      strokeMin: BAND_STROKE_MIN_PX,
      strokeMax: BAND_STROKE_MAX_PX,
      radius: OVERLAY_HIT_RADIUS_PX,
      centerMaxStroke: CENTER_LINE_MAX_STROKE_PX,
    },
  )
}

/**
 * The guard's failure path: name the rejected candidates instead of clicking the
 * centre line.
 */
function bandPixelError(
  hex: string,
  clearance: number,
  scan: BandScan,
  rivals: readonly string[] = [],
): Error {
  if (clearance === 0) return new Error(`band color ${hex} not found`)
  const message = `no ${hex} pixel is clear of the centre line: ${scan.rejected} of ${scan.candidates} candidates sat within ${clearance}px (nearest ${scan.nearest}px)`
  return rivals.length === 0
    ? new Error(message)
    : new Error(
        `${message}; no candidate had clickable ink clear of ${rivals.join('/')} (widest ${scan.targetRivalClearance}px)`,
      )
}

/** One scan that must return a click target. */
async function requireBandPixel(
  page: Page,
  hex: string,
  clearance: number,
  rivals: readonly string[] = [],
): Promise<BandPixel> {
  const scan = await scanBand(page, hex, clearance, rivals)
  if (scan.target === null) throw bandPixelError(hex, clearance, scan, rivals)
  return scan.target
}

async function waitForBandScan(
  page: Page,
  hex: string,
  clearance: number,
  rivals: readonly string[] = [],
  timeout = 45_000,
): Promise<BandScan & { target: BandPixel }> {
  await expect
    .poll(
      async () => {
        try {
          return (await scanBand(page, hex, clearance, rivals)).target?.bitmapX ?? null
        } catch {
          return null
        }
      },
      { timeout },
    )
    .not.toBeNull()
  const scan = await scanBand(page, hex, clearance, rivals)
  if (scan.target === null) throw bandPixelError(hex, clearance, scan, rivals)
  return { ...scan, target: scan.target }
}

/**
 * The press target for `hex`, always clear of the native centre line: a press
 * inside the shared hit radius resolves the centre line, never the band.
 */
async function waitForBandPixel(
  page: Page,
  hex: string,
  rivals: readonly string[] = [],
): Promise<BandPixel> {
  return (await waitForBandScan(page, hex, CENTER_LINE_CLEARANCE_PX, rivals)).target
}

/**
 * One classified scan once the band is drawn. The guard's own test uses this:
 * it asserts the classification, not that a click target exists — at 0.25σ most
 * or all candidates are rejected, and that is the guard working.
 */
async function scanBandWhenDrawn(
  page: Page,
  hex: string,
  clearance: number,
  rivals: readonly string[] = [],
  timeout = 45_000,
): Promise<BandScan> {
  await expect
    .poll(
      async () => {
        try {
          return (await scanBand(page, hex, clearance, rivals)).candidates
        } catch {
          return 0
        }
      },
      { timeout },
    )
    .toBeGreaterThan(0)
  return scanBand(page, hex, clearance, rivals)
}

/**
 * Counts the band's own color in two short vertical columns either side of the
 * line. The selected band gains a `width + 5px` halo in the same color at 30%
 * alpha, so the count grows from the bare 2px stroke to the halo stroke. The
 * columns avoid the crosshair's vertical line at the clicked x, and the count
 * is channel-dominant (red band -> red channel), which excludes grey candles,
 * the blue-grey crosshair and the cream background.
 */
async function bandColumnInk(page: Page, pixel: BandPixel, hex: string): Promise<number> {
  const channel = hex === BAND_RED ? 0 : hex === BAND_GREEN ? 1 : 2
  return page.evaluate(
    (target) => {
      const container = document.querySelector('[data-testid="btc-perp-chart"]')
      if (!(container instanceof HTMLElement)) throw new Error('chart container missing')
      const composed = document.createElement('canvas')
      composed.width = container.clientWidth
      composed.height = container.clientHeight
      const context = composed.getContext('2d')
      if (!context) throw new Error('2d context missing')
      context.fillStyle = '#FDF6E3'
      context.fillRect(0, 0, composed.width, composed.height)
      const containerRect = container.getBoundingClientRect()
      for (const canvas of container.querySelectorAll('canvas')) {
        const rect = canvas.getBoundingClientRect()
        context.drawImage(
          canvas,
          Math.round(rect.left - containerRect.left),
          Math.round(rect.top - containerRect.top),
          Math.round(rect.width),
          Math.round(rect.height),
        )
      }
      const half = 14
      const y0 = Math.max(0, target.bitmapY - half)
      const height = Math.min(composed.height - y0, half * 2 + 1)
      let ink = 0
      for (const offset of [-8, 8]) {
        const x = target.bitmapX + offset
        if (x < 0 || x >= composed.width) continue
        const data = context.getImageData(x, y0, 1, height).data
        for (let index = 0; index < data.length; index += 4) {
          const channels = [data[index], data[index + 1], data[index + 2]]
          const value = channels[target.channel]
          const others = channels.filter((_, position) => position !== target.channel)
          if (value > 120 && value - Math.max(...others) > 25) ink += 1
        }
      }
      return ink
    },
    { bitmapX: pixel.bitmapX, bitmapY: pixel.bitmapY, channel },
  )
}

async function pixelCount(page: Page, hex: string): Promise<number> {
  const rgb = [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
  return page.evaluate((target) => {
    const container = document.querySelector('[data-testid="btc-perp-chart"]')
    if (!(container instanceof HTMLElement)) throw new Error('chart container missing')
    const composed = document.createElement('canvas')
    composed.width = container.clientWidth
    composed.height = container.clientHeight
    const context = composed.getContext('2d')
    if (!context) throw new Error('2d context missing')
    context.fillStyle = '#FDF6E3'
    context.fillRect(0, 0, composed.width, composed.height)
    const containerRect = container.getBoundingClientRect()
    for (const canvas of container.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect()
      context.drawImage(
        canvas,
        Math.round(rect.left - containerRect.left),
        Math.round(rect.top - containerRect.top),
        Math.round(rect.width),
        Math.round(rect.height),
      )
    }
    const data = context.getImageData(0, 0, composed.width, composed.height).data
    let count = 0
    for (let index = 0; index < data.length; index += 4) {
      if (
        Math.abs(data[index] - target[0]) <= 2 &&
        Math.abs(data[index + 1] - target[1]) <= 2 &&
        Math.abs(data[index + 2] - target[2]) <= 2
      ) {
        count += 1
      }
    }
    return count
  }, rgb)
}

type PanePoint = { cssX: number; cssY: number }

/**
 * A press point inside the candle pane that no chart object can resolve: a
 * plain background pixel with nothing painted within the shared overlay hit
 * radius around it. The "press elsewhere" dismissal probes must not re-select
 * the object they are dismissing.
 */
async function findEmptyPanePoint(page: Page): Promise<PanePoint> {
  return page.evaluate(() => {
    const container = document.querySelector('[data-testid="btc-perp-chart"]')
    if (!(container instanceof HTMLElement)) throw new Error('chart container missing')
    const composed = document.createElement('canvas')
    composed.width = container.clientWidth
    composed.height = container.clientHeight
    const context = composed.getContext('2d')
    if (!context) throw new Error('2d context missing')
    context.fillStyle = '#FDF6E3'
    context.fillRect(0, 0, composed.width, composed.height)
    const containerRect = container.getBoundingClientRect()
    const layers = Array.from(container.querySelectorAll('canvas')).map((canvas) => {
      const rect = canvas.getBoundingClientRect()
      return {
        canvas,
        left: Math.round(rect.left - containerRect.left),
        top: Math.round(rect.top - containerRect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    })
    for (const layer of layers) {
      context.drawImage(layer.canvas, layer.left, layer.top, layer.width, layer.height)
    }
    // The candle pane is the widest layer and the tallest one (the time scale is short).
    const paneBox = layers
      .filter((layer) => layer.width >= composed.width * 0.5)
      .sort((first, second) => second.height - first.height)[0]
    if (paneBox === undefined) throw new Error('candle pane missing')
    const data = context.getImageData(0, 0, composed.width, composed.height).data
    const isBackground = (x: number, y: number) => {
      const index = (y * composed.width + x) * 4
      return data[index] === 253 && data[index + 1] === 246 && data[index + 2] === 227
    }
    // Twice the shared hit radius, so no object can own a click here.
    const clearance = 12
    for (let y = paneBox.top + clearance; y < paneBox.top + paneBox.height - clearance; y += 2) {
      for (let x = paneBox.left + clearance; x < paneBox.left + paneBox.width * 0.4; x += 2) {
        let clear = true
        for (let offset = -clearance; offset <= clearance; offset += 1) {
          if (!isBackground(x, y + offset)) {
            clear = false
            break
          }
        }
        if (clear) {
          return { cssX: containerRect.left + x, cssY: containerRect.top + y }
        }
      }
    }
    throw new Error('no empty pane point')
  })
}

async function openIndicators(page: Page): Promise<void> {
  await indicatorsTrigger(page).click()
  await expect(page.getByRole('button', { name: 'Add Rolling VWAP' })).toBeVisible()
}

async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Add Rolling VWAP' })).toHaveCount(0)
}

async function readStoredInstances(page: Page): Promise<StoredInstance[]> {
  return page.evaluate((storageKey) => {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) return []
    const parsed = JSON.parse(raw) as Record<string, StoredInstance[]>
    return Object.values(parsed).flat()
  }, ROLLING_VWAP_STORAGE_KEY)
}

test.describe('Rolling VWAP band primitive interaction', () => {
  test('click selects a band with its own halo, double click opens settings, Esc/outside clear it', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    // 2σ keeps the red pair off the native centre line on the live price scale:
    // the centre line is hit-tested first, so a band click must land outside its
    // hit radius (see CENTER_LINE_CLEARANCE_PX).
    await seedWorkspace(
      page,
      [instance('rv-1', { band1: BAND_RED, band2: BAND_GREEN, band3: BAND_BLUE }, [2, 0, 0])],
    )
    await page.goto('/')
    await expect(indicatorsTrigger(page)).toBeVisible()

    const redScan = await waitForBandScan(page, BAND_RED, CENTER_LINE_CLEARANCE_PX)
    const redPixel = redScan.target
    expect(
      redScan.targetDistance,
      `accepted band pixel sits ${redScan.targetDistance.toFixed(1)}px from the centre line`,
    ).toBeGreaterThan(CENTER_LINE_CLEARANCE_PX)
    // The press lands on the stroke's body, not on the edge of whatever run the
    // scan meets first: the target is the interior row of a 2–5 px run that
    // crosses the column near-horizontally, because only such a stroke has ink
    // in the ±8 px columns the halo probe counts (see BAND_STROKE_MAX_PX).
    expect(await pixelCount(page, BAND_RED)).toBeGreaterThan(0)
    const bareInk = await bandColumnInk(page, redPixel, BAND_RED)

    await page.mouse.click(redPixel.cssX, redPixel.cssY)
    await page.waitForTimeout(250)
    const selectedInk = await bandColumnInk(page, redPixel, BAND_RED)
    expect(
      selectedInk,
      `band 1 halo ${redScan.targetOffset}px inside a ${redScan.targetStroke}px stroke (${bareInk} -> ${selectedInk})`,
    ).toBeGreaterThan(bareInk + BAND_HALO_MIN_DELTA_PX)

    // Esc clears the transient selection without opening any dialog.
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, redPixel, BAND_RED)).toBeLessThanOrEqual(
      bareInk + BAND_INK_DRIFT_PX,
    )

    // Single click again, then a press elsewhere on the pane releases it.
    await page.mouse.click(redPixel.cssX, redPixel.cssY)
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, redPixel, BAND_RED)).toBeGreaterThan(
      bareInk + BAND_HALO_MIN_DELTA_PX,
    )
    const outsidePress = await findEmptyPanePoint(page)
    await page.mouse.click(outsidePress.cssX, outsidePress.cssY)
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, redPixel, BAND_RED)).toBeLessThanOrEqual(
      bareInk + BAND_INK_DRIFT_PX,
    )
    await expect(settingsDialog(page)).toHaveCount(0)

    // Double click the same band opens the shared per-instance dialog.
    await page.mouse.dblclick(redPixel.cssX, redPixel.cssY)
    await expect(settingsDialog(page)).toBeVisible()
    await expect(settingsDialog(page)).toContainText('Rolling VWAP 1')
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toHaveCount(0)
    // Closing the dialog is not a deselect: the object stays selected until a
    // press elsewhere on the pane.
    expect(await bandColumnInk(page, redPixel, BAND_RED)).toBeGreaterThan(
      bareInk + BAND_HALO_MIN_DELTA_PX,
    )
    const emptyPoint = await findEmptyPanePoint(page)
    await page.mouse.click(emptyPoint.cssX, emptyPoint.cssY)
    await expect
      .poll(() => bandColumnInk(page, redPixel, BAND_RED))
      .toBeLessThanOrEqual(bareInk + BAND_INK_DRIFT_PX)
  })

  test('the centre-line clearance guard rejects band pixels inside the native hit radius', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    // 0.25σ draws the outline inside the native centre line's 6 px hit radius,
    // so a naive top-down scan can hand back a click that resolves the centre
    // instead of the band — the regression this guard exists for.
    await seedWorkspace(
      page,
      [instance('rv-1', { band1: BAND_RED, band2: BAND_GREEN, band3: BAND_BLUE }, [0.25, 0, 0])],
    )
    await page.goto('/')
    await expect(indicatorsTrigger(page)).toBeVisible()

    const scan = await scanBandWhenDrawn(page, BAND_RED, CENTER_LINE_CLEARANCE_PX)
    const centerPixel = scan.centerPixel
    if (centerPixel === null) throw new Error('centre line ink missing from the composed pane')

    // The detector matches the drawn line, not a label or a candle. The pixel is
    // the middle of a thin run in a column the reconstruction also finds it in,
    // and its proof is the drawn length: centre ink is followed across most of
    // the measured pane width, so it cannot be a label row (≈99 px) or a candle.
    expect(
      centerPixel.drawnColumns,
      `centre-line ink in ${centerPixel.drawnColumns} of the ${centerPixel.paneWidth} pane columns, ${centerPixel.stroke}px thick at x=${centerPixel.bitmapX}`,
    ).toBeGreaterThan(Math.round(centerPixel.paneWidth * CENTER_LINE_MIN_DRAWN_RATIO))
    expect(
      centerPixel.clear,
      `guard verdict for centre ink ${centerPixel.distance.toFixed(1)}px from the line`,
    ).toBe(false)

    // The fixture is the regression the guard exists for, and the guard fires on
    // it: band pixels sit inside the shared hit radius, they are skipped, and no
    // accepted pixel is ever inside the clearance.
    expect(scan.nearest, `nearest band pixel to the centre line`).toBeLessThanOrEqual(
      OVERLAY_HIT_RADIUS_PX,
    )
    expect(scan.rejected, `candidates skipped inside ${CENTER_LINE_CLEARANCE_PX}px`).toBeGreaterThan(0)
    expect(
      scan.targetDistance,
      `${scan.accepted} of ${scan.candidates} candidates accepted, nearest ${scan.nearest}px`,
    ).toBeGreaterThan(CENTER_LINE_CLEARANCE_PX)

    // The failure path is real too: a clearance no band pixel can satisfy is
    // reported with the counts, never turned into a click on the centre line.
    await expect(requireBandPixel(page, BAND_RED, 10_000)).rejects.toThrow(
      /pixel is clear of the centre line/,
    )
  })

  test('the band part is per band and per instance, not a whole-object halo', async ({ page }) => {
    test.setTimeout(120_000)
    const outer = instance('rv-2', {
      band1: BAND_GREEN,
      band2: BAND_GREEN,
      band3: BAND_GREEN,
    })
    // Separate the two instances geometrically so a click can only resolve one
    // of them; identical multipliers would overlap and the topmost wins.
    outer.settings.multipliers = { multiplier1: 9, multiplier2: 0, multiplier3: 0 }
    const inner = instance('rv-1', {
      band1: BAND_RED,
      band2: BAND_RED,
      band3: BAND_RED,
    })
    inner.settings.multipliers = { multiplier1: 4, multiplier2: 0, multiplier3: 0 }
    await seedWorkspace(page, [inner, outer])
    await page.goto('/')
    await expect(indicatorsTrigger(page)).toBeVisible()

    // The two instances sit 5σ apart, but a band pixel can still land inside the
    // other instance's hit radius (measured: 5 px), where the press resolves that
    // instance instead — the failure this probe rules out.
    const redScan = await waitForBandScan(page, BAND_RED, CENTER_LINE_CLEARANCE_PX, [BAND_GREEN])
    const red = redScan.target
    expect(
      redScan.targetRivalClearance,
      `nearest Rolling VWAP 2 ink ${redScan.targetRivalClearance.toFixed(1)}px away`,
    ).toBeGreaterThan(OVERLAY_HIT_RADIUS_PX)
    const green = await waitForBandPixel(page, BAND_GREEN, [BAND_RED])
    const redBare = await bandColumnInk(page, red, BAND_RED)
    const greenBare = await bandColumnInk(page, green, BAND_GREEN)

    await page.mouse.click(red.cssX, red.cssY)
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, red, BAND_RED)).toBeGreaterThan(
      redBare + BAND_HALO_MIN_DELTA_PX,
    )
    expect(await bandColumnInk(page, green, BAND_GREEN)).toBeLessThanOrEqual(
      greenBare + BAND_INK_DRIFT_PX,
    )

    await page.mouse.click(green.cssX, green.cssY)
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, green, BAND_GREEN)).toBeGreaterThan(
      greenBare + BAND_HALO_MIN_DELTA_PX,
    )
    expect(await bandColumnInk(page, red, BAND_RED)).toBeLessThanOrEqual(
      redBare + BAND_INK_DRIFT_PX,
    )

    // Double click the green instance opens Rolling VWAP 2, not 1.
    await page.mouse.dblclick(green.cssX, green.cssY)
    await expect(settingsDialog(page)).toBeVisible()
    await expect(settingsDialog(page)).toContainText('Rolling VWAP 2')
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toHaveCount(0)
  })

  test('header hide/show/delete and settings persistence go through the same object', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    // 4σ, not the default 1σ: this test is about hide/show/delete and settings
    // persistence, not band geometry, but its press target must still clear the
    // native centre line by `CENTER_LINE_CLEARANCE_PX` (10 px). On the 1σ seed
    // the chosen target measured 10.5–11 px from the centre line, i.e. 0.5–1 px
    // of margin, so a live price range compressing the separation below 10 px in
    // every column would leave no target at all and fail the 45 s poll. On this
    // 4σ seed it measures 21.5 px, and the multiplier this test saves (3) is
    // still found after the reload.
    await seedWorkspace(page, [
      instance('rv-1', { band1: BAND_RED, band2: BAND_GREEN, band3: BAND_BLUE }, [4, 0, 0]),
    ])
    await page.goto('/')
    await expect(indicatorsTrigger(page)).toBeVisible()

    const red = await waitForBandPixel(page, BAND_RED)
    expect(await pixelCount(page, BAND_RED)).toBeGreaterThan(0)

    // Hide through the header object row: bands and halo leave the chart.
    await openIndicators(page)
    const rollingRow = page
      .getByRole('menuitem', { name: 'Rolling VWAP 1 settings' })
      .locator('..')
    await rollingRow.getByRole('menuitem', { name: 'Hide object' }).click()
    await closeMenu(page)
    await expect.poll(() => pixelCount(page, BAND_RED)).toBe(0)
    await page.mouse.click(red.cssX, red.cssY)
    await page.waitForTimeout(250)
    expect(await bandColumnInk(page, red, BAND_RED)).toBe(0)
    await page.mouse.dblclick(red.cssX, red.cssY)
    await page.waitForTimeout(250)
    await expect(settingsDialog(page)).toHaveCount(0)

    // Show again restores the band and keeps the same instance.
    await openIndicators(page)
    await page
      .getByRole('menuitem', { name: 'Rolling VWAP 1 settings' })
      .locator('..')
      .getByRole('menuitem', { name: 'Show object' })
      .click()
    await closeMenu(page)
    await expect.poll(() => pixelCount(page, BAND_RED)).toBeGreaterThan(0)

    // Settings still open from the header gear and save through the dialog.
    await openIndicators(page)
    await page.getByRole('menuitem', { name: 'Rolling VWAP 1 settings' }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await page.locator('#rolling-vwap-band1-multiplier').fill('3')
    await settingsDialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(settingsDialog(page)).toHaveCount(0)

    const stored = await readStoredInstances(page)
    expect(stored).toHaveLength(1)
    expect(
      (stored[0].settings.multipliers as Record<string, number>).multiplier1,
    ).toBe(3)

    await page.reload()
    await expect(indicatorsTrigger(page)).toBeVisible()
    await waitForBandPixel(page, BAND_RED)
    await openIndicators(page)
    await page.getByRole('menuitem', { name: 'Rolling VWAP 1 settings' }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await expect(page.locator('#rolling-vwap-band1-multiplier')).toHaveValue('3')
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toHaveCount(0)

    // Delete through the same row removes the object and its geometry.
    await openIndicators(page)
    await page.getByRole('menuitem', { name: 'Delete Rolling VWAP 1' }).click()
    await closeMenu(page)
    await expect.poll(() => pixelCount(page, BAND_RED)).toBe(0)
    expect(await readStoredInstances(page)).toHaveLength(0)
  })
})
