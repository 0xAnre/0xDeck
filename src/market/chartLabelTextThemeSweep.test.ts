import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { oklchCssColorToRgbString } from '../lib/resolveCssColor.ts'
import { THEMES } from '../themeStorage.ts'

/**
 * Issue #317: the BTC Perpetual chart's scale label text is the theme's existing
 * muted role (`--muted-foreground`), so every built-in theme must yield a gray
 * that is a distinct third value between the chart backdrop and the full text
 * colour — legible on the backdrop and visibly greyer than the old label colour.
 *
 * The expectations are derived from the real `src/index.css`, never from a
 * hard-coded per-theme hex table, so a new or edited palette cannot silently
 * drop out of the label-gray treatment.
 */

type Rgb = { r: number; g: number; b: number }

type DeclarationBlock = {
  selectors: string[]
  declarations: Map<string, string>
}

const CHART_LABEL_CONTRAST_MIN_ON_BACKDROP = 4.5
const CHART_LABEL_CONTRAST_MIN_AGAINST_TEXT = 1.8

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

describe('chart scale label gray per theme', () => {
  it('covers every built-in theme', () => {
    // A new palette must be added to the sweep instead of silently dropping out.
    assert.equal(THEMES.length, 7)
  })

  for (const theme of THEMES) {
    it(`${theme}: label gray is a distinct, legible third value`, () => {
      const declarations = themeDeclarations(theme)
      const text = resolveColor(requireDeclaration(declarations, '--foreground'))
      const label = resolveColor(requireDeclaration(declarations, '--muted-foreground'))
      const backdrop = backdropColor(declarations)

      // Not full-strength text.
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

      // Legible on the chart canvas.
      assert.ok(
        contrast(label, backdrop) >= CHART_LABEL_CONTRAST_MIN_ON_BACKDROP,
        `${theme}: label/backdrop contrast ${contrast(label, backdrop)} < ${CHART_LABEL_CONTRAST_MIN_ON_BACKDROP}`,
      )

      // Visibly greyer than the previous full-text label colour.
      assert.ok(
        contrast(label, text) >= CHART_LABEL_CONTRAST_MIN_AGAINST_TEXT,
        `${theme}: label/text contrast ${contrast(label, text)} < ${CHART_LABEL_CONTRAST_MIN_AGAINST_TEXT}`,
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
