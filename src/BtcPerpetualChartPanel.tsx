import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts'
import { useMarketWidgetSettings } from '@/hooks/useMarketWidgetSettings'
import { nextLiveRefreshDelayMs } from '@/lib/liveRefresh'
import { cn } from '@/lib/utils'
import {
  applyChartHistorySeries,
  hydratePlannedChartIndicatorSeries,
  resetChartIndicatorSeriesApplication,
  retainPlannedChartIndicatorSeries,
} from '@/market/applyChartHistorySeries'
import { applyChartLiveCandle, type ChartSeriesBundle } from '@/market/applyChartLiveCandle'
import { resolveChartIndicatorSeriesPlan } from '@/market/chartIndicatorSeriesPlan'
import { type CandleColors } from '@/market/candleColors'
import { useCandleColors } from '@/market/useCandleColors'
import {
  btcPerpetualCandleSeriesColorOptions,
  btcPerpetualCandleSeriesCreateOptions,
} from '@/market/btcPerpetualCandleSeriesOptions'
import { btcPerpetualCurrentPriceLineOptions } from '@/market/btcPerpetualCurrentPriceLineOptions'
import {
  countPrependedCandles,
  fetchBtcPerpKlinesForContextLevel,
  mergeVwapContextCandles,
  shiftVisibleLogicalRange,
  shouldApplyVwapContextResponse,
  vwapContextLevelSatisfiesLoaded,
} from '@/market/btcPerpetualVwapContext'
import {
  cancelActiveVwapContextRequest,
  finalizeOwnedVwapContextRequest,
  isVwapContextAbortError,
  releaseOwnedVwapContextRequest,
} from '@/market/btcPerpetualVwapContextRequest'
import { hideAllAnchoredVwapSeries, syncVwapSeriesVisibility } from '@/market/btcPerpetualChartVwapSync'
import {
  applyEmaIndicatorSeriesVisibility,
  getEmaIndicatorSeriesVisibility,
} from '@/market/chartEmaIndicatorVisibility'
import {
  applyDefaultMarketChartPresentation,
  applySavedVisibleTimeRange,
  captureMarketChartViewport,
  restoreMarketChartViewport,
  savedVisibleTimeRangeIsRestorable,
} from '@/market/marketChartViewport'
import { loadOlderHistoryUntilVisibleFrom } from '@/market/btcPerpetualViewportHistory'
import {
  loadWidgetMarketChartViewport,
  saveWidgetMarketChartViewport,
} from '@/marketChartViewportStorage'
import {
  createInfiniteHistoryState,
  loadOlderBtcPerpHistory,
  maybeRequestOlderBtcPerpHistory,
  resetInfiniteHistoryState,
} from '@/market/btcPerpetualInfiniteHistory'
import {
  describeIndicatorHistoryStatus,
  evaluateIndicatorHistoryPlan,
  resolveIndicatorHistoryPlan,
} from '@/market/indicatorHistoryRequirements'
import { preloadIndicatorHistory } from '@/market/indicatorHistoryPreload'
import {
  clearDailyVwapLineSeriesData,
  createDailyVwapLineSeries,
} from '@/market/dailyVwapChartSeries'
import {
  clearMonthlyVwapLineSeriesData,
  createMonthlyVwapLineSeries,
} from '@/market/monthlyVwapChartSeries'
import {
  clearQuarterlyVwapLineSeriesData,
  createQuarterlyVwapLineSeries,
} from '@/market/quarterlyVwapChartSeries'
import {
  clearWeeklyVwapLineSeriesData,
  createWeeklyVwapLineSeries,
} from '@/market/weeklyVwapChartSeries'
import {
  clearYearlyVwapLineSeriesData,
  createYearlyVwapLineSeries,
} from '@/market/yearlyVwapChartSeries'
import { RollingVwapSettingsDialog } from '@/market/RollingVwapSettingsDialog'
import { RollingVwapDistanceSettingsDialog } from '@/market/RollingVwapDistanceSettingsDialog'
import {
  rollingVwapDistanceTimeWindowChanged,
  rollingVwapDistanceWindowNotice,
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from '@/market/rollingVwapDistance'
import {
  applyRollingVwapDistanceHistory,
  applyRollingVwapDistanceSettings,
  createRollingVwapDistanceChartPane,
  moveRollingVwapDistancePaneAbove,
  removeRollingVwapDistancePane,
  rollingVwapDistancePaneHeightShare,
} from '@/market/rollingVwapDistanceChartPane'
import { FixedRangeVolumeProfileSettingsDialog } from '@/widgetSettings/FixedRangeVolumeProfileSettingsDialog'
import {
  applyRollingVwapInstanceHistory,
  applyRollingVwapInstanceSettingsToChart,
  clearAllRollingVwapChartInstanceData,
  createEmptyRollingVwapChartInstanceMap,
  reconcileRollingVwapChartBundles,
} from '@/market/rollingVwapChartInstances'
import { applyRollingVwapChartInstancePresentation } from '@/market/rollingVwapChartSeries'
import {
  addDefaultRollingVwapPanelInstance,
  deleteRollingVwapPanelInstance,
  persistRollingVwapPanelInstances,
  saveRollingVwapPanelInstanceSettings,
  toggleRollingVwapPanelInstance,
} from '@/market/rollingVwapInstancePanelActions'
import { bootstrapRollingVwapPanelState } from '@/market/rollingVwapPanelBootstrap'
import {
  findRollingVwapInstance,
  rollingVwapInstanceDisplayLabel,
  updateRollingVwapInstance,
  type RollingVwapInstance,
} from '@/market/rollingVwapInstances'
import {
  loadWidgetMarketIndicatorPresentation,
  saveWidgetMarketIndicatorPresentation,
  type MarketIndicatorPresentation,
} from '@/marketIndicatorPresentationStorage'
import {
  readMarketIndicatorSeriesColors,
  readMarketIndicatorSeriesLineStyles,
  readMarketIndicatorSeriesLineWidths,
  readSessionVwapSeriesStyleInputs,
  type SessionVwapSeriesStyleInputs,
} from '@/market/marketIndicatorSeriesColors'
import { MarketIndicatorStyleDialog } from '@/widgetSettings/MarketIndicatorStyleDialog'
import { usePositionWallet } from '@/market/usePositionWallet'
import { positionWalletSelectionKey } from '@/market/positionWallet'
import {
  getLighterPositionMarkersSnapshot,
  subscribeLighterPositionMarkers,
} from '@/market/lighterFillsStore'
import { MarketPositionMarkerSettingsDialog } from '@/widgetSettings/MarketPositionMarkerSettingsDialog'
import { createDefaultRollingVwapSettings } from '@/market/rollingVwapSettings'
import { saveWidgetRollingVwapInstances } from '@/rollingVwapInstancesStorage'
import {
  loadWidgetAnchoredVwapInstances,
  saveWidgetAnchoredVwapInstances,
} from '@/anchoredVwapInstancesStorage'
import {
  applyAnchoredVwapDrawingInstancesHistory,
  reconcileAnchoredVwapDrawingChartBundles,
  syncAnchoredVwapDrawingInstancesVisibility,
} from '@/market/anchoredVwapDrawingChartInstances'
import {
  attachAnchoredVwapDrawingChartTool,
  type AnchoredVwapDrawingChartToolController,
} from '@/market/anchoredVwapDrawingChartTool'
import {
  armAnchoredVwapDrawingTool,
  cancelAnchoredVwapDrawingInteraction,
  INITIAL_ANCHORED_VWAP_DRAWING_INTERACTION_STATE,
  type AnchoredVwapDrawingInteractionState,
} from '@/market/anchoredVwapDrawingInteraction'
import { attachAnchoredVwapDrawingSeriesPrimitive } from '@/market/anchoredVwapDrawingSeriesPrimitive'
import { AnchoredVwapSettingsDialog } from '@/market/AnchoredVwapSettingsDialog'
import { createDefaultAnchoredVwapDrawingSettings } from '@/market/anchoredVwapDrawingSettings'
import {
  formatAnchoredVwapInstanceLabel,
  sanitizeAnchoredVwapInstances,
  setAnchoredVwapInstanceHidden,
  setAnchoredVwapInstanceLocked,
  updateAnchoredVwapInstancesById,
  type AnchoredVwapInstance,
} from '@/market/anchoredVwapInstances'
import { createEmptyAnchoredVwapDrawingChartInstanceMap } from '@/market/anchoredVwapDrawingChartInstances'
import {
  loadWidgetFixedRangeVolumeProfileInstances,
  saveWidgetFixedRangeVolumeProfileInstances,
} from '@/fixedRangeVolumeProfileInstancesStorage'
import {
  attachFixedRangeVolumeProfileChartTool,
  isFixedRangeVolumeProfileChartInteractionLocked,
  type FixedRangeVolumeProfileChartToolController,
} from '@/market/fixedRangeVolumeProfileChartTool'
import {
  armFixedRangeVolumeProfileTool,
  cancelFixedRangeVolumeProfileInteraction,
  INITIAL_FIXED_RANGE_VP_INTERACTION_STATE,
  resolveFixedRangeVolumeProfileInstancesForDisplay,
  type FixedRangeVolumeProfileInteractionState,
} from '@/market/fixedRangeVolumeProfileInteraction'
import { isAnchoredVwapDrawingBlockingPeerTools } from '@/market/anchoredVwapDrawingInteraction'
import { isLineDrawingBlockingPeerTools } from '@/market/lineInteraction'
import { isRectangleDrawingBlockingPeerTools } from '@/market/rectanglePeerTools'
import {
  sanitizeFixedRangeVolumeProfileInstances,
  setFixedRangeVolumeProfileInstanceExtendRight,
  type FixedRangeVolumeProfileInstance,
} from '@/market/fixedRangeVolumeProfileInstances'
import { useFixedRangeVolumeProfileRuntime } from '@/hooks/useFixedRangeVolumeProfileRuntime'
import { attachFixedRangeVolumeProfileSeriesPrimitive } from '@/market/fixedRangeVolumeProfileSeriesPrimitive'
import type { FixedRangeVolumeProfileRuntimeSnapshot } from '@/market/fixedRangeVolumeProfileRuntimeTypes'
import {
  loadWidgetRectangleInstances,
  saveWidgetRectangleInstances,
} from '@/rectangleInstancesStorage'
import {
  attachRectangleChartTool,
  type RectangleChartToolController,
} from '@/market/rectangleChartTool'
import {
  clearDrawingSelections,
  clearFixedRangeVolumeProfileSelectionForPeerClaim,
  clearLineAndRectangleSelectionForFrvpClaim,
  releaseAnchoredVwapDrawingInteractionForPeerTool,
  releaseFixedRangeVolumeProfileInteractionForPeerTool,
  releaseLineInteractionForPeerTool,
  releaseRectangleInteractionForPeerTool,
  withExclusiveLineSelection,
  withExclusiveRectangleSelection,
} from '@/market/drawingSelection'
import {
  applyRectangleSelection,
  armRectangleTool,
  cancelRectangleInteraction,
  INITIAL_RECTANGLE_INTERACTION_STATE,
  type RectangleInteractionState,
} from '@/market/rectangleInteraction'
import {
  claimRectangleKeyboardPanel,
  isActiveRectangleKeyboardPanel,
  isRectangleKeyboardFocusOnOutsideControl,
} from '@/market/rectangleKeyboardScope'
import {
  sanitizeRectangleInstances,
  setRectangleInstanceFillColor,
  setRectangleInstanceFillOpacity,
  setRectangleInstanceHidden,
  setRectangleInstanceLocked,
  updateRectangleInstancesById,
  type RectangleInstance,
} from '@/market/rectangleInstances'
import { latestCandleUnixTime } from '@/market/rectangleChartTime'
import { attachRectangleSeriesPrimitive } from '@/market/rectangleSeriesPrimitive'
import {
  loadWidgetLineInstances,
  saveWidgetLineInstances,
} from '@/lineInstancesStorage'
import {
  attachLineChartTool,
  type LineChartToolController,
} from '@/market/lineChartTool'
import {
  applyLineSelection,
  armLineTool,
  cancelLineInteraction,
  INITIAL_LINE_INTERACTION_STATE,
  type LineInteractionState,
} from '@/market/lineInteraction'
import type { ChartObjectSettingsTarget } from '@/market/chartObjectSettingsTypes'
import type { LineChartStrokeStyle, LineChartStrokeWidth } from '@/market/lineChartStroke'
import {
  sanitizeLineInstances,
  setLineInstanceHidden,
  setLineInstanceLocked,
  setLineInstanceStrokeColor,
  setLineInstanceStrokeOpacity,
  setLineInstanceStrokeStyle,
  setLineInstanceStrokeWidth,
  updateLineInstancesById,
  type LineInstance,
} from '@/market/lineInstances'
import {
  setFixedRangeVolumeProfileInstanceEnabled,
  setFixedRangeVolumeProfileInstanceLocked,
  updateFixedRangeVolumeProfileInstancesById,
} from '@/market/fixedRangeVolumeProfileInstances'
import {
  setFrvpInstanceLevelLineStyle,
  setFrvpInstanceLevelLineWidth,
  setFrvpInstanceLevelStrokeColor,
  setFrvpInstanceLevelStrokeOpacityPercent,
  type FrvpLevelLineKind,
} from '@/market/frvpInstanceLineStyles'
import {
  setFrvpInstanceHistogramBarHeightPercent,
  setFrvpInstanceHistogramColor,
  setFrvpInstanceHistogramOpacityPercent,
  setFrvpInstanceHistogramWidthPercent,
  type FrvpHistogramDirection,
} from '@/market/frvpHistogramStyles'
import { attachLineSeriesPrimitive } from '@/market/lineSeriesPrimitive'
import { attachChartObjectSettingsPanePointer } from '@/market/chartObjectSettingsPanePointer'
import { isAnyChartDrawingNavigationLocked } from '@/market/chartDrawingInteractionMode'
import { attachRightDragChartScaling } from '@/market/rightDragChartScalingPointer'
import { attachDrawingPaneDeselect } from '@/market/drawingPaneDeselect'
import {
  applyOverlayIndicatorSelection,
  isOverlayIndicatorSelectionRendered,
  overlayIndicatorSelectionHostSeries,
  overlayIndicatorSelectionLineSeries,
  type OverlayIndicatorSelectionTarget,
} from '@/market/overlayIndicatorSelection'
import { attachOverlayIndicatorSelectionHalo } from '@/market/overlayIndicatorSelectionHalo'
import { isEditableKeyboardTarget } from '@/screenNavigationShortcuts'
import { EMA_PERIODS } from '@/market/ema'
import {
  applyMarketIndicatorPresentationToBundle,
  syncWidgetMarketIndicatorPresentations,
} from '@/market/marketIndicatorPresentationApply'
import {
  applyRsiPaneRenderContext,
  applyRsiPaneSettings,
  clearRsiPaneData,
  createRsiChartPane,
  moveRsiPaneAbove,
  removeRsiChartPane,
  rsiPaneHeightShare,
  setRsiPaneHistoryData,
} from '@/market/rsiChartPane'
import { sanitizeRsiSettings, type RsiSettings } from '@/market/rsi'
import {
  loadWidgetRsiSettings,
  saveWidgetRsiSettings,
} from '@/marketRsiSettingsStorage'
import {
  loadWidgetRollingVwapDistanceSettings,
  saveWidgetRollingVwapDistanceSettings,
} from '@/rollingVwapDistanceSettingsStorage'
import {
  isIndicatorSupportedOnExchange,
  isIndicatorSupportedOnInterval,
  requiredVwapContextLevel,
  type MarketIndicatorId,
  type VwapContextLevel,
} from '@/market/indicators'
import {
  bufferStreamCandle,
  mergeHistoryWithStreamBuffer,
} from '@/market/mergeCandleHistoryBuffer'
import { parseMarketCandlePayload } from '@/market/parseMarketCandle'
import { candleIntervalDurationSeconds } from '@/market/candleIntervalDuration'
import {
  AGGREGATED_LIQUIDATIONS_CHANNEL,
  filterAggregatedLiquidationBucketsToCandles,
  parseAggregatedLiquidationEvent,
  type AggregatedLiquidationEvent,
} from '@/market/aggregatedLiquidations'
import {
  AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
  fillAggregatedLiquidationsGap,
} from '@/market/aggregatedLiquidationsHistory'
import {
  AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS,
  buildAggregatedLiquidationsBucketRequest,
  describeAggregatedLiquidationsBucketError,
  describeAggregatedLiquidationsBucketNotice,
  fetchAggregatedLiquidationsBuckets,
  nextAggregatedLiquidationsBucketsAfterError,
  type AggregatedLiquidationsBucketsState,
} from '@/market/aggregatedLiquidationsBuckets'
import {
  createAggregatedLiquidationsChartOverlay,
  type AggregatedLiquidationsChartOverlay,
} from '@/market/aggregatedLiquidationsChartSeries'
import { aggregatedLiquidationsPaneLabel } from '@/market/aggregatedLiquidationsPaneLabel'
import {
  type AggregatedLiquidationsSettings,
  type AggregatedLiquidationsSource,
} from '@/market/aggregatedLiquidationsSettings'
import { PANE_STATUS_LABEL_REFRESH_MS } from '@/market/paneStatusLabel'
import { AggregatedLiquidationsSettingsDialog } from '@/market/AggregatedLiquidationsSettingsDialog'
import { LiquidationEventMarksSettingsDialog } from '@/market/LiquidationEventMarksSettingsDialog'
import { PriceLevelsSettingsDialog } from '@/market/PriceLevelsSettingsDialog'
import {
  liquidationLevelsFeed,
  subscribeLiquidationLevelsData,
  subscribeLiquidationLevelsStatus,
  type LiquidationLevelsFeedStatus,
} from '@/market/liquidationLevelsFeed'
import { tpslLevelsFeed, type TpslFeedStatus } from '@/market/tpslLevelsFeed'
import type { LiquidationLevelsIndex } from '@/market/liquidationLevelsIndex'
import {
  EMPTY_TPSL_ROW_DETAIL,
  summarizeTpslRowOrders,
  tpslRowDetailLines,
  type TpslRowDetail,
} from '@/market/priceLevelsRowDetail'
import {
  liquidationLevelsMaxBarWidthPx,
  liquidationLevelsRowPriceBand,
  hitTestLiquidationLevelsProfile,
} from '@/market/liquidationLevelsProfileGeometry'
import {
  formatLiquidationLevelsCumulativeUsd,
  formatLiquidationLevelsSymmetricPercent,
  resolveLiquidationLevelsSymmetricReadout,
  type LiquidationLevelsSymmetricReadout,
} from '@/market/liquidationLevelsCumulative'
import {
  attachLiquidationLevelsSeriesPrimitive,
  priceLevelStatusLabel,
  resolveLiquidationLevelsPaneProfile,
  resolveLiquidationLevelsPlotWidth,
  type LiquidationLevelsStatusLabel,
} from '@/market/liquidationLevelsSeriesPrimitive'
import {
  liquidationLevelsPaintsPairedMarker,
  liquidationLevelsSettingsEqual,
  type LiquidationLevelsSettings,
} from '@/market/liquidationLevelsSettings'
import {
  describeLiquidationLevelsStatus,
  describeTpslPriceLevelStatus,
  formatLiquidationLevelsPriceRange,
} from '@/market/liquidationLevelsNotice'
import {
  loadWidgetPriceLevelsSettings,
  saveWidgetPriceLevelsSettings,
} from '@/liquidationLevelsSettingsStorage'
import { priceLevelSettingsTarget } from '@/market/chartObjectSettingsHitTest'
import {
  PRICE_LEVEL_HIT_ORDER,
  PRICE_LEVEL_KIND_INDICATOR,
  PRICE_LEVEL_KIND_LABEL,
  PRICE_LEVEL_KIND_SOURCE,
  PRICE_LEVEL_PAINT_ORDER,
  TPSL_KIND_CHANNEL,
  isTpslKind,
  priceLevelKindForIndicator,
  type PriceLevelKind,
} from '@/market/priceLevelsKind'
import { registerCandleChartSeries, subscribeCandlePaneChange } from '@/market/candlePane'
import {
  loadWidgetLiquidationsSettings,
  saveWidgetLiquidationsSettings,
} from '@/liquidationsSettingsStorage'
import {
  describeLiquidationEventMarkScale,
  hitTestLiquidationEventMark,
  liquidationEventMarkPrefilterWindowMs,
  type LiquidationEventMark,
} from '@/market/liquidationEventMarks'
import {
  liquidationEventMarksHoverSourceLine,
  liquidationEventMarksPaneLabel,
} from '@/market/liquidationEventMarksLabel'
import {
  LIQUIDATION_EVENT_MARKS_HISTORY_FAILURE_NOTICE,
  createLiquidationEventMarksHistoryState,
  describeLiquidationEventMarksCoverage,
  loadLiquidationEventMarksHistory,
  mergeLiquidationEventMarkEvents,
  oldestCandleTimeMs,
  type LiquidationEventMarksHistoryState,
} from '@/market/liquidationEventMarksData'
import {
  liquidationEventMarksSettingsEqual,
  type LiquidationEventMarksSettings,
} from '@/market/liquidationEventMarksSettings'
import {
  attachLiquidationEventMarksSeriesPrimitive,
  resolveLiquidationEventMarksGeometry,
  sliceLiquidationEventMarkEvents,
  type LiquidationEventMarksPrimitiveContext,
} from '@/market/liquidationEventMarksSeriesPrimitive'
import {
  loadWidgetLiquidationEventMarksSettings,
  saveWidgetLiquidationEventMarksSettings,
} from '@/liquidationEventMarksSettingsStorage'
import type { CandleInterval, MarketCandle, MarketExchange } from '@/market/types'
import { marketKlineChannelForInterval } from '@/market/types'
import { isMarketChartSelectionChange } from '@/market/marketChartSelection'
import {
  marketHistoryLimitNotice,
  marketSymbolForExchange,
} from '@/market/marketExchange'
import { fixedRangeVolumeProfileAvailabilityNotices } from '@/market/frvpHistoryAvailability'
import { saveWidgetMarketIndicators } from '@/marketIndicatorStorage'
import {
  loadWidgetMarketPositionMarkerSettings,
  saveWidgetMarketPositionMarkerSettings,
} from '@/marketPositionMarkersStorage'
import {
  POSITION_MARKER_BUY_COLOR,
  POSITION_MARKER_SELL_COLOR,
  sanitizePositionMarkerSettings,
  shouldShowPositionMarkers,
  type PositionMarkerSettings,
} from '@/market/positionMarkers'
import {
  loadWidgetMarketExchange,
  saveWidgetMarketExchange,
} from '@/marketExchanges'
import {
  loadWidgetMarketInterval,
  saveWidgetMarketInterval,
} from '@/marketIntervalStorage'
import {
  EMPTY_CANDLE_WINDOW,
  candleWindowEqual,
  candleWindowOf,
  type CandleWindow,
} from '@/market/candleWindow.ts'
import { WidgetDataStateView } from '@/widgets/components/WidgetDataStateView'
import type { WidgetDataNotReadyState } from '@/widgets/data/types'
import type { WidgetInstanceProps } from '@/widgets/registry/types'
import type { WidgetStreamConnectionState } from '@/widgets/stream/client'
import { subscribeWidgetStream } from '@/widgets/stream/sharedClient'
import type { ServerEventMessage } from '@/widgets/stream/messages'
import { resolveThemeCssColor } from '@/lib/resolveCssColor.ts'
import {
  MARKET_STYLE_DUAL_LINE_SHADES,
  MARKET_STYLE_MULTI_LINE_SHADES,
} from '@/market/marketStylePalette'
import { hyperliquidUserFillsChannel } from '@/market/hyperliquidAccount'
import { fetchHyperliquidAccountFillsByTime } from '@/market/hyperliquidAccountApi'
import {
  bucketHyperliquidFills,
  filterHyperliquidFillsToLoadedCandles,
  groupHyperliquidFillMarkers,
  hyperliquidFillIdentityKey,
  mergeHyperliquidFills,
  parseHyperliquidFill,
  type AccountFill,
  type BucketedHyperliquidFill,
} from '@/market/hyperliquidFills'
import {
  hyperliquidFillGroupsToMarkers,
  type HyperliquidMarkerColors,
} from '@/market/hyperliquidMarkers'
import { formatSeriesLabel } from '@/lib/formatTime'
import {
  CHART_LABEL_TEXT_FALLBACK_COLOR,
  chartThemeChromeOptions,
} from '@/market/chartThemeChrome'

/**
 * A resolved `transparent` is an alpha-0 `rgba(...)`; every other resolved theme
 * colour paints an opaque pane. Only used to pick the RSI floor's backdrop.
 */
function isTransparentResolvedColor(color: string): boolean {
  const match =
    /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i.exec(color.trim())
  return match !== null && Number.parseFloat(match[1]) <= 0
}

/**
 * Theme tokens drive chart chrome and the fixed RSI in-band contrast floor;
 * indicator defaults come from the palette. The label gray is the theme's existing
 * `--muted-foreground` role, never a new token.
 */
function readThemeColors() {
  const style = getComputedStyle(document.documentElement)
  // Shared theme token: dark palettes keep the previous transparent canvas (card shows through);
  // Cream paints a distinctly darker cream chart pane than the page. No per-widget override.
  const background = resolveThemeCssColor(style.getPropertyValue('--chart-background'), 'transparent')
  return {
    background,
    // Full-strength text (`--foreground`) stays the source for the current price line and the
    // pane-separator hover highlight; it is no longer the axis/value label color.
    text: resolveThemeCssColor(style.getPropertyValue('--foreground'), '#d4d4d8'),
    // Axis and value-scale label text: the existing muted role reads as chrome, not as a series
    // color, and stays theme-derived instead of a per-theme hex. It stays opaque here — the chart
    // chrome (`chartLabelTextColor`) applies the label's 50 % alpha once, for both axes.
    labelText: resolveThemeCssColor(
      style.getPropertyValue('--muted-foreground'),
      CHART_LABEL_TEXT_FALLBACK_COLOR,
    ),
    // Actual backdrop behind the pane for the fixed RSI in-band contrast floor: the
    // chart's own `--chart-background` when it paints an opaque colour (Cream), else the
    // card a transparent canvas shows through (every dark theme). It equals `--card` in
    // all seven shipped themes, so this reads the real pane token instead of depending
    // on that coincidence.
    paneBackground: isTransparentResolvedColor(background)
      ? resolveThemeCssColor(
          style.getPropertyValue('--card'),
          style.getPropertyValue('--background'),
        )
      : background,
    ema: MARKET_STYLE_MULTI_LINE_SHADES,
    ema100: MARKET_STYLE_DUAL_LINE_SHADES[0],
    ema200: MARKET_STYLE_DUAL_LINE_SHADES[1],
  }
}

/**
 * Fixed RSI in-band treatment context: the pane's actual backdrop plus the
 * theme text colour the contrast floor blends toward. Derived from CSS tokens
 * at render time and never persisted.
 */
function themeRsiRenderContext(colors: ReturnType<typeof readThemeColors>) {
  return { backgroundColor: colors.paneBackground, foregroundColor: colors.text }
}

/** Fixed account-marker colors (same in every theme, both wallet exchanges). */
const ACCOUNT_MARKER_COLORS: HyperliquidMarkerColors = {
  buy: POSITION_MARKER_BUY_COLOR,
  sell: POSITION_MARKER_SELL_COLOR,
}

/**
 * Account fills are tagged with the wallet that produced them. Reading through
 * the tag makes a previous wallet's fills/notice unreadable the moment the
 * global selection changes, instead of clearing state in an effect.
 */
type AccountFillState = {
  walletKey: string
  fills: AccountFill[]
  notice: string | null
}

type HoveredAccountFillState = {
  walletKey: string
  fills: BucketedHyperliquidFill[]
}

/** One hovered price-level row: a price band of one profile type. */
type HoveredPriceLevel = {
  kind: PriceLevelKind
  priceHigh: number
  priceLow: number
  /** Position-covered size per side (the bar magnitudes). */
  long: number
  short: number
  count: number
  lastAppliedAt: number | null
  /**
   * Trigger-order breakdown of the row (TPSL only): fixed-size orders keep their
   * requested size apart from whole-position orders, whose amount is the
   * position they close. Null for the liquidation profile.
   */
  tpslDetail: TpslRowDetail | null
  /**
   * Symmetric percentage pairing for the liquidation kind only. Null when the
   * read-out toggle is off, spot is unavailable or the row sits exactly at
   * spot; TPSL rows never carry it.
   */
  symmetric: LiquidationLevelsSymmetricReadout | null
}

/** Stable comparison so a crosshair move inside one row never re-renders. */
function symmetricReadoutEqual(
  a: LiquidationLevelsSymmetricReadout | null,
  b: LiquidationLevelsSymmetricReadout | null,
): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  const sideEqual = (
    left: LiquidationLevelsSymmetricReadout['read'] | null,
    right: LiquidationLevelsSymmetricReadout['read'] | null,
  ) =>
    left === right ||
    (left !== null &&
      right !== null &&
      left.side === right.side &&
      left.price === right.price &&
      left.signedPercent === right.signedPercent &&
      left.cumulativeUsd === right.cumulativeUsd)
  return sideEqual(a.read, b.read) && sideEqual(a.pair, b.pair)
}

