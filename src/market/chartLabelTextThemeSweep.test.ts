import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { oklchCssColorToRgbString } from '../lib/resolveCssColor.ts'
import { THEMES } from '../themeStorage.ts'
import { CHART_LABEL_TEXT_OPACITY, chartLabelTextColor } from './chartThemeChrome.ts'

/**
 * Issue #317: the BTC Perpetual chart's scale label text is the theme's existing
 * muted role (`--muted-foreground`) rendered at 50 % opacity, so every built-in
 * theme must yield a label ink that is a distinct third value between the chart
 * backdrop and the full text colour — legible on the backdrop, visibly fainter
 * than the opaque gray, and visibly greyer than the old full-strength label.
 *
 * The expectations are derived from the real `src/index.css`, never from a
 * hard-coded per-theme token table, so a new or edited palette cannot silently
 * drop out of the label-gray treatment. The *rendered* ink is not the opaque
 * token: `chartLabelTextColor()` (the same helper the chart chrome uses) folds
 * `CHART_LABEL_TEXT_OPACITY` into it, so the label composites over the backdrop.
 * `MEASURED_LABEL_INK` records that rendered ink and its two contrast ratios for
 * all seven themes — `neutral` and `cream` measured in Chromium, the other five
 * computed from the real `src/index.css` through this same production helper; a
 * palette change must update them deliberately.
 *
 * This sweep covers the token → helper mapping. The panel's own
 * `readThemeColors().labelText` → `--muted-foreground` wiring lives in
 * `src/BtcPerpetualChartPanel.tsx` and is asserted only by
 * `e2e/chart-label-gray.spec.ts`.
 */

type Rgb = { r: number; g: number; b: number }

type DeclarationBlock = {
  selectors: string[]
  declarations: Map<string, string>
}

/**
 * Legibility floor of the half-strength ink on the chart backdrop. Measured
 * 2.20:1 (cream) … 2.83:1 (olive). The pre-#317 opaque floor was 4.5:1; blending
 * the muted role with the backdrop at 50 % halves the gap between ink and
 * canvas, so 4.5 cannot hold for the appearance the user asked for.
 */
const CHART_LABEL_INK_CONTRAST_MIN_ON_BACKDROP = 2
/**
 * Faintness ceiling: the half-strength ink must stay below the 4.5:1 opaque floor
 * it replaced. Measured 2.20:1 … 2.83:1, while the same token painted opaquely
 * measures 6.40:1 … 8.13:1, so dropping the alpha is caught here.
 */
const CHART_LABEL_INK_CONTRAST_MAX_ON_BACKDROP = 4
/**
 * The faint ink must still read clearly dimmer than body text on the canvas.
 * Measured 5.78:1 (olive) … 7.60:1 (black).
 */
const CHART_LABEL_INK_CONTRAST_MIN_AGAINST_TEXT = 4

/**
 * Rendered label ink per theme (the muted token at `CHART_LABEL_TEXT_OPACITY`),
 * composited over that theme's chart backdrop, plus the resulting contrast
 * ratios. Measured from the real palette; see the two sections below the numbers.
 */
const MEASURED_LABEL_INK = {
  neutral: { ink: { r: 92, g: 92, b: 92 }, onBackdrop: 2.68, againstText: 6.41 },
  stone: { ink: { r: 97, g: 93, b: 89 }, onBackdrop: 2.68, againstText: 6.25 },
  mauve: { ink: { r: 99, g: 90, b: 100 }, onBackdrop: 2.68, againstText: 6.33 },
  taupe: { ink: { r: 100, g: 92, b: 89 }, onBackdrop: 2.69, againstText: 6.26 },
  olive: { ink: { r: 100, g: 100, b: 89 }, onBackdrop: 2.83, againstText: 5.78 },
  black: { ink: { r: 81, g: 81, b: 81 }, onBackdrop: 2.65, againstText: 7.6 },
  cream: { ink: { r: 178, g: 167, b: 151 }, onBackdrop: 2.2, againstText: 6.38 },
} satisfies Record<string, { ink: Rgb; onBackdrop: number; againstText: number }>

type BuiltInTheme = keyof typeof MEASURED_LABEL_INK

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

/** Every flat CSS rule's selectors and custom-property declarations. */
function parseDeclarationBlocks(source: string): DeclarationBlock[] {
  const blocks: DeclarationBlock[] = []
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = rulePattern.exec(source)) !== null) {
    const selectors = match[1]
      .split(',')
      .map((selector) => selector.trim())
      .filter(Boolean)
    if (selectors.length === 0) continue
    const declarations = new Map<string, string>()
    for (const declaration of match[2].split(';')) {
      const separator = declaration.indexOf(':')
      if (separator < 0) continue
      const name = declaration.slice(0, separator).trim()
      const value = declaration.slice(separator + 1).trim()
      if (name.startsWith('--') && value !== '') declarations.set(name, value)
    }
    blocks.push({ selectors, declarations })
  }
  return blocks
}

