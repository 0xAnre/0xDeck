import type { LineData, UTCTimestamp } from 'lightweight-charts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import { rgbaFromResolvedCssColor } from '../lib/resolveCssColor.ts'
import {
  clampMarketStyleOpacityPercent,
  marketStyleColorWithOpacity,
} from './marketStylePalette.ts'
import type { RsiPoint } from './rsi.ts'

/**
 * Threshold-based RSI line colors, using Lightweight Charts' per-point
 * `LineData.color`. Pure helpers only: the series applies them for history and
 * live updates so both paths color a point identically.
 *
 * The pair names RSI threshold state, not trade side: the overbought side is
 * the semantic positive green and the oversold side the semantic negative red,
 * matching the Rolling VWAP distance pane's green-above / red-below convention.
 * The shared semantic pair itself keeps its buy/sell and long/short-liquidation
 * meaning elsewhere.
 */

/** Fixed threshold colors (same in every theme), like the account markers. */
export const RSI_OVERBOUGHT_LINE_COLOR = MARKET_SEMANTIC_POSITIVE_COLOR
export const RSI_OVERSOLD_LINE_COLOR = MARKET_SEMANTIC_NEGATIVE_COLOR

/**
 * Fixed opacity percent for the RSI stroke inside the neutral band (between the
 * two thresholds). It multiplies the line's own presentation opacity, so the
 * user's Color/Opacity override still applies there, just at this reduced alpha.
 * Lightweight Charts has no per-point opacity, so the pane folds this factor
 * into the series' own color and in-band points omit a per-point color.
 */
export const RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT = 60

/**
 * Fixed minimum contrast of the in-band stroke against the actual pane. The
 * presentation color alone disappears on the `cream` light theme (the old 40 %
 * fade measured 1.13:1), so the fixed treatment blends the faded stroke toward
 * the theme foreground when it would fall below this floor. This is computed
 * from theme tokens at render time; nothing about it is stored or configurable.
 * 3:1 is the WCAG non-text contrast minimum.
 *
 * It is a best effort inside the user's presentation opacity, not a guarantee:
 * the last opacity that still reaches 3:1 is theme-specific (83 % `cream`,
 * 60 % `black`, 57 % `neutral`/`stone`/`mauve`/`taupe`, 56 % `olive`), and below
 * it even the fully blended theme foreground composites under 3:1, so the
 * stroke then keeps the user's alpha and stays below the floor (measured
 * 1.84:1 on `cream` at 50 %). The chart-object standard records the limits.
 */
export const RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO = 3

/**
 * Resolved render context for the fixed in-band treatment. Both values come
 * from the active theme's CSS tokens; neither is persisted.
 */
export type RsiNeutralBandRenderContext = {
  /** Effective pane background the stroke composites over. */
  backgroundColor: string
  /** Theme chart text color; the contrast floor blends toward it. */
  foregroundColor: string
}

type RgbColor = {
  red: number
  green: number
  blue: number
}

const HEX_COLOR_PATTERN = /^#?([0-9a-f]{6})$/i
const RGB_COLOR_PATTERN = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i

function toChannel(value: number): number {
  return Math.min(255, Math.max(0, value))
}

function parseRgbColor(color: string): RgbColor | null {
  const trimmed = color.trim()
  const hexMatch = HEX_COLOR_PATTERN.exec(trimmed)
  if (hexMatch) {
    const hex = hexMatch[1]
    return {
      red: Number.parseInt(hex.slice(0, 2), 16),
      green: Number.parseInt(hex.slice(2, 4), 16),
      blue: Number.parseInt(hex.slice(4, 6), 16),
    }
  }
  const rgbMatch = RGB_COLOR_PATTERN.exec(trimmed)
  if (!rgbMatch) return null
  return {
    red: toChannel(Number.parseFloat(rgbMatch[1])),
    green: toChannel(Number.parseFloat(rgbMatch[2])),
    blue: toChannel(Number.parseFloat(rgbMatch[3])),
  }
}

function rgbColorToCss(color: RgbColor): string {
  return `rgb(${Math.round(color.red)}, ${Math.round(color.green)}, ${Math.round(color.blue)})`
}

