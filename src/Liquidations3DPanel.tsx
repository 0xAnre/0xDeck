import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { SparklesIcon } from 'lucide-react'
import { fetchMarketKlines, fetchMarketKlinesHistory } from '@/api/client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ColorOpacityField } from '@/widgetSettings/ColorOpacityField'
import { subscribeWidgetStream } from '@/widgets/stream/sharedClient'
import type { ServerEventMessage } from '@/widgets/stream/messages'
import type { WidgetInstanceProps } from '@/widgets/registry/types'
import {
  AGGREGATED_LIQUIDATIONS_CHANNEL,
  parseAggregatedLiquidationEvent,
} from '@/market/aggregatedLiquidations'
import { klineChannelForInterval, type MarketKlinesResponse } from '@/market/types'
import { MARKET_SEMANTIC_NEGATIVE_COLOR, MARKET_SEMANTIC_POSITIVE_COLOR } from '@/market/marketSemanticColors'
import {
  LIQ3D_SIDE_FILTERS,
  liq3dNoMatchingEventsNotice,
  parseLiq3dMinNotionalInput,
  type Liq3dSideFilter,
} from '@/market/liquidations3dFilter'
import { liq3dOlderPagesNeeded } from '@/market/liquidations3dHistoryDemand'
import { parseMarketCandlePayload } from '@/market/parseMarketCandle'
import {
  LIQ3D_HISTORY_PAGE_CANDLES,
  LIQ3D_INITIAL_CANDLES,
  LIQ3D_MAX_RETAINED_BALLS,
  LIQ3D_OLDER_HISTORY_MAX_PAGES,
  LIQ3D_PREFETCH_CANDLES,
  liq3dBallFromEvent,
  liq3dCandleFromMarketCandle,
  liq3dLegend,
  liq3dOldestCandleMs,
  liq3dProviderHorizonNotice,
  liq3dTimeframeMs,
  mergeLiq3dBalls,
  mergeLiq3dCandles,
} from '@/market/liquidations3d'
import {
  Liq3dGenerationGuard,
  fetchLiq3dHistory,
  fillLiq3dGap,
  liq3dCoverageLabel,
  liq3dHistoryNotice,
  liq3dShouldWalk,
} from '@/market/liquidations3dHistory'
import {
  LIQ3D_BALLS_PER_CANDLE,
  LIQ3D_COUNTS_HINT,
  LIQ3D_LEGEND,
  LIQ3D_SOURCE_SCOPE,
  LIQ3D_ZOOM_HINT,
  emptyLiq3dBudget,
  formatLiq3dUsd,
  liq3dBallCapNotice,
  liq3dBudgetSnapshot,
  liq3dCountsLine,
  liq3dEvictionNotice,
  type Liq3dSceneStats,
} from '@/market/liquidations3dRender'
import type { LiquidationsWalkCoverage } from '@/market/liquidationsCoverage'
import {
  LIQ3D_BALL_MODES,
  LIQ3D_EXCHANGE,
  LIQ3D_SYMBOL,
  LIQ3D_TIMEFRAMES,
  LIQ3D_TUNING_DEFAULTS,
  LIQ3D_TUNING_KEYS,
  LIQ3D_TUNING_RANGES,
  type Liq3dBall,
  type Liq3dCandle,
  type Liq3dSettings,
  type Liq3dTimeframe,
} from '@/market/liquidations3dTypes'
import {
  loadLiq3dSettings,
  saveLiq3dSettings,
} from '@/market/liquidations3dStorage'
import {
  LIQ3D_WEBGL_UNAVAILABLE_MESSAGE,
  LIQ3D_WEBGL_UNAVAILABLE_TITLE,
  detectLiq3dWebglSupport,
} from '@/market/liquidations3dSupport'
import type { Liq3dSceneHandle, Liq3dViewState } from './liquidations3d/sceneHandle'

/**
 * **3D Liquidations** widget body (Issue #284).
 *
 * Data comes only from the existing 0xDeck backend:
 * - candles: the Binance USD-M BTCUSDT klines REST routes + the shared
 *   `binance.usdm.btcusdt.kline.{interval}` relay channel;
 * - events: the normalized liquidation relay channel + the raw-event
 *   `/liquidations/history` walk.
 *
 * One real liquidation event is one ball at its real execution price; candles are
 * real OHLC. There is no synthetic fallback: when history is partial, page-capped
 * or absent, the panel says so. The WebGL scene is loaded lazily, so a closed (or
 * never opened) panel costs no 3D/GPU work.
 */

const Liquidations3DView = lazy(() => import('./liquidations3d/Liquidations3DView'))

type LoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'empty' }
  | { status: 'error'; message: string }

type StreamState = 'connecting' | 'open' | 'offline'

