import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts'
import { frvpDefaultDrawStyle, frvpDrawStyleForInstance } from './frvpInstanceLineStyles.ts'
import {
  buildFixedRangeVolumeProfileDrawModels,
  type FixedRangeVolumeProfileInstanceDrawModel,
} from './fixedRangeVolumeProfileRenderGeometry.ts'
import { buildFixedRangeVolumeProfileTimeCoordinateResolvers } from './fixedRangeVolumeProfileTimeCoordinates.ts'
import type { ChartObjectSettingsTarget } from './chartObjectSettingsTypes.ts'
import type { ChartPaneElementRole } from './chartPaneRoles.ts'
import { hitTestLineSeriesAtPane } from './chartObjectSeriesLineHit.ts'
import {
  isIndicatorSupportedOnExchange,
  isIndicatorSupportedOnInterval,
  MARKET_INDICATOR_IDS,
  shouldShowVwapIndicatorSeries,
  type MarketIndicatorId,
  type VwapContextLevel,
} from './indicators.ts'
import {
  PRICE_LEVEL_KIND_INDICATOR,
  type PriceLevelKind,
} from './priceLevelsKind.ts'
import type { LiquidationLevelsIndex } from './liquidationLevelsIndex.ts'
import {
  hitTestLiquidationLevelsProfile,
} from './liquidationLevelsProfileGeometry.ts'
import { resolveLiquidationLevelsPaneProfile } from './liquidationLevelsSeriesPrimitive.ts'
import type { LiquidationLevelsSettings } from './liquidationLevelsSettings.ts'
import type { ChartSeriesBundle } from './applyChartLiveCandle.ts'
import type { SessionVwapLineSeriesBundle } from './sessionVwapChartSeries.ts'
import type { FixedRangeVolumeProfileInstance } from './fixedRangeVolumeProfileInstances.ts'
import type { FixedRangeVolumeProfileRuntimeSnapshot } from './fixedRangeVolumeProfileRuntimeTypes.ts'
import {
  buildFixedRangeVolumeProfileReadyRuntime,
  resolveFixedRangeVolumeProfileDisplayIdentityTimes,
} from './fixedRangeVolumeProfileRuntimeIdentity.ts'
import type { AnchoredVwapInstance } from './anchoredVwapInstances.ts'
import { isAnchoredVwapInstanceHidden } from './anchoredVwapInstances.ts'
import type { RollingVwapInstance } from './rollingVwapInstances.ts'
import type { CandleInterval, MarketExchange } from './types.ts'
import {
  lineHitAtPanePoint,
  preferDrawingPointerTarget,
  rectangleHitAtPanePoint,
} from './drawingPointerArbitration.ts'
import { isAnchoredVwapDrawingBlockingPeerTools } from './anchoredVwapDrawingInteraction.ts'
import type { AnchoredVwapDrawingInteractionState } from './anchoredVwapDrawingInteraction.ts'
import type { LineInteractionState } from './lineInteraction.ts'
import type { LineInstance } from './lineInstances.ts'
import type { RectangleInteractionState } from './rectangleInteraction.ts'
import type { RectangleInstance } from './rectangleInstances.ts'
import {
  isFixedRangeVolumeProfileToolActive,
  type FixedRangeVolumeProfileInteractionState,
} from './fixedRangeVolumeProfileInteraction.ts'

const FRVP_HIT_TOLERANCE_PX = 4

export type ChartObjectSettingsHitTestContext = {
  chart: IChartApi
  series: ISeriesApi<SeriesType, Time>
  /** Pane the pointer event came from; drawings only live on the candle pane. */
  paneRole?: ChartPaneElementRole
  paneX: number
  paneY: number
  interval: CandleInterval
  intervalDurationSeconds: number
  lastBarUnixTime: number | null
  activeIndicators: readonly MarketIndicatorId[]
  loadedVwapLevel: VwapContextLevel | null
  loadedVwapInterval: CandleInterval | null
  bundle: ChartSeriesBundle
  rectangleInteraction: RectangleInteractionState
  lineInteraction: LineInteractionState
  anchoredVwapDrawingInteraction: AnchoredVwapDrawingInteractionState
  fixedRangeVolumeProfileInteraction: FixedRangeVolumeProfileInteractionState
  rectangleInstances: readonly RectangleInstance[]
  lineInstances: readonly LineInstance[]
  fixedRangeVolumeProfileInstances: readonly FixedRangeVolumeProfileInstance[]
  fixedRangeVolumeProfileRuntime: FixedRangeVolumeProfileRuntimeSnapshot
  rollingVwapInstances: readonly RollingVwapInstance[]
  anchoredVwapInstances: readonly AnchoredVwapInstance[]
  /**
   * Live price-level profiles this panel can hit-test, in the caller's hit
   * priority order (top-most profile first). Absent means "no profile".
   */
  priceLevels?: readonly PriceLevelHitTarget[] | null
}

