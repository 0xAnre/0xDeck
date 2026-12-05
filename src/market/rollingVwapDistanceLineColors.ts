import type { LineData, UTCTimestamp } from 'lightweight-charts'
import {
  ROLLING_VWAP_DISTANCE_ABOVE_COLOR,
  ROLLING_VWAP_DISTANCE_BELOW_COLOR,
  rollingVwapDistanceThresholdState,
  type RollingVwapDistanceLevels,
  type RollingVwapDistancePoint,
} from './rollingVwapDistance.ts'

/**
 * Threshold-based Rolling VWAP distance line colors, using Lightweight Charts'
 * per-point `LineData.color`. Pure helpers only, mirroring `rsiLineColors.ts`:
 * the series applies them for history, live updates and recoloring, so a point
 * is colored identically however it reached the chart.
 *
 * Direction is the agreed VWAP one on the signed distance: at or above the
 * (nonnegative) upper level — the price trading that far above the Rolling VWAP
 * centre — is the semantic positive (green) side, and at or below the
 * (nonpositive) lower level is the semantic negative (red) side, exactly like
 * RSI's inclusive level points. Strictly between the levels, including across
 * the zero anchor, the point keeps the series' own neutral line color.
 */

/**
 * Per-point color override for one distance value.
 *
 * Returns `undefined` inside the band so that point keeps the series' own
 * `color`. Deliberately not copying the series color: that keeps a later
 * neutral-line color change applying to in-band points without re-sending their
 * data for the new style alone.
 */
export function rollingVwapDistanceLineColorForValue(
  value: number,
  levels: RollingVwapDistanceLevels,
): string | undefined {
  const state = rollingVwapDistanceThresholdState(value, levels)
  if (state === 'above') return ROLLING_VWAP_DISTANCE_ABOVE_COLOR
  if (state === 'below') return ROLLING_VWAP_DISTANCE_BELOW_COLOR
  return undefined
}

/** Color a single distance point for `series.setData` / `series.update`. */
export function toRollingVwapDistanceLineDataPoint(
  point: RollingVwapDistancePoint,
  levels: RollingVwapDistanceLevels,
): LineData<UTCTimestamp> {
  const color = rollingVwapDistanceLineColorForValue(point.value, levels)
  const dataPoint: LineData<UTCTimestamp> = {
    time: point.time as UTCTimestamp,
    value: point.value,
  }
  if (color) dataPoint.color = color
  return dataPoint
}

/** Color every distance point (never just the last one). */
export function toRollingVwapDistanceLineData(
  points: readonly RollingVwapDistancePoint[],
  levels: RollingVwapDistanceLevels,
): LineData<UTCTimestamp>[] {
  return points.map((point) => toRollingVwapDistanceLineDataPoint(point, levels))
}