const blocks = parseDeclarationBlocks(css)

/** `:root` defaults overlaid by the theme's own `[data-theme='<id>']` block. */
function themeDeclarations(theme: string): Map<string, string> {
  const declarations = new Map<string, string>()
  const themeSelector = `[data-theme='${theme}']`
  for (const block of blocks) {
    if (!block.selectors.includes(':root')) continue
    for (const [name, value] of block.declarations) declarations.set(name, value)
  }
  for (const block of blocks) {
    if (!block.selectors.includes(themeSelector)) continue
    for (const [name, value] of block.declarations) declarations.set(name, value)
  }
  return declarations
}

function parseHexColor(value: string): Rgb | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
  if (!match) return null
  const hex =
    match[1].length === 3
      ? match[1]
          .split('')
          .map((char) => char + char)
          .join('')
      : match[1]
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  }
}

function parseRgbColor(value: string): Rgb | null {
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(value.trim())
  if (!match) return null
  return {
    r: Number.parseInt(match[1], 10),
    g: Number.parseInt(match[2], 10),
    b: Number.parseInt(match[3], 10),
  }
}

/** Resolve one declaration value (hex, `rgb()`, `oklch()` or `transparent`) to RGB bytes. */
function resolveColor(value: string): Rgb {
  return (
    parseHexColor(value) ??
    parseRgbColor(value) ??
    parseRgbColor(oklchCssColorToRgbString(value) ?? '') ??
    (() => {
      throw new Error(`unresolved theme color: ${value}`)
    })()
  )
}

