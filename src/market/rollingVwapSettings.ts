import {
  computeRollingVwapForInterval,
  DEFAULT_ROLLING_VWAP_BAND_PERCENTAGES,
  DEFAULT_ROLLING_VWAP_BAND_TYPE,
  DEFAULT_ROLLING_VWAP_FIXED_TIME_PERIOD,
  DEFAULT_ROLLING_VWAP_MIN_BARS,
  DEFAULT_ROLLING_VWAP_STDEV_MULTIPLIERS,
  isRollingVwapMinBars,
  sanitizeRollingVwapBandPercentages,
  sanitizeRollingVwapBandType,
  sanitizeRollingVwapFixedTimePeriod,
  sanitizeRollingVwapStdevMultipliers,
  type RollingVwapBandPercentages,
  type RollingVwapBandType,
  type RollingVwapFixedTimePeriod,
  type RollingVwapPoint,
  type RollingVwapStdevMultipliers,
} from './rollingVwap.ts'
import type { CandleInterval, MarketCandle } from './types.ts'
import {
  LINE_CHART_STROKE_STYLES,
  LINE_CHART_STROKE_WIDTHS,
  isLineChartStrokeStyle,
  sanitizeLineChartStrokeStyle,
  type LineChartStrokeStyle,
  type LineChartStrokeWidth,
} from './lineChartStroke.ts'
import {
  MARKET_STYLE_DEFAULTS,
  MARKET_STYLE_OPACITY_PERCENT,
  MARKET_STYLE_ROLLING_BAND_SHADES,
  isMarketStyleHexColor,
  isMarketStyleOpacityPercent,
  marketStyleShade,
  marketStyleColorWithOpacity,
} from './marketStylePalette.ts'

export type RollingVwapBandColors = {
  band1: string
  band2: string
  band3: string
}

/** Independent 0–100 opacity per deviation band. */
export type RollingVwapBandOpacities = {
  band1: number
  band2: number
  band3: number
}

/** Independent stroke style per deviation band (shared `Line` / `Dot` row). */
export type RollingVwapBandLineStyles = {
  band1: RollingVwapLineStyle
  band2: RollingVwapLineStyle
  band3: RollingVwapLineStyle
}

/** Independent stroke width per deviation band (1–4 px). */
export type RollingVwapBandLineWidths = {
  band1: RollingVwapLineWidth
  band2: RollingVwapLineWidth
  band3: RollingVwapLineWidth
}

/** Independent Background color per band pair (not per upper/lower outline). */
export type RollingVwapBandFillColors = {
  band1: string
  band2: string
  band3: string
}

/** Independent 0–100 Background opacity per band pair. */
export type RollingVwapBandFillOpacities = {
  band1: number
  band2: number
  band3: number
}

export const ROLLING_VWAP_LINE_WIDTHS = LINE_CHART_STROKE_WIDTHS

export type RollingVwapLineWidth = LineChartStrokeWidth

export const DEFAULT_ROLLING_VWAP_LINE_WIDTH: RollingVwapLineWidth = 1

export const DEFAULT_ROLLING_VWAP_LINE_COLOR = MARKET_STYLE_DEFAULTS.primaryLine.color

export const DEFAULT_ROLLING_VWAP_LINE_OPACITY = MARKET_STYLE_DEFAULTS.primaryLine.opacityPercent

/** Shared selectable line styles (`Line` = solid, `Dot` = dotted). */
export const ROLLING_VWAP_LINE_STYLES = LINE_CHART_STROKE_STYLES

export type RollingVwapLineStyle = LineChartStrokeStyle

export const DEFAULT_ROLLING_VWAP_LINE_STYLE: RollingVwapLineStyle = 'solid'

/**
 * Shared fill color from the palette fill role, with a lower Rolling-VWAP-only
 * opacity: bands 1–3 are nested, so three 15% fills compound to ~39% in the
 * innermost region instead of the ~58% a 25% role default would produce.
 */
export const DEFAULT_ROLLING_VWAP_FILL_COLOR = MARKET_STYLE_DEFAULTS.fill.color
export const DEFAULT_ROLLING_VWAP_FILL_OPACITY = 15

/** Shared default style for every deviation band until the user picks another. */
export const DEFAULT_ROLLING_VWAP_BAND_LINE_STYLE: RollingVwapLineStyle =
  DEFAULT_ROLLING_VWAP_LINE_STYLE