/** One enabled price-level profile the chart-object hit test may resolve. */
export interface PriceLevelHitTarget {
  kind: PriceLevelKind
  enabled: boolean
  exchange: MarketExchange
  settings: LiquidationLevelsSettings
  index: LiquidationLevelsIndex
}

function chartObjectSettingsHitTestBlocked(ctx: ChartObjectSettingsHitTestContext): boolean {
  if (ctx.rectangleInteraction.phase !== 'inactive') return true
  if (ctx.lineInteraction.phase !== 'inactive') return true
  if (isAnchoredVwapDrawingBlockingPeerTools(ctx.anchoredVwapDrawingInteraction)) return true
  if (isFixedRangeVolumeProfileToolActive(ctx.fixedRangeVolumeProfileInteraction)) return true
  if (ctx.fixedRangeVolumeProfileInteraction.phase === 'resizing') return true
  return false
}

function hitTestFixedRangeVolumeProfileModel(
  model: FixedRangeVolumeProfileInstanceDrawModel,
  paneX: number,
  paneY: number,
  tolerancePx: number,
): boolean {
  if (paneX < model.rangeLeft - tolerancePx || paneX > model.rangeRight + tolerancePx) {
    return false
  }

  for (const row of model.rows) {
    if (paneY < row.top - tolerancePx || paneY > row.bottom + tolerancePx) continue
    const barRight = row.left + row.totalWidth
    if (paneX >= row.left - tolerancePx && paneX <= barRight + tolerancePx) {
      return true
    }
  }

  for (const line of model.lines) {
    if (Math.abs(paneY - line.y) > tolerancePx) continue
    if (paneX >= line.x1 - tolerancePx && paneX <= line.x2 + tolerancePx) {
      return true
    }
  }

  return false
}

function hitTestFixedRangeVolumeProfiles(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  const timeScale = ctx.chart.timeScale()
  const barSpacing = timeScale.options().barSpacing
  const { fromTimeToCoordinate, toTimeToCoordinate } =
    buildFixedRangeVolumeProfileTimeCoordinateResolvers(
      ctx.chart,
      ctx.lastBarUnixTime,
      ctx.intervalDurationSeconds,
    )
  const instanceById = new Map(ctx.fixedRangeVolumeProfileInstances.map((item) => [item.id, item]))
  const models = buildFixedRangeVolumeProfileDrawModels({
    instances: ctx.fixedRangeVolumeProfileInstances,
    selectedId: ctx.fixedRangeVolumeProfileInteraction.selectedId,
    readyById: buildFixedRangeVolumeProfileReadyRuntime(
      ctx.fixedRangeVolumeProfileInstances,
      ctx.fixedRangeVolumeProfileRuntime,
      (instance) =>
        resolveFixedRangeVolumeProfileDisplayIdentityTimes(
          instance,
          ctx.fixedRangeVolumeProfileInteraction,
        ),
    ),
    fromTimeToCoordinate,
    toTimeToCoordinate,
    barSpacing,
    priceToY: (price) => ctx.series.priceToCoordinate(price),
    liveRightEdge: ctx.lastBarUnixTime,
    styleForInstance: (instanceId) => {
      const instance = instanceById.get(instanceId)
      return instance ? frvpDrawStyleForInstance(instance) : frvpDefaultDrawStyle()
    },
  })

  for (let index = models.length - 1; index >= 0; index -= 1) {
    const model = models[index]
    if (hitTestFixedRangeVolumeProfileModel(model, ctx.paneX, ctx.paneY, FRVP_HIT_TOLERANCE_PX)) {
      return { kind: 'fixed-range-volume-profile', instanceId: model.instanceId }
    }
  }
  return null
}

function singletonVwapSeriesBundle(
  bundle: ChartSeriesBundle,
  indicatorId: MarketIndicatorId,
): SessionVwapLineSeriesBundle<string> | null {
  switch (indicatorId) {
    case 'daily-vwap':
      return bundle.dailyVwap
    case 'weekly-vwap':
      return bundle.weeklyVwap
    case 'monthly-vwap':
      return bundle.monthlyVwap
    case 'quarterly-vwap':
      return bundle.quarterlyVwap
    case 'yearly-vwap':
      return bundle.yearlyVwap
    default:
      return null
  }
}