/** Loaded candles/events for one (timeframe, reload) generation. */
type Liq3dBuffer = {
  timeframe: Liq3dTimeframe
  reloadToken: number
  candles: Liq3dCandle[]
  balls: Liq3dBall[]
  ids: Set<string>
}

const INITIAL_VIEW: Liq3dViewState = {
  live: true,
  replaying: false,
  headOpen: 0,
  oldestOpen: 0,
}

const INITIAL_STATS: Liq3dSceneStats = {
  budget: emptyLiq3dBudget(),
  legend: liq3dLegend([]),
}

const BALL_MODE_LABEL = { pinned: 'Pinned', axis: 'Axis' } as const

const REPLAY_SPEEDS = [0.5, 1, 2, 4, 8] as const

/** Above this many events at once, merge + order the buffer instead of appending. */
const BULK_MERGE_THRESHOLD = 8

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'The market request failed'
}

function sameView(a: Liq3dViewState, b: Liq3dViewState): boolean {
  return (
    a.live === b.live &&
    a.replaying === b.replaying &&
    a.headOpen === b.headOpen &&
    a.oldestOpen === b.oldestOpen
  )
}

export function Liquidations3DPanel({ panelId }: WidgetInstanceProps) {
  const [settings, setSettings] = useState<Liq3dSettings>(() => loadLiq3dSettings(panelId))
  const [webgl] = useState(() => detectLiq3dWebglSupport())
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const [candleStream, setCandleStream] = useState<StreamState>('connecting')
  const [liquidationStream, setLiquidationStream] = useState<StreamState>('connecting')
  const [view, setView] = useState<Liq3dViewState>(INITIAL_VIEW)
  const [stats, setStats] = useState<Liq3dSceneStats>(INITIAL_STATS)
  const [historyNotice, setHistoryNotice] = useState<string | null>(null)
  /** Oldest→newest range the completed history walk covered (null until it completes). */
  const [historyCoverage, setHistoryCoverage] = useState<string | null>(null)
  const [gapNotice, setGapNotice] = useState<string | null>(null)
  const [candleNotice, setCandleNotice] = useState<string | null>(null)
  /**
   * Per-generation tally for the counts line: `loaded` counts every unique event
   * this generation ingested (history + live), `evicted` counts the oldest events
   * the 20,000-event buffer dropped. Refs are updated only on ingest; the visible
   * numbers refresh from the scene's throttled stats so a live event never triggers
   * a React render by itself.
   */
  const [counters, setCounters] = useState({ loaded: 0, evicted: 0 })
  const loadedBallsRef = useRef(0)
  const evictedBallsRef = useRef(0)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [replaySpeed, setReplaySpeed] = useState(1)
  const [minNotionalDraft, setMinNotionalDraft] = useState(() =>
    settings.filter.minNotionalUsd > 0 ? String(settings.filter.minNotionalUsd) : '',
  )
  const replaySpeedRef = useRef(1)
  const bufferRef = useRef<Liq3dBuffer>({
    timeframe: settings.timeframe,
    reloadToken: 0,
    candles: [],
    balls: [],
    ids: new Set(),
  })

  const sceneRef = useRef<Liq3dSceneHandle | null>(null)
  const coverageRef = useRef<LiquidationsWalkCoverage | null>(null)
  const newestBallMsRef = useRef<number | null>(null)
  const loadingOlderRef = useRef(false)
  const providerExhaustedRef = useRef(false)
  const loadOlderRef = useRef<(oldestOpen: number) => void>(() => {})

  const timeframe = settings.timeframe

  /**
   * Start a new data generation for `nextTimeframe`/`nextToken`.
   *
   * The loaded buffer belongs to exactly one (timeframe, reload) generation: it is
   * replaced here, in the handler that changes the generation, so the freshly
   * mounted scene can never be seeded with the previous timeframe's candles and the
   * data effect never has to set state synchronously.
   */
  const startDataGeneration = useCallback(
    (nextTimeframe: Liq3dTimeframe, nextToken: number) => {
      bufferRef.current = {
        timeframe: nextTimeframe,
        reloadToken: nextToken,
        candles: [],
        balls: [],
        ids: new Set(),
      }
      coverageRef.current = null
      newestBallMsRef.current = null
      loadingOlderRef.current = false
      providerExhaustedRef.current = false
      loadOlderRef.current = () => {}
      loadedBallsRef.current = 0
      evictedBallsRef.current = 0
      setCounters({ loaded: 0, evicted: 0 })
      setLoad({ status: 'loading' })
      setHistoryNotice(null)
      setHistoryCoverage(null)
      setGapNotice(null)
      setCandleNotice(null)
      setStats({ budget: emptyLiq3dBudget(), legend: liq3dLegend([]) })
    },
    [],
  )

  const updateSettings = useCallback(
    (patch: Partial<Liq3dSettings>) => {
      saveLiq3dSettings(panelId, patch)
      setSettings((prev) => ({ ...prev, ...patch }))
    },
    [panelId],
  )

  /** Merge real candles and push the same page into the scene. */
  const ingestCandles = useCallback((incoming: readonly Liq3dCandle[]) => {
    if (incoming.length === 0) return
    const buffer = bufferRef.current
    buffer.candles = mergeLiq3dCandles(buffer.candles, incoming)
    sceneRef.current?.upsertCandles(incoming)
  }, [])

  /**
   * Merge real events (history, live or gap fill) without duplicating an id, keep
   * the buffer bounded, and report evictions instead of hiding them.
   *
   * A history page is merged and ordered once; a single live event is appended
   * with a Set lookup, so a liquidation cascade never re-sorts the whole buffer
   * (nor updates React) per event. Past `LIQ3D_MAX_RETAINED_BALLS` the oldest
   * events are evicted from the buffer **and the scene** and counted cumulatively;
   * the panel never claims the whole loaded history is kept.
   */
  const ingestBalls = useCallback((incoming: readonly Liq3dBall[]) => {
    if (incoming.length === 0) return
    const buffer = bufferRef.current
    const ids = buffer.ids
    let added: Liq3dBall[] = []
    let droppedBalls: Liq3dBall[] = []
    if (incoming.length > BULK_MERGE_THRESHOLD) {
      const merged = mergeLiq3dBalls(buffer.balls, incoming, LIQ3D_MAX_RETAINED_BALLS)
      droppedBalls = merged.droppedBalls
      added = merged.balls.filter((ball) => !ids.has(ball.id))
      buffer.balls = merged.balls
      buffer.ids = new Set(merged.balls.map((ball) => ball.id))
    } else {
      for (const ball of incoming) {
        if (ids.has(ball.id)) continue
        ids.add(ball.id)
        added.push(ball)
      }
      if (added.length === 0) return
      const next = buffer.balls.concat(added)
      if (next.length > LIQ3D_MAX_RETAINED_BALLS) {
        droppedBalls = next.slice(0, next.length - LIQ3D_MAX_RETAINED_BALLS)
        buffer.balls = next.slice(-LIQ3D_MAX_RETAINED_BALLS)
        buffer.ids = new Set(buffer.balls.map((ball) => ball.id))
      } else {
        buffer.balls = next
      }
    }
    if (added.length > 0) {
      loadedBallsRef.current += added.length
    }
    if (droppedBalls.length > 0) {
      // A just-ingested event can itself be the oldest and get evicted immediately;
      // it must not be pushed into the scene after being dropped.
      const droppedIds = new Set(droppedBalls.map((ball) => ball.id))
      added = added.filter((ball) => !droppedIds.has(ball.id))
      evictedBallsRef.current += droppedBalls.length
      // The scene must forget them as well, or "retained" would keep growing and an
      // evicted ball could still be drawn.
      sceneRef.current?.dropBalls(droppedBalls)
      setCounters({
        loaded: loadedBallsRef.current,
        evicted: evictedBallsRef.current,
      })
    }
    if (added.length === 0) return
    let newest = newestBallMsRef.current
    for (const ball of added) {
      if (newest === null || ball.timeMs > newest) newest = ball.timeMs
      sceneRef.current?.upsertBall(ball)
    }
    newestBallMsRef.current = newest
  }, [])

  /** The scene arrives after the lazy chunk loads: hand it everything already held. */
  const handleSceneReady = useCallback((handle: Liq3dSceneHandle | null) => {
    sceneRef.current = handle
    if (!handle) return
    const buffer = bufferRef.current
    handle.upsertCandles(buffer.candles)
    handle.upsertBalls(buffer.balls)
    handle.setReplaySpeed(1 / replaySpeedRef.current)
    setStats(handle.stats())
  }, [])

  const handleViewChange = useCallback((next: Liq3dViewState) => {
    setView((prev) => (sameView(prev, next) ? prev : next))
    loadOlderRef.current(next.oldestOpen)
  }, [])

  const handleStats = useCallback((next: Liq3dSceneStats) => {
    setStats(next)
    // The scene publishes at most twice a second, so the loaded/evicted numbers
    // refresh on that cadence instead of re-rendering per ingested event.
    setCounters((prev) =>
      prev.loaded === loadedBallsRef.current && prev.evicted === evictedBallsRef.current
        ? prev
        : { loaded: loadedBallsRef.current, evicted: evictedBallsRef.current },
    )
  }, [])

  const handleFatalError = useCallback((message: string) => {
    setFatalError(message)
  }, [])

  // Data loading + live streams. One generation per timeframe/reload, so a late
  // page can never merge into a replaced timeframe.
  useEffect(() => {
    if (webgl === 'none') return
    const guard = new Liq3dGenerationGuard()
    const { generation, signal } = guard.begin()
    const candleMs = liq3dTimeframeMs(timeframe)

    const walkEvents = async (oldestCandleMs: number) => {
      try {
        const result = await fetchLiq3dHistory({
          timeframe,
          oldestTimeMs: oldestCandleMs,
          signal,
        })
        if (!guard.isCurrent(generation)) return
        coverageRef.current = result.coverage
        ingestBalls(result.balls)
        setHistoryNotice(liq3dHistoryNotice(result))
        // A page-capped walk has no coverage claim; a completed one names its range.
        setHistoryCoverage(
          result.truncated
            ? null
            : liq3dCoverageLabel(result.oldestEventMs, result.newestEventMs),
        )
      } catch {
        if (!guard.isCurrent(generation)) return
        setHistoryNotice(
          'Stored liquidation history could not be loaded; only live events are shown.',
        )
      }
    }

    const readRecentCandles = async (): Promise<MarketKlinesResponse> =>
      fetchMarketKlines(LIQ3D_EXCHANGE, timeframe, LIQ3D_INITIAL_CANDLES, signal)

    const refreshCandlesAfterOpen = async () => {
      try {
        const response = await readRecentCandles()
        if (!guard.isCurrent(generation)) return
        const page = response.candles.map(liq3dCandleFromMarketCandle)
        ingestCandles(page)
        setCandleNotice(liq3dProviderHorizonNotice(response))
        setLoad((prev) => (prev.status === 'loading' ? { status: 'ready' } : prev))
      } catch {
        // The socket is live even when this catch-up read failed; nothing to add.
      }
    }

    const fillGapAfterOpen = async () => {
      try {
        const gap = await fillLiq3dGap({
          timeframe,
          sinceTimeMs: newestBallMsRef.current,
          signal,
        })
        if (!guard.isCurrent(generation)) return
        ingestBalls(gap.balls)
        setGapNotice(
          gap.truncated
            ? 'The reconnect gap fill hit the liquidation history page cap; some events from the disconnect are not loaded.'
            : null,
        )
      } catch {
        // A failed gap fill leaves the live-only buffer as it is.
      }
    }

    void (async () => {
      try {
        const response = await readRecentCandles()
        if (!guard.isCurrent(generation)) return
        const candles = response.candles
          .map(liq3dCandleFromMarketCandle)
          .sort((a, b) => a.openTime - b.openTime)
        if (candles.length === 0) {
          setLoad({ status: 'empty' })
          return
        }
        setCandleNotice(liq3dProviderHorizonNotice(response))
        ingestCandles(candles)
        setLoad({ status: 'ready' })
        await walkEvents(candles[0].openTime)
      } catch (error) {
        if (!guard.isCurrent(generation)) return
        setLoad({ status: 'error', message: errorMessage(error) })
      }
    })()

    loadOlderRef.current = (oldestOpen: number) => {
      if (loadingOlderRef.current || providerExhaustedRef.current) return
      const oldest = bufferRef.current.candles[0]
      if (!oldest) return
      const pagesNeeded = () => {
        const currentOldest = bufferRef.current.candles[0]
        if (!currentOldest) return 0
        return liq3dOlderPagesNeeded({
          windowOldestMs: oldestOpen,
          loadedOldestMs: currentOldest.openTime,
          candleMs,
          pageCandles: LIQ3D_HISTORY_PAGE_CANDLES,
          prefetchCandles: LIQ3D_PREFETCH_CANDLES,
          maxPages: LIQ3D_OLDER_HISTORY_MAX_PAGES,
        })
      }
      if (pagesNeeded() === 0) return
      loadingOlderRef.current = true
      void (async () => {
        let pages = 0
        try {
          // A revealed window can need more than one page (zooming out over unloaded
          // past used to fetch a single page and stall). Walk until the window plus
          // its prefetch margin is covered, the provider boundary is reached, or the
          // per-gesture page bound is hit; a later view change asks again.
          while (
            pages < LIQ3D_OLDER_HISTORY_MAX_PAGES &&
            !providerExhaustedRef.current &&
            guard.isCurrent(generation) &&
            !signal.aborted
          ) {
            if (pagesNeeded() === 0) break
            const cursorOldest = bufferRef.current.candles[0]
            if (!cursorOldest) break
            const response = await fetchMarketKlinesHistory(
              LIQ3D_EXCHANGE,
              timeframe,
              Math.floor(cursorOldest.openTime / 1000),
              signal,
            )
            if (!guard.isCurrent(generation)) return
            const page = response.candles
              .map(liq3dCandleFromMarketCandle)
              .filter((candle) => candle.openTime < cursorOldest.openTime)
              .sort((a, b) => a.openTime - b.openTime)
            setCandleNotice(liq3dProviderHorizonNotice(response))
            if (page.length === 0 || response.history_unavailable === true) {
              providerExhaustedRef.current = true
              break
            }
            ingestCandles(page.slice(-LIQ3D_HISTORY_PAGE_CANDLES))
            pages += 1
          }
          const newOldest = liq3dOldestCandleMs(bufferRef.current.candles)
          if (
            newOldest !== null &&
            liq3dShouldWalk({
              coverage: coverageRef.current,
              timeframe,
              oldestCandleMs: newOldest,
            })
          ) {
            // One walk for the pages just loaded, not one per page.
            await walkEvents(newOldest)
          }
        } catch {
          // Keep the range already loaded; the next view change retries this window.
        } finally {
          loadingOlderRef.current = false
        }
      })()
    }

    const unsubscribeCandles = subscribeWidgetStream(
      klineChannelForInterval(timeframe),
      {
        onStateChange: (state) => {
          setCandleStream(state === 'open' ? 'open' : 'connecting')
          if (state === 'open') void refreshCandlesAfterOpen()
        },
        onMessage: (message) => {
          if (message.type !== 'event') return
          const candle = parseMarketCandlePayload(
            (message as ServerEventMessage).payload,
            { exchange: LIQ3D_EXCHANGE, interval: timeframe, symbol: LIQ3D_SYMBOL },
          )
          if (!candle) return
          ingestCandles([liq3dCandleFromMarketCandle(candle)])
        },
      },
    )

    const unsubscribeLiquidations = subscribeWidgetStream(
      AGGREGATED_LIQUIDATIONS_CHANNEL,
      {
        onStateChange: (state) => {
          setLiquidationStream(state === 'open' ? 'open' : 'offline')
          if (state === 'open') void fillGapAfterOpen()
        },
        onMessage: (message) => {
          if (message.type !== 'event') return
          const event = parseAggregatedLiquidationEvent(
            (message as ServerEventMessage).payload,
          )
          if (!event) return
          ingestBalls([liq3dBallFromEvent(event, timeframe)])
        },
      },
    )

    return () => {
      guard.abort()
      loadOlderRef.current = () => {}
      unsubscribeCandles()
      unsubscribeLiquidations()
    }
  }, [ingestBalls, ingestCandles, reloadToken, timeframe, webgl])

  // Esc cancels picking a replay start.
  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPicking(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking])

  useEffect(() => {
    replaySpeedRef.current = replaySpeed
    sceneRef.current?.setReplaySpeed(1 / replaySpeed)
  }, [replaySpeed])

  const toggleReplay = () => {
    if (view.replaying) {
      sceneRef.current?.stopReplay()
      setPicking(false)
      return
    }
    setPicking((prev) => !prev)
  }

  const handlePickCandle = (openTime: number) => {
    sceneRef.current?.startReplay(openTime)
    setPicking(false)
  }

  const toggleFade = (mode: 'wick' | 'body') => {
    updateSettings({ fadeMode: settings.fadeMode === mode ? 'off' : mode })
  }

  /**
   * Events whose real price sits outside their own candle's high/low are drawn at
   * that real price; the scene counts them when it publishes its budget.
   */
  const outsideRangeNotice =
    stats.budget.outsideRangeEvents > 0
      ? `${stats.budget.outsideRangeEvents} event(s) in ${stats.budget.outsideRangeCandles} candle(s) are priced outside that candle high/low; they are drawn at their real price.`
      : null

  const ballCapNotice = liq3dBallCapNotice(stats.budget)
  const filterNotice = liq3dNoMatchingEventsNotice(
    {
      retainedEvents: stats.budget.retainedBalls,
      eligibleEvents: stats.budget.eligibleBalls,
    },
    settings.filter,
  )
  const evictionNotice = liq3dEvictionNotice(counters.evicted, LIQ3D_MAX_RETAINED_BALLS)
  const countsLine = liq3dCountsLine({
    visibleCandles: stats.budget.renderedCandles,
    drawnBalls: stats.budget.renderedBalls,
    retainedBalls: stats.budget.retainedBalls,
    heldBalls: stats.budget.cappedBalls,
    evictedBalls: counters.evicted,
    loadedBalls: counters.loaded,
    filteredBalls: stats.budget.filteredBalls,
    historyCoverage,
  })
  const notices = [
    fatalError,
    candleNotice,
    historyNotice,
    gapNotice,
    evictionNotice,
    filterNotice,
    ballCapNotice,
    outsideRangeNotice,
  ].filter((notice): notice is string => Boolean(notice))

  const webglReady = webgl !== 'none' && !fatalError
  const canDraw = webglReady && load.status === 'ready'

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col gap-1.5"
      data-liq3d-panel={panelId}
      data-liq3d-stats={liq3dBudgetSnapshot(stats.budget)}
      data-liq3d-counters={`{"loaded":${counters.loaded},"evicted":${counters.evicted},"retained":${stats.budget.retainedBalls}}`}
    >
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-0.5">
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          className="shrink-0"
          aria-label="Liquidation candle timeframe"
          value={settings.timeframe}
          onValueChange={(value) => {
            if (!value) return
            const next = value as Liq3dTimeframe
            updateSettings({ timeframe: next })
            startDataGeneration(next, reloadToken)
          }}
        >
          {LIQ3D_TIMEFRAMES.map((option) => (
            <ToggleGroupItem key={option} value={option} disabled={webgl === 'none'}>
              {option}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          className="shrink-0"
          aria-label="Candles shown"
          value={settings.stage}
          onValueChange={(value) => {
            if (value === 'chart' || value === 'single') updateSettings({ stage: value })
          }}
        >
          <ToggleGroupItem
            value="chart"
            disabled={webgl === 'none'}
            title={`Chart — ${stats.budget.renderedCandles} candles visible now (8 is the home layout); the wheel or − / + changes how many loaded candles are on screen, and every in-frame candle is drawn`}
          >
            Chart
          </ToggleGroupItem>
          <ToggleGroupItem
            value="single"
            disabled={webgl === 'none'}
            title="Only the forming candle, full width"
          >
            Single
          </ToggleGroupItem>
        </ToggleGroup>

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          className="shrink-0"
          aria-label="Ball layout"
          value={settings.ballMode}
          onValueChange={(value) => {
            if (!value) return
            updateSettings({ ballMode: value as Liq3dSettings['ballMode'] })
          }}
        >
          {LIQ3D_BALL_MODES.map((option) => (
            <ToggleGroupItem
              key={option}
              value={option}
              disabled={webgl === 'none'}
              title={
                option === 'pinned'
                  ? 'Each ball hangs at its own execution price'
                  : 'Each ball at its price, pulled onto the candle centre axis'
              }
            >
              {BALL_MODE_LABEL[option]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <div className="flex shrink-0 items-center gap-1">
          <Input
            id={`${panelId}-min-notional`}
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            placeholder="Min USD"
            aria-label="Minimum liquidation USD notional (strictly greater)"
            title="Show only bubbles strictly above this USD notional. Empty or 0 shows every valid event; candles and the retained buffer are unaffected."
            className="h-6 w-[6.5rem] text-[0.65rem]"
            value={minNotionalDraft}
            onChange={(event) => {
              const raw = event.target.value
              setMinNotionalDraft(raw)
              const minNotionalUsd = parseLiq3dMinNotionalInput(raw)
              if (minNotionalUsd !== settings.filter.minNotionalUsd) {
                updateSettings({ filter: { ...settings.filter, minNotionalUsd } })
              }
            }}
          />
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            className="shrink-0"
            aria-label="Liquidation side filter"
            value={settings.filter.side}
            onValueChange={(value) => {
              if (!value) return
              updateSettings({
                filter: { ...settings.filter, side: value as Liq3dSideFilter },
              })
            }}
          >
            {LIQ3D_SIDE_FILTERS.map((side) => (
              <ToggleGroupItem key={side} value={side} title={
                side === 'both'
                  ? 'Show long and short liquidations'
                  : side === 'long'
                    ? 'Show only long liquidations (forced SELL)'
                    : 'Show only short liquidations (forced BUY)'
              }>
                {side === 'both' ? 'Both' : side === 'long' ? 'Long' : 'Short'}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="Zoom out (show more candles)"
            title={LIQ3D_ZOOM_HINT}
            disabled={webgl === 'none'}
            onClick={() => sceneRef.current?.zoomBy(0.8)}
          >
            −
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="Zoom in (show fewer candles)"
            title={LIQ3D_ZOOM_HINT}
            disabled={webgl === 'none'}
            onClick={() => sceneRef.current?.zoomBy(1.25)}
          >
            +
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="Reset camera and return to live"
            title="Reset the camera framing and return to the live candle (double-click does the same)"
            disabled={webgl === 'none'}
            onClick={() => sceneRef.current?.resetCamera()}
          >
            Reset
          </Button>
        </div>

        <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
          <Button
            type="button"
            size="sm"
            variant={picking || view.replaying ? 'secondary' : 'outline'}
            aria-pressed={picking || view.replaying}
            disabled={!canDraw}
            onClick={toggleReplay}
            title={
              view.replaying
                ? 'Stop the replay and go back to live'
                : 'Replay recorded liquidations from a picked candle'
            }
          >
            {view.replaying ? 'Stop' : 'Replay'}
          </Button>
          {view.replaying ? (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              aria-label="Replay speed"
              value={String(replaySpeed)}
              onValueChange={(value) => {
                if (value) setReplaySpeed(Number(value))
              }}
            >
              {REPLAY_SPEEDS.map((speed) => (
                <ToggleGroupItem key={speed} value={String(speed)}>
                  {`${speed}×`}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          ) : null}
          {view.live || view.replaying ? null : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => sceneRef.current?.goLive()}
              title="Back to the live candle (or double-click the chart)"
            >
              Live ›
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canDraw}
            onClick={() => sceneRef.current?.redistribute()}
            title="Pour every shown candle's balls in again"
          >
            Redistribute
          </Button>
          <Button
            type="button"
            size="sm"
            variant={settings.wickBoxes ? 'secondary' : 'outline'}
            aria-pressed={settings.wickBoxes}
            onClick={() => updateSettings({ wickBoxes: !settings.wickBoxes })}
            title="Grey prisms around the upper and lower wick"
          >
            Wick
          </Button>
          <Button
            type="button"
            size="sm"
            variant={settings.fadeMode === 'wick' ? 'secondary' : 'outline'}
            aria-pressed={settings.fadeMode === 'wick'}
            onClick={() => toggleFade('wick')}
            title="Fade the balls whose real price is outside the candle body"
          >
            Fade
          </Button>
          <Button
            type="button"
            size="sm"
            variant={settings.fadeMode === 'body' ? 'secondary' : 'outline'}
            aria-pressed={settings.fadeMode === 'body'}
            onClick={() => toggleFade('body')}
            title="Reverse fade: fade the balls priced inside the candle body"
          >
            Reverse
          </Button>
          <Button
            type="button"
            size="sm"
            variant={settings.softBalls ? 'secondary' : 'outline'}
            aria-pressed={settings.softBalls}
            onClick={() => updateSettings({ softBalls: !settings.softBalls })}
            title="Soft painterly ball shader instead of glossy PBR"
          >
            Soft
          </Button>
          <TunePopover
            settings={settings}
            disabled={!canDraw}
            onChange={updateSettings}
            onReset={() => {
              updateSettings({
                tuning: { ...LIQ3D_TUNING_DEFAULTS },
                colors: { long: null, short: null },
              })
              sceneRef.current?.resetLook()
            }}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-x-3 overflow-x-auto whitespace-nowrap pb-0.5 text-[0.65rem] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span
            aria-hidden
            className="size-2 rounded-full"
            style={{ backgroundColor: settings.colors.long ?? MARKET_SEMANTIC_NEGATIVE_COLOR }}
          />
          {LIQ3D_LEGEND.long.label} ({LIQ3D_LEGEND.long.detail}) ·{' '}
          {formatLiq3dUsd(stats.legend.long.notionalUsd)} · {stats.legend.long.events}
        </span>
        <span className="flex items-center gap-1">
          <span
            aria-hidden
            className="size-2 rounded-full"
            style={{ backgroundColor: settings.colors.short ?? MARKET_SEMANTIC_POSITIVE_COLOR }}
          />
          {LIQ3D_LEGEND.short.label} ({LIQ3D_LEGEND.short.detail}) ·{' '}
          {formatLiq3dUsd(stats.legend.short.notionalUsd)} · {stats.legend.short.events}
        </span>
        <span title={LIQ3D_COUNTS_HINT} className="text-foreground/80">
          {countsLine}
        </span>
        <Badge variant={candleStream === 'open' ? 'secondary' : 'outline'}>
          {candleStream === 'open' ? 'Candles live' : 'Candles offline'}
        </Badge>
        <Badge variant={liquidationStream === 'open' ? 'secondary' : 'outline'}>
          {liquidationStream === 'open' ? 'Liquidations live' : 'Liquidations offline'}
        </Badge>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-border/40">
        {webgl === 'none' || fatalError ? (
          <div className="flex h-full flex-col justify-center gap-1 px-3">
            <p className="text-xs font-semibold text-foreground">
              {fatalError ? 'The 3D scene stopped' : LIQ3D_WEBGL_UNAVAILABLE_TITLE}
            </p>
            <p className="text-xs text-muted-foreground">
              {fatalError ?? LIQ3D_WEBGL_UNAVAILABLE_MESSAGE}
            </p>
          </div>
        ) : load.status === 'loading' ? (
          <div className="flex h-full flex-col gap-2 p-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="min-h-16 w-full flex-1" />
          </div>
        ) : load.status === 'error' ? (
          <div className="flex h-full flex-col justify-center gap-1 px-3">
            <p className="text-xs font-semibold text-destructive">Could not load BTCUSDT candles</p>
            <p className="text-xs text-muted-foreground">{load.message}</p>
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const next = reloadToken + 1
                  setReloadToken(next)
                  startDataGeneration(timeframe, next)
                }}
              >
                Retry
              </Button>
            </div>
          </div>
        ) : load.status === 'empty' ? (
          <div className="flex h-full flex-col justify-center gap-1 px-3">
            <p className="text-xs font-semibold text-foreground">No BTCUSDT candles</p>
            <p className="text-xs text-muted-foreground">
              The Binance klines route returned no candles for this timeframe.
            </p>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full flex-col gap-2 p-2">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="min-h-16 w-full flex-1" />
              </div>
            }
          >
            <Liquidations3DView
              key={`${timeframe}-${reloadToken}`}
              settings={settings}
              picking={picking}
              onSceneReady={handleSceneReady}
              onViewChange={handleViewChange}
              onStats={handleStats}
              onPickCandle={handlePickCandle}
              onFatalError={handleFatalError}
            />
          </Suspense>
        )}

        {picking ? (
          <p className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-[0.7rem] text-popover-foreground shadow-sm">
            Click the candle to replay from · Esc to cancel
          </p>
        ) : null}
      </div>

      {notices.length > 0 ? (
        <div className="flex max-h-12 shrink-0 flex-col gap-0.5 overflow-auto text-[0.65rem] text-muted-foreground">
          {notices.map((notice) => (
            <p key={notice} className="flex items-start gap-1">
              <SparklesIcon data-icon="inline-start" aria-hidden />
              <span>{notice}</span>
            </p>
          ))}
        </div>
      ) : null}
      <p
        className="shrink-0 truncate text-[0.6rem] text-muted-foreground"
        title={`${LIQ3D_SOURCE_SCOPE} Candles: Binance USD-M BTCUSDT klines (real OHLC). Ball volume = USD notional (radius ∝ ∛notional); height = real execution price. Replay runs recorded events against final candle OHLC. Draw cap ${LIQ3D_BALLS_PER_CANDLE}/candle; retention cap ${LIQ3D_MAX_RETAINED_BALLS.toLocaleString('en-US')} events (oldest evicted, counted); history walk capped at 12,000 events.`}
      >
        Source: {LIQ3D_SOURCE_SCOPE} Real BTCUSDT OHLC · ball size = USD notional (∛) · height =
        real price · draw cap {LIQ3D_BALLS_PER_CANDLE}/candle
      </p>
    </div>
  )
}

type TunePopoverProps = {
  settings: Liq3dSettings
  disabled: boolean
  onChange: (patch: Partial<Liq3dSettings>) => void
  onReset: () => void
}

function TunePopover({ settings, disabled, onChange, onReset }: TunePopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled} title="Ball look tuning">
          Tune
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold">Ball look</p>
            <Button type="button" size="sm" variant="ghost" onClick={onReset}>
              Reset
            </Button>
          </div>
          {LIQ3D_TUNING_KEYS.map((key) => {
            const range = LIQ3D_TUNING_RANGES[key]
            return (
              <label key={key} className="flex flex-col gap-1 text-[0.65rem]">
                <span className="flex items-center justify-between text-muted-foreground">
                  <span>{range.label}</span>
                  <span className="tabular-nums text-foreground">
                    {settings.tuning[key].toFixed(2)}
                  </span>
                </span>
                <Slider
                  aria-label={range.label}
                  min={range.min}
                  max={range.max}
                  step={range.step}
                  value={[settings.tuning[key]]}
                  onValueChange={(value) => {
                    const next = value[0]
                    if (typeof next !== 'number') return
                    const tuning = { ...settings.tuning }
                    tuning[key] = next
                    onChange({ tuning })
                  }}
                />
              </label>
            )
          })}
          <ColorOpacityField
            id="liq3d-color-long"
            label="Long liquidation"
            showOpacity={false}
            color={settings.colors.long ?? MARKET_SEMANTIC_NEGATIVE_COLOR}
            onColorChange={(color) =>
              onChange({ colors: { ...settings.colors, long: color } })
            }
          />
          <ColorOpacityField
            id="liq3d-color-short"
            label="Short liquidation"
            showOpacity={false}
            color={settings.colors.short ?? MARKET_SEMANTIC_POSITIVE_COLOR}
            onColorChange={(color) =>
              onChange({ colors: { ...settings.colors, short: color } })
            }
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onChange({ colors: { long: null, short: null } })}
          >
            Theme ball colours
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