const ROLLING_VWAP_LINE_WIDTH_SET = new Set<number>(ROLLING_VWAP_LINE_WIDTHS)

export function isRollingVwapLineWidth(value: unknown): value is RollingVwapLineWidth {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    ROLLING_VWAP_LINE_WIDTH_SET.has(value)
  )
}

/** True only for currently selectable styles (`solid`, `dotted`). */
export function isRollingVwapLineStyle(value: unknown): value is RollingVwapLineStyle {
  return isLineChartStrokeStyle(value)
}

/** Shared 0–100 opacity percentage guard. */
export const isRollingVwapLineOpacity = isMarketStyleOpacityPercent

/** Converts persisted hex + opacity percent to a color string for Lightweight Charts. */
export function rollingVwapCenterLineRgbaColor(lineColor: string, lineOpacity: number): string {
  return marketStyleColorWithOpacity(lineColor, lineOpacity)
}

export type RollingVwapSettings = {
  fixedTimePeriod: RollingVwapFixedTimePeriod
  minBars: number
  /** Selects which of `multipliers` / `bandPercentages` positions the bands. */
  bandType: RollingVwapBandType
  /** Standard-deviation band offsets. Kept while percentage mode is active. */
  multipliers: RollingVwapStdevMultipliers
  /** Percentage-of-VWAP band offsets. Kept while standard-deviation mode is active. */
  bandPercentages: RollingVwapBandPercentages
  bandColors: RollingVwapBandColors
  bandOpacities: RollingVwapBandOpacities
  bandLineStyles: RollingVwapBandLineStyles
  /** Independent width per deviation band; the center line keeps `lineWidth`. */
  bandLineWidths: RollingVwapBandLineWidths
  /** Independent Background color per band pair. */
  bandFillColors: RollingVwapBandFillColors
  /** Independent Background opacity (0–100) per band pair. */
  bandFillOpacities: RollingVwapBandFillOpacities
  /**
   * Legacy shared fill color. Retained only as the fallback seed for a missing
   * or invalid per-band Background field; it never overrides an explicit band
   * value and is not rendered on its own any more.
   */
  fillColor: string
  /** Legacy shared fill opacity, retained as the same fallback seed. */
  fillOpacity: number
  lineWidth: RollingVwapLineWidth
  lineColor: string
  lineOpacity: number
  lineStyle: RollingVwapLineStyle
}

const DEFAULT_BAND_COLORS: RollingVwapBandColors = {
  band1: marketStyleShade(MARKET_STYLE_ROLLING_BAND_SHADES, 0),
  band2: marketStyleShade(MARKET_STYLE_ROLLING_BAND_SHADES, 1),
  band3: marketStyleShade(MARKET_STYLE_ROLLING_BAND_SHADES, 2),
}

const DEFAULT_BAND_OPACITIES: RollingVwapBandOpacities = {
  band1: MARKET_STYLE_OPACITY_PERCENT.secondary,
  band2: MARKET_STYLE_OPACITY_PERCENT.secondary,
  band3: MARKET_STYLE_OPACITY_PERCENT.secondary,
}

const DEFAULT_BAND_LINE_STYLES: RollingVwapBandLineStyles = {
  band1: DEFAULT_ROLLING_VWAP_BAND_LINE_STYLE,
  band2: DEFAULT_ROLLING_VWAP_BAND_LINE_STYLE,
  band3: DEFAULT_ROLLING_VWAP_BAND_LINE_STYLE,
}

const DEFAULT_BAND_LINE_WIDTHS: RollingVwapBandLineWidths = {
  band1: DEFAULT_ROLLING_VWAP_LINE_WIDTH,
  band2: DEFAULT_ROLLING_VWAP_LINE_WIDTH,
  band3: DEFAULT_ROLLING_VWAP_LINE_WIDTH,
}

/**
 * The default appearance before this task is one shared Background across the
 * three pairs, so every seeded per-band Background starts from the same color
 * and opacity. Nested fills still compound exactly as before.
 */
const DEFAULT_BAND_FILL_COLORS: RollingVwapBandFillColors = {
  band1: DEFAULT_ROLLING_VWAP_FILL_COLOR,
  band2: DEFAULT_ROLLING_VWAP_FILL_COLOR,
  band3: DEFAULT_ROLLING_VWAP_FILL_COLOR,
}