function hitTestAnchoredVwapDrawingInstances(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  for (let index = ctx.anchoredVwapInstances.length - 1; index >= 0; index -= 1) {
    const instance = ctx.anchoredVwapInstances[index]
    if (isAnchoredVwapInstanceHidden(instance)) continue
    const chartBundle = ctx.bundle.anchoredVwaps.get(instance.id)
    if (!chartBundle) continue
    for (const series of chartBundle.ordered) {
      if (hitTestLineSeriesAtPane(ctx.chart, series, ctx.paneX, ctx.paneY)) {
        return { kind: 'anchored-vwap', instanceId: instance.id }
      }
    }
  }
  return null
}

function hitTestRollingVwapInstances(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  for (let index = ctx.rollingVwapInstances.length - 1; index >= 0; index -= 1) {
    const instance = ctx.rollingVwapInstances[index]
    if (!instance.enabled) continue
    const chartBundle = ctx.bundle.rollingVwaps.get(instance.id)
    if (!chartBundle) continue
    // Keep the pre-#262 precedence: the native centre line wins over a band
    // outline that happens to pass through the same point.
    if (hitTestLineSeriesAtPane(ctx.chart, chartBundle.center, ctx.paneX, ctx.paneY)) {
      return { kind: 'rolling-vwap', instanceId: instance.id, part: 'center' }
    }
    // Band parts resolve through the primitive's official hit test, using the
    // same visible-bounded geometry it draws. Hidden/disabled/zero-multiplier
    // bands are absent from that geometry, so they can never be selected.
    const bandHit = chartBundle.bands.hitTestBandAt(ctx.paneX, ctx.paneY)
    if (bandHit !== null) {
      return { kind: 'rolling-vwap', instanceId: instance.id, part: bandHit.band }
    }
  }
  return null
}

function hitTestSingletonMarketIndicators(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  const candidates: Array<{ indicatorId: MarketIndicatorId; series: ISeriesApi<'Line', Time> }> =
    []

  if (ctx.activeIndicators.includes('triple-ema')) {
    ctx.bundle.emas.forEach((series) => {
      candidates.push({ indicatorId: 'triple-ema', series })
    })
  }

  if (ctx.activeIndicators.includes('dual-ema')) {
    candidates.push({ indicatorId: 'dual-ema', series: ctx.bundle.ema100 })
    candidates.push({ indicatorId: 'dual-ema', series: ctx.bundle.ema200 })
  }

  for (const indicatorId of MARKET_INDICATOR_IDS) {
    if (indicatorId === 'triple-ema' || indicatorId === 'dual-ema' || indicatorId === 'rolling-vwap') {
      continue
    }
    if (!ctx.activeIndicators.includes(indicatorId)) continue
    if (!isIndicatorSupportedOnInterval(indicatorId, ctx.interval)) continue
    if (
      !shouldShowVwapIndicatorSeries({
        indicatorId,
        indicatorSelected: true,
        interval: ctx.interval,
        loadedLevel: ctx.loadedVwapLevel,
        loadedInterval: ctx.loadedVwapInterval,
      })
    ) {
      continue
    }
    const vwapBundle = singletonVwapSeriesBundle(ctx.bundle, indicatorId)
    if (!vwapBundle) continue
    for (const series of vwapBundle.ordered) {
      candidates.push({ indicatorId, series })
    }
  }

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]
    if (hitTestLineSeriesAtPane(ctx.chart, candidate.series, ctx.paneX, ctx.paneY)) {
      return { kind: 'market-indicator', indicatorId: candidate.indicatorId }
    }
  }

  return null
}

/**
 * Live price-level profile bars on the candle pane (liquidation, stop loss,
 * take profit). The geometry is rebuilt from the current price conversions, so
 * the hit test always matches what each primitive painted after the last pan,
 * zoom, resize or scale change, and the caller's order decides which overlapping
 * profile a pointer resolves (the profile painted on top comes first).
 */