/** Price index of one profile kind (liquidation or a TPSL channel). */
function priceLevelIndexFor(kind: PriceLevelKind): LiquidationLevelsIndex {
  return kind === 'liquidation'
    ? liquidationLevelsFeed.index()
    : tpslLevelsFeed.index(TPSL_KIND_CHANNEL[kind])
}

/** Live status label for one profile kind, read at paint time. */
function priceLevelLabel(kind: PriceLevelKind): LiquidationLevelsStatusLabel {
  const nowMs = Date.now()
  if (kind === 'liquidation') {
    const status = liquidationLevelsFeed.status()
    return priceLevelStatusLabel({
      kind,
      phase: status.phase,
      resyncing: status.resyncing,
      lastAppliedAt: status.lastAppliedAt,
      ready: status.lastAppliedAt !== null,
      nowMs,
    })
  }
  const status = tpslLevelsFeed.status()
  const channel = status.channels[TPSL_KIND_CHANNEL[kind]]
  return priceLevelStatusLabel({
    kind,
    phase: status.phase,
    resyncing: channel.resyncing,
    lastAppliedAt: channel.lastAppliedAt,
    lastFileAt: channel.lastFileAt,
    ready: channel.ready,
    nowMs,
  })
}

const NO_ACCOUNT_FILLS: AccountFill[] = []
const NO_HOVERED_ACCOUNT_FILLS: BucketedHyperliquidFill[] = []

/**
 * Mirror the applied candlestick series options onto the chart container.
 *
 * The chart body is canvas-only, so a browser test cannot inspect the series
 * otherwise; these attributes report the actual series options after
 * `applyOptions`, not the stored preference. They have no visual or pointer
 * behaviour.
 */
function publishCandleSeriesColorOptions(
  container: HTMLElement,
  series: ISeriesApi<'Candlestick'>,
) {
  const options = series.options()
  container.dataset.candleRisingColor = String(options.upColor)
  container.dataset.candleFallingColor = String(options.downColor)
  container.dataset.candleRisingWickColor = String(options.wickUpColor)
  container.dataset.candleFallingWickColor = String(options.wickDownColor)
  container.dataset.candleRisingBorderColor = String(options.borderUpColor)
  container.dataset.candleFallingBorderColor = String(options.borderDownColor)
  container.dataset.candleBorderVisible = String(options.borderVisible)
  container.dataset.candleWickVisible = String(options.wickVisible)
}

/**
 * Mirror the Rolling VWAP distance pane's actual series state onto the chart
 * container for browser tests (the chart body is canvas-only). Reports both
 * levels, the glow state, the pane's own Rolling VWAP window and the live line
 * data, never a preference — and no source field, because the pane always
 * computes its own centre. No visual or pointer behaviour.
 */
function publishRollingVwapDistancePaneAttributes(
  container: HTMLElement,
  bundle: ChartSeriesBundle | null,
) {
  const pane = bundle?.rollingVwapDistance ?? null
  container.dataset.rollingVwapDistanceEnabled = String(pane !== null)
  if (!pane) {
    delete container.dataset.rollingVwapDistanceUpperLevel
    delete container.dataset.rollingVwapDistanceLowerLevel
    delete container.dataset.rollingVwapDistanceThresholdGlow
    delete container.dataset.rollingVwapDistanceWindowFixed
    delete container.dataset.rollingVwapDistanceWindowDays
    delete container.dataset.rollingVwapDistanceWindowHours
    delete container.dataset.rollingVwapDistanceWindowMinutes
    delete container.dataset.rollingVwapDistanceWindowMinBars
    delete container.dataset.rollingVwapDistancePoints
    delete container.dataset.rollingVwapDistanceLastPercent
    return
  }
  const lineData = pane.line.data()
  const last = lineData[lineData.length - 1]
  container.dataset.rollingVwapDistanceUpperLevel = String(
    pane.settings.upperLevelPercent,
  )
  container.dataset.rollingVwapDistanceLowerLevel = String(
    pane.settings.lowerLevelPercent,
  )
  container.dataset.rollingVwapDistanceThresholdGlow = String(
    pane.settings.thresholdGlow,
  )
  // The pane's own Rolling VWAP window, the one its centre is derived from
  // (mirrored for browser tests: non-visual, exactly like the levels above).
  const window = pane.settings.windowSettings
  container.dataset.rollingVwapDistanceWindowFixed = String(
    window.fixedTimePeriod.useFixedTimePeriod,
  )
  container.dataset.rollingVwapDistanceWindowDays = String(window.fixedTimePeriod.days)
  container.dataset.rollingVwapDistanceWindowHours = String(window.fixedTimePeriod.hours)
  container.dataset.rollingVwapDistanceWindowMinutes = String(
    window.fixedTimePeriod.minutes,
  )
  container.dataset.rollingVwapDistanceWindowMinBars = String(window.minBars)
  container.dataset.rollingVwapDistancePoints = String(lineData.length)
  container.dataset.rollingVwapDistanceLastPercent =
    last && 'value' in last && typeof last.value === 'number'
      ? last.value.toFixed(6)
      : ''
}

function streamStatusLabel(state: WidgetStreamConnectionState): string | null {
  switch (state) {
    case 'connecting':
    case 'reconnecting':
      return 'Live reconnecting…'
    case 'error':
      return 'Live connection error'
    case 'closed':
      return 'Live disconnected'
    default:
      return null
  }
}

type LoadedVwapContext = {
  level: VwapContextLevel
  interval: CandleInterval
}