const DEFAULT_BAND_FILL_OPACITIES: RollingVwapBandFillOpacities = {
  band1: DEFAULT_ROLLING_VWAP_FILL_OPACITY,
  band2: DEFAULT_ROLLING_VWAP_FILL_OPACITY,
  band3: DEFAULT_ROLLING_VWAP_FILL_OPACITY,
}

/** Kept for existing call sites; delegates to the shared palette hex guard. */
export const isRollingVwapHexColor = isMarketStyleHexColor

function sanitizeBandColors(value: unknown, defaults: RollingVwapBandColors): RollingVwapBandColors {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: isMarketStyleHexColor(record.band1) ? record.band1 : defaults.band1,
    band2: isMarketStyleHexColor(record.band2) ? record.band2 : defaults.band2,
    band3: isMarketStyleHexColor(record.band3) ? record.band3 : defaults.band3,
  }
}

function sanitizeBandOpacities(
  value: unknown,
  defaults: RollingVwapBandOpacities,
): RollingVwapBandOpacities {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: isMarketStyleOpacityPercent(record.band1) ? record.band1 : defaults.band1,
    band2: isMarketStyleOpacityPercent(record.band2) ? record.band2 : defaults.band2,
    band3: isMarketStyleOpacityPercent(record.band3) ? record.band3 : defaults.band3,
  }
}

function sanitizeBandLineStyles(
  value: unknown,
  defaults: RollingVwapBandLineStyles,
): RollingVwapBandLineStyles {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: sanitizeLineChartStrokeStyle(record.band1) ?? defaults.band1,
    band2: sanitizeLineChartStrokeStyle(record.band2) ?? defaults.band2,
    band3: sanitizeLineChartStrokeStyle(record.band3) ?? defaults.band3,
  }
}

function sanitizeBandFillColors(
  value: unknown,
  defaults: RollingVwapBandFillColors,
): RollingVwapBandFillColors {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: isMarketStyleHexColor(record.band1) ? record.band1 : defaults.band1,
    band2: isMarketStyleHexColor(record.band2) ? record.band2 : defaults.band2,
    band3: isMarketStyleHexColor(record.band3) ? record.band3 : defaults.band3,
  }
}

function sanitizeBandFillOpacities(
  value: unknown,
  defaults: RollingVwapBandFillOpacities,
): RollingVwapBandFillOpacities {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: isMarketStyleOpacityPercent(record.band1) ? record.band1 : defaults.band1,
    band2: isMarketStyleOpacityPercent(record.band2) ? record.band2 : defaults.band2,
    band3: isMarketStyleOpacityPercent(record.band3) ? record.band3 : defaults.band3,
  }
}

function sanitizeBandLineWidths(
  value: unknown,
  defaults: RollingVwapBandLineWidths,
): RollingVwapBandLineWidths {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    band1: isRollingVwapLineWidth(record.band1) ? record.band1 : defaults.band1,
    band2: isRollingVwapLineWidth(record.band2) ? record.band2 : defaults.band2,
    band3: isRollingVwapLineWidth(record.band3) ? record.band3 : defaults.band3,
  }
}

/** Fresh defaults (Pine Rolling VWAP inputs). Not a shared mutable singleton. */
export function createDefaultRollingVwapSettings(): RollingVwapSettings {
  return {
    fixedTimePeriod: { ...DEFAULT_ROLLING_VWAP_FIXED_TIME_PERIOD },
    minBars: DEFAULT_ROLLING_VWAP_MIN_BARS,
    bandType: DEFAULT_ROLLING_VWAP_BAND_TYPE,
    multipliers: { ...DEFAULT_ROLLING_VWAP_STDEV_MULTIPLIERS },
    bandPercentages: { ...DEFAULT_ROLLING_VWAP_BAND_PERCENTAGES },
    bandColors: { ...DEFAULT_BAND_COLORS },
    bandOpacities: { ...DEFAULT_BAND_OPACITIES },
    bandLineStyles: { ...DEFAULT_BAND_LINE_STYLES },
    bandLineWidths: { ...DEFAULT_BAND_LINE_WIDTHS },
    bandFillColors: { ...DEFAULT_BAND_FILL_COLORS },
    bandFillOpacities: { ...DEFAULT_BAND_FILL_OPACITIES },
    fillColor: DEFAULT_ROLLING_VWAP_FILL_COLOR,
    fillOpacity: DEFAULT_ROLLING_VWAP_FILL_OPACITY,
    lineWidth: DEFAULT_ROLLING_VWAP_LINE_WIDTH,
    lineColor: DEFAULT_ROLLING_VWAP_LINE_COLOR,
    lineOpacity: DEFAULT_ROLLING_VWAP_LINE_OPACITY,
    lineStyle: DEFAULT_ROLLING_VWAP_LINE_STYLE,
  }
}

