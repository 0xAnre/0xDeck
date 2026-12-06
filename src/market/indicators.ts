import type { CandleInterval, MarketExchange } from './types.ts'

export const MARKET_INDICATOR_IDS = [
  'triple-ema',
  'dual-ema',
  'daily-vwap',
  'weekly-vwap',
  'monthly-vwap',
  'quarterly-vwap',
  'yearly-vwap',
  'rolling-vwap',
  'rolling-vwap-distance',
  'rsi',
  'aggregated-liquidations',
  'liquidation-levels',
  'stop-loss-levels',
  'take-profit-levels',
  'liquidation-event-marks',
] as const

export type MarketIndicatorId = (typeof MARKET_INDICATOR_IDS)[number]

const INDICATOR_ID_SET = new Set<string>(MARKET_INDICATOR_IDS)

export function isMarketIndicatorId(value: string): value is MarketIndicatorId {
  return INDICATOR_ID_SET.has(value)
}

/** Time-based VWAP indicators that render a configurable band fill. */
export const MARKET_INDICATOR_BAND_FILL_IDS = [
  'daily-vwap',
  'weekly-vwap',
  'monthly-vwap',
  'quarterly-vwap',
  'yearly-vwap',
] as const satisfies readonly MarketIndicatorId[]

const BAND_FILL_ID_SET = new Set<string>(MARKET_INDICATOR_BAND_FILL_IDS)

export function marketIndicatorSupportsBandFill(indicatorId: MarketIndicatorId): boolean {
  return BAND_FILL_ID_SET.has(indicatorId)
}

export type VwapContextLevel = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'

export const VWAP_CONTEXT_LEVEL_ORDER: readonly VwapContextLevel[] = [
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
]

export type MarketIndicatorDefinition = {
  label: string
  supportedIntervals: readonly CandleInterval[]
  contextLevel: VwapContextLevel | null
}

