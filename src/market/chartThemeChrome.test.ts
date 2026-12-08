import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ColorType } from 'lightweight-charts'
import { btcPerpetualCurrentPriceLineOptions } from './btcPerpetualCurrentPriceLineOptions.ts'
import {
  CHART_LABEL_TEXT_FALLBACK_COLOR,
  CHART_LABEL_TEXT_OPACITY,
  chartLabelTextColor,
  chartThemeChromeOptions,
  type ChartThemeChromeColors,
} from './chartThemeChrome.ts'

/** `--muted-foreground` resolved for the dark themes (still opaque here). */
const DARK = {
  background: 'transparent',
  text: 'rgb(250, 250, 250)',
  labelText: 'rgb(161, 161, 161)',
} satisfies ChartThemeChromeColors

/** `--muted-foreground` resolved for the light `cream` theme (still opaque here). */
const CREAM = {
  background: '#fdf6e3',
  text: 'rgb(47, 36, 28)',
  labelText: 'rgb(103, 87, 75)',
} satisfies ChartThemeChromeColors

/** Every series/plate option that would change a candle, price line or value plate. */
const SERIES_OR_PLATE_KEYS = [
  'priceLineColor',
  'priceLineVisible',
  'lastValueVisible',
  'seriesLastValueMode',
  'color',
  'upColor',
  'downColor',
  'wickUpColor',
  'borderUpColor',
]

type Leaf = { path: string; key: string; value: unknown }

/** Depth-first walk of the chrome object; returns every key/value pair with its dotted path. */
function walk(value: unknown, path = ''): Leaf[] {
  if (value === null || typeof value !== 'object') return []
  const leaves: Leaf[] = []
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key
    leaves.push({ path: childPath, key, value: child })
    leaves.push(...walk(child, childPath))
  }
  return leaves
}

/** Alpha carried by an `rgba(...)` chrome colour. */
function alphaOf(color: unknown): number {
  const match = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)$/.exec(
    String(color).trim(),
  )
  assert.ok(match, `expected an rgba() colour, got ${String(color)}`)
  return Number.parseFloat(match[1])
}

describe('chartThemeChromeOptions', () => {
  it('sends the muted gray at 50 % alpha to the bottom time axis (layout.textColor)', () => {
    const options = chartThemeChromeOptions(DARK)
    assert.equal(options.layout?.textColor, 'rgba(161, 161, 161, 0.5)')
    assert.equal(alphaOf(options.layout?.textColor), CHART_LABEL_TEXT_OPACITY)
    // No longer the opaque token and never the full-strength text colour.
    assert.notEqual(options.layout?.textColor, DARK.labelText)
    assert.notEqual(options.layout?.textColor, DARK.text)
  })

  it('sends the same half-strength ink to the right price scale tick labels', () => {
    const options = chartThemeChromeOptions(DARK)
    assert.equal(options.rightPriceScale?.textColor, 'rgba(161, 161, 161, 0.5)')
    assert.equal(alphaOf(options.rightPriceScale?.textColor), CHART_LABEL_TEXT_OPACITY)
    assert.equal(options.rightPriceScale?.textColor, options.layout?.textColor)
    assert.notEqual(options.rightPriceScale?.textColor, DARK.text)
  })

  it('uses the darker cream label gray at the same alpha on the light theme', () => {
    const options = chartThemeChromeOptions(CREAM)
    assert.equal(options.layout?.textColor, 'rgba(103, 87, 75, 0.5)')
    assert.equal(options.rightPriceScale?.textColor, 'rgba(103, 87, 75, 0.5)')
    assert.equal(alphaOf(options.layout?.textColor), CHART_LABEL_TEXT_OPACITY)
    // The alpha is the only change: the token channels are untouched.
    assert.match(String(options.layout?.textColor), /^rgba\(103, 87, 75, /)
    assert.notEqual(options.layout?.textColor, CREAM.text)
    assert.notEqual(options.rightPriceScale?.textColor, CREAM.text)
  })

  it('composes the alpha from the resolved token instead of a new hex', () => {
    // The alpha channel is folded into the theme-derived colour, so no per-theme
    // translucent hex is introduced anywhere.
    assert.equal(CHART_LABEL_TEXT_OPACITY, 0.5)
    assert.equal(chartLabelTextColor('rgb(161, 161, 161)'), 'rgba(161, 161, 161, 0.5)')
    assert.equal(chartLabelTextColor('rgb(103, 87, 75)'), 'rgba(103, 87, 75, 0.5)')
    assert.equal(chartLabelTextColor(CHART_LABEL_TEXT_FALLBACK_COLOR), 'rgba(161, 161, 170, 0.5)')
    assert.equal(chartLabelTextColor('#67574B'), 'rgba(103, 87, 75, 0.5)')
    // An unexpected value keeps the previous opaque ink instead of breaking.
    assert.equal(chartLabelTextColor('transparent'), 'transparent')
  })

  it('keeps the background, pane separator and crosshair chrome unchanged', () => {
    const options = chartThemeChromeOptions(DARK)
    assert.deepEqual(options.layout?.background, {
      type: ColorType.Solid,
      color: 'transparent',
    })
    assert.equal(options.layout?.panes?.separatorColor, DARK.background)
    assert.equal(options.layout?.panes?.separatorHoverColor, 'rgba(250, 250, 250, 0.24)')
    assert.equal(options.layout?.panes?.enableResize, true)
    assert.equal(options.crosshair?.vertLine?.color, 'rgba(250, 250, 250, 0.5)')
    assert.equal(options.crosshair?.horzLine?.color, 'rgba(250, 250, 250, 0.5)')

    const cream = chartThemeChromeOptions(CREAM)
    assert.deepEqual(cream.layout?.background, {
      type: ColorType.Solid,
      color: '#fdf6e3',
    })
    assert.equal(cream.layout?.panes?.separatorColor, '#fdf6e3')
    assert.equal(cream.layout?.panes?.separatorHoverColor, 'rgba(47, 36, 28, 0.24)')
  })

  it('carries no series or label-plate option, so plates cannot follow the label ink', () => {
    for (const colors of [DARK, CREAM]) {
      const options = chartThemeChromeOptions(colors)
      const leaves = walk(options)
      for (const leaf of leaves) {
        // `color` is also the key of the two documented chrome surfaces: the
        // chart background and the crosshair lines (fixed chrome, asserted
        // above). Every other `color`-like key would be a series/plate style.
        const isChromeColor =
          leaf.path === 'layout.background.color' ||
          leaf.path === 'crosshair.vertLine.color' ||
          leaf.path === 'crosshair.horzLine.color'
        if (isChromeColor) continue
        assert.ok(
          !SERIES_OR_PLATE_KEYS.includes(leaf.key),
          `unexpected series/plate key ${leaf.path} in the theme chrome options`,
        )
      }
      assert.equal(options.layout?.background?.color, colors.background)
    }

    // The plate/box source stays the opaque full text token, so group 3 plates
    // are untouched by the label alpha and keep their library auto-contrast glyph.
    assert.equal(
      btcPerpetualCurrentPriceLineOptions('rgb(250, 250, 250)').priceLineColor,
      'rgba(250, 250, 250, 0.5)',
    )
  })

  it('documents the label gray fallback as a 6-digit hex', () => {
    assert.match(CHART_LABEL_TEXT_FALLBACK_COLOR, /^#[0-9a-f]{6}$/i)
  })
})