function srgbChannelToLinear(channel: number): number {
  const normalized = channel / 255
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(color: RgbColor): number {
  return (
    0.2126 * srgbChannelToLinear(color.red) +
    0.7152 * srgbChannelToLinear(color.green) +
    0.0722 * srgbChannelToLinear(color.blue)
  )
}

function contrastRatio(first: RgbColor, second: RgbColor): number {
  const firstLuminance = relativeLuminance(first)
  const secondLuminance = relativeLuminance(second)
  const lighter = Math.max(firstLuminance, secondLuminance)
  const darker = Math.min(firstLuminance, secondLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

function compositeOver(
  source: RgbColor,
  background: RgbColor,
  alpha: number,
): RgbColor {
  return {
    red: source.red * alpha + background.red * (1 - alpha),
    green: source.green * alpha + background.green * (1 - alpha),
    blue: source.blue * alpha + background.blue * (1 - alpha),
  }
}

function blendToward(
  source: RgbColor,
  target: RgbColor,
  amount: number,
): RgbColor {
  const clamped = Math.min(1, Math.max(0, amount))
  return {
    red: Math.round(source.red + (target.red - source.red) * clamped),
    green: Math.round(source.green + (target.green - source.green) * clamped),
    blue: Math.round(source.blue + (target.blue - source.blue) * clamped),
  }
}

/**
 * The fixed legibility floor: keep the presentation color unless its faded
 * composite would fall below `RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO`, in which
 * case blend toward the theme foreground by the smallest amount that reaches
 * the floor. The rule is identical in every theme; only the resolved token
 * values differ, and they are never stored. When even the full blend stays
 * under the floor the user's alpha simply wins: no clamp overrides it.
 */
function withContrastFloor(
  source: RgbColor,
  background: RgbColor,
  foreground: RgbColor,
  alpha: number,
): RgbColor {
  const contrastOf = (candidate: RgbColor): number =>
    contrastRatio(compositeOver(candidate, background, alpha), background)

  if (contrastOf(source) >= RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO) return source

  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const mid = (low + high) / 2
    if (
      contrastOf(blendToward(source, foreground, mid)) >=
      RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO
    ) {
      high = mid
    } else {
      low = mid
    }
  }

  let amount = high
  let candidate = blendToward(source, foreground, amount)
  // Rounding the blended channel can land a hair under the floor; nudge toward
  // the foreground until the rendered value passes.
  while (
    contrastOf(candidate) < RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO &&
    amount < 1
  ) {
    amount = Math.min(1, amount + 0.001)
    candidate = blendToward(source, foreground, amount)
  }
  return candidate
}

/**
 * The series' neutral-band color: the effective line color at `opacityPercent`
 * (100 by default) multiplied by the fixed neutral-band fade, with the fixed
 * theme-aware contrast floor applied when a render context is available.
 *
 * Without a context (pure tests, or a caller that has no DOM theme) the color
 * is only faded; every chart pane passes the resolved theme context.
 */
export function rsiNeutralBandLineColor(
  color: string,
  opacityPercent: number = 100,
  renderContext?: RsiNeutralBandRenderContext,
): string {
  const fadedOpacityPercent =
    (clampMarketStyleOpacityPercent(opacityPercent) *
      RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT) /
    100
  const source = parseRgbColor(color)
  if (!renderContext || !source) {
    return marketStyleColorWithOpacity(color, fadedOpacityPercent)
  }

  const background = parseRgbColor(renderContext.backgroundColor)
  const foreground = parseRgbColor(renderContext.foregroundColor)
  if (!background || !foreground) {
    return marketStyleColorWithOpacity(color, fadedOpacityPercent)
  }

  const alpha = fadedOpacityPercent / 100
  if (alpha <= 0) return marketStyleColorWithOpacity(color, 0)

  const adjusted = withContrastFloor(source, background, foreground, alpha)
  return rgbaFromResolvedCssColor(rgbColorToCss(adjusted), alpha)
}

export type RsiLineThresholds = {
  overbought: number
  oversold: number
}

/**
 * Per-point color override for one RSI value.
 *
 * Returns `undefined` between the thresholds so that point keeps the series'
 * own `color` — the neutral-band color, which is the RSI line's presentation
 * color/opacity folded with the fixed fade and the fixed contrast floor.
 * Omitting the point color (as opposed to copying a color into every in-band
 * point) also means a later presentation change keeps applying to
 * between-threshold points without re-sending history. At or beyond a threshold
 * the point carries the full fixed semantic color, inclusive exactly on the
 * threshold value.
 */
export function rsiLineColorForValue(
  value: number,
  thresholds: RsiLineThresholds,
): string | undefined {
  if (value >= thresholds.overbought) return RSI_OVERBOUGHT_LINE_COLOR
  if (value <= thresholds.oversold) return RSI_OVERSOLD_LINE_COLOR
  return undefined
}

/** Color a single RSI point for `series.setData` / `series.update`. */
export function toRsiLineDataPoint(
  point: RsiPoint,
  thresholds: RsiLineThresholds,
): LineData<UTCTimestamp> {
  const color = rsiLineColorForValue(point.value, thresholds)
  const dataPoint: LineData<UTCTimestamp> = {
    time: point.time as UTCTimestamp,
    value: point.value,
  }
  if (color) dataPoint.color = color
  return dataPoint
}

/** Color every historical RSI point (never just the last one). */
export function toRsiLineData(
  points: readonly RsiPoint[],
  thresholds: RsiLineThresholds,
): LineData<UTCTimestamp>[] {
  return points.map((point) => toRsiLineDataPoint(point, thresholds))
}