export const DEFAULT_ROLLING_VWAP_BAND_COLORS: RollingVwapBandColors = { ...DEFAULT_BAND_COLORS }
export const DEFAULT_ROLLING_VWAP_BAND_OPACITIES: RollingVwapBandOpacities = {
  ...DEFAULT_BAND_OPACITIES,
}
export const DEFAULT_ROLLING_VWAP_BAND_LINE_STYLES: RollingVwapBandLineStyles = {
  ...DEFAULT_BAND_LINE_STYLES,
}
export const DEFAULT_ROLLING_VWAP_BAND_LINE_WIDTHS: RollingVwapBandLineWidths = {
  ...DEFAULT_BAND_LINE_WIDTHS,
}
export const DEFAULT_ROLLING_VWAP_BAND_FILL_COLORS: RollingVwapBandFillColors = {
  ...DEFAULT_BAND_FILL_COLORS,
}
export const DEFAULT_ROLLING_VWAP_BAND_FILL_OPACITIES: RollingVwapBandFillOpacities = {
  ...DEFAULT_BAND_FILL_OPACITIES,
}

/** One resolved CSS color (hex + opacity) per band-pair Background. */
export type RollingVwapBandFills = {
  band1: string
  band2: string
  band3: string
}

/**
 * Rolling VWAP band-pair Background resolution.
 *
 * Each pair resolves its own explicit color + opacity. A missing or invalid
 * per-band field uses the legacy shared `fillColor` / `fillOpacity` value, and
 * only when that is invalid too the Rolling VWAP fill default. That makes a
 * pre-extension record render exactly the old shared fill without an eager
 * storage rewrite, while an explicit per-band Background always wins.
 */
export function resolveRollingVwapBandFillStyles(
  settings: Partial<
    Pick<
      RollingVwapSettings,
      'bandFillColors' | 'bandFillOpacities' | 'fillColor' | 'fillOpacity'
    >
  >,
): RollingVwapBandFills {
  const legacyColor = isMarketStyleHexColor(settings.fillColor)
    ? settings.fillColor
    : DEFAULT_ROLLING_VWAP_FILL_COLOR
  const legacyOpacityPercent = isMarketStyleOpacityPercent(settings.fillOpacity)
    ? settings.fillOpacity
    : DEFAULT_ROLLING_VWAP_FILL_OPACITY
  const fills = {} as RollingVwapBandFills
  for (const band of ['band1', 'band2', 'band3'] as const) {
    const explicitColor = settings.bandFillColors?.[band]
    const color = isMarketStyleHexColor(explicitColor) ? explicitColor : legacyColor
    const explicitOpacity = settings.bandFillOpacities?.[band]
    const opacityPercent = isMarketStyleOpacityPercent(explicitOpacity)
      ? explicitOpacity
      : legacyOpacityPercent
    fills[band] = marketStyleColorWithOpacity(color, opacityPercent)
  }
  return fills
}

/** Per-band-pair offset distance for the instance's selected band type. */
export type RollingVwapBandDistances = {
  band1: number
  band2: number
  band3: number
}

/**
 * The distances that actually position the three band pairs right now. The
 * inactive mode's own values are never read here, so a zero distance hides that
 * pair even when the other mode still holds a non-zero value.
 */
export function resolveRollingVwapBandDistances(
  settings: Pick<RollingVwapSettings, 'bandType' | 'multipliers' | 'bandPercentages'>,
): RollingVwapBandDistances {
  if (settings.bandType === 'percentage') {
    const { band1, band2, band3 } = settings.bandPercentages
    return { band1, band2, band3 }
  }
  return {
    band1: settings.multipliers.multiplier1,
    band2: settings.multipliers.multiplier2,
    band3: settings.multipliers.multiplier3,
  }
}

