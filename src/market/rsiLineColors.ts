import type { LineData, UTCTimestamp } from 'lightweight-charts'
import {
  MARKET_SEMANTIC_NEGATIVE_COLOR,
  MARKET_SEMANTIC_POSITIVE_COLOR,
} from './marketSemanticColors.ts'
import { marketStyleColorWithOpacity } from './marketStylePalette.ts'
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
export const RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT = 40

export type RsiLineThresholds = {
  overbought: number
  oversold: number
}

/**
 * The series' neutral-band color: the effective line color at `opacityPercent`
 * (100 by default) multiplied by the fixed neutral-band fade.
 */
export function rsiNeutralBandLineColor(
  color: string,
  opacityPercent: number = 100,
): string {
  return marketStyleColorWithOpacity(
    color,
    (opacityPercent * RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT) / 100,
  )
}

/**
 * Per-point color override for one RSI value.
 *
 * Returns `undefined` between the thresholds so that point keeps the series'
 * own `color` — the neutral-band color, which is the RSI line's presentation
 * color/opacity folded with the fixed fade. Omitting the point color (as
 * opposed to copying a color into every in-band point) also means a later
 * presentation change keeps applying to between-threshold points without
 * re-sending history. At or beyond a threshold the point carries the full
 * fixed semantic color, inclusive exactly on the threshold value.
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