export function BtcPerpetualChartPanel({ panelId, headerSettings }: WidgetInstanceProps) {
  const candleColors = useCandleColors()
  const [exchange, setExchange] = useState<MarketExchange>(() =>
    loadWidgetMarketExchange(panelId),
  )
  const [interval, setInterval] = useState<CandleInterval>(() =>
    loadWidgetMarketInterval(panelId),
  )
  const [rollingVwapPanelBoot] = useState(() => bootstrapRollingVwapPanelState(panelId))
  const [activeIndicators, setActiveIndicators] = useState<MarketIndicatorId[]>(
    rollingVwapPanelBoot.activeIndicators,
  )
  const [rollingVwapInstances, setRollingVwapInstances] = useState<RollingVwapInstance[]>(
    rollingVwapPanelBoot.instances,
  )
  const [dataState, setDataState] = useState<WidgetDataNotReadyState>({ status: 'loading' })
  const [chartReady, setChartReady] = useState(false)
  const [indicatorHistoryNotices, setIndicatorHistoryNotices] = useState<string[]>([])
  const [streamState, setStreamState] = useState<WidgetStreamConnectionState>('idle')
  const [rollingVwapSettingsOpen, setRollingVwapSettingsOpen] = useState(false)
  const [editingRollingVwapInstanceId, setEditingRollingVwapInstanceId] = useState<string | null>(
    null,
  )
  const [chartObjectSettingsTarget, setChartObjectSettingsTarget] =
    useState<ChartObjectSettingsTarget | null>(null)
  /**
   * Transient single-click selection of an overlay indicator (gap G3). It is
   * never persisted and never written back into the object's stored style; the
   * settings dialogs below stay the only writers of indicator settings.
   */
  const [overlayIndicatorSelection, setOverlayIndicatorSelection] =
    useState<OverlayIndicatorSelectionTarget | null>(null)
  const [editingMarketIndicatorId, setEditingMarketIndicatorId] =
    useState<MarketIndicatorId | null>(null)
  const [rsiSettings, setRsiSettings] = useState<RsiSettings>(() =>
    loadWidgetRsiSettings(panelId),
  )
  const [rollingVwapDistanceSettings, setRollingVwapDistanceSettings] =
    useState<RollingVwapDistanceSettings>(() =>
      loadWidgetRollingVwapDistanceSettings(panelId),
    )
  const [rollingVwapDistanceSettingsOpen, setRollingVwapDistanceSettingsOpen] =
    useState(false)
  const [marketIndicatorPresentation, setMarketIndicatorPresentation] =
    useState<MarketIndicatorPresentation>({})
  const [editingMarketIndicatorSeriesColors, setEditingMarketIndicatorSeriesColors] = useState<
    readonly string[]
  >([])
  const [editingMarketIndicatorSeriesLineWidths, setEditingMarketIndicatorSeriesLineWidths] =
    useState<readonly LineChartStrokeWidth[]>([])
  const [editingMarketIndicatorSeriesLineStyles, setEditingMarketIndicatorSeriesLineStyles] =
    useState<readonly LineChartStrokeStyle[]>([])
  const [editingSessionVwapSeriesInputs, setEditingSessionVwapSeriesInputs] =
    useState<SessionVwapSeriesStyleInputs | null>(null)
  const [fixedRangeVolumeProfileInstances, setFixedRangeVolumeProfileInstances] = useState<
    FixedRangeVolumeProfileInstance[]
  >(() =>
    loadWidgetFixedRangeVolumeProfileInstances(panelId, {
      selectionIntervalFallback: loadWidgetMarketInterval(panelId),
    }),
  )
  const [fixedRangeVolumeProfileInteraction, setFixedRangeVolumeProfileInteraction] =
    useState<FixedRangeVolumeProfileInteractionState>(INITIAL_FIXED_RANGE_VP_INTERACTION_STATE)
  const [fixedRangeVolumeProfileLiveRightEdge, setFixedRangeVolumeProfileLiveRightEdge] = useState<
    number | null
  >(null)
  const fixedRangeVolumeProfileLiveRightEdgeRef = useRef<number | null>(null)
  const [rectangleInstances, setRectangleInstances] = useState<RectangleInstance[]>(() =>
    loadWidgetRectangleInstances(panelId),
  )
  const [rectangleInteraction, setRectangleInteraction] = useState<RectangleInteractionState>(
    INITIAL_RECTANGLE_INTERACTION_STATE,
  )
  const [lineInstances, setLineInstances] = useState<LineInstance[]>(() =>
    loadWidgetLineInstances(panelId),
  )
  const [lineInteraction, setLineInteraction] = useState<LineInteractionState>(
    INITIAL_LINE_INTERACTION_STATE,
  )
  const [anchoredVwapInstances, setAnchoredVwapInstances] = useState<AnchoredVwapInstance[]>(() =>
    loadWidgetAnchoredVwapInstances(panelId),
  )
  const [anchoredVwapInteraction, setAnchoredVwapInteraction] =
    useState<AnchoredVwapDrawingInteractionState>(INITIAL_ANCHORED_VWAP_DRAWING_INTERACTION_STATE)
  const [anchoredVwapSettingsOpen, setAnchoredVwapSettingsOpen] = useState(false)
  const [editingAnchoredVwapInstanceId, setEditingAnchoredVwapInstanceId] = useState<string | null>(
    null,
  )
  /**
   * Global Position Markers wallet from the app header. It is independent of
   * the candle exchange, so this panel renders whatever wallet is selected on
   * its own candles; no per-widget wallet input exists.
   */
  const positionWallet = usePositionWallet()
  const positionWalletKey = positionWalletSelectionKey(positionWallet)
  const [accountFillState, setAccountFillState] = useState<AccountFillState>({
    walletKey: '',
    fills: NO_ACCOUNT_FILLS,
    notice: null,
  })
  const accountFills =
    accountFillState.walletKey === positionWalletKey ? accountFillState.fills : NO_ACCOUNT_FILLS
  const accountFillsNotice =
    accountFillState.walletKey === positionWalletKey ? accountFillState.notice : null
  const mergeAccountFills = useCallback(
    (incoming: AccountFill[]) => {
      setAccountFillState((current) => {
        const fills = current.walletKey === positionWalletKey ? current.fills : NO_ACCOUNT_FILLS
        return {
          walletKey: positionWalletKey,
          fills: mergeHyperliquidFills(fills, incoming),
          notice: current.walletKey === positionWalletKey ? current.notice : null,
        }
      })
    },
    [positionWalletKey],
  )
  const setAccountFillsNotice = useCallback(
    (notice: string | null) => {
      setAccountFillState((current) => ({
        walletKey: positionWalletKey,
        fills: current.walletKey === positionWalletKey ? current.fills : NO_ACCOUNT_FILLS,
        notice,
      }))
    },
    [positionWalletKey],
  )
  const replaceAccountFills = useCallback(
    (fills: AccountFill[], notice: string | null) => {
      setAccountFillState({ walletKey: positionWalletKey, fills, notice })
    },
    [positionWalletKey],
  )
  const clearAccountFills = useCallback(() => {
    setAccountFillState({ walletKey: positionWalletKey, fills: NO_ACCOUNT_FILLS, notice: null })
  }, [positionWalletKey])
  const [positionMarkerSettings, setPositionMarkerSettings] =
    useState<PositionMarkerSettings>(() => loadWidgetMarketPositionMarkerSettings(panelId))
  const [positionMarkerSettingsOpen, setPositionMarkerSettingsOpen] = useState(false)
  /** Marker size only changes rendering; it never changes what a marker means. */
  const positionMarkersEnabled = positionMarkerSettings.enabled
  const [liquidationSettings, setLiquidationSettings] = useState<AggregatedLiquidationsSettings>(
    () => loadWidgetLiquidationsSettings(panelId),
  )
  const [liquidationsSettingsOpen, setLiquidationsSettingsOpen] = useState(false)
  const [liquidationBuckets, setLiquidationBuckets] =
    useState<AggregatedLiquidationsBucketsState | null>(null)
  // Stamp the notice with the interval that produced it, so a notice for
  // another interval can never be shown next to the current buckets.
  const [liquidationCoverageNotice, setLiquidationCoverageNotice] = useState<{
    interval: CandleInterval
    message: string | null
  } | null>(null)
  const [liquidationBucketsRevision, setLiquidationBucketsRevision] = useState(0)
  /**
   * Wall-clock time of the bucket window the pane is drawing for the current
   * interval/exchange, `null` while none has applied yet. Pure state read — the
   * pane label's timestamp is taken when the label is built, never in render.
   */
  const liquidationLabelLastAppliedAt =
    liquidationBuckets !== null &&
    liquidationBuckets.interval === interval &&
    liquidationBuckets.exchange === exchange
      ? liquidationBuckets.loadedAt
      : null
  /**
   * Liquidation event marks (#292): a separate, independently hydrated event
   * buffer, so the candle-pane overlay never inherits the Aggregated
   * Liquidations pane's buckets path or its lifecycle.
   */
  const [liquidationEventMarksSettings, setLiquidationEventMarksSettings] =
    useState<LiquidationEventMarksSettings>(() =>
      loadWidgetLiquidationEventMarksSettings(panelId),
    )
  const [liquidationEventMarksSettingsOpen, setLiquidationEventMarksSettingsOpen] =
    useState(false)
  const [liquidationEventMarksEvents, setLiquidationEventMarksEvents] = useState<
    AggregatedLiquidationEvent[]
  >([])
  const [liquidationEventMarksNotice, setLiquidationEventMarksNotice] = useState<{
    interval: CandleInterval
    message: string | null
  } | null>(null)
  const [liquidationEventMarksHistoryRevision, setLiquidationEventMarksHistoryRevision] =
    useState(0)
  const [hoveredLiquidationEventMark, setHoveredLiquidationEventMark] =
    useState<LiquidationEventMark | null>(null)
  const [hoveredAccountFillState, setHoveredAccountFillState] =
    useState<HoveredAccountFillState>({
      walletKey: '',
      fills: NO_HOVERED_ACCOUNT_FILLS,
    })
  const hoveredAccountFills =
    hoveredAccountFillState.walletKey === positionWalletKey
      ? hoveredAccountFillState.fills
      : NO_HOVERED_ACCOUNT_FILLS
  const clearHoveredAccountFills = useCallback(() => {
    setHoveredAccountFillState({
      walletKey: positionWalletKey,
      fills: NO_HOVERED_ACCOUNT_FILLS,
    })
  }, [positionWalletKey])
  const [candleRangeRevision, setCandleRangeRevision] = useState(0)
  /**
   * Window last published through `candleRangeRevision`. The revision exists to
   * tell range-scoped reads (liquidation buckets, account fills) that the
   * loaded range moved; it must not fire for a notice re-render (#238).
   */
  const candleWindowRef = useRef<CandleWindow>(EMPTY_CANDLE_WINDOW)
  /** Marks buffer, settings, walk coverage and attachment (Issue #292). */
  const liquidationEventMarksEventsRef = useRef<AggregatedLiquidationEvent[]>([])
  const liquidationEventMarksSettingsRef = useRef<LiquidationEventMarksSettings>(
    liquidationEventMarksSettings,
  )
  /** Progressive walk state: cursor, coverage, retry and exhaustion. */
  const liquidationEventMarksHistoryStateRef =
    useRef<LiquidationEventMarksHistoryState | null>(null)
  /** Drops a page whose candle window/settings generation is no longer current. */
  const liquidationEventMarksHistoryGenerationRef = useRef(0)
  /** One in-flight history read per panel; each effect waits for the previous. */
  const liquidationEventMarksRequestChainRef = useRef<Promise<void>>(Promise.resolve())
  const liquidationEventMarksSocketRevisionRef = useRef(0)
  const newestLiquidationEventMarkTradeTimeRef = useRef<number | null>(null)
  const liquidationEventMarksAttachmentRef = useRef<{
    update: () => void
    dispose: () => void
  } | null>(null)

  // Aggregated Liquidations reads the Binance USD-M bucket store on either
  // candle exchange (Issue #306): enabling it never depends on the chart's
  // exchange, and the menu row labels the source `· Binance data`.
  const liquidationsEnabled = activeIndicators.includes('aggregated-liquidations')

  /**
   * The liquidation event marks are Binance USD-M execution data drawn on either
   * candle exchange (Issue #301): the menu row always says `· Binance data`, the
   * settings dialog and the hover readout say `Binance liquidations`, and the
   * candle pane carries the same source in its pane label. Availability is
   * therefore interval-only — nothing about the buffer, relay or walk depends on
   * the chart's exchange, and no Hyperliquid kline or liquidation request is made
   * for it.
   */
  const liquidationEventMarksEnabled = activeIndicators.includes(
    'liquidation-event-marks',
  )
  const liquidationEventMarksSupported =
    liquidationEventMarksEnabled &&
    isIndicatorSupportedOnExchange('liquidation-event-marks', exchange) &&
    isIndicatorSupportedOnInterval('liquidation-event-marks', interval)
  const liquidationEventMarksSupportedRef = useRef(liquidationEventMarksSupported)

  /**
   * Live price-level profiles (Liquidation / Stop Loss / Take Profit): three
   * opt-in indicators that share one render, index, settings and interaction
   * scaffold. Their data is the MarketLens Hyperliquid L4 feed on either candle
   * exchange (Issue #306), labelled `· Hyperliquid data` in the menu. Each owns
   * its settings record and (for the two trigger-order kinds) one channel of the
   * shared TPSL socket. Visual state only; no book or order data enters React
   * state.
   */
  const [priceLevelSettings, setPriceLevelSettings] = useState<
    Record<PriceLevelKind, LiquidationLevelsSettings>
  >(() => ({
    liquidation: loadWidgetPriceLevelsSettings(panelId, 'liquidation'),
    'stop-loss': loadWidgetPriceLevelsSettings(panelId, 'stop-loss'),
    'take-profit': loadWidgetPriceLevelsSettings(panelId, 'take-profit'),
  }))
  const [priceLevelsDialogKind, setPriceLevelsDialogKind] = useState<PriceLevelKind | null>(
    null,
  )
  const [liquidationLevelsFeedState, setLiquidationLevelsFeedState] =
    useState<LiquidationLevelsFeedStatus>(() => liquidationLevelsFeed.status())
  const [tpslFeedState, setTpslFeedState] = useState<TpslFeedStatus>(() =>
    tpslLevelsFeed.status(),
  )
  const [hoveredPriceLevel, setHoveredPriceLevel] = useState<HoveredPriceLevel | null>(null)
  /** Latest liquidation hover read by the primitive at paint time. */
  const hoveredPriceLevelRef = useRef<HoveredPriceLevel | null>(null)
  /** Last liquidation row whose marker was requested, for one paint per change. */
  const lastHoveredLiquidationRef = useRef<HoveredPriceLevel | null>(null)

  const priceLevelEnabled: Record<PriceLevelKind, boolean> = {
    liquidation: activeIndicators.includes('liquidation-levels'),
    'stop-loss': activeIndicators.includes('stop-loss-levels'),
    'take-profit': activeIndicators.includes('take-profit-levels'),
  }
  // Availability is exchange-independent: an enabled profile always paints from
  // the MarketLens feed, on a Binance or a Hyperliquid chart alike.
  const priceLevelSupported: Record<PriceLevelKind, boolean> = priceLevelEnabled
  const liquidationLevelSupported = priceLevelSupported.liquidation
  const stopLossLevelSupported = priceLevelSupported['stop-loss']
  const takeProfitLevelSupported = priceLevelSupported['take-profit']
  const tpslSupported = stopLossLevelSupported || takeProfitLevelSupported
  /** Any enabled profile that can paint (drives the hover subscription). */
  const anyPriceLevelSupported =
    liquidationLevelSupported || stopLossLevelSupported || takeProfitLevelSupported

  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ChartSeriesBundle | null>(null)
  /** Latest global colors for chart creation, without re-running the creation effect. */
  const candleColorsRef = useRef<CandleColors>(candleColors)
  const overlayIndicatorSelectionRef = useRef<OverlayIndicatorSelectionTarget | null>(null)
  const chartObjectSettingsTargetRef = useRef<ChartObjectSettingsTarget | null>(null)
  const candlesRef = useRef<MarketCandle[]>([])
  const loadGenerationRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  /**
   * Releases this panel's subscription to the shared kline channel. The socket
   * itself is owned by `subscribeWidgetStream`, so another panel on the same
   * symbol and interval keeps the feed alive while this one reloads (Issue #238:
   * two panels on one interval used to dial two identical sockets).
   */
  const streamUnsubscribeRef = useRef<(() => void) | null>(null)
  const stopKlineStream = useCallback(() => {
    streamUnsubscribeRef.current?.()
    streamUnsubscribeRef.current = null
  }, [])
  const activeExchangeRef = useRef<MarketExchange>(exchange)
  const activeIntervalRef = useRef<CandleInterval>(interval)
  const providerHistoryAvailableFromRef = useRef<number | null>(null)
  const activeIndicatorsRef = useRef<MarketIndicatorId[]>(activeIndicators)
  const rsiSettingsRef = useRef<RsiSettings>(rsiSettings)
  /**
   * Plot-height share of the RSI pane when it was last removed, so toggling the
   * indicator off and on again restores the user's layout instead of snapping
   * back to the default share.
   */
  const rsiPaneHeightShareRef = useRef<number | null>(null)
  const rollingVwapDistanceSettingsRef = useRef<RollingVwapDistanceSettings>(
    rollingVwapDistanceSettings,
  )
  /**
   * Plot-height share of the distance pane when it was last removed, so
   * toggling the indicator off and on again restores the user's layout.
   */
  const rollingVwapDistancePaneHeightShareRef = useRef<number | null>(null)
  const historyReadyRef = useRef(false)
  const infiniteHistoryRef = useRef(createInfiniteHistoryState())
  const indicatorHistoryAbortRef = useRef<AbortController | null>(null)
  const indicatorHistoryPreloadLimitRef = useRef(false)
  const loadedVwapContextRef = useRef<LoadedVwapContext | null>(null)
  const vwapContextAbortRef = useRef<AbortController | null>(null)
  const vwapContextLatestRequestIdRef = useRef(0)
  const rollingVwapInstancesRef = useRef(rollingVwapInstances)
  const positionMarkerSettingsRef = useRef(positionMarkerSettings)
  const fixedRangeVolumeProfileInstancesRef = useRef(fixedRangeVolumeProfileInstances)
  const fixedRangeVolumeProfileInteractionRef = useRef(fixedRangeVolumeProfileInteraction)
  const fixedRangeVolumeProfileToolControllerRef =
    useRef<FixedRangeVolumeProfileChartToolController | null>(null)
  const fixedRangeVolumeProfileRuntimeById = useFixedRangeVolumeProfileRuntime(
    fixedRangeVolumeProfileInstances,
    fixedRangeVolumeProfileLiveRightEdge,
    exchange,
  )
  const fixedRangeVolumeProfileRuntimeRef = useRef<FixedRangeVolumeProfileRuntimeSnapshot>(
    fixedRangeVolumeProfileRuntimeById,
  )
  const fixedRangeVolumeProfileSeriesAttachmentRef = useRef<{
    update: () => void
    dispose: () => void
  } | null>(null)
  const rectangleInstancesRef = useRef(rectangleInstances)
  const rectangleInteractionRef = useRef(rectangleInteraction)
  const rectangleToolControllerRef = useRef<RectangleChartToolController | null>(null)
  const rectangleSeriesAttachmentRef = useRef<{
    update: () => void
    dispose: () => void
  } | null>(null)
  const rectanglePointerPreviewRef = useRef<{ pointerTime: number | null; pointerPrice: number | null }>({
    pointerTime: null,
    pointerPrice: null,
  })
  const rectangleArmClaimTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null)
  const lineInstancesRef = useRef(lineInstances)
  const lineInteractionRef = useRef(lineInteraction)
  const lineToolControllerRef = useRef<LineChartToolController | null>(null)
  const lineSeriesAttachmentRef = useRef<{
    update: () => void
    dispose: () => void
  } | null>(null)
  const linePointerPreviewRef = useRef<{ pointerTime: number | null; pointerPrice: number | null }>({
    pointerTime: null,
    pointerPrice: null,
  })
  const lineArmClaimTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null)
  const anchoredVwapInstancesRef = useRef(anchoredVwapInstances)
  const anchoredVwapInteractionRef = useRef(anchoredVwapInteraction)
  const anchoredVwapToolControllerRef = useRef<AnchoredVwapDrawingChartToolController | null>(null)
  const anchoredVwapSeriesAttachmentRef = useRef<{
    update: () => void
    dispose: () => void
  } | null>(null)
  const anchoredVwapArmClaimTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null)
  const frvpArmClaimTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null)
  const suppressViewportPersistRef = useRef(false)
  const viewportPersistTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null)
  const accountMarkersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)
  const accountFillsRangeRef = useRef<string | null>(null)
  const accountMarkersByBucketRef = useRef<Map<number, BucketedHyperliquidFill[]>>(
    new Map(),
  )
  const liquidationOverlayRef = useRef<AggregatedLiquidationsChartOverlay | null>(null)
  const liquidationSettingsRef = useRef(liquidationSettings)
  /**
   * Inputs of the pane label, not a composed label: the overlay composes
   * `aggregatedLiquidationsPaneLabel` on **every paint** from these, so the age
   * (`LIVE <n>s ago`) and `STALE` follow the paint clock instead of freezing at
   * the age the last render happened to have (PR #309 review M1). The overlay
   * outlives every bucket/status render (recreating it would rebuild the pane),
   * so it reads this ref.
   */
  const liquidationLabelSourceRef = useRef<{
    source: AggregatedLiquidationsSource
    lastAppliedAt: number | null
  }>({ source: liquidationSettings.source, lastAppliedAt: null })
  const priceLevelSupportedRef = useRef<Record<PriceLevelKind, boolean>>({
    liquidation: false,
    'stop-loss': false,
    'take-profit': false,
  })
  const priceLevelSettingsRef = useRef(priceLevelSettings)
  const priceLevelAttachmentsRef = useRef<
    Partial<Record<PriceLevelKind, { update: () => void; dispose: () => void }>>
  >({})

  const flushMarketChartViewportPersist = useCallback(
    (
      intervalOverride?: CandleInterval,
      options?: { allowWhileHistoryNotReady?: boolean },
    ) => {
      if (suppressViewportPersistRef.current) return
      if (!options?.allowWhileHistoryNotReady && !historyReadyRef.current) return
      const chart = chartRef.current
      if (!chart) return
      const captured = captureMarketChartViewport(chart, candlesRef.current)
      if (!captured) return
      saveWidgetMarketChartViewport(
        panelId,
        intervalOverride ?? activeIntervalRef.current,
        captured,
      )
    },
    [panelId],
  )

  const refreshIndicatorHistoryNotices = useCallback(() => {
    // Candle windows change on initial load, older-history pages and VWAP
    // context merges. Account fills are scoped to those windows, so they must
    // refresh with the chart instead of staying on a stale range.
    //
    // Only a *changed* window may bump the revision. This function is also the
    // display-notice refresher, called for notice-only updates (a preload step,
    // a repeated merge); bumping unconditionally restarted the full liquidation
    // walk (`liquidations/history` x12) from the newest cursor on every call,
    // which is the duplicate paging Issue #238 measured.
    const nextWindow = candleWindowOf(candlesRef.current)
    if (!candleWindowEqual(candleWindowRef.current, nextWindow)) {
      candleWindowRef.current = nextWindow
      setCandleRangeRevision((revision) => revision + 1)
    }
    if (!historyReadyRef.current) {
      setIndicatorHistoryNotices((current) => (current.length === 0 ? current : []))
      return
    }
    const plan = resolveIndicatorHistoryPlan({
      interval: activeIntervalRef.current,
      indicators: activeIndicatorsRef.current,
      rollingVwapInstances: rollingVwapInstancesRef.current,
      anchoredVwapInstances: anchoredVwapInstancesRef.current,
    })
    const evaluated = evaluateIndicatorHistoryPlan(plan, candlesRef.current)
    const notices = evaluated
      .map((entry) =>
        describeIndicatorHistoryStatus(entry, {
          preloadLimitReached: indicatorHistoryPreloadLimitRef.current,
        }),
      )
      .filter((notice): notice is string => notice !== null)
    const limitNotice = marketHistoryLimitNotice({
      exchange: activeExchangeRef.current,
      interval: activeIntervalRef.current,
      oldestCandleTime: candlesRef.current[0]?.time ?? null,
      availableFrom: providerHistoryAvailableFromRef.current,
      hasUnmetRequirements: evaluated.some((entry) => entry.status !== 'ready'),
      historyUnavailable: infiniteHistoryRef.current.historyUnavailable,
    })
    if (limitNotice !== null && !notices.includes(limitNotice)) {
      notices.push(limitNotice)
    }
    // Keep the array identity when nothing changed: a new array re-rendered the
    // panel (and every child) on each notice refresh for no visible change.
    setIndicatorHistoryNotices((current) =>
      current.length === notices.length &&
      current.every((notice, index) => notice === notices[index])
        ? current
        : notices,
    )
  }, [])

  const scheduleMarketChartViewportPersist = useCallback(() => {
    if (suppressViewportPersistRef.current) return
    const intervalAtSchedule = activeIntervalRef.current
    if (viewportPersistTimerRef.current) {
      clearTimeout(viewportPersistTimerRef.current)
    }
    viewportPersistTimerRef.current = setTimeout(() => {
      viewportPersistTimerRef.current = null
      flushMarketChartViewportPersist(intervalAtSchedule)
    }, 250)
  }, [flushMarketChartViewportPersist])

  useEffect(() => {
    candleColorsRef.current = candleColors
  }, [candleColors])

  useEffect(() => {
    rollingVwapDistanceSettingsRef.current = rollingVwapDistanceSettings
  }, [rollingVwapDistanceSettings])

  /**
   * Apply the global candle Body/Border/Wick appearance in place. This effect
   * never calls `createChart`, reloads candles, touches the time scale or
   * persists the viewport: it only writes candlestick series options, so Save
   * cannot reset zoom/drawings or trigger a history refetch.
   */
  useEffect(() => {
    const candleSeries = seriesRef.current?.candle
    const container = containerRef.current
    if (!candleSeries || !container) return
    candleSeries.applyOptions(btcPerpetualCandleSeriesColorOptions(candleColors))
    publishCandleSeriesColorOptions(container, candleSeries)
  }, [candleColors, chartReady])

  useEffect(() => {
    rollingVwapInstancesRef.current = rollingVwapInstances
  }, [rollingVwapInstances])

  useEffect(() => {
    fixedRangeVolumeProfileInstancesRef.current = fixedRangeVolumeProfileInstances
  }, [fixedRangeVolumeProfileInstances])

  // The live right edge is the last loaded candle time. It only changes when a
  // new candle opens (not per price tick), and drives Extend Right recalcs.
  const syncFixedRangeVolumeProfileLiveRightEdge = useCallback(() => {
    const next = latestCandleUnixTime(candlesRef.current)
    if (fixedRangeVolumeProfileLiveRightEdgeRef.current === next) return
    fixedRangeVolumeProfileLiveRightEdgeRef.current = next
    setFixedRangeVolumeProfileLiveRightEdge(next)
  }, [])

  useEffect(() => {
    fixedRangeVolumeProfileInteractionRef.current = fixedRangeVolumeProfileInteraction
  }, [fixedRangeVolumeProfileInteraction])

  useEffect(() => {
    rectangleInstancesRef.current = rectangleInstances
  }, [rectangleInstances])

  useEffect(() => {
    rectangleInteractionRef.current = rectangleInteraction
  }, [rectangleInteraction])

  useEffect(() => {
    lineInstancesRef.current = lineInstances
  }, [lineInstances])

  useEffect(() => {
    lineInteractionRef.current = lineInteraction
  }, [lineInteraction])

  useEffect(() => {
    anchoredVwapInstancesRef.current = anchoredVwapInstances
  }, [anchoredVwapInstances])

  useEffect(() => {
    anchoredVwapInteractionRef.current = anchoredVwapInteraction
  }, [anchoredVwapInteraction])

  /**
   * Deselect every drawing tool through the shared selection helpers. Used by
   * the candle-pane pointer modules' empty-space click and by the RSI /
   * liquidation pane click, so both paths clear the same selection state and
   * skip a re-render when nothing was selected.
   */
  const clearDrawingSelection = useCallback(() => {
    const cleared = clearDrawingSelections({
      rectangle: rectangleInteractionRef.current,
      line: lineInteractionRef.current,
      fixedRangeVolumeProfile: fixedRangeVolumeProfileInteractionRef.current,
      anchoredVwap: anchoredVwapInteractionRef.current,
    })
    if (!cleared) return
    if (cleared.rectangle !== rectangleInteractionRef.current) {
      rectangleInteractionRef.current = cleared.rectangle
      setRectangleInteraction(cleared.rectangle)
      rectangleSeriesAttachmentRef.current?.update()
    }
    if (cleared.line !== lineInteractionRef.current) {
      lineInteractionRef.current = cleared.line
      setLineInteraction(cleared.line)
      lineSeriesAttachmentRef.current?.update()
    }
    if (cleared.fixedRangeVolumeProfile !== fixedRangeVolumeProfileInteractionRef.current) {
      fixedRangeVolumeProfileInteractionRef.current = cleared.fixedRangeVolumeProfile
      setFixedRangeVolumeProfileInteraction(cleared.fixedRangeVolumeProfile)
      fixedRangeVolumeProfileToolControllerRef.current?.sync()
      fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
    }
    if (cleared.anchoredVwap !== anchoredVwapInteractionRef.current) {
      anchoredVwapInteractionRef.current = cleared.anchoredVwap
      setAnchoredVwapInteraction(cleared.anchoredVwap)
      anchoredVwapToolControllerRef.current?.sync()
      anchoredVwapSeriesAttachmentRef.current?.update()
    }
  }, [])

  useEffect(() => {
    overlayIndicatorSelectionRef.current = overlayIndicatorSelection
  }, [overlayIndicatorSelection])

  useEffect(() => {
    chartObjectSettingsTargetRef.current = chartObjectSettingsTarget
  }, [chartObjectSettingsTarget])

  /** Release the transient overlay-indicator selection (same message as drawings). */
  const clearOverlayIndicatorSelection = useCallback(() => {
    setOverlayIndicatorSelection((current) => applyOverlayIndicatorSelection(current, null))
  }, [])

  /**
   * `Esc` deselects the overlay indicator — but only when no settings dialog or
   * popover is open: Radix dismissal handles those first (capture-phase
   * `preventDefault`), and an open settings dialog is reported through
   * `chartObjectSettingsTarget`. Keyboard ownership stays gated on the shared
   * active-panel scope, so exactly one panel reacts.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (chartObjectSettingsTargetRef.current !== null) return
      if (!isActiveRectangleKeyboardPanel(panelId)) return
      if (isEditableKeyboardTarget(event.target)) return
      if (overlayIndicatorSelectionRef.current === null) return
      event.preventDefault()
      setOverlayIndicatorSelection(null)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [panelId])

  /**
   * A selection may not outlive its object: hiding (indicator toggle off, an
   * interval that does not support it, rolling VWAP `enabled: false`) or
   * removing the object clears it.
   */
  useEffect(() => {
    const loaded = loadedVwapContextRef.current
    setOverlayIndicatorSelection((current) =>
      isOverlayIndicatorSelectionRendered(current, {
        activeIndicators,
        interval,
        loadedVwapLevel: loaded?.interval === interval ? loaded.level : null,
        loadedVwapInterval: loaded?.interval ?? null,
        rollingVwapInstances,
      })
        ? current
        : null,
    )
  }, [activeIndicators, interval, rollingVwapInstances])

  /**
   * Temporary selection feedback: the selected overlay lines are stroked wider
   * by a chart primitive. Nothing is written to the series options or storage,
   * so the persisted color/opacity/width/style can never be overwritten.
   */
  useEffect(() => {
    if (!chartReady || overlayIndicatorSelection === null) return
    const host = overlayIndicatorSelectionHostSeries(seriesRef.current, overlayIndicatorSelection)
    if (!host) return

    const attachment = attachOverlayIndicatorSelectionHalo(host, () =>
      overlayIndicatorSelectionLineSeries(
        seriesRef.current,
        overlayIndicatorSelection,
        rollingVwapInstancesRef.current,
      ),
    )

    return () => {
      attachment.dispose()
    }
  }, [chartReady, overlayIndicatorSelection])

  /**
   * Band-part selection feedback is painted by the Rolling VWAP band primitive
   * itself, so only the selected band pair is stroked. The shared halo above
   * still strokes the native centre line for a centre/whole-instance part.
   */
  useEffect(() => {
    if (!chartReady) return
    const bundle = seriesRef.current
    if (!bundle) return
    for (const [instanceId, chartBundle] of bundle.rollingVwaps) {
      const part =
        overlayIndicatorSelection?.kind === 'rolling-vwap' &&
        overlayIndicatorSelection.instanceId === instanceId
          ? (overlayIndicatorSelection.part ?? 'all')
          : null
      chartBundle.bands.setHaloPart(part)
    }
  }, [chartReady, overlayIndicatorSelection])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachDrawingPaneDeselect(chart, {
      shouldHandle: () => isActiveRectangleKeyboardPanel(panelId),
      onEmptyPanePointerDown: clearDrawingSelection,
    })

    return () => {
      controller.dispose()
    }
  }, [chartReady, panelId, clearDrawingSelection])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const container = containerRef.current
      if (!container) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (container.contains(target)) {
        claimRectangleKeyboardPanel(panelId)
        return
      }
      if (isActiveRectangleKeyboardPanel(panelId)) {
        claimRectangleKeyboardPanel(null)
      }
      clearDrawingSelection()
      clearOverlayIndicatorSelection()
    }

    const onFocusIn = (event: FocusEvent) => {
      const container = containerRef.current
      if (!container) return
      if (!isRectangleKeyboardFocusOnOutsideControl(event.target, container)) return
      if (isActiveRectangleKeyboardPanel(panelId)) {
        claimRectangleKeyboardPanel(null)
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      if (rectangleArmClaimTimerRef.current !== null) {
        window.clearTimeout(rectangleArmClaimTimerRef.current)
        rectangleArmClaimTimerRef.current = null
      }
      if (lineArmClaimTimerRef.current !== null) {
        window.clearTimeout(lineArmClaimTimerRef.current)
        lineArmClaimTimerRef.current = null
      }
      if (frvpArmClaimTimerRef.current !== null) {
        window.clearTimeout(frvpArmClaimTimerRef.current)
        frvpArmClaimTimerRef.current = null
      }
      if (anchoredVwapArmClaimTimerRef.current !== null) {
        window.clearTimeout(anchoredVwapArmClaimTimerRef.current)
        anchoredVwapArmClaimTimerRef.current = null
      }
      if (isActiveRectangleKeyboardPanel(panelId)) {
        claimRectangleKeyboardPanel(null)
      }
    }
  }, [panelId, clearDrawingSelection, clearOverlayIndicatorSelection])

  useEffect(() => {
    fixedRangeVolumeProfileRuntimeRef.current = fixedRangeVolumeProfileRuntimeById
    fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
  }, [fixedRangeVolumeProfileRuntimeById])

  const persistFixedRangeVolumeProfileInstances = useCallback(
    (next: FixedRangeVolumeProfileInstance[]) => {
      const sanitized = sanitizeFixedRangeVolumeProfileInstances(next)
      fixedRangeVolumeProfileInstancesRef.current = sanitized
      setFixedRangeVolumeProfileInstances(sanitized)
      saveWidgetFixedRangeVolumeProfileInstances(panelId, sanitized)
      fixedRangeVolumeProfileToolControllerRef.current?.sync()
      return sanitized
    },
    [panelId],
  )

  const persistRectangleInstances = useCallback(
    (next: RectangleInstance[]) => {
      const sanitized = sanitizeRectangleInstances(next)
      rectangleInstancesRef.current = sanitized
      setRectangleInstances(sanitized)
      saveWidgetRectangleInstances(panelId, sanitized)
      rectangleToolControllerRef.current?.sync()
      rectangleSeriesAttachmentRef.current?.update()
      return sanitized
    },
    [panelId],
  )

  const persistLineInstances = useCallback(
    (next: LineInstance[]) => {
      const sanitized = sanitizeLineInstances(next)
      lineInstancesRef.current = sanitized
      setLineInstances(sanitized)
      saveWidgetLineInstances(panelId, sanitized)
      lineToolControllerRef.current?.sync()
      lineSeriesAttachmentRef.current?.update()
      return sanitized
    },
    [panelId],
  )

  const persistAnchoredVwapInstances = useCallback(
    (next: AnchoredVwapInstance[]) => {
      const sanitized = sanitizeAnchoredVwapInstances(next)
      anchoredVwapInstancesRef.current = sanitized
      setAnchoredVwapInstances(sanitized)
      saveWidgetAnchoredVwapInstances(panelId, sanitized)
      const chart = chartRef.current
      const bundle = seriesRef.current
      if (chart && bundle) {
        reconcileAnchoredVwapDrawingChartBundles(chart, bundle.anchoredVwaps, sanitized)
        syncAnchoredVwapDrawingInstancesVisibility(bundle, sanitized)
      }
      anchoredVwapSeriesAttachmentRef.current?.update()
      return sanitized
    },
    [panelId],
  )

  const handleRectangleArm = useCallback(() => {
    claimRectangleKeyboardPanel(panelId)
    if (rectangleArmClaimTimerRef.current !== null) {
      window.clearTimeout(rectangleArmClaimTimerRef.current)
    }
    // The portalled menu returns focus to the header trigger after this runs,
    // which releases the claim. Restore it once that focus move has settled.
    rectangleArmClaimTimerRef.current = window.setTimeout(() => {
      rectangleArmClaimTimerRef.current = null
      claimRectangleKeyboardPanel(panelId)
    }, 0)
    const releasedFrvp = releaseFixedRangeVolumeProfileInteractionForPeerTool(
      fixedRangeVolumeProfileInteractionRef.current,
    )
    if (releasedFrvp !== fixedRangeVolumeProfileInteractionRef.current) {
      fixedRangeVolumeProfileInteractionRef.current = releasedFrvp
      setFixedRangeVolumeProfileInteraction(releasedFrvp)
      fixedRangeVolumeProfileToolControllerRef.current?.sync()
      fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
    }
    const releasedLine = releaseLineInteractionForPeerTool(lineInteractionRef.current)
    if (releasedLine !== lineInteractionRef.current) {
      lineInteractionRef.current = releasedLine
      setLineInteraction(releasedLine)
      lineToolControllerRef.current?.sync()
      lineSeriesAttachmentRef.current?.update()
    }
    const releasedAnchored = releaseAnchoredVwapDrawingInteractionForPeerTool(
      anchoredVwapInteractionRef.current,
    )
    if (releasedAnchored !== anchoredVwapInteractionRef.current) {
      anchoredVwapInteractionRef.current = releasedAnchored
      setAnchoredVwapInteraction(releasedAnchored)
      anchoredVwapToolControllerRef.current?.sync()
      anchoredVwapSeriesAttachmentRef.current?.update()
    }
    const armed = armRectangleTool(rectangleInteractionRef.current)
    rectangleInteractionRef.current = armed
    setRectangleInteraction(armed)
    rectangleToolControllerRef.current?.sync()
    rectangleSeriesAttachmentRef.current?.update()
  }, [panelId])

  const handleRectangleDelete = useCallback(
    (instanceId: string) => {
      persistRectangleInstances(
        rectangleInstancesRef.current.filter((item) => item.id !== instanceId),
      )
    },
    [persistRectangleInstances],
  )

  const handleRectangleLockToggle = useCallback(
    (instanceId: string, locked: boolean) => {
      persistRectangleInstances(
        updateRectangleInstancesById(rectangleInstancesRef.current, instanceId, (instance) =>
          setRectangleInstanceLocked(instance, locked),
        ),
      )
    },
    [persistRectangleInstances],
  )

  const handleRectangleFillColorChange = useCallback(
    (instanceId: string, fillColor: string) => {
      persistRectangleInstances(
        updateRectangleInstancesById(rectangleInstancesRef.current, instanceId, (instance) =>
          setRectangleInstanceFillColor(instance, fillColor),
        ),
      )
    },
    [persistRectangleInstances],
  )

  const handleRectangleFillOpacityChange = useCallback(
    (instanceId: string, fillOpacity: number) => {
      persistRectangleInstances(
        updateRectangleInstancesById(rectangleInstancesRef.current, instanceId, (instance) =>
          setRectangleInstanceFillOpacity(instance, fillOpacity),
        ),
      )
    },
    [persistRectangleInstances],
  )

  const handleLineArm = useCallback(() => {
    claimRectangleKeyboardPanel(panelId)
    if (lineArmClaimTimerRef.current !== null) {
      window.clearTimeout(lineArmClaimTimerRef.current)
    }
    lineArmClaimTimerRef.current = window.setTimeout(() => {
      lineArmClaimTimerRef.current = null
      claimRectangleKeyboardPanel(panelId)
    }, 0)
    const releasedFrvp = releaseFixedRangeVolumeProfileInteractionForPeerTool(
      fixedRangeVolumeProfileInteractionRef.current,
    )
    if (releasedFrvp !== fixedRangeVolumeProfileInteractionRef.current) {
      fixedRangeVolumeProfileInteractionRef.current = releasedFrvp
      setFixedRangeVolumeProfileInteraction(releasedFrvp)
      fixedRangeVolumeProfileToolControllerRef.current?.sync()
      fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
    }
    const releasedRectangle = releaseRectangleInteractionForPeerTool(
      rectangleInteractionRef.current,
    )
    if (releasedRectangle !== rectangleInteractionRef.current) {
      rectangleInteractionRef.current = releasedRectangle
      setRectangleInteraction(releasedRectangle)
      rectangleToolControllerRef.current?.sync()
      rectangleSeriesAttachmentRef.current?.update()
    }
    const releasedAnchored = releaseAnchoredVwapDrawingInteractionForPeerTool(
      anchoredVwapInteractionRef.current,
    )
    if (releasedAnchored !== anchoredVwapInteractionRef.current) {
      anchoredVwapInteractionRef.current = releasedAnchored
      setAnchoredVwapInteraction(releasedAnchored)
      anchoredVwapToolControllerRef.current?.sync()
      anchoredVwapSeriesAttachmentRef.current?.update()
    }
    const armed = armLineTool(lineInteractionRef.current)
    lineInteractionRef.current = armed
    setLineInteraction(armed)
    lineToolControllerRef.current?.sync()
    lineSeriesAttachmentRef.current?.update()
  }, [panelId])

  const handleLineDelete = useCallback(
    (instanceId: string) => {
      persistLineInstances(lineInstancesRef.current.filter((item) => item.id !== instanceId))
    },
    [persistLineInstances],
  )

  const handleAnchoredVwapArm = useCallback(() => {
    claimRectangleKeyboardPanel(panelId)
    if (anchoredVwapArmClaimTimerRef.current !== null) {
      window.clearTimeout(anchoredVwapArmClaimTimerRef.current)
    }
    // The portalled menu returns focus to the header trigger after this runs,
    // which releases the claim. Restore it once that focus move has settled.
    anchoredVwapArmClaimTimerRef.current = window.setTimeout(() => {
      anchoredVwapArmClaimTimerRef.current = null
      claimRectangleKeyboardPanel(panelId)
    }, 0)
    const releasedFrvp = releaseFixedRangeVolumeProfileInteractionForPeerTool(
      fixedRangeVolumeProfileInteractionRef.current,
    )
    if (releasedFrvp !== fixedRangeVolumeProfileInteractionRef.current) {
      fixedRangeVolumeProfileInteractionRef.current = releasedFrvp
      setFixedRangeVolumeProfileInteraction(releasedFrvp)
      fixedRangeVolumeProfileToolControllerRef.current?.sync()
    }
    const releasedRectangle = releaseRectangleInteractionForPeerTool(rectangleInteractionRef.current)
    if (releasedRectangle !== rectangleInteractionRef.current) {
      rectangleInteractionRef.current = releasedRectangle
      setRectangleInteraction(releasedRectangle)
      rectangleToolControllerRef.current?.sync()
    }
    const releasedLine = releaseLineInteractionForPeerTool(lineInteractionRef.current)
    if (releasedLine !== lineInteractionRef.current) {
      lineInteractionRef.current = releasedLine
      setLineInteraction(releasedLine)
      lineToolControllerRef.current?.sync()
    }
    const armed = armAnchoredVwapDrawingTool(anchoredVwapInteractionRef.current)
    anchoredVwapInteractionRef.current = armed
    setAnchoredVwapInteraction(armed)
    anchoredVwapToolControllerRef.current?.sync()
    anchoredVwapSeriesAttachmentRef.current?.update()
  }, [panelId])

  const handleAnchoredVwapDelete = useCallback(
    (instanceId: string) => {
      persistAnchoredVwapInstances(
        anchoredVwapInstancesRef.current.filter((item) => item.id !== instanceId),
      )
    },
    [persistAnchoredVwapInstances],
  )

  const handleAnchoredVwapLockToggle = useCallback(
    (instanceId: string, locked: boolean) => {
      persistAnchoredVwapInstances(
        updateAnchoredVwapInstancesById(anchoredVwapInstancesRef.current, instanceId, (instance) =>
          setAnchoredVwapInstanceLocked(instance, locked),
        ),
      )
    },
    [persistAnchoredVwapInstances],
  )

  const handleAnchoredVwapVisibilityToggle = useCallback(
    (instanceId: string, hidden: boolean) => {
      persistAnchoredVwapInstances(
        updateAnchoredVwapInstancesById(anchoredVwapInstancesRef.current, instanceId, (instance) =>
          setAnchoredVwapInstanceHidden(instance, hidden),
        ),
      )
    },
    [persistAnchoredVwapInstances],
  )

  const handleAnchoredVwapSettingsSave = useCallback(
    (settings: ReturnType<typeof createDefaultAnchoredVwapDrawingSettings>) => {
      if (!editingAnchoredVwapInstanceId) return
      persistAnchoredVwapInstances(
        updateAnchoredVwapInstancesById(
          anchoredVwapInstancesRef.current,
          editingAnchoredVwapInstanceId,
          (instance) => ({ ...instance, settings }),
        ),
      )
    },
    [editingAnchoredVwapInstanceId, persistAnchoredVwapInstances],
  )

  const openChartObjectSettings = useCallback((target: ChartObjectSettingsTarget) => {
    setChartObjectSettingsTarget(target)
    if (
      target.kind === 'market-indicator' &&
      target.indicatorId === 'rolling-vwap-distance'
    ) {
      // Source/threshold/line live in their own record, so this indicator uses
      // its own draft+Save dialog instead of the shared presentation dialog.
      setRollingVwapDistanceSettingsOpen(true)
      return
    }
    if (target.kind === 'aggregated-liquidations') {
      setLiquidationsSettingsOpen(true)
      return
    }
    if (target.kind === 'liquidation-event-marks') {
      setLiquidationEventMarksSettingsOpen(true)
      return
    }
    if (
      target.kind === 'liquidation-levels' ||
      target.kind === 'stop-loss-levels' ||
      target.kind === 'take-profit-levels'
    ) {
      setPriceLevelsDialogKind(
        target.kind === 'liquidation-levels'
          ? 'liquidation'
          : target.kind === 'stop-loss-levels'
            ? 'stop-loss'
            : 'take-profit',
      )
      return
    }
    if (target.kind === 'rolling-vwap') {
      setEditingRollingVwapInstanceId(target.instanceId)
      setRollingVwapSettingsOpen(true)
      return
    }
    if (target.kind === 'anchored-vwap') {
      setEditingAnchoredVwapInstanceId(target.instanceId)
      setAnchoredVwapSettingsOpen(true)
      return
    }
    if (target.kind === 'market-indicator') {
      const presentation = loadWidgetMarketIndicatorPresentation(panelId, target.indicatorId)
      setEditingMarketIndicatorId(target.indicatorId)
      setMarketIndicatorPresentation(presentation)
      const bundle = seriesRef.current
      setEditingMarketIndicatorSeriesColors(
        bundle ? readMarketIndicatorSeriesColors(bundle, target.indicatorId) : [],
      )
      setEditingMarketIndicatorSeriesLineWidths(
        bundle ? readMarketIndicatorSeriesLineWidths(bundle, target.indicatorId) : [],
      )
      setEditingMarketIndicatorSeriesLineStyles(
        bundle ? readMarketIndicatorSeriesLineStyles(bundle, target.indicatorId) : [],
      )
      setEditingSessionVwapSeriesInputs(
        bundle
          ? readSessionVwapSeriesStyleInputs(bundle, target.indicatorId, presentation)
          : null,
      )
    }
  }, [panelId])

  const handleChartObjectSettingsTargetChange = useCallback(
    (target: ChartObjectSettingsTarget | null) => {
      if (target === null) {
        setChartObjectSettingsTarget(null)
        return
      }
      openChartObjectSettings(target)
    },
    [openChartObjectSettings],
  )

  const handleRectangleVisibilityToggle = useCallback(
    (instanceId: string, hidden: boolean) => {
      persistRectangleInstances(
        updateRectangleInstancesById(rectangleInstancesRef.current, instanceId, (instance) =>
          setRectangleInstanceHidden(instance, hidden),
        ),
      )
    },
    [persistRectangleInstances],
  )

  const handleLineLockToggle = useCallback(
    (instanceId: string, locked: boolean) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceLocked(instance, locked),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleLineVisibilityToggle = useCallback(
    (instanceId: string, hidden: boolean) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceHidden(instance, hidden),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleLineStrokeColorChange = useCallback(
    (instanceId: string, strokeColor: string) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceStrokeColor(instance, strokeColor),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleLineStrokeOpacityChange = useCallback(
    (instanceId: string, strokeOpacity: number) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceStrokeOpacity(instance, strokeOpacity),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleLineWidthChange = useCallback(
    (instanceId: string, lineWidth: LineChartStrokeWidth) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceStrokeWidth(instance, lineWidth),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleLineStyleChange = useCallback(
    (instanceId: string, lineStyle: LineChartStrokeStyle) => {
      persistLineInstances(
        updateLineInstancesById(lineInstancesRef.current, instanceId, (instance) =>
          setLineInstanceStrokeStyle(instance, lineStyle),
        ),
      )
    },
    [persistLineInstances],
  )

  const handleFixedRangeVolumeProfileToggle = useCallback(
    (instanceId: string, enabled: boolean) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFixedRangeVolumeProfileInstanceEnabled(instance, enabled),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileLockToggle = useCallback(
    (instanceId: string, locked: boolean) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFixedRangeVolumeProfileInstanceLocked(instance, locked),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileRowCountChange = useCallback(
    (instanceId: string, rowCount: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => ({ ...instance, rowCount }),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileValueAreaChange = useCallback(
    (instanceId: string, valueAreaPercent: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => ({ ...instance, valueAreaPercent }),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileExtendRightChange = useCallback(
    (instanceId: string, extendRight: boolean) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFixedRangeVolumeProfileInstanceExtendRight(instance, extendRight),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileLevelStrokeColorChange = useCallback(
    (instanceId: string, kind: FrvpLevelLineKind, strokeColor: string) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFrvpInstanceLevelStrokeColor(instance, kind, strokeColor),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileLevelLineWidthChange = useCallback(
    (instanceId: string, kind: FrvpLevelLineKind, lineWidth: LineChartStrokeWidth) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFrvpInstanceLevelLineWidth(instance, kind, lineWidth),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileLevelLineStyleChange = useCallback(
    (instanceId: string, kind: FrvpLevelLineKind, lineStyle: LineChartStrokeStyle) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFrvpInstanceLevelLineStyle(instance, kind, lineStyle),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileLevelStrokeOpacityChange = useCallback(
    (instanceId: string, kind: FrvpLevelLineKind, opacityPercent: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) =>
            setFrvpInstanceLevelStrokeOpacityPercent(instance, kind, opacityPercent),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileHistogramColorChange = useCallback(
    (instanceId: string, direction: FrvpHistogramDirection, color: string) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFrvpInstanceHistogramColor(instance, direction, color),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileHistogramOpacityChange = useCallback(
    (instanceId: string, direction: FrvpHistogramDirection, opacityPercent: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) =>
            setFrvpInstanceHistogramOpacityPercent(instance, direction, opacityPercent),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileHistogramWidthChange = useCallback(
    (instanceId: string, widthPercent: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) => setFrvpInstanceHistogramWidthPercent(instance, widthPercent),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleFixedRangeVolumeProfileHistogramBarHeightChange = useCallback(
    (instanceId: string, barHeightPercent: number) => {
      persistFixedRangeVolumeProfileInstances(
        updateFixedRangeVolumeProfileInstancesById(
          fixedRangeVolumeProfileInstancesRef.current,
          instanceId,
          (instance) =>
            setFrvpInstanceHistogramBarHeightPercent(instance, barHeightPercent),
        ),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const handleMarketIndicatorSettingsClick = useCallback(
    (indicatorId: MarketIndicatorId) => {
      if (indicatorId === 'aggregated-liquidations') {
        openChartObjectSettings({ kind: 'aggregated-liquidations' })
        return
      }
      if (indicatorId === 'liquidation-event-marks') {
        openChartObjectSettings({ kind: 'liquidation-event-marks' })
        return
      }
      const priceLevelKind = priceLevelKindForIndicator(indicatorId)
      if (priceLevelKind !== null) {
        openChartObjectSettings(priceLevelSettingsTarget(priceLevelKind))
        return
      }
      openChartObjectSettings({ kind: 'market-indicator', indicatorId })
    },
    [openChartObjectSettings],
  )

  const handleLiquidationSettingsChange = useCallback(
    (next: AggregatedLiquidationsSettings) => {
      saveWidgetLiquidationsSettings(panelId, next)
      setLiquidationSettings(next)
    },
    [panelId],
  )

  /**
   * Side / label changes are render inputs only: they persist the record and
   * repaint the primitive; they never touch the event buffer, never refetch
   * history and never change the viewport. A threshold change also re-runs the
   * history effect — that is how a lower below the fetched coverage re-walks —
   * but the buffer is never cleared and the walk itself decides whether a page
   * is read: raising, and lowering inside the fetched band, issue no request.
   */
  const handleLiquidationEventMarksSettingsChange = useCallback(
    (next: LiquidationEventMarksSettings) => {
      if (liquidationEventMarksSettingsEqual(liquidationEventMarksSettingsRef.current, next)) {
        return
      }
      saveWidgetLiquidationEventMarksSettings(panelId, next)
      liquidationEventMarksSettingsRef.current = next
      setLiquidationEventMarksSettings(next)
      // A filter/side change can remove the mark under the pointer; the readout
      // must not outlive the mark it describes.
      setHoveredLiquidationEventMark(null)
    },
    [panelId],
  )

  const handlePriceLevelSettingsSave = useCallback(
    (kind: PriceLevelKind, next: LiquidationLevelsSettings) => {
      if (liquidationLevelsSettingsEqual(priceLevelSettingsRef.current[kind], next)) return
      saveWidgetPriceLevelsSettings(panelId, kind, next)
      priceLevelSettingsRef.current = {
        ...priceLevelSettingsRef.current,
        [kind]: next,
      }
      setPriceLevelSettings((current) => ({ ...current, [kind]: next }))
    },
    [panelId],
  )

  const handleMarketIndicatorPresentationChange = useCallback(
    (indicatorId: MarketIndicatorId, presentation: MarketIndicatorPresentation) => {
      setMarketIndicatorPresentation(presentation)
      saveWidgetMarketIndicatorPresentation(panelId, indicatorId, presentation)
      const bundle = seriesRef.current
      if (bundle) {
        applyMarketIndicatorPresentationToBundle(bundle, indicatorId, presentation)
      }
    },
    [panelId],
  )

  const handleFixedRangeVolumeProfileArm = useCallback(() => {
    claimRectangleKeyboardPanel(panelId)
    if (frvpArmClaimTimerRef.current !== null) {
      window.clearTimeout(frvpArmClaimTimerRef.current)
    }
    // The portalled menu returns focus to the header trigger after this runs,
    // which releases the claim. Restore it once that focus move has settled.
    frvpArmClaimTimerRef.current = window.setTimeout(() => {
      frvpArmClaimTimerRef.current = null
      claimRectangleKeyboardPanel(panelId)
    }, 0)
    const releasedRectangle = releaseRectangleInteractionForPeerTool(
      rectangleInteractionRef.current,
    )
    if (releasedRectangle !== rectangleInteractionRef.current) {
      rectangleInteractionRef.current = releasedRectangle
      setRectangleInteraction(releasedRectangle)
      rectangleToolControllerRef.current?.sync()
      rectangleSeriesAttachmentRef.current?.update()
    }
    const releasedLine = releaseLineInteractionForPeerTool(lineInteractionRef.current)
    if (releasedLine !== lineInteractionRef.current) {
      lineInteractionRef.current = releasedLine
      setLineInteraction(releasedLine)
      lineToolControllerRef.current?.sync()
      lineSeriesAttachmentRef.current?.update()
    }
    const releasedAnchored = releaseAnchoredVwapDrawingInteractionForPeerTool(
      anchoredVwapInteractionRef.current,
    )
    if (releasedAnchored !== anchoredVwapInteractionRef.current) {
      anchoredVwapInteractionRef.current = releasedAnchored
      setAnchoredVwapInteraction(releasedAnchored)
      anchoredVwapToolControllerRef.current?.sync()
      anchoredVwapSeriesAttachmentRef.current?.update()
    }
    const armed = armFixedRangeVolumeProfileTool()
    fixedRangeVolumeProfileInteractionRef.current = armed
    setFixedRangeVolumeProfileInteraction(armed)
    fixedRangeVolumeProfileToolControllerRef.current?.sync()
  }, [panelId])

  const handleFixedRangeVolumeProfileDelete = useCallback(
    (instanceId: string) => {
      persistFixedRangeVolumeProfileInstances(
        fixedRangeVolumeProfileInstancesRef.current.filter((item) => item.id !== instanceId),
      )
    },
    [persistFixedRangeVolumeProfileInstances],
  )

  const persistRollingVwapInstances = useCallback(
    (next: RollingVwapInstance[]) => {
      const sanitized = persistRollingVwapPanelInstances(next)
      rollingVwapInstancesRef.current = sanitized
      setRollingVwapInstances(sanitized)
      saveWidgetRollingVwapInstances(panelId, sanitized)
      return sanitized
    },
    [panelId],
  )

  const handleRollingVwapLockToggle = useCallback(
    (instanceId: string, locked: boolean) => {
      persistRollingVwapInstances(
        updateRollingVwapInstance(rollingVwapInstancesRef.current, instanceId, { locked }),
      )
    },
    [persistRollingVwapInstances],
  )

  const syncAllVwapVisibility = useCallback((bundle: ChartSeriesBundle) => {
    const loaded = loadedVwapContextRef.current
    syncVwapSeriesVisibility(bundle, {
      activeIndicators: activeIndicatorsRef.current,
      interval: activeIntervalRef.current,
      loadedLevel: loaded?.interval === activeIntervalRef.current ? loaded.level : null,
      loadedInterval: loaded?.interval ?? null,
      rollingVwapInstances: rollingVwapInstancesRef.current,
    })
  }, [])

  const handleRollingVwapAdd = useCallback(() => {
    const next = persistRollingVwapInstances(
      addDefaultRollingVwapPanelInstance(rollingVwapInstancesRef.current),
    )
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (chart && bundle) {
      reconcileRollingVwapChartBundles(
        chart,
        bundle.rollingVwaps,
        next,
        activeIntervalRef.current,
      )
      const created = next[next.length - 1]
      if (created && candlesRef.current.length > 0) {
        applyRollingVwapInstanceHistory(bundle, candlesRef.current, created)
      }
      syncAllVwapVisibility(bundle)
    }
  }, [persistRollingVwapInstances, syncAllVwapVisibility])

  const handleRollingVwapToggle = useCallback(
    (instanceId: string, enabled: boolean) => {
      persistRollingVwapInstances(
        toggleRollingVwapPanelInstance(rollingVwapInstancesRef.current, instanceId, enabled),
      )
      const bundle = seriesRef.current
      if (bundle) syncAllVwapVisibility(bundle)
    },
    [persistRollingVwapInstances, syncAllVwapVisibility],
  )

  const handleRollingVwapDelete = useCallback(
    (instanceId: string) => {
      const chart = chartRef.current
      const bundle = seriesRef.current
      const next = persistRollingVwapInstances(
        deleteRollingVwapPanelInstance(rollingVwapInstancesRef.current, instanceId),
      )
      if (chart && bundle) {
        reconcileRollingVwapChartBundles(
          chart,
          bundle.rollingVwaps,
          next,
          activeIntervalRef.current,
        )
      }
    },
    [persistRollingVwapInstances],
  )

  const handleRollingVwapSettingsClick = useCallback(
    (instanceId: string) => {
      openChartObjectSettings({ kind: 'rolling-vwap', instanceId })
    },
    [openChartObjectSettings],
  )

  const handleRollingVwapSettingsSave = useCallback(
    (nextSettings: ReturnType<typeof createDefaultRollingVwapSettings>) => {
      const instanceId = editingRollingVwapInstanceId
      if (!instanceId) return
      const next = persistRollingVwapInstances(
        saveRollingVwapPanelInstanceSettings(
          rollingVwapInstancesRef.current,
          instanceId,
          nextSettings,
        ),
      )
      const bundle = seriesRef.current
      const instance = findRollingVwapInstance(next, instanceId)
      const chartBundle = bundle?.rollingVwaps.get(instanceId)
      if (bundle && instance && chartBundle) {
        applyRollingVwapInstanceSettingsToChart(
          chartBundle,
          instance,
          activeIntervalRef.current,
        )
        applyRollingVwapInstanceHistory(bundle, candlesRef.current, instance)
      }
      setEditingRollingVwapInstanceId(null)
    },
    [editingRollingVwapInstanceId, persistRollingVwapInstances],
  )

  const liveVwapContext = useCallback(() => {
    const loaded = loadedVwapContextRef.current
    return {
      interval: activeIntervalRef.current,
      activeIndicators: activeIndicatorsRef.current,
      loadedLevel:
        loaded?.interval === activeIntervalRef.current ? loaded.level : null,
      loadedInterval: loaded?.interval ?? null,
    }
  }, [])

  /**
   * Which indicator series this panel shows right now. Read at apply time by
   * every history path (initial load, VWAP context, older pages, preload) so a
   * toggle made while a page is in flight never applies a stale plan.
   */
  const currentIndicatorSeriesPlan = useCallback(
    () =>
      resolveChartIndicatorSeriesPlan({
        activeIndicators: activeIndicatorsRef.current,
        interval: activeIntervalRef.current,
      }),
    [],
  )

  const handleMarketIndicatorsChange = useCallback(
    (next: MarketIndicatorId[]) => {
      saveWidgetMarketIndicators(panelId, next)
      // Disabled means zero work: drop the buffer, the coverage record and any
      // hover readout, so re-enabling starts from a clean, honest walk.
      if (!next.includes('liquidation-event-marks')) {
        setLiquidationEventMarksEvents([])
        liquidationEventMarksEventsRef.current = []
        setHoveredLiquidationEventMark(null)
        liquidationEventMarksHistoryStateRef.current = null
        setLiquidationEventMarksNotice(null)
      }
      for (const kind of PRICE_LEVEL_PAINT_ORDER) {
        if (next.includes(PRICE_LEVEL_KIND_INDICATOR[kind])) continue
        setHoveredPriceLevel((current) =>
          current !== null && current.kind === kind ? null : current,
        )
      }
      setActiveIndicators(next)
    },
    [panelId],
  )

  /**
   * Create or remove the RSI pane to match the indicator selection. The pane is
   * created through its own `IPaneApi` reference, so removing it never relies on
   * a fixed pane index and leaves candles/other overlays untouched.
   */
  const syncRsiPane = useCallback(
    (chart: IChartApi, bundle: ChartSeriesBundle) => {
      const shouldShow =
        activeIndicatorsRef.current.includes('rsi') &&
        isIndicatorSupportedOnInterval('rsi', activeIntervalRef.current)
      if (!shouldShow) {
        if (bundle.rsi) {
          // Remember the current share (default or user-dragged) before the pane
          // is destroyed: `createRsiChartPane` restores it on re-add.
          rsiPaneHeightShareRef.current =
            rsiPaneHeightShare(chart, bundle.rsi.pane) ??
            rsiPaneHeightShareRef.current
          removeRsiChartPane(chart, bundle.rsi)
          bundle.rsi = null
        }
        return
      }
      if (bundle.rsi) return
      bundle.rsi = createRsiChartPane(
        chart,
        rsiSettingsRef.current,
        rsiPaneHeightShareRef.current,
        themeRsiRenderContext(readThemeColors()),
      )
      // A new pane is appended after every existing pane, which would leave the
      // `Position: Bottom` liquidations pane above it. Move the RSI pane above
      // that pane so `Bottom` keeps meaning the last pane.
      const liquidationOverlay = liquidationOverlayRef.current
      if (liquidationOverlay?.getPosition() === 'bottom') {
        moveRsiPaneAbove(bundle.rsi, liquidationOverlay.getPaneIndex())
      }
      applyMarketIndicatorPresentationToBundle(
        bundle,
        'rsi',
        loadWidgetMarketIndicatorPresentation(panelId, 'rsi'),
      )
      setRsiPaneHistoryData(bundle.rsi, candlesRef.current)
    },
    [panelId],
  )

  /**
   * Create or remove the Rolling VWAP distance pane to match the indicator
   * selection. The pane is created through its own `IPaneApi` reference, so
   * removing it never relies on a fixed pane index and leaves candles, RSI and
   * every other overlay untouched. Hydration only runs while the pane exists
   * (opt-in): a disabled indicator derives nothing.
   */
  const syncRollingVwapDistancePane = useCallback(
    (chart: IChartApi, bundle: ChartSeriesBundle) => {
      const shouldShow =
        activeIndicatorsRef.current.includes('rolling-vwap-distance') &&
        isIndicatorSupportedOnInterval(
          'rolling-vwap-distance',
          activeIntervalRef.current,
        )
      if (!shouldShow) {
        if (bundle.rollingVwapDistance) {
          rollingVwapDistancePaneHeightShareRef.current =
            rollingVwapDistancePaneHeightShare(chart, bundle.rollingVwapDistance) ??
            rollingVwapDistancePaneHeightShareRef.current
          removeRollingVwapDistancePane(chart, bundle.rollingVwapDistance)
          bundle.rollingVwapDistance = null
        }
        return
      }
      if (!bundle.rollingVwapDistance) {
        bundle.rollingVwapDistance = createRollingVwapDistanceChartPane(
          chart,
          rollingVwapDistanceSettingsRef.current,
          rollingVwapDistancePaneHeightShareRef.current,
        )
      } else {
        applyRollingVwapDistanceSettings(
          bundle.rollingVwapDistance,
          rollingVwapDistanceSettingsRef.current,
        )
      }
      // A new pane is appended after every existing pane, which would leave the
      // `Position: Bottom` liquidations pane above it. Keep `Bottom` last.
      const liquidationOverlay = liquidationOverlayRef.current
      if (
        bundle.rollingVwapDistance &&
        liquidationOverlay?.getPosition() === 'bottom'
      ) {
        moveRollingVwapDistancePaneAbove(
          bundle.rollingVwapDistance,
          liquidationOverlay.getPaneIndex(),
        )
      }
      applyRollingVwapDistanceHistory(bundle, candlesRef.current)
    },
    [],
  )

  const handleRsiSettingsChange = useCallback(
    (next: RsiSettings) => {
      const sanitized = sanitizeRsiSettings(next)
      rsiSettingsRef.current = sanitized
      setRsiSettings(sanitized)
      saveWidgetRsiSettings(panelId, sanitized)
      const bundle = seriesRef.current
      if (!bundle?.rsi) return
      applyRsiPaneSettings(bundle.rsi, sanitized)
      setRsiPaneHistoryData(bundle.rsi, candlesRef.current)
    },
    [panelId],
  )

  const handleRollingVwapDistanceSettingsSave = useCallback(
    (next: RollingVwapDistanceSettings) => {
      const sanitized = sanitizeRollingVwapDistanceSettings(next)
      const previous = rollingVwapDistanceSettingsRef.current
      rollingVwapDistanceSettingsRef.current = sanitized
      setRollingVwapDistanceSettings(sanitized)
      saveWidgetRollingVwapDistanceSettings(panelId, sanitized)
      const bundle = seriesRef.current
      if (!bundle?.rollingVwapDistance) return
      // Threshold/glow/line changes move the fills' baseValues, the level lines
      // and the line's point colors over the already-loaded points; they never
      // refetch candles, reset the viewport or re-derive a Rolling VWAP centre.
      applyRollingVwapDistanceSettings(bundle.rollingVwapDistance, sanitized)
      // Only the pane's own Rolling VWAP window changes the centre, so only a
      // window edit needs the distances derived again.
      if (rollingVwapDistanceTimeWindowChanged(previous, sanitized)) {
        applyRollingVwapDistanceHistory(bundle, candlesRef.current)
      }
    },
    [panelId],
  )

  const handleIntervalChange = useCallback(
    (next: CandleInterval) => {
      // Re-selecting the active interval must not mark the chart as not-ready:
      // the load effect is keyed on [exchange, interval] and would not run again.
      if (
        !isMarketChartSelectionChange(
          { exchange: activeExchangeRef.current, interval: activeIntervalRef.current },
          { interval: next },
        )
      ) {
        return
      }

      const cancelled = cancelFixedRangeVolumeProfileInteraction(
        fixedRangeVolumeProfileInteractionRef.current,
      )
      if (cancelled !== fixedRangeVolumeProfileInteractionRef.current) {
        fixedRangeVolumeProfileInteractionRef.current = cancelled
        setFixedRangeVolumeProfileInteraction(cancelled)
        fixedRangeVolumeProfileToolControllerRef.current?.sync()
      }
      const cancelledRectangle = cancelRectangleInteraction(rectangleInteractionRef.current)
      if (cancelledRectangle !== rectangleInteractionRef.current) {
        rectangleInteractionRef.current = cancelledRectangle
        setRectangleInteraction(cancelledRectangle)
        rectanglePointerPreviewRef.current = { pointerTime: null, pointerPrice: null }
        rectangleToolControllerRef.current?.sync()
        rectangleSeriesAttachmentRef.current?.update()
      }
      const cancelledLine = cancelLineInteraction(lineInteractionRef.current)
      if (cancelledLine !== lineInteractionRef.current) {
        lineInteractionRef.current = cancelledLine
        setLineInteraction(cancelledLine)
        linePointerPreviewRef.current = { pointerTime: null, pointerPrice: null }
        lineToolControllerRef.current?.sync()
        lineSeriesAttachmentRef.current?.update()
      }
      const cancelledAnchored = cancelAnchoredVwapDrawingInteraction(
        anchoredVwapInteractionRef.current,
      )
      if (cancelledAnchored !== anchoredVwapInteractionRef.current) {
        anchoredVwapInteractionRef.current = cancelledAnchored
        setAnchoredVwapInteraction(cancelledAnchored)
        anchoredVwapSeriesAttachmentRef.current?.update()
      }
      saveWidgetMarketInterval(panelId, next)
      clearHoveredAccountFills()
      setDataState({ status: 'loading' })
      setChartReady(false)
      setStreamState('idle')
      setInterval(next)
    },
    [clearHoveredAccountFills, panelId],
  )

  const handleExchangeChange = useCallback(
    (next: MarketExchange) => {
      // Re-selecting the active provider must not mark the chart as not-ready.
      if (
        !isMarketChartSelectionChange(
          { exchange: activeExchangeRef.current, interval: activeIntervalRef.current },
          { exchange: next },
        )
      ) {
        return
      }

      // Invalidate and stop every old-provider request/stream before the new
      // provider state is rendered; stale responses are dropped by generation.
      saveWidgetMarketExchange(panelId, next)
      activeExchangeRef.current = next
      loadGenerationRef.current += 1
      historyReadyRef.current = false
      loadedVwapContextRef.current = null
      providerHistoryAvailableFromRef.current = null
      cancelActiveVwapContextRequest(
        vwapContextAbortRef,
        vwapContextLatestRequestIdRef,
      )
      indicatorHistoryAbortRef.current?.abort()
      indicatorHistoryAbortRef.current = null
      abortRef.current?.abort()
      abortRef.current = null
      stopKlineStream()

      setDataState({ status: 'loading' })
      setChartReady(false)
      setStreamState('idle')
      setIndicatorHistoryNotices([])
      accountFillsRangeRef.current = null
      clearAccountFills()
      clearHoveredAccountFills()
      setExchange(next)
    },
    [clearAccountFills, clearHoveredAccountFills, panelId, stopKlineStream],
  )

  const persistPositionMarkerSettings = useCallback(
    (next: PositionMarkerSettings) => {
      const sanitized = sanitizePositionMarkerSettings(next)
      positionMarkerSettingsRef.current = sanitized
      saveWidgetMarketPositionMarkerSettings(panelId, sanitized)
      setPositionMarkerSettings(sanitized)
      if (sanitized.enabled) return
      // Markers are OFF: drop the fills that only exist to render them.
      accountFillsRangeRef.current = null
      clearAccountFills()
      clearHoveredAccountFills()
    },
    [clearAccountFills, clearHoveredAccountFills, panelId],
  )

  const handlePositionMarkersChange = useCallback(
    (enabled: boolean) => {
      persistPositionMarkerSettings({ ...positionMarkerSettingsRef.current, enabled })
    },
    [persistPositionMarkerSettings],
  )

  const handlePositionMarkerSettingsChange = useCallback(
    (next: PositionMarkerSettings) => {
      persistPositionMarkerSettings(next)
    },
    [persistPositionMarkerSettings],
  )

  const handlePositionMarkersSettingsClick = useCallback(() => {
    setPositionMarkerSettingsOpen(true)
  }, [])

  useMarketWidgetSettings({
    headerSettings,
    panelId,
    marketExchange: exchange,
    onMarketExchangeChange: handleExchangeChange,
    marketInterval: interval,
    onMarketIntervalChange: handleIntervalChange,
    marketIndicators: activeIndicators,
    onMarketIndicatorsChange: handleMarketIndicatorsChange,
    marketPositionMarkersEnabled: positionMarkersEnabled,
    onMarketPositionMarkersChange: handlePositionMarkersChange,
    onMarketPositionMarkersSettingsClick: handlePositionMarkersSettingsClick,
    rollingVwapInstances,
    onRollingVwapAdd: handleRollingVwapAdd,
    onRollingVwapToggle: handleRollingVwapToggle,
    onRollingVwapSettingsClick: handleRollingVwapSettingsClick,
    onRollingVwapDelete: handleRollingVwapDelete,
    onRollingVwapLockToggle: handleRollingVwapLockToggle,
    onMarketIndicatorSettingsClick: handleMarketIndicatorSettingsClick,
    fixedRangeVolumeProfileInstances,
    onFixedRangeVolumeProfileArm: handleFixedRangeVolumeProfileArm,
    onFixedRangeVolumeProfileDelete: handleFixedRangeVolumeProfileDelete,
    onFixedRangeVolumeProfileToggle: handleFixedRangeVolumeProfileToggle,
    onFixedRangeVolumeProfileLockToggle: handleFixedRangeVolumeProfileLockToggle,
    rectangleInstances,
    onRectangleArm: handleRectangleArm,
    onRectangleDelete: handleRectangleDelete,
    onRectangleLockToggle: handleRectangleLockToggle,
    onRectangleVisibilityToggle: handleRectangleVisibilityToggle,
    onRectangleFillColorChange: handleRectangleFillColorChange,
    onRectangleFillOpacityChange: handleRectangleFillOpacityChange,
    lineInstances,
    onLineArm: handleLineArm,
    onLineDelete: handleLineDelete,
    onLineLockToggle: handleLineLockToggle,
    onLineVisibilityToggle: handleLineVisibilityToggle,
    onLineStrokeColorChange: handleLineStrokeColorChange,
    onLineStrokeOpacityChange: handleLineStrokeOpacityChange,
    onLineWidthChange: handleLineWidthChange,
    onLineStyleChange: handleLineStyleChange,
    anchoredVwapInstances,
    onAnchoredVwapArm: handleAnchoredVwapArm,
    onAnchoredVwapDelete: handleAnchoredVwapDelete,
    onAnchoredVwapLockToggle: handleAnchoredVwapLockToggle,
    onAnchoredVwapVisibilityToggle: handleAnchoredVwapVisibilityToggle,
    chartObjectSettingsTarget,
    onChartObjectSettingsTargetChange: handleChartObjectSettingsTargetChange,
    disabled: !chartReady && dataState.status === 'loading',
  })

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachFixedRangeVolumeProfileChartTool(chart, {
      getSnapshot: () => ({
        interaction: fixedRangeVolumeProfileInteractionRef.current,
        instances: fixedRangeVolumeProfileInstancesRef.current,
        runtimeById: fixedRangeVolumeProfileRuntimeRef.current,
      }),
      getSelectionInterval: () => activeIntervalRef.current,
      getIntervalDurationSeconds: () =>
        candleIntervalDurationSeconds(activeIntervalRef.current),
      getLastBarUnixTime: () => latestCandleUnixTime(candlesRef.current),
      getSeries: () => seriesRef.current?.candle ?? null,
      isAlternateToolActive: () =>
        isRectangleDrawingBlockingPeerTools(rectangleInteractionRef.current) ||
        isLineDrawingBlockingPeerTools(lineInteractionRef.current) ||
        isAnchoredVwapDrawingBlockingPeerTools(anchoredVwapInteractionRef.current),
      getLineInteraction: () => lineInteractionRef.current,
      getLineInstances: () => lineInstancesRef.current,
      getRectangleInteraction: () => rectangleInteractionRef.current,
      getRectangleInstances: () => rectangleInstancesRef.current,
      onInteractionChange: (state) => {
        fixedRangeVolumeProfileInteractionRef.current = state
        setFixedRangeVolumeProfileInteraction(state)
        fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
      },
      onExclusivePointerClaim: () => {
        const peers = clearLineAndRectangleSelectionForFrvpClaim(
          lineInteractionRef.current,
          rectangleInteractionRef.current,
        )
        if (peers.line !== lineInteractionRef.current) {
          lineInteractionRef.current = peers.line
          setLineInteraction(peers.line)
          lineToolControllerRef.current?.sync()
          lineSeriesAttachmentRef.current?.update()
        }
        if (peers.rectangle !== rectangleInteractionRef.current) {
          rectangleInteractionRef.current = peers.rectangle
          setRectangleInteraction(peers.rectangle)
          rectangleToolControllerRef.current?.sync()
          rectangleSeriesAttachmentRef.current?.update()
        }
      },
      onInstanceCompleted: (instance) => {
        persistFixedRangeVolumeProfileInstances([
          ...fixedRangeVolumeProfileInstancesRef.current,
          instance,
        ])
      },
      onInstanceUpdated: (instance) => {
        persistFixedRangeVolumeProfileInstances(
          fixedRangeVolumeProfileInstancesRef.current.map((item) =>
            item.id === instance.id ? instance : item,
          ),
        )
      },
      onRequestRender: () => {
        fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
      },
      onInstancesChange: (instances) => {
        persistFixedRangeVolumeProfileInstances([...instances])
      },
      shouldHandleKeyboardShortcut: () => isActiveRectangleKeyboardPanel(panelId),
      getAnchoredVwapDrawingInteraction: () => anchoredVwapInteractionRef.current,
      getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
      getAnchoredVwapCandles: () => candlesRef.current,
    })
    fixedRangeVolumeProfileToolControllerRef.current = controller
    controller.sync()
    return () => {
      controller.dispose()
      fixedRangeVolumeProfileToolControllerRef.current = null
    }
  }, [chartReady, panelId, persistFixedRangeVolumeProfileInstances])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachRectangleChartTool(chart, {
      getSnapshot: () => ({
        interaction: rectangleInteractionRef.current,
        instances: rectangleInstancesRef.current,
      }),
      getPointerPreview: () => rectanglePointerPreviewRef.current,
      setPointerPreview: (pointerTime, pointerPrice) => {
        rectanglePointerPreviewRef.current = { pointerTime, pointerPrice }
      },
      onInteractionChange: (state) => {
        const next = withExclusiveRectangleSelection(
          state,
          lineInteractionRef.current,
          fixedRangeVolumeProfileInteractionRef.current,
        )
        rectangleInteractionRef.current = next.rectangle
        setRectangleInteraction(next.rectangle)
        if (next.line !== lineInteractionRef.current) {
          lineInteractionRef.current = next.line
          setLineInteraction(next.line)
          lineToolControllerRef.current?.sync()
          lineSeriesAttachmentRef.current?.update()
        }
        if (next.frvp !== fixedRangeVolumeProfileInteractionRef.current) {
          fixedRangeVolumeProfileInteractionRef.current = next.frvp
          setFixedRangeVolumeProfileInteraction(next.frvp)
          fixedRangeVolumeProfileToolControllerRef.current?.sync()
          fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
        }
      },
      onInstancesChange: (instances) => {
        persistRectangleInstances(instances)
      },
      onInstanceCompleted: (instance) => {
        persistRectangleInstances([...rectangleInstancesRef.current, instance])
      },
      onInstanceUpdated: (instance) => {
        persistRectangleInstances(
          rectangleInstancesRef.current.map((item) =>
            item.id === instance.id ? instance : item,
          ),
        )
      },
      onRequestRender: () => {
        rectangleSeriesAttachmentRef.current?.update()
      },
      getChart: () => chartRef.current,
      getSeries: () => seriesRef.current?.candle ?? null,
      getIntervalDurationSeconds: () =>
        candleIntervalDurationSeconds(activeIntervalRef.current),
      getLastBarUnixTime: () => latestCandleUnixTime(candlesRef.current),
      getFixedRangeVolumeProfileInteraction: () =>
        fixedRangeVolumeProfileInteractionRef.current,
      getLineInteraction: () => lineInteractionRef.current,
      getLineInstances: () => lineInstancesRef.current,
      getFixedRangeVolumeProfileInstances: () => fixedRangeVolumeProfileInstancesRef.current,
      getFixedRangeVolumeProfileRuntime: () => fixedRangeVolumeProfileRuntimeRef.current,
      getAnchoredVwapDrawingInteraction: () => anchoredVwapInteractionRef.current,
      getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
      getAnchoredVwapCandles: () => candlesRef.current,
      shouldHandleKeyboardShortcut: () => isActiveRectangleKeyboardPanel(panelId),
    })
    rectangleToolControllerRef.current = controller
    controller.sync()
    return () => {
      controller.dispose()
      rectangleToolControllerRef.current = null
    }
  }, [chartReady, panelId, persistRectangleInstances])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachLineChartTool(chart, {
      getSnapshot: () => ({
        interaction: lineInteractionRef.current,
        instances: lineInstancesRef.current,
      }),
      getPointerPreview: () => linePointerPreviewRef.current,
      setPointerPreview: (pointerTime, pointerPrice) => {
        linePointerPreviewRef.current = { pointerTime, pointerPrice }
      },
      onInteractionChange: (state) => {
        const next = withExclusiveLineSelection(
          state,
          rectangleInteractionRef.current,
          fixedRangeVolumeProfileInteractionRef.current,
        )
        lineInteractionRef.current = next.line
        setLineInteraction(next.line)
        if (next.rectangle !== rectangleInteractionRef.current) {
          rectangleInteractionRef.current = next.rectangle
          setRectangleInteraction(next.rectangle)
          rectangleToolControllerRef.current?.sync()
          rectangleSeriesAttachmentRef.current?.update()
        }
        if (next.frvp !== fixedRangeVolumeProfileInteractionRef.current) {
          fixedRangeVolumeProfileInteractionRef.current = next.frvp
          setFixedRangeVolumeProfileInteraction(next.frvp)
          fixedRangeVolumeProfileToolControllerRef.current?.sync()
          fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
        }
      },
      onInstancesChange: (instances) => {
        persistLineInstances(instances)
      },
      onInstanceCompleted: (instance) => {
        persistLineInstances([...lineInstancesRef.current, instance])
      },
      onInstanceUpdated: (instance) => {
        persistLineInstances(
          lineInstancesRef.current.map((item) => (item.id === instance.id ? instance : item)),
        )
      },
      onRequestRender: () => {
        lineSeriesAttachmentRef.current?.update()
      },
      getChart: () => chartRef.current,
      getSeries: () => seriesRef.current?.candle ?? null,
      getIntervalDurationSeconds: () =>
        candleIntervalDurationSeconds(activeIntervalRef.current),
      getLastBarUnixTime: () => latestCandleUnixTime(candlesRef.current),
      getFixedRangeVolumeProfileInteraction: () =>
        fixedRangeVolumeProfileInteractionRef.current,
      getRectangleInteraction: () => rectangleInteractionRef.current,
      getRectangleInstances: () => rectangleInstancesRef.current,
      getFixedRangeVolumeProfileInstances: () => fixedRangeVolumeProfileInstancesRef.current,
      getFixedRangeVolumeProfileRuntime: () => fixedRangeVolumeProfileRuntimeRef.current,
      getAnchoredVwapDrawingInteraction: () => anchoredVwapInteractionRef.current,
      getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
      getAnchoredVwapCandles: () => candlesRef.current,
      shouldHandleKeyboardShortcut: () => isActiveRectangleKeyboardPanel(panelId),
    })
    lineToolControllerRef.current = controller
    controller.sync()
    return () => {
      controller.dispose()
      lineToolControllerRef.current = null
    }
  }, [chartReady, panelId, persistLineInstances])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachAnchoredVwapDrawingChartTool(chart, {
      getSnapshot: () => ({
        interaction: anchoredVwapInteractionRef.current,
        instances: anchoredVwapInstancesRef.current,
        candles: candlesRef.current,
      }),
      onInteractionChange: (state) => {
        anchoredVwapInteractionRef.current = state
        setAnchoredVwapInteraction(state)
        if (state.selectedId !== null) {
          const clearedLine = applyLineSelection(lineInteractionRef.current, null)
          if (clearedLine !== lineInteractionRef.current) {
            lineInteractionRef.current = clearedLine
            setLineInteraction(clearedLine)
            lineSeriesAttachmentRef.current?.update()
          }
          const clearedRectangle = applyRectangleSelection(rectangleInteractionRef.current, null)
          if (clearedRectangle !== rectangleInteractionRef.current) {
            rectangleInteractionRef.current = clearedRectangle
            setRectangleInteraction(clearedRectangle)
            rectangleSeriesAttachmentRef.current?.update()
          }
          const clearedFrvp = clearFixedRangeVolumeProfileSelectionForPeerClaim(
            fixedRangeVolumeProfileInteractionRef.current,
          )
          if (clearedFrvp !== fixedRangeVolumeProfileInteractionRef.current) {
            fixedRangeVolumeProfileInteractionRef.current = clearedFrvp
            setFixedRangeVolumeProfileInteraction(clearedFrvp)
            fixedRangeVolumeProfileToolControllerRef.current?.sync()
            fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
          }
        }
        anchoredVwapSeriesAttachmentRef.current?.update()
      },
      onInstancesChange: (instances) => {
        persistAnchoredVwapInstances(instances)
      },
      onInstanceUpdated: (instance) => {
        persistAnchoredVwapInstances(
          anchoredVwapInstancesRef.current.map((item) =>
            item.id === instance.id ? instance : item,
          ),
        )
      },
      onRequestRender: () => {
        anchoredVwapSeriesAttachmentRef.current?.update()
      },
      getChart: () => chartRef.current,
      getSeries: () => seriesRef.current?.candle ?? null,
      getIntervalDurationSeconds: () =>
        candleIntervalDurationSeconds(activeIntervalRef.current),
      getLastBarUnixTime: () => latestCandleUnixTime(candlesRef.current),
      getLineInteraction: () => lineInteractionRef.current,
      getRectangleInteraction: () => rectangleInteractionRef.current,
      getFixedRangeVolumeProfileInteraction: () =>
        fixedRangeVolumeProfileInteractionRef.current,
      getLineInstances: () => lineInstancesRef.current,
      getRectangleInstances: () => rectangleInstancesRef.current,
      getFixedRangeVolumeProfileInstances: () => fixedRangeVolumeProfileInstancesRef.current,
      getFixedRangeVolumeProfileRuntime: () => fixedRangeVolumeProfileRuntimeRef.current,
      isAlternateToolActive: () =>
        isFixedRangeVolumeProfileChartInteractionLocked(
          fixedRangeVolumeProfileInteractionRef.current,
        ) ||
        isRectangleDrawingBlockingPeerTools(rectangleInteractionRef.current) ||
        isLineDrawingBlockingPeerTools(lineInteractionRef.current),
      shouldHandleKeyboardShortcut: () => isActiveRectangleKeyboardPanel(panelId),
    })
    anchoredVwapToolControllerRef.current = controller
    controller.sync()
    return () => {
      controller.dispose()
      anchoredVwapToolControllerRef.current = null
    }
  }, [chartReady, panelId, persistAnchoredVwapInstances])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachChartObjectSettingsPanePointer(chart, {
      getHitTestContext: (paneX, paneY, paneRole) => {
        const bundle = seriesRef.current
        const candleSeries = bundle?.candle
        if (!bundle || !candleSeries) return null
        const loaded = loadedVwapContextRef.current
        return {
          chart,
          series: candleSeries,
          paneRole,
          paneX,
          paneY,
          interval: activeIntervalRef.current,
          intervalDurationSeconds: candleIntervalDurationSeconds(activeIntervalRef.current),
          lastBarUnixTime: latestCandleUnixTime(candlesRef.current),
          activeIndicators: activeIndicatorsRef.current,
          loadedVwapLevel:
            loaded?.interval === activeIntervalRef.current ? loaded.level : null,
          loadedVwapInterval: loaded?.interval ?? null,
          bundle,
          rectangleInteraction: rectangleInteractionRef.current,
          lineInteraction: lineInteractionRef.current,
          fixedRangeVolumeProfileInteraction: fixedRangeVolumeProfileInteractionRef.current,
          rectangleInstances: rectangleInstancesRef.current,
          lineInstances: lineInstancesRef.current,
          fixedRangeVolumeProfileInstances: fixedRangeVolumeProfileInstancesRef.current,
          fixedRangeVolumeProfileRuntime: fixedRangeVolumeProfileRuntimeRef.current,
          rollingVwapInstances: rollingVwapInstancesRef.current,
          anchoredVwapInstances: anchoredVwapInstancesRef.current,
          anchoredVwapDrawingInteraction: anchoredVwapInteractionRef.current,
          priceLevels: PRICE_LEVEL_HIT_ORDER.map((kind) => ({
            kind,
            enabled: priceLevelSupportedRef.current[kind],
            settings: priceLevelSettingsRef.current[kind],
            index: priceLevelIndexFor(kind),
          })),
        }
      },
      onActivate: (target) => {
        openChartObjectSettings(target)
      },
      onSelectOverlay: (target) => {
        setOverlayIndicatorSelection((current) =>
          applyOverlayIndicatorSelection(current, target),
        )
      },
      onDeselectOverlay: clearOverlayIndicatorSelection,
    })

    return () => {
      controller.dispose()
    }
  }, [chartReady, openChartObjectSettings, clearOverlayIndicatorSelection])

  /**
   * Right-button press-and-hold on the candle pane scales time and price around
   * the pressed chart point (Issue #236). The controller binds to the pane that
   * owns the registered candle series, so it follows pane reorder/resize and
   * never touches the RSI or Aggregated Liquidations panes. It stays idle while
   * a drawing is being created/moved/resized, and a finished drag reuses the
   * existing viewport capture so a manual price range survives reload.
   */
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const controller = attachRightDragChartScaling(chart, {
      getSeries: () => seriesRef.current?.candle ?? null,
      isBlocked: () => {
        if (
          isAnyChartDrawingNavigationLocked(
            rectangleInteractionRef.current,
            lineInteractionRef.current,
            anchoredVwapInteractionRef.current,
          )
        ) {
          return true
        }
        return isFixedRangeVolumeProfileChartInteractionLocked(
          fixedRangeVolumeProfileInteractionRef.current,
        )
      },
      onGestureEnd: scheduleMarketChartViewportPersist,
    })

    return () => {
      controller.dispose()
    }
  }, [chartReady, scheduleMarketChartViewportPersist])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachment = attachFixedRangeVolumeProfileSeriesPrimitive(bundle.candle, () => ({
      instances: resolveFixedRangeVolumeProfileInstancesForDisplay(
        fixedRangeVolumeProfileInstancesRef.current,
        fixedRangeVolumeProfileInteractionRef.current,
      ),
      runtimeById: fixedRangeVolumeProfileRuntimeRef.current,
      selectedId: fixedRangeVolumeProfileInteractionRef.current.selectedId,
      interaction: fixedRangeVolumeProfileInteractionRef.current,
      getIntervalDurationSeconds: () =>
        candleIntervalDurationSeconds(activeIntervalRef.current),
      getLastBarUnixTime: () => latestCandleUnixTime(candlesRef.current),
    }))
    fixedRangeVolumeProfileSeriesAttachmentRef.current = attachment

    const onVisibleRangeChange = () => {
      attachment.update()
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    attachment.update()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      attachment.dispose()
      fixedRangeVolumeProfileSeriesAttachmentRef.current = null
    }
  }, [chartReady])

  useEffect(() => {
    fixedRangeVolumeProfileSeriesAttachmentRef.current?.update()
  }, [fixedRangeVolumeProfileInstances, fixedRangeVolumeProfileInteraction])

  /**
   * The three price-level primitives, attached to the candle series in a fixed
   * paint order (liquidation, stop loss, take profit). They paint in the candle
   * pane only (never the RSI or Aggregated Liquidations pane) and follow pane
   * reordering, resize, pan, zoom and manual price scales. A disabled profile
   * renders nothing; the feeds are only subscribed while a profile needs them.
   */
  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachments: Partial<
      Record<PriceLevelKind, { update: () => void; dispose: () => void }>
    > = {}
    for (const kind of PRICE_LEVEL_PAINT_ORDER) {
      const kindTarget = priceLevelSettingsTarget(kind)
      attachments[kind] = attachLiquidationLevelsSeriesPrimitive(bundle.candle, () => ({
        enabled: priceLevelSupportedRef.current[kind],
        settings: priceLevelSettingsRef.current[kind],
        index: priceLevelIndexFor(kind),
        // Only the liquidation kind draws the cumulative line and its marker;
        // the trigger-order profiles keep their existing rendering.
        cumulative: kind === 'liquidation',
        spotPrice: () => {
          const candles = candlesRef.current
          const latest = candles.length > 0 ? candles[candles.length - 1] : null
          return latest === null || !Number.isFinite(latest.close) ? null : latest.close
        },
        pairedLevelPrice:
          kind === 'liquidation'
            ? () => hoveredPriceLevelRef.current?.symmetric?.pair?.price ?? null
            : undefined,
        selected: overlayIndicatorSelectionRef.current?.kind === kindTarget.kind,
        label: () => priceLevelLabel(kind),
        labelRow: PRICE_LEVEL_PAINT_ORDER.indexOf(kind),
      }))
    }
    priceLevelAttachmentsRef.current = attachments

    const onVisibleRangeChange = () => {
      for (const kind of PRICE_LEVEL_PAINT_ORDER) attachments[kind]?.update()
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    // Pane resize/reorder and manual price-scale changes repaint through the
    // library's own layout pass; a pane change still needs one explicit request
    // so no profile keeps a pre-reorder frame.
    const unsubscribePaneChange = subscribeCandlePaneChange(chart, onVisibleRangeChange)
    onVisibleRangeChange()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      unsubscribePaneChange()
      for (const kind of PRICE_LEVEL_PAINT_ORDER) attachments[kind]?.dispose()
      priceLevelAttachmentsRef.current = {}
    }
  }, [chartReady])

  /**
   * Liquidation feed: one socket for every panel that enables the liquidation
   * profile. Data notifications arrive once per applied file (never per
   * position) and only request one repaint; status notifications drive the
   * honest stale/reconnect state and are the only feed-driven React updates.
   *
   * The subscription deliberately does not depend on `chartReady`: the L4 feed
   * is exchange- and interval-independent, while `chartReady` flips to false
   * whenever the chart reloads for a new exchange or interval. Tying the
   * subscription to it closed and reopened the shared sockets on every switch
   * (Issue #306 review). Data notifications are no-ops while no primitive is
   * attached and repaint again once the chart is ready.
   *
   * Accepted residual (PR #309 review F3): an enabled profile therefore holds
   * its L4 socket even when the candle load fails and the chart never becomes
   * ready. One book-carrying socket per page with nothing to draw is the cheaper
   * failure — re-gating on `chartReady` would reopen it on every retry — and the
   * panel's notice still explains the failed chart load.
   */
  useEffect(() => {
    if (!liquidationLevelSupported) return
    const unsubscribeData = subscribeLiquidationLevelsData(() => {
      priceLevelAttachmentsRef.current.liquidation?.update()
    })
    const unsubscribeStatus = subscribeLiquidationLevelsStatus((status) => {
      setLiquidationLevelsFeedState((current) =>
        current.phase === status.phase &&
        current.attempt === status.attempt &&
        current.resyncing === status.resyncing &&
        current.error === status.error &&
        current.positionCount === status.positionCount
          ? current
          : status,
      )
      priceLevelAttachmentsRef.current.liquidation?.update()
    })
    return () => {
      unsubscribeData()
      unsubscribeStatus()
    }
  }, [liquidationLevelSupported])

  /**
   * TPSL feed: one socket serves both trigger-order profiles across every
   * panel. The subscription set is deliberately independent of *which* sibling
   * is enabled (status + both channels while any of them is on), so toggling
   * stop loss or take profit never reconnects the sibling's socket; turning
   * both off is what closes it. It likewise ignores `chartReady`, so an
   * exchange or interval switch does not drop the socket, and it carries the
   * same accepted residual as the liquidation feed above (PR #309 review F3).
   */
  useEffect(() => {
    if (!tpslSupported) return
    const unsubscribeStatus = tpslLevelsFeed.subscribeStatus((status) => {
      setTpslFeedState((current) => (current === status ? current : status))
      for (const kind of ['stop-loss', 'take-profit'] as const) {
        priceLevelAttachmentsRef.current[kind]?.update()
      }
    })
    const unsubscribeData = (['stop-loss', 'take-profit'] as const).map((kind) =>
      tpslLevelsFeed.subscribeData(TPSL_KIND_CHANNEL[kind], () => {
        priceLevelAttachmentsRef.current[kind]?.update()
      }),
    )
    return () => {
      for (const unsubscribe of unsubscribeData) unsubscribe()
      unsubscribeStatus()
    }
  }, [tpslSupported])

  useEffect(() => {
    priceLevelSettingsRef.current = priceLevelSettings
    for (const kind of PRICE_LEVEL_PAINT_ORDER) {
      priceLevelAttachmentsRef.current[kind]?.update()
    }
  }, [priceLevelSettings])

  useEffect(() => {
    priceLevelSupportedRef.current = {
      liquidation: liquidationLevelSupported,
      'stop-loss': stopLossLevelSupported,
      'take-profit': takeProfitLevelSupported,
    }
    for (const kind of PRICE_LEVEL_PAINT_ORDER) {
      priceLevelAttachmentsRef.current[kind]?.update()
    }
  }, [liquidationLevelSupported, stopLossLevelSupported, takeProfitLevelSupported])

  // The transient selection halo is painted by the profile primitive itself.
  useEffect(() => {
    for (const kind of PRICE_LEVEL_PAINT_ORDER) {
      priceLevelAttachmentsRef.current[kind]?.update()
    }
  }, [overlayIndicatorSelection])

  /**
   * A hover or settings surface may not outlive its profile: hiding a kind
   * (toggle off) hides its readout and closes its dialog without writing state
   * during a render-synchronisation effect.
   */
  const visibleHoveredPriceLevel =
    hoveredPriceLevel !== null && priceLevelSupported[hoveredPriceLevel.kind]
      ? hoveredPriceLevel
      : null
  const visiblePriceLevelsDialogKind =
    priceLevelsDialogKind !== null && priceLevelSupported[priceLevelsDialogKind]
      ? priceLevelsDialogKind
      : null

  /**
   * One chart request per hovered liquidation row change, and only while the
   * paired marker can actually paint (the cumulative line draw pass plus the
   * symmetric read-out). With either toggle off a hover changes no chart pixel,
   * so the primitive is not invalidated and the paired-level ref is cleared.
   * Moving between trigger-order rows never invalidates the liquidation
   * primitive either.
   */
  const liquidationPairedMarkerEnabled = liquidationLevelsPaintsPairedMarker(
    priceLevelSettings.liquidation,
  )
  useEffect(() => {
    const nextLiquidation =
      liquidationPairedMarkerEnabled && visibleHoveredPriceLevel?.kind === 'liquidation'
        ? visibleHoveredPriceLevel
        : null
    hoveredPriceLevelRef.current = nextLiquidation
    if (nextLiquidation === lastHoveredLiquidationRef.current) return
    lastHoveredLiquidationRef.current = nextLiquidation
    priceLevelAttachmentsRef.current.liquidation?.update()
  }, [visibleHoveredPriceLevel, liquidationPairedMarkerEnabled])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachment = attachRectangleSeriesPrimitive(bundle.candle, () => ({
      instances: rectangleInstancesRef.current,
      interaction: rectangleInteractionRef.current,
      pointerTime: rectanglePointerPreviewRef.current.pointerTime,
      pointerPrice: rectanglePointerPreviewRef.current.pointerPrice,
      intervalDurationSeconds: candleIntervalDurationSeconds(activeIntervalRef.current),
      lastBarUnixTime: latestCandleUnixTime(candlesRef.current),
    }))
    rectangleSeriesAttachmentRef.current = attachment

    const onVisibleRangeChange = () => {
      attachment.update()
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    attachment.update()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      attachment.dispose()
      rectangleSeriesAttachmentRef.current = null
    }
  }, [chartReady])

  useEffect(() => {
    rectangleSeriesAttachmentRef.current?.update()
  }, [rectangleInstances, rectangleInteraction])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachment = attachLineSeriesPrimitive(bundle.candle, () => ({
      instances: lineInstancesRef.current,
      interaction: lineInteractionRef.current,
      pointerTime: linePointerPreviewRef.current.pointerTime,
      pointerPrice: linePointerPreviewRef.current.pointerPrice,
      intervalDurationSeconds: candleIntervalDurationSeconds(activeIntervalRef.current),
      lastBarUnixTime: latestCandleUnixTime(candlesRef.current),
    }))
    lineSeriesAttachmentRef.current = attachment

    const onVisibleRangeChange = () => {
      attachment.update()
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    attachment.update()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      attachment.dispose()
      lineSeriesAttachmentRef.current = null
    }
  }, [chartReady])

  useEffect(() => {
    lineSeriesAttachmentRef.current?.update()
  }, [lineInstances, lineInteraction])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachment = attachAnchoredVwapDrawingSeriesPrimitive(
      bundle.candle,
      () => ({
        instances: anchoredVwapInstancesRef.current,
        interaction: anchoredVwapInteractionRef.current,
        candles: candlesRef.current,
        intervalDurationSeconds: candleIntervalDurationSeconds(activeIntervalRef.current),
        lastBarUnixTime: latestCandleUnixTime(candlesRef.current),
      }),
      () => chartRef.current,
    )
    anchoredVwapSeriesAttachmentRef.current = attachment

    const onVisibleRangeChange = () => {
      attachment.update()
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    attachment.update()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      attachment.dispose()
      anchoredVwapSeriesAttachmentRef.current = null
    }
  }, [chartReady])

  useEffect(() => {
    anchoredVwapSeriesAttachmentRef.current?.update()
  }, [anchoredVwapInstances, anchoredVwapInteraction])

  useEffect(() => {
    activeIndicatorsRef.current = activeIndicators
  }, [activeIndicators])

  useEffect(() => {
    rsiSettingsRef.current = rsiSettings
  }, [rsiSettings])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!bundle) return
    const plan = resolveChartIndicatorSeriesPlan({ activeIndicators, interval })
    // Forget series that are switching off, so switching them back on hydrates
    // them from current candles instead of trusting data a live tick no longer
    // updated.
    retainPlannedChartIndicatorSeries(bundle, plan)
    const loadedCandles = candlesRef.current
    const candlesMatchInterval =
      loadedCandles.length > 0 &&
      loadedCandles[loadedCandles.length - 1]?.interval === interval
    if (chartReady && historyReadyRef.current && candlesMatchInterval) {
      // Hydrate before the visibility sync below, so a just-enabled indicator is
      // already populated when its series becomes visible.
      hydratePlannedChartIndicatorSeries(bundle, loadedCandles, plan)
    }
    applyEmaIndicatorSeriesVisibility(bundle, activeIndicators)
    syncAllVwapVisibility(bundle)
    if (chart) {
      syncRsiPane(chart, bundle)
      syncRollingVwapDistancePane(chart, bundle)
    }
    syncWidgetMarketIndicatorPresentations(panelId, bundle)
  }, [
    activeIndicators,
    chartReady,
    interval,
    panelId,
    rollingVwapInstances,
    syncAllVwapVisibility,
    syncRsiPane,
    syncRollingVwapDistancePane,
  ])

  // Runs after the pane-sync effect above, so the mirrored attributes reflect
  // the bundle state of this render (including a pane the sync just removed).
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    publishRollingVwapDistancePaneAttributes(container, seriesRef.current)
  }, [
    activeIndicators,
    candleRangeRevision,
    chartReady,
    interval,
    rollingVwapDistanceSettings,
    rollingVwapInstances,
  ])

  /**
   * Liquidation event marks (#292/#299): its own buffer, merge and progressive
   * walk, gated on its own indicator so the Aggregated Liquidations pane's
   * behaviour is unchanged.
   *
   * Live relay events append into the existing buffer by event id. History
   * only extends backwards when the loaded candle window reaches past the
   * cursor coverage; the page cache and the carried cursor mean a pan inside
   * loaded data issues no request, and a page that settles for an older window
   * is dropped instead of touching live events.
   */
  useEffect(() => {
    liquidationEventMarksEventsRef.current = liquidationEventMarksEvents
    newestLiquidationEventMarkTradeTimeRef.current =
      liquidationEventMarksEvents.length === 0
        ? null
        : liquidationEventMarksEvents[liquidationEventMarksEvents.length - 1].tradeTime
    liquidationEventMarksAttachmentRef.current?.update()
  }, [liquidationEventMarksEvents])

  const mergeLiquidationEventMarkEventsIntoBuffer = useCallback(
    (incoming: AggregatedLiquidationEvent[]) => {
      if (incoming.length === 0) return
      setLiquidationEventMarksEvents((current) =>
        // Deliberately unfiltered: the buffer is a superset and paint hides the
        // sub-threshold marks. Filtering here would drop a live event inside a
        // raised band permanently once the threshold is lowered again.
        mergeLiquidationEventMarkEvents(current, incoming, {
          candleTimes: candlesRef.current.map((candle) => candle.time),
          interval: activeIntervalRef.current,
        }),
      )
    },
    [],
  )

  useEffect(() => {
    if (!liquidationEventMarksSupported) return

    // Same shared `liquidations` socket as the pane: the relay client keeps one
    // connection per channel for the whole page, so enabling both indicators
    // never dials twice.
    return subscribeWidgetStream(AGGREGATED_LIQUIDATIONS_CHANNEL, {
      onStateChange: (state) => {
        if (state === 'open') {
          setLiquidationEventMarksHistoryRevision((revision) => revision + 1)
        }
      },
      onMessage: (message) => {
        if (message.type !== 'event') return
        const event = parseAggregatedLiquidationEvent(
          (message as ServerEventMessage).payload,
        )
        if (!event) return
        mergeLiquidationEventMarkEventsIntoBuffer([event])
      },
    })
  }, [liquidationEventMarksSupported, mergeLiquidationEventMarkEventsIntoBuffer])

  useEffect(() => {
    if (!liquidationEventMarksSupported || !chartReady || !historyReadyRef.current) return
    const candleTimes = candlesRef.current.map((candle) => candle.time)
    if (candleTimes.length === 0) return

    const generation = loadGenerationRef.current
    const requestedOldestTimeMs = oldestCandleTimeMs(candleTimes)
    if (requestedOldestTimeMs === null) return
    const requestGeneration = liquidationEventMarksHistoryGenerationRef.current + 1
    liquidationEventMarksHistoryGenerationRef.current = requestGeneration
    const controller = new AbortController()
    const threshold = liquidationEventMarksSettingsRef.current.minNotionalUsd
    const socketOpened =
      liquidationEventMarksHistoryRevision !==
      liquidationEventMarksSocketRevisionRef.current
    liquidationEventMarksSocketRevisionRef.current =
      liquidationEventMarksHistoryRevision
    let disposed = false

    const run = async () => {
      if (disposed || controller.signal.aborted) return
      // A loading/covered window has nothing to warn about; the notice is
      // recomposed from the result below. This also avoids leaving a stale
      // truncation message up while older pages are actually in flight.
      setLiquidationEventMarksNotice(null)
      try {
        let historyState = liquidationEventMarksHistoryStateRef.current

        if (socketOpened) {
          // Fill what the relay stored while this panel's socket was closed,
          // stopped at the newest buffered event. A gap that hits the page cap
          // resets the progressive cursor; the walk below can continue past that
          // cap and heal the hole instead of leaving it silent.
          const gapFill = await fillAggregatedLiquidationsGap({
            sinceTradeTimeMs: newestLiquidationEventMarkTradeTimeRef.current,
            limit: AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT,
            minNotionalUsd: threshold,
            signal: controller.signal,
          })
          if (disposed || controller.signal.aborted) return
          if (requestGeneration !== liquidationEventMarksHistoryGenerationRef.current) return
          if (generation !== loadGenerationRef.current) return
          if (gapFill.events.length > 0) {
            setLiquidationEventMarksEvents((current) => {
              const merged = mergeLiquidationEventMarkEvents(current, gapFill.events, {
                candleTimes: candlesRef.current.map((candle) => candle.time),
                interval: activeIntervalRef.current,
              })
              liquidationEventMarksEventsRef.current = merged
              newestLiquidationEventMarkTradeTimeRef.current =
                merged.length === 0 ? null : merged[merged.length - 1].tradeTime
              return merged
            })
          }
          if (gapFill.truncated) {
            // The gap exceeded the 12-page fill cap. Restart the progressive
            // cursor at the head; unlike the old walk this one is not page-capped
            // and can continue until the loaded window really is covered.
            historyState = createLiquidationEventMarksHistoryState(threshold)
            liquidationEventMarksHistoryStateRef.current = historyState
          }
        }

        const result = await loadLiquidationEventMarksHistory({
          state: historyState,
          events: liquidationEventMarksEventsRef.current,
          candleTimes,
          interval,
          minNotionalUsd: threshold,
          requestedOldestTimeMs,
          signal: controller.signal,
        })
        if (disposed || controller.signal.aborted) return
        if (requestGeneration !== liquidationEventMarksHistoryGenerationRef.current) return
        if (generation !== loadGenerationRef.current) return

        liquidationEventMarksHistoryStateRef.current = result.state
        if (result.events !== liquidationEventMarksEventsRef.current) {
          // Merge against the latest state, not the snapshot the walk started
          // from, so a live event that arrived while the page was in flight is
          // never lost. Sub-threshold history is already excluded by the walk.
          setLiquidationEventMarksEvents((current) => {
            const merged = mergeLiquidationEventMarkEvents(current, result.events, {
              candleTimes: candlesRef.current.map((candle) => candle.time),
              interval: activeIntervalRef.current,
            })
            liquidationEventMarksEventsRef.current = merged
            newestLiquidationEventMarkTradeTimeRef.current =
              merged.length === 0 ? null : merged[merged.length - 1].tradeTime
            return merged
          })
        }

        let message: string | null = null
        if (result.failed !== null) {
          message = LIQUIDATION_EVENT_MARKS_HISTORY_FAILURE_NOTICE
        } else if (result.truncated) {
          // Re-derived from the *current* window: a retention truncation is
          // terminal for the walk, but a window the retained events already cover
          // has no gap to report, whatever the sticky flag says.
          message = describeLiquidationEventMarksCoverage({
            events: result.events,
            truncated: true,
            retentionMaxEvents: result.retentionMaxEvents,
            requestedOldestTimeMs,
          })
        }
        setLiquidationEventMarksNotice(
          message === null ? null : { interval, message },
        )
      } catch {
        // History is additive evidence: a failed read leaves the live events
        // already on screen untouched and the next window change retries.
      }
    }

    const chained = liquidationEventMarksRequestChainRef.current
      .catch(() => undefined)
      .then(run)
    liquidationEventMarksRequestChainRef.current = chained.catch(() => undefined)

    return () => {
      disposed = true
      controller.abort()
    }
  }, [
    candleRangeRevision,
    chartReady,
    exchange,
    interval,
    liquidationEventMarksHistoryRevision,
    liquidationEventMarksSettings.minNotionalUsd,
    liquidationEventMarksSupported,
    mergeLiquidationEventMarkEventsIntoBuffer,
  ])

  // The bucket query replaces its whole array, so refreshing the live edge
  // cannot double-count. A fixed interval (rather than a per-event debounce)
  // keeps the newest bucket fresh while it is still filling.
  useEffect(() => {
    if (!liquidationsEnabled) return
    const tick = () =>
      setLiquidationBucketsRevision((revision) => revision + 1)
    // The first tick is anchored to a wall-clock period boundary and the fixed
    // interval then keeps that phase, so every panel reads the same window at
    // the same moment and the shared request cache sees one caller rather than
    // one per panel. The period itself is unchanged: one live refresh per
    // `AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS`.
    let repeatTimer: number | null = null
    const firstTimer = window.setTimeout(() => {
      tick()
      repeatTimer = window.setInterval(
        tick,
        AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS,
      )
    }, nextLiveRefreshDelayMs(Date.now(), AGGREGATED_LIQUIDATIONS_BUCKETS_LIVE_REFRESH_MS))
    return () => {
      window.clearTimeout(firstTimer)
      if (repeatTimer !== null) window.clearInterval(repeatTimer)
    }
  }, [interval, liquidationsEnabled])

  useEffect(() => {
    if (!liquidationsEnabled || !chartReady || !historyReadyRef.current) return
    const candleTimes = candlesRef.current.map((candle) => candle.time)
    const request = buildAggregatedLiquidationsBucketRequest(candleTimes, interval)
    if (!request) return

    const generation = loadGenerationRef.current
    const controller = new AbortController()

    void (async () => {
      try {
        const response = await fetchAggregatedLiquidationsBuckets({
          interval,
          from: request.from,
          to: request.to,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (generation !== loadGenerationRef.current) return
        setLiquidationBuckets({
          exchange,
          interval,
          from: request.from,
          to: request.to,
          buckets: response.buckets,
          // Presentation only: it feeds the pane label's `LIVE`/`STALE` age.
          loadedAt: Date.now(),
        })
        setLiquidationCoverageNotice({
          interval,
          message: describeAggregatedLiquidationsBucketNotice(request, response),
        })
      } catch (error) {
        if (controller.signal.aborted) return
        if (generation !== loadGenerationRef.current) return
        // A transient failure keeps the buckets already on screen; a changed
        // range/interval/exchange clears them because they belong to another
        // chart state. The notice below explains the failure either way.
        setLiquidationBuckets((current) =>
          nextAggregatedLiquidationsBucketsAfterError(current, {
            exchange,
            interval,
            from: request.from,
            to: request.to,
          }),
        )
        setLiquidationCoverageNotice({
          interval,
          message: describeAggregatedLiquidationsBucketError(error),
        })
      }
    })()

    return () => controller.abort()
  }, [
    candleRangeRevision,
    chartReady,
    exchange,
    interval,
    liquidationBucketsRevision,
    liquidationsEnabled,
  ])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady || !liquidationsEnabled) return

    const overlay = createAggregatedLiquidationsChartOverlay(
      chart,
      liquidationSettingsRef.current.position,
      // Composed per paint and never stored: the age and `STALE` are a function
      // of the moment the pane is drawn, not of the last React render.
      () =>
        aggregatedLiquidationsPaneLabel({
          source: liquidationLabelSourceRef.current.source,
          lastAppliedAt: liquidationLabelSourceRef.current.lastAppliedAt,
          nowMs: Date.now(),
        }),
    )
    liquidationOverlayRef.current = overlay

    return () => {
      overlay.dispose()
      if (liquidationOverlayRef.current === overlay) {
        liquidationOverlayRef.current = null
      }
    }
  }, [chartReady, liquidationsEnabled])

  /**
   * The Aggregated Liquidations pane label (title · data source · feed status)
   * reads the pane's own `source` **setting** and its applied bucket window,
   * never the candle exchange, so a Hyperliquid chart states
   * `AGG LIQ · BINANCE` with the Indicators menu closed (Issue #306). Only the
   * inputs are kept current here; the overlay composes the label per paint, so
   * the age is never older than the frame.
   */
  useEffect(() => {
    liquidationLabelSourceRef.current = {
      source: liquidationSettings.source,
      lastAppliedAt: liquidationLabelLastAppliedAt,
    }
  }, [liquidationLabelLastAppliedAt, liquidationSettings.source])

  /**
   * Repaint the pane label once per second while it is shown. The label states
   * the age of the last applied bucket read, and a failing read changes no data,
   * so nothing else would repaint the pane: without this tick the age would stop
   * at whatever the last render happened to show and `STALE` would be
   * unreachable. The tick is not free: it calls the primitive's `requestRedraw()`,
   * so each second rebuilds the pane's bar models for the visible window
   * (`updateAllViews()` is bounded by `getVisibleRange()`, never by a walk over
   * the whole bucket array) and requests exactly one repaint. No data is
   * refetched and no viewport is touched.
   */
  useEffect(() => {
    if (!chartReady || !liquidationsEnabled) return
    const timer = window.setInterval(() => {
      liquidationOverlayRef.current?.update()
    }, PANE_STATUS_LABEL_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [chartReady, liquidationsEnabled])

  useEffect(() => {
    liquidationSettingsRef.current = liquidationSettings
    liquidationOverlayRef.current?.setPosition(liquidationSettings.position)
  }, [liquidationSettings])

  useEffect(() => {
    liquidationOverlayRef.current?.setSelected(
      overlayIndicatorSelection?.kind === 'aggregated-liquidations',
    )
  }, [overlayIndicatorSelection, chartReady, liquidationsEnabled])

  useEffect(() => {
    // Buckets are stamped with the request that produced them, so a response
    // (or a kept-on-error array) for another interval, exchange or range can
    // never be drawn on the current candles.
    const intervalBuckets =
      liquidationBuckets?.interval === interval &&
      liquidationBuckets.exchange === exchange
        ? liquidationBuckets.buckets
        : []
    const buckets = filterAggregatedLiquidationBucketsToCandles(
      intervalBuckets,
      candlesRef.current.map((candle) => candle.time),
    )
    liquidationOverlayRef.current?.setBuckets(buckets)
  }, [
    candleRangeRevision,
    chartReady,
    exchange,
    interval,
    liquidationBuckets,
    liquidationsEnabled,
  ])

  /**
   * Liquidation event marks (#292): one series primitive on the candle series.
   * It paints above the candles and below the crosshair, keeps no selection and
   * owns no hit-testable geometry — marks are a data overlay, not chart objects.
   * It also paints the overlay's own pane label, so the chart body states that
   * the marks are Binance data on either candle exchange (Issue #301).
   * The context reports `enabled: false` while the indicator is off or its
   * interval is unsupported, and the view then keeps no model and paints nothing.
   */
  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return

    const attachment = attachLiquidationEventMarksSeriesPrimitive(
      bundle.candle,
      (): LiquidationEventMarksPrimitiveContext => ({
        enabled: liquidationEventMarksSupportedRef.current,
        settings: liquidationEventMarksSettingsRef.current,
        events: liquidationEventMarksEventsRef.current,
        candles: candlesRef.current,
        intervalDurationSeconds: candleIntervalDurationSeconds(
          activeIntervalRef.current,
        ),
        // The pane label states the feed (Issue #301): the marks are Binance data
        // on either candle exchange, so the chart body never reads as Hyperliquid
        // liquidations while the Indicators menu is closed.
        label: liquidationEventMarksPaneLabel,
      }),
    )
    liquidationEventMarksAttachmentRef.current = attachment

    const onVisibleRangeChange = () => attachment.update()
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange)
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRangeChange)
    const unsubscribePaneChange = subscribeCandlePaneChange(chart, onVisibleRangeChange)
    onVisibleRangeChange()

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRangeChange)
      unsubscribePaneChange()
      attachment.dispose()
      liquidationEventMarksAttachmentRef.current = null
    }
  }, [chartReady])

  useEffect(() => {
    liquidationEventMarksSettingsRef.current = liquidationEventMarksSettings
    liquidationEventMarksAttachmentRef.current?.update()
  }, [liquidationEventMarksSettings])

  useEffect(() => {
    liquidationEventMarksSupportedRef.current = liquidationEventMarksSupported
    liquidationEventMarksAttachmentRef.current?.update()
  }, [liquidationEventMarksSupported])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return
    reconcileRollingVwapChartBundles(
      chart,
      bundle.rollingVwaps,
      rollingVwapInstances,
      interval,
    )
    for (const instance of rollingVwapInstances) {
      const chartBundle = bundle.rollingVwaps.get(instance.id)
      if (!chartBundle) continue
      applyRollingVwapChartInstancePresentation(chartBundle, instance, interval)
    }
    syncAllVwapVisibility(bundle)
  }, [rollingVwapInstances, interval, chartReady, syncAllVwapVisibility])

  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady) return
    reconcileAnchoredVwapDrawingChartBundles(chart, bundle.anchoredVwaps, anchoredVwapInstances)
    syncAnchoredVwapDrawingInstancesVisibility(bundle, anchoredVwapInstances)
    applyAnchoredVwapDrawingInstancesHistory(bundle, candlesRef.current, anchoredVwapInstances)
  }, [anchoredVwapInstances, chartReady])

  useEffect(() => {
    if (
      positionWallet.exchange !== 'hyperliquid' ||
      !shouldShowPositionMarkers(positionMarkersEnabled)
    ) {
      // Leaving the Hyperliquid branch (wallet or toggle change) must forget
      // the loaded range, or switching back would reuse the guard and never
      // re-fetch the (now cleared) fills.
      accountFillsRangeRef.current = null
      return
    }
    if (!chartReady) return

    const candles = candlesRef.current
    if (candles.length === 0) return
    const first = candles[0]
    const last = candles[candles.length - 1]
    const startTime = first.time * 1000
    const endTime =
      (last.time + candleIntervalDurationSeconds(interval)) * 1000
    // Wallet-scoped request identity: a different wallet must fetch its own
    // history even when the candle window (and interval) did not move.
    const rangeKey = `${positionWalletKey}:${startTime}:${endTime}`
    if (accountFillsRangeRef.current === rangeKey) return
    accountFillsRangeRef.current = rangeKey

    const controller = new AbortController()
    setAccountFillsNotice(null)
    void fetchHyperliquidAccountFillsByTime(
      positionWallet.address,
      startTime,
      endTime,
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return
        const parsed = response.fills
          .map(parseHyperliquidFill)
          .filter((fill): fill is AccountFill => fill !== null)
        if (parsed.length > 0) {
          mergeAccountFills(parsed)
        }
        setAccountFillsNotice(
          response.truncated
            ? `Showing the most recent ${response.response_cap ?? 2000} Hyperliquid fills in the loaded chart range; older fills in this window are not shown.`
            : null,
        )
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        accountFillsRangeRef.current = null
        setAccountFillsNotice(
          error instanceof Error
            ? `Could not load Hyperliquid fills: ${error.message}`
            : 'Could not load Hyperliquid fills for the loaded chart range',
        )
      })

    return () => controller.abort()
  }, [
    candleRangeRevision,
    chartReady,
    interval,
    mergeAccountFills,
    positionMarkersEnabled,
    positionWallet.exchange,
    positionWallet.address,
    positionWalletKey,
    setAccountFillsNotice,
  ])

  useEffect(() => {
    if (positionWallet.exchange !== 'hyperliquid') return
    if (!shouldShowPositionMarkers(positionMarkersEnabled)) return
    const channel = hyperliquidUserFillsChannel(positionWallet.address)
    // Shared per account channel: two panels with position markers on must not
    // open two identical fill sockets.
    return subscribeWidgetStream(channel, {
      onMessage: (message) => {
        if (message.type !== 'event') return
        const payload = message.payload
        if (!payload || typeof payload !== 'object') return
        const fills = (payload as { fills?: unknown }).fills
        if (!Array.isArray(fills)) return
        const parsed = fills
          .map(parseHyperliquidFill)
          .filter((fill): fill is AccountFill => fill !== null)
        if (parsed.length === 0) return
        mergeAccountFills(parsed)
      },
    })
  }, [
    mergeAccountFills,
    positionWallet.exchange,
    positionWallet.address,
    positionMarkersEnabled,
  ])

  useEffect(() => {
    if (positionWallet.exchange !== 'lighter') return
    if (!shouldShowPositionMarkers(positionMarkersEnabled)) return
    // One shared Lighter session serves every panel: this is a listener on the
    // account's single history/poll loop, not a request per widget.
    const applySnapshot = () => {
      const snapshot = getLighterPositionMarkersSnapshot()
      replaceAccountFills(snapshot.fills, snapshot.error ?? snapshot.notice)
    }
    applySnapshot()
    return subscribeLighterPositionMarkers(positionWallet, applySnapshot)
  }, [positionWallet, positionMarkersEnabled, replaceAccountFills])

  useEffect(() => {
    const markers = accountMarkersRef.current
    if (!markers) return
    if (!shouldShowPositionMarkers(positionMarkersEnabled) || !chartReady) {
      markers.setMarkers([])
      accountMarkersByBucketRef.current = new Map()
      return
    }

    const bucketed = bucketHyperliquidFills(accountFills, interval)
    const visible = filterHyperliquidFillsToLoadedCandles(
      bucketed,
      candlesRef.current.map((candle) => candle.time),
    )
    const byBucket = new Map<number, BucketedHyperliquidFill[]>()
    for (const fill of visible) {
      const bucket = byBucket.get(fill.bucketTime)
      if (bucket) bucket.push(fill)
      else byBucket.set(fill.bucketTime, [fill])
    }
    markers.setMarkers(
      hyperliquidFillGroupsToMarkers(
        groupHyperliquidFillMarkers(visible),
        ACCOUNT_MARKER_COLORS,
        positionMarkerSettings.size,
      ),
    )
    accountMarkersByBucketRef.current = byBucket
  }, [
    accountFills,
    candleRangeRevision,
    chartReady,
    interval,
    positionMarkerSettings.size,
    positionMarkersEnabled,
  ])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady) return

    const handleCrosshairMove = (param: MouseEventParams) => {
      const time = typeof param.time === 'number' ? param.time : null
      const next =
        time === null ? [] : (accountMarkersByBucketRef.current.get(time) ?? [])
      setHoveredAccountFillState((current) => {
        const currentFills =
          current.walletKey === positionWalletKey ? current.fills : NO_HOVERED_ACCOUNT_FILLS
        if (
          currentFills.length === next.length &&
          currentFills.every(
            (fill, index) =>
              hyperliquidFillIdentityKey(fill) ===
              (next[index] ? hyperliquidFillIdentityKey(next[index]) : null),
          )
        ) {
          return current.walletKey === positionWalletKey
            ? current
            : { walletKey: positionWalletKey, fills: NO_HOVERED_ACCOUNT_FILLS }
        }
        return { walletKey: positionWalletKey, fills: next }
      })
    }

    chart.subscribeCrosshairMove(handleCrosshairMove)
    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
    }
  }, [chartReady, positionWalletKey])

  /**
   * Hover details for the enabled price-level profiles. The row under the
   * pointer is resolved from the same live geometry the primitives paint, in the
   * fixed hit order (take profit, stop loss, liquidation), so the profile drawn
   * on top is the one the pointer explains and no sibling can block the readout.
   * It only reads state; pan, zoom, crosshair and drawing tools are untouched.
   */
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !chartReady || !anyPriceLevelSupported) return

    const resolveHovered = (param: MouseEventParams): HoveredPriceLevel | null => {
      const point = param.point
      const bundle = seriesRef.current
      if (!point || !bundle) return null
      const candlePaneIndex = bundle.candle.getPane().paneIndex()
      if (param.paneIndex !== undefined && param.paneIndex !== candlePaneIndex) return null
      // Cheap rejection first: a pointer over the candles or the price axis
      // cannot resolve a level, so the visible-band derivation is skipped for the
      // common crosshair move instead of rebuilding a profile on every pixel.
      const plotWidth = resolveLiquidationLevelsPlotWidth(chart, bundle.candle)
      if (plotWidth === null) return null
      for (const kind of PRICE_LEVEL_HIT_ORDER) {
        if (!priceLevelSupportedRef.current[kind]) continue
        const index = priceLevelIndexFor(kind)
        if (index.size() === 0) continue
        const settings = priceLevelSettingsRef.current[kind]
        const maxBarWidth = liquidationLevelsMaxBarWidthPx(
          plotWidth,
          settings.maxWidthPercent,
        )
        if (point.x < plotWidth - maxBarWidth || point.x > plotWidth) continue
        const resolved = resolveLiquidationLevelsPaneProfile({
          chart,
          series: bundle.candle,
          index,
        })
        if (!resolved) continue
        const row = hitTestLiquidationLevelsProfile({
          profile: resolved.profile,
          x: point.x,
          y: point.y,
          plotWidth: resolved.plotWidth,
          maxWidthPercent: settings.maxWidthPercent,
        })
        if (!row) continue
        const band = liquidationLevelsRowPriceBand(
          resolved.profile,
          resolved.topPrice,
          resolved.bottomPrice,
          row.row,
        )
        let tpslDetail: TpslRowDetail | null = null
        let lastAppliedAt: number | null
        if (isTpslKind(kind)) {
          const orders = tpslLevelsFeed.orders(TPSL_KIND_CHANNEL[kind])
          const rowOrders = []
          for (const position of index.positionsInRange(band.min, band.max)) {
            const order = orders.get(position.user)
            if (order) rowOrders.push(order)
          }
          // Fixed-size orders keep their requested size; whole-position orders
          // are reported as the position they close, never as a zero request.
          tpslDetail =
            rowOrders.length === 0
              ? EMPTY_TPSL_ROW_DETAIL
              : summarizeTpslRowOrders(rowOrders)
          lastAppliedAt =
            tpslLevelsFeed.status().channels[TPSL_KIND_CHANNEL[kind]].lastAppliedAt
        } else {
          lastAppliedAt = liquidationLevelsFeed.status().lastAppliedAt
        }
        let symmetric: LiquidationLevelsSymmetricReadout | null = null
        if (!isTpslKind(kind) && settings.showSymmetricReadout) {
          const candles = candlesRef.current
          const spot =
            candles.length > 0 ? candles[candles.length - 1].close : null
          if (spot !== null) {
            symmetric = resolveLiquidationLevelsSymmetricReadout({
              index,
              spot,
              readPriceLow: band.min,
              readPriceHigh: band.max,
            })
          }
        }
        return {
          kind,
          priceHigh: band.max,
          priceLow: band.min,
          long: row.long,
          short: row.short,
          count: row.count,
          lastAppliedAt,
          tpslDetail,
          symmetric,
        }
      }
      return null
    }

    const handleCrosshairMove = (param: MouseEventParams) => {
      const next = param.point === undefined ? null : resolveHovered(param)
      setHoveredPriceLevel((current) => {
        if (current === next) return current
        if (current === null || next === null) return next
        return current.kind === next.kind &&
          current.priceHigh === next.priceHigh &&
          current.priceLow === next.priceLow &&
          current.long === next.long &&
          current.short === next.short &&
          current.count === next.count &&
          current.lastAppliedAt === next.lastAppliedAt &&
          symmetricReadoutEqual(current.symmetric, next.symmetric) &&
          (current.tpslDetail === null) === (next.tpslDetail === null) &&
          (current.tpslDetail === null ||
            next.tpslDetail === null ||
            (current.tpslDetail.fixedCount === next.tpslDetail.fixedCount &&
              current.tpslDetail.wholeCount === next.tpslDetail.wholeCount &&
              current.tpslDetail.coveredCount === next.tpslDetail.coveredCount))
          ? current
          : next
      })
    }

    chart.subscribeCrosshairMove(handleCrosshairMove)
    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
      setHoveredPriceLevel(null)
    }
  }, [chartReady, anyPriceLevelSupported])

  /**
   * Hover readout for liquidation event marks (#292). The pointer resolves
   * through the same visible-bounded geometry the primitive paints, so the mark
   * it explains is the mark on screen. A cheap event-window rejection skips the
   * rebuild while the pointer is over a candle with no liquidations; it only
   * reads state, so pan, zoom, crosshair and the drawing tools are untouched.
   */
  useEffect(() => {
    const chart = chartRef.current
    const bundle = seriesRef.current
    if (!chart || !bundle || !chartReady || !liquidationEventMarksSupported) return

    const handleCrosshairMove = (param: MouseEventParams) => {
      const point = param.point
      if (!point || typeof param.time !== 'number') {
        setHoveredLiquidationEventMark(null)
        return
      }
      const candlePaneIndex = bundle.candle.getPane().paneIndex()
      if (param.paneIndex !== undefined && param.paneIndex !== candlePaneIndex) {
        setHoveredLiquidationEventMark(null)
        return
      }
      // The window is widened by the mark's own pointer reach, so this cheap
      // rejection can never drop a mark the hit target would accept. Without it
      // a 10 px target on dense candles would answer only over its own column.
      // `param.time` is in seconds and the reach is in bars, so the helper scales
      // it by the candle interval instead of adding bars to seconds.
      const prefilter = liquidationEventMarkPrefilterWindowMs({
        referenceTimeSeconds: param.time,
        barSpacing: chart.timeScale().options().barSpacing,
        intervalSeconds: candleIntervalDurationSeconds(
          activeIntervalRef.current,
        ),
      })
      const near = sliceLiquidationEventMarkEvents(
        liquidationEventMarksEventsRef.current,
        prefilter.fromMs,
        prefilter.toMs,
      )
      if (near.length === 0) {
        setHoveredLiquidationEventMark(null)
        return
      }
      const geometry = resolveLiquidationEventMarksGeometry({
        chart,
        series: bundle.candle,
        context: {
          enabled: liquidationEventMarksSupportedRef.current,
          settings: liquidationEventMarksSettingsRef.current,
          events: liquidationEventMarksEventsRef.current,
          candles: candlesRef.current,
          intervalDurationSeconds: candleIntervalDurationSeconds(
            activeIntervalRef.current,
          ),
        },
      })
      const next =
        geometry === null || point.x < 0 || point.x > geometry.plotWidth
          ? null
          : hitTestLiquidationEventMark(geometry.marks, point.x, point.y)
      setHoveredLiquidationEventMark((current) =>
        current !== null && next !== null && current.eventId === next.eventId
          ? current
          : next,
      )
    }

    chart.subscribeCrosshairMove(handleCrosshairMove)
    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
      setHoveredLiquidationEventMark(null)
    }
  }, [chartReady, liquidationEventMarksSupported])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let chart: IChartApi | null = null
    let historyListenerChart: IChartApi | null = null

    const onVisibleLogicalRangeChange = (range: LogicalRange | null) => {
      const bundle = seriesRef.current
      const activeChart = chartRef.current
      if (!bundle || !activeChart || activeChart !== historyListenerChart) return
      scheduleMarketChartViewportPersist()
      maybeRequestOlderBtcPerpHistory({
        state: infiniteHistoryRef.current,
        historyReady: historyReadyRef.current,
        exchange: activeExchangeRef.current,
        range,
        candleSeries: bundle.candle,
        candlesRef,
        generation: infiniteHistoryRef.current.generation,
        interval: activeIntervalRef.current,
        bundle,
        chart: activeChart,
        signal: abortRef.current?.signal,
        getRollingVwapInstances: () => rollingVwapInstancesRef.current,
        getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
        getIndicatorSeriesPlan: currentIndicatorSeriesPlan,
        onHistoryStateChange: refreshIndicatorHistoryNotices,
      })
    }

    const attachInfiniteHistoryListener = (targetChart: IChartApi) => {
      if (historyListenerChart === targetChart) return
      if (historyListenerChart) {
        historyListenerChart
          .timeScale()
          .unsubscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange)
      }
      targetChart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange)
      historyListenerChart = targetChart
    }

    const detachInfiniteHistoryListener = () => {
      if (!historyListenerChart) return
      historyListenerChart
        .timeScale()
        .unsubscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange)
      historyListenerChart = null
    }

    const ensureChart = () => {
      if (chart) return chart

      const width = container.clientWidth
      const height = container.clientHeight
      if (width < 2 || height < 2) return null

      // Read at creation, not when the effect mounted: a deferred first layout
      // must not create the chart with a palette the user already switched away from.
      const colors = readThemeColors()
      const chromeOptions = chartThemeChromeOptions(colors)

      chart = createChart(container, {
        ...chromeOptions,
        layout: {
          ...chromeOptions.layout,
          attributionLogo: false,
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { visible: false },
        },
        // Merge, so the chrome label color is not replaced by this border override.
        rightPriceScale: { ...chromeOptions.rightPriceScale, borderVisible: false },
        timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: true,
        },
        handleScale: {
          mouseWheel: true,
          pinch: true,
          axisPressedMouseMove: { time: true, price: true },
          axisDoubleClickReset: { time: true, price: true },
        },
        width,
        height,
      })

      const candleSeries = chart.addSeries(
        CandlestickSeries,
        btcPerpetualCandleSeriesCreateOptions(candleColorsRef.current, colors.text),
      )
      publishCandleSeriesColorOptions(container, candleSeries)
      registerCandleChartSeries(chart, candleSeries)
      // One marker primitive for the lifetime of this chart instance. Account
      // markers are always updated through `setMarkers`, never a second chart.
      accountMarkersRef.current = createSeriesMarkers(candleSeries, [])

      const { tripleEma: emaVisible, dualEma: dualEmaSeriesVisible } =
        getEmaIndicatorSeriesVisibility(activeIndicatorsRef.current)
      const emaSeries = EMA_PERIODS.map((_, index) =>
        chart!.addSeries(LineSeries, {
          color: colors.ema[index] ?? colors.ema[0],
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          visible: emaVisible,
        }),
      )
      const ema100Series = chart!.addSeries(LineSeries, {
        color: colors.ema100,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        visible: dualEmaSeriesVisible,
      })
      const ema200Series = chart!.addSeries(LineSeries, {
        color: colors.ema200,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        visible: dualEmaSeriesVisible,
      })

      const dailyVwapSeries = createDailyVwapLineSeries(chart!, false)
      const weeklyVwapSeries = createWeeklyVwapLineSeries(chart!, false)
      const monthlyVwapSeries = createMonthlyVwapLineSeries(chart!, false)
      const quarterlyVwapSeries = createQuarterlyVwapLineSeries(chart!, false)
      const yearlyVwapSeries = createYearlyVwapLineSeries(chart!, false)
      const rollingVwaps = createEmptyRollingVwapChartInstanceMap()
      reconcileRollingVwapChartBundles(
        chart!,
        rollingVwaps,
        rollingVwapInstancesRef.current,
        activeIntervalRef.current,
      )
      const anchoredVwaps = createEmptyAnchoredVwapDrawingChartInstanceMap()
      reconcileAnchoredVwapDrawingChartBundles(
        chart!,
        anchoredVwaps,
        anchoredVwapInstancesRef.current,
      )
      const rsi =
        activeIndicatorsRef.current.includes('rsi') &&
        isIndicatorSupportedOnInterval('rsi', activeIntervalRef.current)
          ? createRsiChartPane(
              chart!,
              rsiSettingsRef.current,
              null,
              themeRsiRenderContext(colors),
            )
          : null
      const rollingVwapDistance =
        activeIndicatorsRef.current.includes('rolling-vwap-distance') &&
        isIndicatorSupportedOnInterval(
          'rolling-vwap-distance',
          activeIntervalRef.current,
        )
          ? createRollingVwapDistanceChartPane(
              chart!,
              rollingVwapDistanceSettingsRef.current,
            )
          : null

      chartRef.current = chart
      seriesRef.current = {
        candle: candleSeries,
        emas: emaSeries,
        ema100: ema100Series,
        ema200: ema200Series,
        dailyVwap: dailyVwapSeries,
        weeklyVwap: weeklyVwapSeries,
        monthlyVwap: monthlyVwapSeries,
        quarterlyVwap: quarterlyVwapSeries,
        yearlyVwap: yearlyVwapSeries,
        rollingVwaps,
        anchoredVwaps,
        rsi,
        rollingVwapDistance,
      }
      syncWidgetMarketIndicatorPresentations(panelId, seriesRef.current)
      attachInfiniteHistoryListener(chart)
      return chart
    }

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return

      const { width, height } = entry.contentRect
      if (width < 2 || height < 2) return

      const activeChart = ensureChart()
      if (activeChart) {
        activeChart.applyOptions({ width, height })
      }
    })
    const onViewportPointerUp = () => {
      scheduleMarketChartViewportPersist()
    }
    container.addEventListener('pointerup', onViewportPointerUp)
    container.addEventListener('wheel', onViewportPointerUp, { passive: true })

    resizeObserver.observe(container)
    ensureChart()

    return () => {
      container.removeEventListener('pointerup', onViewportPointerUp)
      container.removeEventListener('wheel', onViewportPointerUp)
      if (viewportPersistTimerRef.current) {
        clearTimeout(viewportPersistTimerRef.current)
        viewportPersistTimerRef.current = null
      }
      flushMarketChartViewportPersist()
      detachInfiniteHistoryListener()
      resizeObserver.disconnect()
      stopKlineStream()
      abortRef.current?.abort()
      abortRef.current = null
      accountMarkersRef.current?.detach()
      accountMarkersRef.current = null
      accountMarkersByBucketRef.current = new Map()
      chart?.remove()
      chartRef.current = null
      seriesRef.current = null
      candlesRef.current = []
      historyReadyRef.current = false
    }
  }, [
    currentIndicatorSeriesPlan,
    flushMarketChartViewportPersist,
    panelId,
    refreshIndicatorHistoryNotices,
    scheduleMarketChartViewportPersist,
    stopKlineStream,
  ])

  /**
   * Re-apply theme-derived chrome when the palette changes while this chart is mounted.
   * `applyOptions` repaints the existing chart instance: no re-creation, no history refetch,
   * no viewport reset and no series/candle colour changes, except the RSI line's fixed in-band
   * contrast floor, which is derived from the same theme tokens. Chart chrome (background, the
   * axis/value label gray, pane separators, crosshair) follows the theme; the current price line
   * stays on the full text token, and series plus label plate colours do not follow the theme.
   */
  useEffect(() => {
    const root = document.documentElement
    let appliedTheme = root.dataset.theme
    const applyThemeToChart = () => {
      const chart = chartRef.current
      if (!chart) return
      const colors = readThemeColors()
      chart.applyOptions(chartThemeChromeOptions(colors))
      // Current-price line/label is series-level chrome derived from the same text token.
      // Only the price-line keys are applied; candle colors and every other series option stay.
      seriesRef.current?.candle.applyOptions(btcPerpetualCurrentPriceLineOptions(colors.text))
      const rsi = seriesRef.current?.rsi
      if (rsi) applyRsiPaneRenderContext(rsi, themeRsiRenderContext(colors))
    }
    const observer = new MutationObserver(() => {
      if (root.dataset.theme === appliedTheme) return
      appliedTheme = root.dataset.theme
      applyThemeToChart()
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const intervalLeaving = activeIntervalRef.current
    const hadPendingViewportPersist = viewportPersistTimerRef.current !== null
    if (viewportPersistTimerRef.current) {
      clearTimeout(viewportPersistTimerRef.current)
      viewportPersistTimerRef.current = null
    }
    if (hadPendingViewportPersist) {
      flushMarketChartViewportPersist(intervalLeaving, { allowWhileHistoryNotReady: true })
    } else {
      flushMarketChartViewportPersist(intervalLeaving)
    }

    activeExchangeRef.current = exchange
    activeIntervalRef.current = interval
    providerHistoryAvailableFromRef.current = null
    loadGenerationRef.current += 1
    const generation = loadGenerationRef.current
    historyReadyRef.current = false
    loadedVwapContextRef.current = null
    cancelActiveVwapContextRequest(vwapContextAbortRef, vwapContextLatestRequestIdRef)
    resetInfiniteHistoryState(infiniteHistoryRef.current, generation)

    abortRef.current?.abort()
    stopKlineStream()
    candlesRef.current = []
    syncFixedRangeVolumeProfileLiveRightEdge()

    const bundle = seriesRef.current
    if (bundle) {
      // Every series is emptied here, so no indicator series may keep claiming
      // it holds data for the candles that are about to load.
      resetChartIndicatorSeriesApplication(bundle)
      bundle.candle.setData([])
      bundle.emas.forEach((series) => series.setData([]))
      bundle.ema100.setData([])
      bundle.ema200.setData([])
      clearDailyVwapLineSeriesData(bundle.dailyVwap)
      clearWeeklyVwapLineSeriesData(bundle.weeklyVwap)
      clearMonthlyVwapLineSeriesData(bundle.monthlyVwap)
      clearQuarterlyVwapLineSeriesData(bundle.quarterlyVwap)
      clearYearlyVwapLineSeriesData(bundle.yearlyVwap)
      clearAllRollingVwapChartInstanceData(bundle, rollingVwapInstancesRef.current)
      hideAllAnchoredVwapSeries(bundle)
      if (bundle.rsi) clearRsiPaneData(bundle.rsi)
    }

    const controller = new AbortController()
    abortRef.current = controller

    const channel = marketKlineChannelForInterval(exchange, interval)
    const streamBuffer = new Map<number, MarketCandle>()
    let historyReady = false
    const initialContextLevel = requiredVwapContextLevel(activeIndicatorsRef.current, interval)

    const teardownStream = () => {
      stopKlineStream()
      streamBuffer.clear()
    }

    const unsubscribe = subscribeWidgetStream(channel, {
      onStateChange: (state) => {
        if (generation !== loadGenerationRef.current) return
        setStreamState(state)
      },
      onMessage: (message) => {
        if (generation !== loadGenerationRef.current) return
        if (message.type !== 'event') return

        const candle = parseMarketCandlePayload(
          (message as ServerEventMessage).payload,
          {
            exchange: activeExchangeRef.current,
            interval: activeIntervalRef.current,
          },
        )
        if (!candle) return

        if (!historyReady) {
          bufferStreamCandle(streamBuffer, candle)
          return
        }

        const bundleLive = seriesRef.current
        if (!bundleLive) return
        applyChartLiveCandle(
          candlesRef.current,
          candle,
          bundleLive,
          liveVwapContext(),
          rollingVwapInstancesRef.current,
          anchoredVwapInstancesRef.current,
        )
        syncFixedRangeVolumeProfileLiveRightEdge()
      },
    })
    streamUnsubscribeRef.current = unsubscribe

    const applyInitialSeries = (
      candles: MarketCandle[],
    ): { ok: true; pendingViewportRestore?: Promise<void> } | { ok: false } => {
      const bundleNow = seriesRef.current
      const chart = chartRef.current
      if (!bundleNow || !chart) return { ok: false }

      reconcileRollingVwapChartBundles(
        chart,
        bundleNow.rollingVwaps,
        rollingVwapInstancesRef.current,
        activeIntervalRef.current,
      )
      reconcileAnchoredVwapDrawingChartBundles(
        chart,
        bundleNow.anchoredVwaps,
        anchoredVwapInstancesRef.current,
      )
      applyChartHistorySeries(
        bundleNow,
        candles,
        rollingVwapInstancesRef.current,
        anchoredVwapInstancesRef.current,
        currentIndicatorSeriesPlan(),
      )
      const barCount = candles.length
      const currentInterval = activeIntervalRef.current
      let pendingViewportRestore: Promise<void> | undefined
      suppressViewportPersistRef.current = true
      try {
        const saved = loadWidgetMarketChartViewport(panelId, currentInterval)
        if (!saved) {
          applyDefaultMarketChartPresentation(chart, barCount)
        } else {
          const restoreResult = restoreMarketChartViewport(chart, saved, candles)
          if (restoreResult === 'invalid') {
            applyDefaultMarketChartPresentation(chart, barCount)
          } else if (restoreResult === 'needs_history') {
            const bundleForHistory = seriesRef.current
            if (bundleForHistory) {
              pendingViewportRestore = loadOlderHistoryUntilVisibleFrom({
                state: infiniteHistoryRef.current,
                generation: loadGenerationRef.current,
                exchange: activeExchangeRef.current,
                interval: currentInterval,
                visibleTimeRange: saved.visibleTimeRange,
                candlesRef,
                bundle: bundleForHistory,
                chart,
                signal: controller.signal,
                getRollingVwapInstances: () => rollingVwapInstancesRef.current,
                getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
                getIndicatorSeriesPlan: currentIndicatorSeriesPlan,
              })
                .then(() => {
                  if (generation !== loadGenerationRef.current) return
                  const chartAfterHistory = chartRef.current
                  if (!chartAfterHistory) return
                  const candlesAfterHistory = candlesRef.current
                  if (
                    savedVisibleTimeRangeIsRestorable(
                      saved.visibleTimeRange,
                      candlesAfterHistory,
                    )
                  ) {
                    applySavedVisibleTimeRange(
                      chartAfterHistory,
                      saved.visibleTimeRange,
                      saved.rightOffset,
                      candlesAfterHistory,
                      saved.visibleLogicalRange,
                      saved.logicalFromOffsetFromTimeAnchor,
                    )
                  } else {
                    applyDefaultMarketChartPresentation(
                      chartAfterHistory,
                      candlesAfterHistory.length,
                    )
                    const fallbackViewport = captureMarketChartViewport(
                      chartAfterHistory,
                      candlesAfterHistory,
                    )
                    if (fallbackViewport) {
                      saveWidgetMarketChartViewport(
                        panelId,
                        currentInterval,
                        fallbackViewport,
                      )
                    }
                  }
                })
                .finally(() => {
                  if (generation !== loadGenerationRef.current) return
                  suppressViewportPersistRef.current = false
                })
            }
          }
        }
      } finally {
        if (!pendingViewportRestore) {
          suppressViewportPersistRef.current = false
        }
      }
      return { ok: true, pendingViewportRestore }
    }

    void (async () => {
      try {
        const response = await fetchBtcPerpKlinesForContextLevel(
          initialContextLevel,
          interval,
          exchange,
          controller.signal,
        )
        if (generation !== loadGenerationRef.current) return
        if (response.interval !== interval) return
        if (response.exchange !== undefined && response.exchange !== exchange) return
        if (response.symbol !== marketSymbolForExchange(exchange)) return
        providerHistoryAvailableFromRef.current = response.available_from ?? null
        // Seed the provider horizon so panning never requests candles the
        // provider cannot serve.
        infiniteHistoryRef.current.availableFrom = response.available_from ?? null

        const history = response.candles.filter((c) => c.interval === interval)
        const merged = mergeHistoryWithStreamBuffer(history, streamBuffer)
        streamBuffer.clear()

        if (merged.length === 0) {
          teardownStream()
          setDataState({ status: 'empty' })
          return
        }

        for (let attempt = 0; attempt < 120; attempt += 1) {
          if (generation !== loadGenerationRef.current) return
          if (seriesRef.current && chartRef.current) break
          await new Promise((resolve) => setTimeout(resolve, 16))
        }

        if (generation !== loadGenerationRef.current) return

        candlesRef.current = [...merged]
        syncFixedRangeVolumeProfileLiveRightEdge()
        const initialSeriesResult = applyInitialSeries(merged)
        if (!initialSeriesResult.ok) {
          teardownStream()
          setDataState({
            status: 'error',
            message: 'Chart could not be initialized',
          })
          return
        }

        if (initialSeriesResult.pendingViewportRestore) {
          await initialSeriesResult.pendingViewportRestore
          if (generation !== loadGenerationRef.current) return
        }

        if (streamBuffer.size > 0) {
          const tail = [...streamBuffer.values()].sort((a, b) => a.time - b.time)
          streamBuffer.clear()
          const bundleTail = seriesRef.current
          if (bundleTail) {
            for (const candle of tail) {
              applyChartLiveCandle(
                candlesRef.current,
                candle,
                bundleTail,
                liveVwapContext(),
                rollingVwapInstancesRef.current,
                anchoredVwapInstancesRef.current,
              )
            }
            syncFixedRangeVolumeProfileLiveRightEdge()
          }
        }

        historyReady = true
        historyReadyRef.current = true
        loadedVwapContextRef.current = { level: initialContextLevel, interval }
        const bundleAfterLoad = seriesRef.current
        if (bundleAfterLoad) {
          syncAllVwapVisibility(bundleAfterLoad)
        }
        setChartReady(true)
      } catch (error) {
        if (controller.signal.aborted) return
        if (generation !== loadGenerationRef.current) return
        teardownStream()
        if (error instanceof TypeError) {
          setDataState({ status: 'offline' })
          return
        }
        const message =
          error instanceof Error ? error.message : 'Could not load market history'
        setDataState({ status: 'error', message })
      }
    })()

    return () => {
      controller.abort()
      historyReady = false
      historyReadyRef.current = false
      streamBuffer.clear()
      stopKlineStream()
    }
  }, [
    currentIndicatorSeriesPlan,
    exchange,
    flushMarketChartViewportPersist,
    interval,
    liveVwapContext,
    panelId,
    stopKlineStream,
    syncAllVwapVisibility,
    syncFixedRangeVolumeProfileLiveRightEdge,
  ])

  useEffect(() => {
    if (!chartReady || !historyReadyRef.current) return

    const currentInterval = activeIntervalRef.current
    const neededLevel = requiredVwapContextLevel(activeIndicatorsRef.current, currentInterval)
    const loaded = loadedVwapContextRef.current

    if (
      loaded?.interval === currentInterval &&
      vwapContextLevelSatisfiesLoaded(loaded.level, neededLevel)
    ) {
      cancelActiveVwapContextRequest(vwapContextAbortRef, vwapContextLatestRequestIdRef)
      const bundle = seriesRef.current
      if (bundle) syncAllVwapVisibility(bundle)
      return
    }

    const bundle = seriesRef.current
    const chart = chartRef.current
    if (!bundle || !chart) return

    cancelActiveVwapContextRequest(vwapContextAbortRef, vwapContextLatestRequestIdRef)
    const controller = new AbortController()
    vwapContextAbortRef.current = controller
    const generation = loadGenerationRef.current
    const requestId = ++vwapContextLatestRequestIdRef.current
    const requestContextLevel = neededLevel
    const owner = { controller, requestId }

    hideAllAnchoredVwapSeries(bundle)

    void (async () => {
      try {
        const response = await fetchBtcPerpKlinesForContextLevel(
          requestContextLevel,
          currentInterval,
          activeExchangeRef.current,
          controller.signal,
        )
        const stillNeeded = requiredVwapContextLevel(
          activeIndicatorsRef.current,
          activeIntervalRef.current,
        )
        if (
          !shouldApplyVwapContextResponse({
            requestGeneration: generation,
            activeGeneration: loadGenerationRef.current,
            requestInterval: currentInterval,
            responseInterval: response.interval,
            requestId,
            latestRequestId: vwapContextLatestRequestIdRef.current,
            requestContextLevel,
            stillNeededContextLevel: stillNeeded,
            requestExchange: activeExchangeRef.current,
            responseExchange: response.exchange,
          })
        ) {
          return
        }

        providerHistoryAvailableFromRef.current = response.available_from ?? null
        infiniteHistoryRef.current.availableFrom = response.available_from ?? null
        const history = response.candles.filter((c) => c.interval === currentInterval)
        const beforeCandles = candlesRef.current
        const logicalRange = chart.timeScale().getVisibleLogicalRange()
        const merged = mergeVwapContextCandles(beforeCandles, history)
        const addedCount = countPrependedCandles(beforeCandles, merged)

        candlesRef.current = merged
        applyChartHistorySeries(
          bundle,
          merged,
          rollingVwapInstancesRef.current,
          anchoredVwapInstancesRef.current,
          currentIndicatorSeriesPlan(),
        )

        const shifted = shiftVisibleLogicalRange(logicalRange, addedCount)
        if (shifted) {
          chart.timeScale().setVisibleLogicalRange(shifted)
        }

        loadedVwapContextRef.current = { level: requestContextLevel, interval: currentInterval }
        syncAllVwapVisibility(bundle)
        refreshIndicatorHistoryNotices()
      } catch (error) {
        if (isVwapContextAbortError(error)) return
        if (generation !== loadGenerationRef.current) return
      } finally {
        finalizeOwnedVwapContextRequest(vwapContextAbortRef, owner)
      }
    })()

    return () => {
      releaseOwnedVwapContextRequest(vwapContextAbortRef, vwapContextLatestRequestIdRef, owner)
    }
  }, [
    activeIndicators,
    chartReady,
    currentIndicatorSeriesPlan,
    exchange,
    interval,
    refreshIndicatorHistoryNotices,
    syncAllVwapVisibility,
  ])

  useEffect(() => {
    if (!chartReady || !historyReadyRef.current) {
      setIndicatorHistoryNotices([])
      return
    }

    const generation = loadGenerationRef.current
    const currentInterval = activeIntervalRef.current
    const plan = resolveIndicatorHistoryPlan({
      interval: currentInterval,
      indicators: activeIndicatorsRef.current,
      rollingVwapInstances: rollingVwapInstancesRef.current,
      anchoredVwapInstances: anchoredVwapInstancesRef.current,
    })
    indicatorHistoryPreloadLimitRef.current = false
    refreshIndicatorHistoryNotices()
    if (plan.requirements.length === 0) return

    const bundle = seriesRef.current
    const chart = chartRef.current
    if (!bundle || !chart) return

    indicatorHistoryAbortRef.current?.abort()
    const controller = new AbortController()
    indicatorHistoryAbortRef.current = controller

    void preloadIndicatorHistory({
      state: infiniteHistoryRef.current,
      generation,
      target: plan,
      candlesRef,
      signal: controller.signal,
      loadOlderPage: (before) =>
        loadOlderBtcPerpHistory({
          state: infiniteHistoryRef.current,
          generation,
          exchange: activeExchangeRef.current,
          interval: currentInterval,
          before,
          candlesRef,
          bundle,
          chart,
          signal: controller.signal,
          getRollingVwapInstances: () => rollingVwapInstancesRef.current,
          getAnchoredVwapInstances: () => anchoredVwapInstancesRef.current,
          getIndicatorSeriesPlan: currentIndicatorSeriesPlan,
          onHistoryStateChange: refreshIndicatorHistoryNotices,
        }),
    })
      .then((result) => {
        if (generation !== loadGenerationRef.current) return
        indicatorHistoryPreloadLimitRef.current = result === 'page-limit'
      })
      .finally(() => {
        if (indicatorHistoryAbortRef.current === controller) {
          indicatorHistoryAbortRef.current = null
        }
        if (generation !== loadGenerationRef.current) return
        refreshIndicatorHistoryNotices()
      })

    return () => {
      controller.abort()
    }
  }, [
    activeIndicators,
    anchoredVwapInstances,
    chartReady,
    currentIndicatorSeriesPlan,
    exchange,
    interval,
    refreshIndicatorHistoryNotices,
    rollingVwapInstances,
  ])

  const streamLabel = chartReady ? streamStatusLabel(streamState) : null

  // Volume profile availability is provider-driven: an FRVP selection older
  // than the provider horizon must show an explicit state, never an empty profile.
  const frvpAvailabilityNotices = fixedRangeVolumeProfileAvailabilityNotices(
    fixedRangeVolumeProfileRuntimeById,
    exchange,
  )
  const activeLiquidationCoverageNotice =
    liquidationsEnabled &&
    liquidationCoverageNotice !== null &&
    liquidationCoverageNotice.interval === interval
      ? liquidationCoverageNotice.message
      : null
  // The page-budget limit is always reported, never left to be discovered on a
  // pan: a truncated marks window names the range it really covers.
  const activeLiquidationEventMarksNotice =
    liquidationEventMarksSupported &&
    liquidationEventMarksNotice !== null &&
    liquidationEventMarksNotice.interval === interval
      ? liquidationEventMarksNotice.message
      : null
  const liquidationLevelsNotice = describeLiquidationLevelsStatus({
    enabled: priceLevelEnabled.liquidation,
    status: liquidationLevelsFeedState,
  })
  const tpslNotices = (['stop-loss', 'take-profit'] as const)
    .map((kind) =>
      describeTpslPriceLevelStatus({
        kind,
        enabled: priceLevelEnabled[kind],
        status: tpslFeedState,
      }),
    )
    .filter((notice): notice is string => notice !== null)
  // The pane computes its own Rolling VWAP, so the only notice it can raise is
  // its own time period not fitting the active chart interval.
  const rollingVwapDistanceNotice = activeIndicators.includes('rolling-vwap-distance')
    ? rollingVwapDistanceWindowNotice(rollingVwapDistanceSettings, interval)
    : null
  const historyNotices = [
    ...indicatorHistoryNotices,
    ...(rollingVwapDistanceNotice === null ? [] : [rollingVwapDistanceNotice]),
    ...frvpAvailabilityNotices,
    ...(liquidationLevelsNotice === null ? [] : [liquidationLevelsNotice]),
    ...tpslNotices,
    ...(accountFillsNotice === null ? [] : [accountFillsNotice]),
    ...(activeLiquidationCoverageNotice === null
      ? []
      : [activeLiquidationCoverageNotice]),
    ...(activeLiquidationEventMarksNotice === null
      ? []
      : [activeLiquidationEventMarksNotice]),
  ]

  // Both VWAP dialogs are per-instance, so their descriptions name the instance
  // being edited (same pattern as the line / rectangle / FRVP dialogs).
  const editingRollingVwapInstance = editingRollingVwapInstanceId
    ? findRollingVwapInstance(rollingVwapInstances, editingRollingVwapInstanceId)
    : undefined
  const editingAnchoredVwapInstance = editingAnchoredVwapInstanceId
    ? anchoredVwapInstances.find((item) => item.id === editingAnchoredVwapInstanceId)
    : undefined

  const takeProfitChannel = tpslFeedState.channels.take_profits
  const stopLossChannel = tpslFeedState.channels.stop_losses
  const tpslChannelPhase = (channel: typeof takeProfitChannel) => {
    // A live socket alone is not readiness: until this channel applies its own
    // snapshot the diagnostic phase reports syncing, never live.
    if (!channel.ready || channel.resyncing) return 'syncing'
    return tpslFeedState.phase
  }

  const fixedRangeVolumeProfileSettingsInstance =
    chartObjectSettingsTarget?.kind === 'fixed-range-volume-profile'
      ? (fixedRangeVolumeProfileInstances.find(
          (item) => item.id === chartObjectSettingsTarget.instanceId,
        ) ?? null)
      : null

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-1">
      {!chartReady && (
        <div className="absolute inset-0 z-10 flex min-h-0 flex-col bg-card/90">
          {dataState.status !== 'loading' && (
            <WidgetDataStateView state={dataState} className="flex-1" />
          )}
        </div>
      )}

      {streamLabel && (
        <div className="flex shrink-0 text-[10px] text-muted-foreground">
          <span>{streamLabel}</span>
        </div>
      )}

      {historyNotices.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="flex shrink-0 flex-wrap gap-x-2 text-[10px] text-muted-foreground"
        >
          {historyNotices.map((notice) => (
            <span key={notice}>{notice}</span>
          ))}
        </div>
      )}

      {hoveredAccountFills.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          data-testid="account-fill-readout"
          className="pointer-events-none absolute left-2 top-2 z-20 flex max-w-[min(20rem,80%)] flex-col gap-0.5 rounded-md border border-border bg-card/95 px-2 py-1 text-[10px] tabular-nums text-foreground shadow-sm"
        >
          {hoveredAccountFills.slice(0, 4).map((fill) => (
            <div key={hyperliquidFillIdentityKey(fill)} className="flex flex-col">
              <span>
                <span className={fill.side === 'B' ? 'text-up' : 'text-down'}>
                  {fill.side === 'B' ? 'Buy' : 'Sell'}
                </span>{' '}
                · {fill.price.toLocaleString(undefined, { maximumFractionDigits: 2 })} ·{' '}
                {fill.size.toLocaleString(undefined, { maximumFractionDigits: 5 })} BTC
              </span>
              <span className="text-muted-foreground">
                {formatSeriesLabel(fill.time)} · pos{' '}
                {fill.positionBefore === null
                  ? '—'
                  : fill.positionBefore.toLocaleString(undefined, {
                      maximumFractionDigits: 5,
                    })}{' '}
                →{' '}
                {fill.positionAfter === null
                  ? '—'
                  : fill.positionAfter.toLocaleString(undefined, {
                      maximumFractionDigits: 5,
                    })}
              </span>
            </div>
          ))}
          {hoveredAccountFills.length > 4 && (
            <span className="text-muted-foreground">
              +{hoveredAccountFills.length - 4} more fill
              {hoveredAccountFills.length - 4 === 1 ? '' : 's'} in this candle
            </span>
          )}
        </div>
      )}

      {visibleHoveredPriceLevel !== null && (
        <div
          role="status"
          aria-live="polite"
          data-testid="price-level-readout"
          data-price-level-kind={visibleHoveredPriceLevel.kind}
          className="pointer-events-none absolute right-2 top-2 z-20 flex max-w-[min(22rem,80%)] flex-col gap-0.5 rounded-md border border-border bg-card/95 px-2 py-1 text-[10px] tabular-nums text-foreground shadow-sm"
        >
          <span className="font-medium">
            {PRICE_LEVEL_KIND_LABEL[visibleHoveredPriceLevel.kind]} ·{' '}
            {isTpslKind(visibleHoveredPriceLevel.kind)
              ? 'current trigger orders'
              : 'current open positions'}
          </span>
          <span>
            {formatLiquidationLevelsPriceRange(
              visibleHoveredPriceLevel.priceLow,
              visibleHoveredPriceLevel.priceHigh,
            )}
          </span>
          <span>
            <span className="text-up">
              {isTpslKind(visibleHoveredPriceLevel.kind)
                ? 'Closes long (sell)'
                : 'Long'}{' '}
              {visibleHoveredPriceLevel.long.toLocaleString(undefined, {
                maximumFractionDigits: 4,
              })}{' '}
              BTC
            </span>
            {' · '}
            <span className="text-down">
              {isTpslKind(visibleHoveredPriceLevel.kind)
                ? 'Closes short (buy)'
                : 'Short'}{' '}
              {visibleHoveredPriceLevel.short.toLocaleString(undefined, {
                maximumFractionDigits: 4,
              })}{' '}
              BTC
            </span>
            {` · ${visibleHoveredPriceLevel.count} ${
              isTpslKind(visibleHoveredPriceLevel.kind) ? 'order' : 'position'
            }${visibleHoveredPriceLevel.count === 1 ? '' : 's'}`}
          </span>
          {visibleHoveredPriceLevel.kind === 'liquidation' &&
            visibleHoveredPriceLevel.symmetric !== null && (
              <>
                <span>
                  <span
                    className={
                      visibleHoveredPriceLevel.symmetric.read.side === 'long'
                        ? 'text-up'
                        : 'text-down'
                    }
                  >
                    {formatLiquidationLevelsSymmetricPercent(
                      visibleHoveredPriceLevel.symmetric.read.signedPercent,
                    )}{' '}
                    →{' '}
                    {formatLiquidationLevelsCumulativeUsd(
                      visibleHoveredPriceLevel.symmetric.read.cumulativeUsd,
                    )}
                  </span>{' '}
                  · at $
                  {visibleHoveredPriceLevel.symmetric.read.price.toLocaleString(
                    undefined,
                    { maximumFractionDigits: 2 },
                  )}
                </span>
                {visibleHoveredPriceLevel.symmetric.pair !== null ? (
                  <span>
                    <span
                      className={
                        visibleHoveredPriceLevel.symmetric.pair.side === 'long'
                          ? 'text-up'
                          : 'text-down'
                      }
                    >
                      {formatLiquidationLevelsSymmetricPercent(
                        visibleHoveredPriceLevel.symmetric.pair.signedPercent,
                      )}{' '}
                      →{' '}
                      {formatLiquidationLevelsCumulativeUsd(
                        visibleHoveredPriceLevel.symmetric.pair.cumulativeUsd,
                      )}
                    </span>{' '}
                    · at $
                    {visibleHoveredPriceLevel.symmetric.pair.price.toLocaleString(
                      undefined,
                      { maximumFractionDigits: 2 },
                    )}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    No opposite-side level for the mirror
                  </span>
                )}
              </>
            )}
          {visibleHoveredPriceLevel.tpslDetail !== null &&
            tpslRowDetailLines(visibleHoveredPriceLevel.tpslDetail).map((line) => (
              <span key={line} className="text-muted-foreground">
                {line}
              </span>
            ))}
          <span className="text-muted-foreground">
            {PRICE_LEVEL_KIND_SOURCE[visibleHoveredPriceLevel.kind]} · update{' '}
            {visibleHoveredPriceLevel.lastAppliedAt === null
              ? '—'
              : formatSeriesLabel(visibleHoveredPriceLevel.lastAppliedAt)}
          </span>
        </div>
      )}

      {hoveredLiquidationEventMark !== null && liquidationEventMarksSupported && (
        <div
          role="status"
          aria-live="polite"
          data-testid="liquidation-event-mark-readout"
          data-liquidation-event-mark-side={hoveredLiquidationEventMark.side}
          data-liquidation-event-mark-notional={hoveredLiquidationEventMark.notionalUsd}
          className="pointer-events-none absolute right-2 top-2 z-20 flex max-w-[min(22rem,80%)] flex-col gap-0.5 rounded-md border border-border bg-card/95 px-2 py-1 text-[10px] tabular-nums text-foreground shadow-sm"
        >
          <span className="font-medium">
            <span
              className={
                hoveredLiquidationEventMark.side === 'long' ? 'text-down' : 'text-up'
              }
            >
              {hoveredLiquidationEventMark.side === 'long' ? 'Long' : 'Short'}{' '}
              liquidation
            </span>{' '}
            · $
            {hoveredLiquidationEventMark.notionalUsd.toLocaleString(undefined, {
              maximumFractionDigits: 0,
            })}
          </span>
          <span>
            {formatSeriesLabel(hoveredLiquidationEventMark.tradeTimeMs)} ·{' '}
            {hoveredLiquidationEventMark.executionPrice.toLocaleString(undefined, {
              maximumFractionDigits: 2,
            })}
          </span>
          <span className="text-muted-foreground">
            {describeLiquidationEventMarkScale(hoveredLiquidationEventMark)} ·{' '}
            {hoveredLiquidationEventMark.notionalUsd <
            liquidationEventMarksSettings.labelThresholdUsd
              ? 'below label threshold'
              : hoveredLiquidationEventMark.label === null
                ? 'label hidden at this zoom'
                : 'labelled'}
          </span>
          <span
            className="text-muted-foreground"
            data-liquidation-event-mark-source="binance"
          >
            {liquidationEventMarksHoverSourceLine()}
          </span>
        </div>
      )}

      <div
        ref={containerRef}
        data-testid="btc-perp-chart"
        data-panel-id={panelId}
        data-liquidation-event-marks-events={
          liquidationEventMarksSupported ? liquidationEventMarksEvents.length : undefined
        }
        data-liquidation-event-marks-min-notional={
          liquidationEventMarksSupported
            ? liquidationEventMarksSettings.minNotionalUsd
            : undefined
        }
        data-liquidation-levels-phase={
          liquidationLevelSupported ? liquidationLevelsFeedState.phase : undefined
        }
        data-liquidation-levels-seq={
          liquidationLevelSupported && liquidationLevelsFeedState.seq !== null
            ? liquidationLevelsFeedState.seq
            : undefined
        }
        data-liquidation-levels-positions={
          liquidationLevelSupported && liquidationLevelsFeedState.positionCount > 0
            ? liquidationLevelsFeedState.positionCount
            : undefined
        }
        data-stop-loss-levels-phase={
          stopLossLevelSupported ? tpslChannelPhase(stopLossChannel) : undefined
        }
        data-stop-loss-levels-seq={
          stopLossLevelSupported && stopLossChannel.ready && stopLossChannel.seq !== null
            ? stopLossChannel.seq
            : undefined
        }
        data-stop-loss-levels-orders={
          stopLossLevelSupported && stopLossChannel.ready && stopLossChannel.orderCount > 0
            ? stopLossChannel.orderCount
            : undefined
        }
        data-take-profit-levels-phase={
          takeProfitLevelSupported ? tpslChannelPhase(takeProfitChannel) : undefined
        }
        data-take-profit-levels-seq={
          takeProfitLevelSupported && takeProfitChannel.ready && takeProfitChannel.seq !== null
            ? takeProfitChannel.seq
            : undefined
        }
        data-take-profit-levels-orders={
          takeProfitLevelSupported &&
          takeProfitChannel.ready &&
          takeProfitChannel.orderCount > 0
            ? takeProfitChannel.orderCount
            : undefined
        }
        className={cn(
          'min-h-[5rem] w-full flex-1 basis-0',
          !chartReady && 'pointer-events-none opacity-0',
        )}
        aria-hidden={!chartReady}
      />

      {/*
        Mount beside the Rolling/Anchored settings dialogs, not inside
        HeaderToolsMenu: a dialog nested in the Tools dropdown host ignores
        Radix's outside-pointerdown dismissal in this build (the menu host
        swallows the deferred click). This keeps Cancel/X/Esc/outside identical
        to the other chart-object dialogs while the Tools gear still opens it
        through the shared ChartObjectSettingsTarget.
      */}
      {headerSettings.tools === true && (
        <FixedRangeVolumeProfileSettingsDialog
          instance={fixedRangeVolumeProfileSettingsInstance}
          returnFocusId={`${panelId}-tools`}
          onOpenChange={(open) => {
            if (!open) setChartObjectSettingsTarget(null)
          }}
          onRowCountChange={handleFixedRangeVolumeProfileRowCountChange}
          onValueAreaPercentChange={handleFixedRangeVolumeProfileValueAreaChange}
          onExtendRightChange={handleFixedRangeVolumeProfileExtendRightChange}
          onHistogramColorChange={handleFixedRangeVolumeProfileHistogramColorChange}
          onHistogramOpacityChange={handleFixedRangeVolumeProfileHistogramOpacityChange}
          onHistogramWidthChange={handleFixedRangeVolumeProfileHistogramWidthChange}
          onHistogramBarHeightChange={handleFixedRangeVolumeProfileHistogramBarHeightChange}
          onLevelStrokeColorChange={handleFixedRangeVolumeProfileLevelStrokeColorChange}
          onLevelLineWidthChange={handleFixedRangeVolumeProfileLevelLineWidthChange}
          onLevelLineStyleChange={handleFixedRangeVolumeProfileLevelLineStyleChange}
          onLevelStrokeOpacityChange={handleFixedRangeVolumeProfileLevelStrokeOpacityChange}
        />
      )}
      <AnchoredVwapSettingsDialog
        open={anchoredVwapSettingsOpen}
        instanceLabel={
          editingAnchoredVwapInstance
            ? formatAnchoredVwapInstanceLabel(editingAnchoredVwapInstance)
            : undefined
        }
        savedSettings={
          editingAnchoredVwapInstance?.settings ?? createDefaultAnchoredVwapDrawingSettings()
        }
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          setAnchoredVwapSettingsOpen(open)
          if (!open) {
            setEditingAnchoredVwapInstanceId(null)
            setChartObjectSettingsTarget(null)
          }
        }}
        onSave={handleAnchoredVwapSettingsSave}
      />
      <RollingVwapDistanceSettingsDialog
        open={rollingVwapDistanceSettingsOpen}
        settings={rollingVwapDistanceSettings}
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          setRollingVwapDistanceSettingsOpen(open)
          if (!open) setChartObjectSettingsTarget(null)
        }}
        onSave={handleRollingVwapDistanceSettingsSave}
      />
      <RollingVwapSettingsDialog
        open={rollingVwapSettingsOpen}
        instanceLabel={
          editingRollingVwapInstance
            ? rollingVwapInstanceDisplayLabel(editingRollingVwapInstance)
            : undefined
        }
        savedSettings={
          editingRollingVwapInstance?.settings ?? createDefaultRollingVwapSettings()
        }
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          setRollingVwapSettingsOpen(open)
          if (!open) {
            setEditingRollingVwapInstanceId(null)
            setChartObjectSettingsTarget(null)
          }
        }}
        onSave={handleRollingVwapSettingsSave}
      />
      <AggregatedLiquidationsSettingsDialog
        open={liquidationsSettingsOpen}
        settings={liquidationSettings}
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          setLiquidationsSettingsOpen(open)
          if (!open) setChartObjectSettingsTarget(null)
        }}
        onSettingsChange={handleLiquidationSettingsChange}
      />
      <LiquidationEventMarksSettingsDialog
        open={liquidationEventMarksSettingsOpen}
        settings={liquidationEventMarksSettings}
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          setLiquidationEventMarksSettingsOpen(open)
          if (!open) setChartObjectSettingsTarget(null)
        }}
        onSettingsChange={handleLiquidationEventMarksSettingsChange}
      />
      {visiblePriceLevelsDialogKind !== null && (
        <PriceLevelsSettingsDialog
          kind={visiblePriceLevelsDialogKind}
          open
          settings={priceLevelSettings[visiblePriceLevelsDialogKind]}
          returnFocusId={`${panelId}-indicators`}
          onOpenChange={(open) => {
            if (!open) {
              setPriceLevelsDialogKind(null)
              setChartObjectSettingsTarget(null)
            }
          }}
          onSave={(next) =>
            handlePriceLevelSettingsSave(visiblePriceLevelsDialogKind, next)
          }
        />
      )}
      <MarketPositionMarkerSettingsDialog
        open={positionMarkerSettingsOpen}
        panelId={panelId}
        settings={positionMarkerSettings}
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={setPositionMarkerSettingsOpen}
        onSettingsChange={handlePositionMarkerSettingsChange}
      />
      <MarketIndicatorStyleDialog
        indicatorId={editingMarketIndicatorId}
        presentation={marketIndicatorPresentation}
        seriesColors={editingMarketIndicatorSeriesColors}
        seriesLineWidths={editingMarketIndicatorSeriesLineWidths}
        seriesLineStyles={editingMarketIndicatorSeriesLineStyles}
        rsiSettings={rsiSettings}
        sessionVwapSeriesInputs={editingSessionVwapSeriesInputs}
        returnFocusId={`${panelId}-indicators`}
        onOpenChange={(open) => {
          if (!open) {
            setEditingMarketIndicatorId(null)
            setEditingMarketIndicatorSeriesColors([])
            setEditingMarketIndicatorSeriesLineWidths([])
            setEditingMarketIndicatorSeriesLineStyles([])
            setEditingSessionVwapSeriesInputs(null)
            setChartObjectSettingsTarget(null)
          }
        }}
        onPresentationChange={handleMarketIndicatorPresentationChange}
        onRsiSettingsChange={handleRsiSettingsChange}
      />
    </div>
  )
}