/**
 * Draft/save helper for the band type selector: switches the active offset
 * definition and leaves both parameter sets untouched, so the dialog and a
 * later Save keep the other mode's values.
 */
export function withRollingVwapBandType(
  settings: RollingVwapSettings,
  bandType: RollingVwapBandType,
): RollingVwapSettings {
  return sanitizeRollingVwapSettings({
    ...settings,
    bandType: sanitizeRollingVwapBandType(bandType, settings.bandType),
  })
}

export function computeRollingVwapPointsForSettings(
  candles: readonly MarketCandle[],
  interval: CandleInterval,
  settings: RollingVwapSettings,
): RollingVwapPoint[] {
  return computeRollingVwapForInterval(candles, interval, settings.fixedTimePeriod, {
    minBars: settings.minBars,
    bandType: settings.bandType,
    multipliers: settings.multipliers,
    percentages: settings.bandPercentages,
  })
}

export function sanitizeRollingVwapSettings(value: unknown): RollingVwapSettings {
  const defaults = createDefaultRollingVwapSettings()
  if (!value || typeof value !== 'object') {
    return defaults
  }
  const record = value as Record<string, unknown>
  // Legacy shared fill values seed every missing/invalid per-band Background;
  // an explicit band field never reads them again after this point.
  const fillSeedColor = isMarketStyleHexColor(record.fillColor)
    ? record.fillColor
    : defaults.fillColor
  const fillSeedOpacity = isMarketStyleOpacityPercent(record.fillOpacity)
    ? record.fillOpacity
    : defaults.fillOpacity
  const bandFillColorDefaults: RollingVwapBandFillColors = {
    band1: fillSeedColor,
    band2: fillSeedColor,
    band3: fillSeedColor,
  }
  const bandFillOpacityDefaults: RollingVwapBandFillOpacities = {
    band1: fillSeedOpacity,
    band2: fillSeedOpacity,
    band3: fillSeedOpacity,
  }
  const lineWidth = isRollingVwapLineWidth(record.lineWidth)
    ? record.lineWidth
    : defaults.lineWidth
  // No migration: an instance stored before per-band widths existed inherits
  // its own center-line width instead of resetting every band to the default.
  const bandLineWidthDefaults: RollingVwapBandLineWidths = {
    band1: lineWidth,
    band2: lineWidth,
    band3: lineWidth,
  }
  return {
    fixedTimePeriod: sanitizeRollingVwapFixedTimePeriod(record.fixedTimePeriod, defaults.fixedTimePeriod),
    minBars: isRollingVwapMinBars(record.minBars) ? record.minBars : defaults.minBars,
    bandType: sanitizeRollingVwapBandType(record.bandType, defaults.bandType),
    multipliers: sanitizeRollingVwapStdevMultipliers(record.multipliers, defaults.multipliers),
    // Missing values stay at the hidden 0 default: a legacy instance keeps its
    // standard-deviation bands instead of gaining percentage bands.
    bandPercentages: sanitizeRollingVwapBandPercentages(
      record.bandPercentages,
      defaults.bandPercentages,
    ),
    bandColors: sanitizeBandColors(record.bandColors, defaults.bandColors),
    bandOpacities: sanitizeBandOpacities(record.bandOpacities, defaults.bandOpacities),
    bandLineStyles: sanitizeBandLineStyles(record.bandLineStyles, defaults.bandLineStyles),
    bandLineWidths: sanitizeBandLineWidths(record.bandLineWidths, bandLineWidthDefaults),
    bandFillColors: sanitizeBandFillColors(record.bandFillColors, bandFillColorDefaults),
    bandFillOpacities: sanitizeBandFillOpacities(
      record.bandFillOpacities,
      bandFillOpacityDefaults,
    ),
    fillColor: fillSeedColor,
    fillOpacity: fillSeedOpacity,
    lineWidth,
    lineColor: isRollingVwapHexColor(record.lineColor) ? record.lineColor : defaults.lineColor,
    lineOpacity: isRollingVwapLineOpacity(record.lineOpacity)
      ? record.lineOpacity
      : defaults.lineOpacity,
    lineStyle: sanitizeLineChartStrokeStyle(record.lineStyle) ?? defaults.lineStyle,
  }
}