export const MARKET_INDICATOR_DEFINITIONS: Record<MarketIndicatorId, MarketIndicatorDefinition> = {
  'triple-ema': {
    label: '3 EMA',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'dual-ema': {
    label: '2 EMA',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'daily-vwap': {
    label: 'Daily VWAP',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'],
    contextLevel: 'daily',
  },
  'weekly-vwap': {
    label: 'Weekly VWAP',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'],
    contextLevel: 'weekly',
  },
  'monthly-vwap': {
    label: 'Monthly VWAP',
    supportedIntervals: ['4h', '1d'],
    contextLevel: 'monthly',
  },
  'quarterly-vwap': {
    label: 'Quarterly VWAP',
    supportedIntervals: ['4h', '1d'],
    contextLevel: 'quarterly',
  },
  'yearly-vwap': {
    label: 'Yearly VWAP',
    supportedIntervals: ['1d', '1w'],
    contextLevel: 'yearly',
  },
  'rolling-vwap': {
    label: 'Rolling VWAP',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'rolling-vwap-distance': {
    // Same interval availability as Rolling VWAP: the pane's own Rolling VWAP
    // window compatibility decides whether its centre (and therefore the
    // distance) is available on the active interval.
    label: 'Rolling VWAP Distance',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  rsi: {
    label: 'RSI',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'aggregated-liquidations': {
    label: 'Aggregated Liquidations',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'liquidation-levels': {
    // Live open-position liquidation prices (MarketLens Hyperliquid L4). The
    // feed is exchange-scoped, not interval- or history-scoped, so every candle
    // interval can show the same current profile.
    label: 'Liquidation Levels',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'stop-loss-levels': {
    // Live resting stop-loss trigger orders (MarketLens L4 `tpsl`).
    label: 'Stop Loss Levels',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'take-profit-levels': {
    // Live resting take-profit trigger orders (MarketLens L4 `tpsl`).
    label: 'Take Profit Levels',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
  'liquidation-event-marks': {
    // Executed Binance USD-M liquidation events drawn inside their own candle
    // (Issue #292). Event history is paged per loaded window and the live relay
    // appends new events, so the object is available on every candle interval.
    label: 'Liquidation Event Marks',
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'],
    contextLevel: null,
  },
}

export const MARKET_INDICATOR_LABELS: Record<MarketIndicatorId, string> = Object.fromEntries(
  MARKET_INDICATOR_IDS.map((id) => [id, MARKET_INDICATOR_DEFINITIONS[id].label]),
) as Record<MarketIndicatorId, string>

export const DEFAULT_MARKET_INDICATORS: MarketIndicatorId[] = []

export type MarketIndicatorOption = {
  value: MarketIndicatorId
  label: string
  disabled: boolean
}

export function isIndicatorSupportedOnInterval(
  indicatorId: MarketIndicatorId,
  interval: CandleInterval,
): boolean {
  return MARKET_INDICATOR_DEFINITIONS[indicatorId].supportedIntervals.includes(interval)
}

/**
 * Exchange that supplies an indicator's data when it is not the chart's own
 * candles (Issue #306).
 *
 * The source never gates availability: every one of these indicators is offered
 * and works on either candle exchange. The record only supplies the explicit
 * `· Binance data` / `· Hyperliquid data` label suffix, so the user always knows
 * which feed the numbers belong to instead of the chart silently pretending the
 * values came from its own exchange.
 *
 *  - `aggregated-liquidations` reads the Binance USD-M bucket store.
 *  - the three live price-level profiles read the MarketLens Hyperliquid L4 feed.
 *
 * Rolling VWAP Distance is intentionally absent: it computes its own centre from
 * the chart's candles, so it carries no source suffix on either exchange.
 * Liquidation Event Marks are also absent: they are a Binance-only overlay
 * (Issue #292), so `MARKET_INDICATOR_EXCHANGE_ONLY` keeps that row unavailable
 * on a Hyperliquid chart instead of labelling a feed that never runs there.
 */
export const MARKET_INDICATOR_DATA_SOURCE: Partial<
  Record<MarketIndicatorId, MarketExchange>
> = {
  'liquidation-levels': 'hyperliquid',
  'stop-loss-levels': 'hyperliquid',
  'take-profit-levels': 'hyperliquid',
  'aggregated-liquidations': 'binance',
}

/**
 * Indicators whose data is bound to one exchange (Issue #292).
 *
 * The liquidation event marks are real Binance USD-M `forceOrder` executions, so
 * they never render on a Hyperliquid chart: the menu shows an explicit
 * unavailable state there and the panel never starts their buffer, relay or walk.
 * Issue #306 removed the exchange gate for the source-labelled indicators above
 * (their labels state the feed on both charts); this map is event-marks only.
 */
export const MARKET_INDICATOR_EXCHANGE_ONLY: Partial<
  Record<MarketIndicatorId, MarketExchange>
> = {
  'liquidation-event-marks': 'binance',
}

export function indicatorExchangeRequirement(
  indicatorId: MarketIndicatorId,
): MarketExchange | null {
  return MARKET_INDICATOR_EXCHANGE_ONLY[indicatorId] ?? null
}

export function isIndicatorSupportedOnExchange(
  indicatorId: MarketIndicatorId,
  exchange: MarketExchange,
): boolean {
  const required = indicatorExchangeRequirement(indicatorId)
  return required === null || required === exchange
}

/** Explicit menu wording for an exchange-scoped indicator. */
export function indicatorExchangeRequirementLabel(
  indicatorId: MarketIndicatorId,
): string | null {
  const required = indicatorExchangeRequirement(indicatorId)
  if (required === null) return null
  return required === 'hyperliquid' ? 'Hyperliquid only' : 'Binance only'
}

/** Feed an indicator reads, or `null` when it derives from the chart's candles. */
export function indicatorDataSource(
  indicatorId: MarketIndicatorId,
): MarketExchange | null {
  return MARKET_INDICATOR_DATA_SOURCE[indicatorId] ?? null
}

/** Always-visible data-source suffix, or `null` for chart-derived indicators. */
export function indicatorDataSourceLabel(indicatorId: MarketIndicatorId): string | null {
  const source = indicatorDataSource(indicatorId)
  if (source === null) return null
  return source === 'hyperliquid' ? 'Hyperliquid data' : 'Binance data'
}

/**
 * Upper-case venue token for on-chart pane labels, so the chart body states the
 * feed with the Indicators menu closed (Issue #306). One table spells a venue,
 * whatever pane paints it.
 */
export type MarketSourceToken = {
  /** Pane-label token, e.g. `HYPERLIQUID`. */
  label: string
  /** Narrow-pane fallback for `label`, e.g. `HL`. */
  compactLabel: string
}

export const MARKET_EXCHANGE_SOURCE_TOKEN: Record<MarketExchange, MarketSourceToken> = {
  binance: { label: 'BINANCE', compactLabel: 'BIN' },
  hyperliquid: { label: 'HYPERLIQUID', compactLabel: 'HL' },
}

/** Pane-label token of an indicator's feed, or `null` for chart-derived data. */
export function indicatorDataSourceToken(
  indicatorId: MarketIndicatorId,
): MarketSourceToken | null {
  const source = indicatorDataSource(indicatorId)
  return source === null ? null : MARKET_EXCHANGE_SOURCE_TOKEN[source]
}

/**
 * Label used wherever an indicator is listed or enabled: its name plus the
 * data-source suffix. The suffix is identical on Binance and Hyperliquid charts
 * because it names the feed, not the candle exchange.
 */
export function marketIndicatorListLabel(indicatorId: MarketIndicatorId): string {
  const label = MARKET_INDICATOR_DEFINITIONS[indicatorId].label
  const source = indicatorDataSourceLabel(indicatorId)
  return source === null ? label : `${label} · ${source}`
}

/**
 * Header menu options for one candle interval and chart exchange.
 *
 * Issue #306 removed the chart-exchange gate for the source-labelled indicators:
 * Aggregated Liquidations and the three price-level profiles are offered on both
 * candle exchanges and their label states the feed instead. The one remaining
 * exchange-scoped row is the Binance USD-M Liquidation Event Marks overlay
 * (Issue #292), which is disabled and suffixed `· Binance only` on a Hyperliquid
 * chart. `indicators.test.ts` pins the row set, the exact labels and both rules
 * for every interval; `useMarketWidgetSettings` registers this builder's array
 * unchanged as `marketIndicatorOptions`. The consumer path is covered by the
 * browser specs: `e2e/price-levels-app.spec.ts` (three profiles on a Binance
 * chart) and `e2e/chart-network-hygiene.spec.ts` (Aggregated Liquidations on a
 * Hyperliquid chart, row enabled and source-labelled).
 */
export function buildMarketIndicatorOptions(
  interval: CandleInterval,
  exchange: MarketExchange,
): MarketIndicatorOption[] {
  return MARKET_INDICATOR_IDS.map((id) => {
    const requirement = indicatorExchangeRequirementLabel(id)
    const exchangeSupported = isIndicatorSupportedOnExchange(id, exchange)
    const label = marketIndicatorListLabel(id)
    return {
      value: id,
      label:
        exchangeSupported || requirement === null ? label : `${label} · ${requirement}`,
      disabled: !isIndicatorSupportedOnInterval(id, interval) || !exchangeSupported,
    }
  })
}

export function compareVwapContextLevels(a: VwapContextLevel, b: VwapContextLevel): number {
  return VWAP_CONTEXT_LEVEL_ORDER.indexOf(a) - VWAP_CONTEXT_LEVEL_ORDER.indexOf(b)
}

export function vwapContextLevelCovers(
  loaded: VwapContextLevel,
  required: VwapContextLevel,
): boolean {
  return compareVwapContextLevels(loaded, required) >= 0
}

/** Widest VWAP context required by active indicators on this interval; defaults to daily for candle load. */
export function requiredVwapContextLevel(
  indicators: readonly MarketIndicatorId[],
  interval: CandleInterval,
): VwapContextLevel {
  let max: VwapContextLevel = 'daily'
  for (const id of indicators) {
    const def = MARKET_INDICATOR_DEFINITIONS[id]
    if (!def.contextLevel) continue
    if (!isIndicatorSupportedOnInterval(id, interval)) continue
    if (compareVwapContextLevels(def.contextLevel, max) > 0) {
      max = def.contextLevel
    }
  }
  return max
}

export function indicatorContextLevel(indicatorId: MarketIndicatorId): VwapContextLevel | null {
  return MARKET_INDICATOR_DEFINITIONS[indicatorId].contextLevel
}

export function shouldShowVwapIndicatorSeries(params: {
  indicatorId: MarketIndicatorId
  indicatorSelected: boolean
  interval: CandleInterval
  loadedLevel: VwapContextLevel | null
  loadedInterval: CandleInterval | null
}): boolean {
  const { indicatorId, indicatorSelected, interval, loadedLevel, loadedInterval } = params
  if (!indicatorSelected) return false
  if (!isIndicatorSupportedOnInterval(indicatorId, interval)) return false
  const needed = indicatorContextLevel(indicatorId)
  if (!needed) return false
  if (loadedInterval !== interval || loadedLevel === null) return false
  return vwapContextLevelCovers(loadedLevel, needed)
}