function hitTestPriceLevels(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  const targets = ctx.priceLevels
  if (!targets || targets.length === 0) return null
  for (const target of targets) {
    if (!target.enabled) continue
    const indicatorId = PRICE_LEVEL_KIND_INDICATOR[target.kind]
    if (!isIndicatorSupportedOnExchange(indicatorId, target.exchange)) continue
    if (!isIndicatorSupportedOnInterval(indicatorId, ctx.interval)) continue
    const resolved = resolveLiquidationLevelsPaneProfile({
      chart: ctx.chart,
      series: ctx.series,
      index: target.index,
    })
    if (!resolved) continue
    const hit = hitTestLiquidationLevelsProfile({
      profile: resolved.profile,
      x: ctx.paneX,
      y: ctx.paneY,
      plotWidth: resolved.plotWidth,
      maxWidthPercent: target.settings.maxWidthPercent,
    })
    if (!hit) continue
    return priceLevelSettingsTarget(target.kind)
  }
  return null
}

export function priceLevelSettingsTarget(
  kind: PriceLevelKind,
): Extract<
  ChartObjectSettingsTarget,
  {
    kind:
      | 'liquidation-levels'
      | 'stop-loss-levels'
      | 'take-profit-levels'
  }
> {
  switch (kind) {
    case 'liquidation':
      return { kind: 'liquidation-levels' }
    case 'stop-loss':
      return { kind: 'stop-loss-levels' }
    case 'take-profit':
      return { kind: 'take-profit-levels' }
    default: {
      const unreachable: never = kind
      return unreachable
    }
  }
}

/**
 * Settings target owned by a whole pane instead of a hit-tested object: the RSI
 * pane routes to the existing RSI indicator dialog, the Aggregated Liquidations
 * pane to its panel-scoped settings. Double-clicking these panes opens the same
 * dialog as the header gear. Candles keep the drawing/series hit test below.
 */
export function chartObjectSettingsTargetForPaneRole(
  paneRole: ChartPaneElementRole | null,
  activeIndicators: readonly MarketIndicatorId[],
): ChartObjectSettingsTarget | null {
  if (paneRole === 'rsi') {
    return activeIndicators.includes('rsi')
      ? { kind: 'market-indicator', indicatorId: 'rsi' }
      : null
  }
  if (paneRole === 'aggregated-liquidations') {
    return activeIndicators.includes('aggregated-liquidations')
      ? { kind: 'aggregated-liquidations' }
      : null
  }
  if (paneRole === 'rolling-vwap-distance') {
    return activeIndicators.includes('rolling-vwap-distance')
      ? { kind: 'market-indicator', indicatorId: 'rolling-vwap-distance' }
      : null
  }
  return null
}

export function hitTestChartObjectSettingsTarget(
  ctx: ChartObjectSettingsHitTestContext,
): ChartObjectSettingsTarget | null {
  if (chartObjectSettingsHitTestBlocked(ctx)) return null

  const paneTarget = chartObjectSettingsTargetForPaneRole(
    ctx.paneRole ?? null,
    ctx.activeIndicators,
  )
  if (paneTarget) return paneTarget
  // Non-candle panes host no drawings; their own pane target is the only setting.
  if (ctx.paneRole !== undefined && ctx.paneRole !== 'candle') return null

  const paneHitArgs = {
    chart: ctx.chart,
    series: ctx.series,
    paneX: ctx.paneX,
    paneY: ctx.paneY,
    intervalDurationSeconds: ctx.intervalDurationSeconds,
    lastBarUnixTime: ctx.lastBarUnixTime,
  }

  const lineHit = lineHitAtPanePoint({
    ...paneHitArgs,
    instances: ctx.lineInstances,
    selectedId: ctx.lineInteraction.selectedId,
  })
  const rectangleHit = rectangleHitAtPanePoint({
    ...paneHitArgs,
    instances: ctx.rectangleInstances,
    selectedId: ctx.rectangleInteraction.selectedId,
  })
  const preferredDrawing = preferDrawingPointerTarget(lineHit, rectangleHit)
  if (preferredDrawing === 'line' && lineHit) {
    return { kind: 'line', instanceId: lineHit.instanceId }
  }
  if (preferredDrawing === 'rectangle' && rectangleHit) {
    return { kind: 'rectangle', instanceId: rectangleHit.instanceId }
  }

  const priceLevels = hitTestPriceLevels(ctx)
  if (priceLevels) return priceLevels

  const frvp = hitTestFixedRangeVolumeProfiles(ctx)
  if (frvp) return frvp

  const rolling = hitTestRollingVwapInstances(ctx)
  if (rolling) return rolling

  const anchored = hitTestAnchoredVwapDrawingInstances(ctx)
  if (anchored) return anchored

  return hitTestSingletonMarketIndicators(ctx)
}