function rgbString(color: Rgb): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`
}

function rgba(color: string): { rgb: Rgb; alpha: number } {
  const match = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i.exec(
    color.trim(),
  )
  if (!match) throw new Error(`not an rgba() label ink: ${color}`)
  return {
    rgb: {
      r: Number.parseInt(match[1], 10),
      g: Number.parseInt(match[2], 10),
      b: Number.parseInt(match[3], 10),
    },
    alpha: Number.parseFloat(match[4]),
  }
}

/** What the canvas actually shows: the translucent ink over the chart backdrop. */
function compositeOver(ink: Rgb, backdrop: Rgb, alpha: number): Rgb {
  return {
    r: Math.round(ink.r * alpha + backdrop.r * (1 - alpha)),
    g: Math.round(ink.g * alpha + backdrop.g * (1 - alpha)),
    b: Math.round(ink.b * alpha + backdrop.b * (1 - alpha)),
  }
}

function requireDeclaration(declarations: Map<string, string>, name: string): string {
  const value = declarations.get(name)
  if (!value) throw new Error(`missing theme declaration ${name}`)
  return value
}

/** The chart backdrop: `--chart-background`, or `--card`/`--background` when it is transparent. */
function backdropColor(declarations: Map<string, string>): Rgb {
  const chartBackground = requireDeclaration(declarations, '--chart-background')
  if (chartBackground !== 'transparent') return resolveColor(chartBackground)
  const card = declarations.get('--card')
  if (card) return resolveColor(card)
  return resolveColor(requireDeclaration(declarations, '--background'))
}

function channelLuminance(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function luminance(color: Rgb): number {
  return (
    0.2126 * channelLuminance(color.r) +
    0.7152 * channelLuminance(color.g) +
    0.0722 * channelLuminance(color.b)
  )
}

function contrast(a: Rgb, b: Rgb): number {
  const high = Math.max(luminance(a), luminance(b))
  const low = Math.min(luminance(a), luminance(b))
  return (high + 0.05) / (low + 0.05)
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function measuredInk(theme: string) {
  const measured = MEASURED_LABEL_INK[theme as BuiltInTheme]
  if (!measured) throw new Error(`no measured label ink recorded for theme ${theme}`)
  return measured
}

/** The theme's opaque label token and the ink the canvas paints at 50 % alpha. */
function labelInkFor(theme: string) {
  const declarations = themeDeclarations(theme)
  const text = resolveColor(requireDeclaration(declarations, '--foreground'))
  const label = resolveColor(requireDeclaration(declarations, '--muted-foreground'))
  const backdrop = backdropColor(declarations)
  const resolvedInk = rgba(chartLabelTextColor(rgbString(label)))
  const ink = compositeOver(resolvedInk.rgb, backdrop, resolvedInk.alpha)
  const textInk = compositeOver(text, backdrop, resolvedInk.alpha)
  return { text, label, backdrop, ink, textInk, alpha: resolvedInk.alpha }
}

describe('chart scale label gray per theme', () => {
  it('covers every built-in theme', () => {
    // A new palette must be added to the sweep instead of silently dropping out.
    assert.equal(THEMES.length, 7)
    assert.deepEqual([...THEMES].sort(), Object.keys(MEASURED_LABEL_INK).sort())
  })

  for (const theme of THEMES) {
    it(`${theme}: half-strength label ink is a distinct, legible third value`, () => {
      const { text, label, backdrop, ink, textInk, alpha } = labelInkFor(theme)

      // The alpha is the requested 50 %, not a re-hardcoded per-theme opacity.
      assert.equal(alpha, CHART_LABEL_TEXT_OPACITY)
      assert.equal(CHART_LABEL_TEXT_OPACITY, 0.5)

      // The opaque token is still the muted role, distinct from full text.
      assert.notDeepEqual(label, text)

      // Strictly between the backdrop and the text, so it is a real third value
      // instead of a near-black or near-white label colour.
      const labelLuminance = luminance(label)
      const textLuminance = luminance(text)
      const backdropLuminance = luminance(backdrop)
      assert.ok(
        labelLuminance > Math.min(backdropLuminance, textLuminance) &&
          labelLuminance < Math.max(backdropLuminance, textLuminance),
        `${theme}: label luminance ${labelLuminance} is not between backdrop ${backdropLuminance} and text ${textLuminance}`,
      )

      // The rendered ink is the token blended into the backdrop at 50 %: it is
      // not the opaque token, and it is not the full-text colour at 50 % either.
      assert.notDeepEqual(ink, label)
      assert.notDeepEqual(ink, textInk)

      // The real measured appearance, all seven themes, recorded deliberately.
      const measured = measuredInk(theme)
      assert.deepEqual(ink, measured.ink)
      assert.equal(round2(contrast(ink, backdrop)), measured.onBackdrop)
      assert.equal(round2(contrast(ink, text)), measured.againstText)

      // Half strength is still legible on the chart canvas…
      assert.ok(
        contrast(ink, backdrop) >= CHART_LABEL_INK_CONTRAST_MIN_ON_BACKDROP,
        `${theme}: label ink/backdrop contrast ${contrast(ink, backdrop)} < ${CHART_LABEL_INK_CONTRAST_MIN_ON_BACKDROP}`,
      )
      // …but stays visibly fainter than the opaque ink it replaced…
      assert.ok(
        contrast(ink, backdrop) <= CHART_LABEL_INK_CONTRAST_MAX_ON_BACKDROP,
        `${theme}: label ink/backdrop contrast ${contrast(ink, backdrop)} > ${CHART_LABEL_INK_CONTRAST_MAX_ON_BACKDROP} (alpha dropped?)`,
      )
      // …and clearly dimmer than body text.
      assert.ok(
        contrast(ink, text) >= CHART_LABEL_INK_CONTRAST_MIN_AGAINST_TEXT,
        `${theme}: label ink/text contrast ${contrast(ink, text)} < ${CHART_LABEL_INK_CONTRAST_MIN_AGAINST_TEXT}`,
      )
    })
  }

  it('dark themes use a mid gray below the near-white text and above the backdrop', () => {
    for (const theme of THEMES) {
      if (theme === 'cream') continue
      const declarations = themeDeclarations(theme)
      const text = resolveColor(requireDeclaration(declarations, '--foreground'))
      const label = resolveColor(requireDeclaration(declarations, '--muted-foreground'))
      const backdrop = backdropColor(declarations)
      // A mid gray is dimmer than the near-white full text, but still clearly above
      // the near-black chart backdrop (the real values are 6.4:1–8.1:1 on it).
      assert.ok(
        luminance(label) < luminance(text),
        `${theme}: expected a mid gray dimmer than the near-white text`,
      )
      assert.ok(
        luminance(label) > luminance(backdrop),
        `${theme}: expected the mid gray to sit above the dark backdrop`,
      )
    }
  })

  it('cream uses a darker-than-canvas gray that stays lighter than its near-black text', () => {
    const declarations = themeDeclarations('cream')
    const text = resolveColor(requireDeclaration(declarations, '--foreground'))
    const label = resolveColor(requireDeclaration(declarations, '--muted-foreground'))
    const backdrop = backdropColor(declarations)
    // On the light palette the gray is a dark tone against the cream canvas, but it
    // is still lighter than the near-black body text: the inverse of the dark themes.
    assert.ok(
      luminance(label) < luminance(backdrop),
      'cream: expected the label gray to be darker than the cream canvas',
    )
    assert.ok(
      luminance(label) > luminance(text),
      'cream: expected the label gray to stay lighter than the near-black text',
    )
  })
})
