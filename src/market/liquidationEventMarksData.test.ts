import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createLiquidationEventMarksHistoryState,
  createLiquidationEventMarksPageCache,
  describeLiquidationEventMarksCoverage,
  fetchLiquidationEventMarksHistoryPage,
  liquidationEventMarksIntervalSeconds,
  liquidationEventMarksPageCacheKey,
  LIQUIDATION_EVENT_MARKS_HISTORY_FAILURE_NOTICE,
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_MAX_PAGES,
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS,
  LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT,
  LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY,
  LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS,
  loadLiquidationEventMarksHistory,
  mergeLiquidationEventMarkEvents,
  type MergeLiquidationEventMarkEventsOptions,
  oldestCandleTimeMs,
  prepareLiquidationEventMarksHistoryState,
  shouldLoadLiquidationEventMarksHistory,
} from './liquidationEventMarksData.ts'
import {
  aggregatedLiquidationsHistoryPath,
  fetchAggregatedLiquidationsHistoryPage,
  type AggregatedLiquidationsHistoryPage,
} from './aggregatedLiquidationsHistory.ts'
import type { AggregatedLiquidationEvent } from './aggregatedLiquidations.ts'

const T0 = 1_700_000_000
const MINUTE = 60
const THRESHOLD = 100_000

let sequence = 0

function event(
  notional: number,
  tradeTimeSeconds: number,
  id = `event-${(sequence += 1)}`,
): AggregatedLiquidationEvent {
  return {
    id,
    exchange: 'binance',
    symbol: 'BTCUSDT',
    side: 'long',
    price: 50_000,
    quantity: notional / 50_000,
    notional,
    time: (tradeTimeSeconds + 1) * 1000,
    tradeTime: tradeTimeSeconds * 1000,
  }
}

function page(
  events: AggregatedLiquidationEvent[],
  options: {
    hasMore?: boolean
    nextBefore?: number | null
    nextBeforeId?: string | null
  } = {},
): AggregatedLiquidationsHistoryPage {
  return {
    exchange: 'binance',
    symbol: 'BTCUSDT',
    events,
    hasMore: options.hasMore ?? false,
    nextBefore: options.nextBefore ?? null,
    nextBeforeId: options.nextBeforeId ?? null,
  }
}

function harnessState() {
  const cache = createLiquidationEventMarksPageCache()
  return { cache }
}

const load = (
  params: Partial<Parameters<typeof loadLiquidationEventMarksHistory>[0]> = {},
) =>
  loadLiquidationEventMarksHistory({
    state: null,
    events: [],
    candleTimes: [T0, T0 + MINUTE],
    interval: '1m',
    minNotionalUsd: THRESHOLD,
    requestedOldestTimeMs: T0 * 1000,
    minRequestIntervalMs: 0,
    ...params,
  })

/** Buffer events inside the default `[100 000, 250 000)` raised band. */
function band(
  events: readonly AggregatedLiquidationEvent[],
): AggregatedLiquidationEvent[] {
  return events.filter(
    (item) => item.notional >= THRESHOLD && item.notional < 250_000,
  )
}

describe('liquidation event marks history contract', () => {
  it('documents the progressive page, cache and retention bounds', () => {
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_LIMIT, 1_000)
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_TTL_MS, 600_000)
    assert.equal(LIQUIDATION_EVENT_MARKS_HISTORY_PAGE_CACHE_MAX_PAGES, 64)
    assert.equal(LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS, 40_000)
    assert.equal(liquidationEventMarksIntervalSeconds('1m'), 60)
    assert.equal(liquidationEventMarksIntervalSeconds('1h'), 3_600)
    assert.match(
      LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY,
      /lowering it below what the covered pages used re-reads/,
    )
    assert.match(LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY, /raising it never refetches/)
    assert.match(LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY, /within that band is free/)
  })

  it('sends min_notional in the request URL', async () => {
    assert.equal(
      aggregatedLiquidationsHistoryPath({ limit: 1_000, minNotionalUsd: 100_000 }),
      '/market/binance/usdm/btcusdt/liquidations/history?limit=1000&min_notional=100000',
    )
    // A zero/negative floor is the backend's "no filter" spelling and is
    // omitted exactly like the parameter's absence.
    assert.equal(
      aggregatedLiquidationsHistoryPath({ minNotionalUsd: 0 }),
      '/market/binance/usdm/btcusdt/liquidations/history',
    )

    const calls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response(
        JSON.stringify({
          exchange: 'binance',
          symbol: 'BTCUSDT',
          events: [],
          has_more: false,
          next_before: null,
          next_before_id: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch
    await fetchAggregatedLiquidationsHistoryPage({
      minNotionalUsd: 250_000,
      limit: 10,
      fetchImpl,
    })
    assert.equal(calls.length, 1)
    assert.match(calls[0], /min_notional=250000/)
  })

  it('reads only the Binance USD-M store, so a Hyperliquid chart adds no request (Issue #301)', async () => {
    // The overlay's walk takes no exchange input at all: its one URL is the
    // Binance USD-M history endpoint, so enabling the marks on a Hyperliquid
    // chart cannot add a Hyperliquid kline or liquidation request. The global
    // fetch is stubbed only for the duration of these two reads, so the URL the
    // production client builds is what gets recorded.
    const calls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response(
        JSON.stringify({
          exchange: 'binance',
          symbol: 'BTCUSDT',
          events: [],
          has_more: false,
          next_before: null,
          next_before_id: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch
    try {
      // The same walk shape for both candle exchanges: nothing in these inputs
      // names an exchange.
      await fetchLiquidationEventMarksHistoryPage({ minNotionalUsd: THRESHOLD })
      await fetchLiquidationEventMarksHistoryPage({
        before: T0 * 1000,
        beforeId: 'cursor',
        limit: 100,
        minNotionalUsd: THRESHOLD,
      })
    } finally {
      globalThis.fetch = originalFetch
    }

    assert.equal(calls.length, 2)
    for (const url of calls) {
      assert.match(url, /\/market\/binance\/usdm\/btcusdt\/liquidations\/history/)
      assert.doesNotMatch(url, /hyperliquid/i)
      assert.doesNotMatch(url, /\/market\/hyperliquid\//)
      assert.doesNotMatch(url, /klines|context/i)
    }
  })

  it('never merges a sub-threshold history event into the buffer', async () => {
    const { cache } = harnessState()
    const result = await load({
      cache,
      loadPage: async () =>
        page([
          event(99_999, T0, 'below'),
          event(100_000, T0 + 1, 'at'),
          event(150_000, T0 + 2, 'above'),
        ]),
    })
    assert.deepEqual(
      result.events.map((item) => item.id),
      ['at', 'above'],
    )
  })

  it('keeps events already loaded when the threshold rises (no refetch)', async () => {
    const { cache } = harnessState()
    let calls = 0
    const first = await load({
      cache,
      loadPage: async () => {
        calls += 1
        return page([event(150_000, T0 + 10, 'kept')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'kept',
        })
      },
    })
    assert.equal(first.pagesRead, 1)
    assert.equal(first.state.coverageMinNotionalUsd, THRESHOLD)

    const raised = await load({
      cache,
      state: first.state,
      events: first.events,
      minNotionalUsd: 500_000,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(raised.pagesRead, 0)
    assert.equal(raised.state.coverageMinNotionalUsd, THRESHOLD)
    assert.equal(raised.state.cursor?.before, (T0 - 1_000) * 1000)
    assert.deepEqual(
      raised.events.map((item) => item.id),
      ['kept'],
    )
    assert.equal(calls, 1)
  })

  it('resets to the head and changes min_notional when the threshold lowers', async () => {
    const { cache } = harnessState()
    const first = await load({
      cache,
      loadPage: async () =>
        page([event(150_000, T0 + 10, 'high')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'high',
        }),
    })
    assert.equal(first.pagesRead, 1)

    const requested: Array<number | null | undefined> = []
    const lowered = await load({
      cache,
      state: first.state,
      events: first.events,
      minNotionalUsd: 50_000,
      loadPage: async (params) => {
        requested.push(params.minNotionalUsd)
        return page([event(50_000, T0 + 20, 'low')], {
          hasMore: false,
          nextBefore: null,
          nextBeforeId: null,
        })
      },
    })
    assert.equal(lowered.pagesRead, 1)
    assert.deepEqual(requested, [50_000])
    assert.equal(lowered.state.coverageMinNotionalUsd, 50_000)
    assert.equal(lowered.state.cursor, null)
    assert.equal(lowered.state.exhausted, true)
    assert.deepEqual(
      lowered.events.map((item) => item.id),
      ['high', 'low'],
    )
  })

  it('does not refetch after a raise that read no page, then a lower back', async () => {
    const { cache } = harnessState()
    let calls = 0
    const head = await load({
      cache,
      loadPage: async () => {
        calls += 1
        return page([event(150_000, T0 + 10, 'head')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'head',
        })
      },
    })
    const raised = await load({
      cache,
      state: head.state,
      events: head.events,
      minNotionalUsd: 250_000,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(raised.pagesRead, 0)
    assert.equal(raised.state.coverageMinNotionalUsd, THRESHOLD)

    const lowered = await load({
      cache,
      state: raised.state,
      events: raised.events,
      minNotionalUsd: THRESHOLD,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(lowered.pagesRead, 0)
    assert.equal(lowered.state.coverageMinNotionalUsd, THRESHOLD)
    assert.equal(calls, 1)
  })

  it('re-walks from the head once after a raise, a page at the raised filter and a partial lower', async () => {
    const { cache } = harnessState()
    const requested: Array<{
      before: number | null | undefined
      minNotionalUsd: number | null | undefined
    }> = []
    let calls = 0
    // The cold walk and the raised page return only events at or above the
    // raised filter, so the buffer starts with **no** `[100000, 250000)` event:
    // a band event after the lower can only come from the fresh head read.
    const head = await load({
      cache,
      loadPage: async (params) => {
        calls += 1
        requested.push({ before: params.before, minNotionalUsd: params.minNotionalUsd })
        return page([event(300_000, T0 + 10, 'head-above-band')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'head-above-band',
        })
      },
    })
    assert.equal(head.pagesRead, 1)
    assert.equal(head.state.coverageMinNotionalUsd, THRESHOLD)
    assert.deepEqual(band(head.events), [])

    const raised = await load({
      cache,
      state: head.state,
      events: head.events,
      minNotionalUsd: 250_000,
      loadPage: async (params) => {
        calls += 1
        requested.push({ before: params.before, minNotionalUsd: params.minNotionalUsd })
        return page([])
      },
    })
    // Raising is free: no page, and the covered band stays 100000.
    assert.equal(raised.pagesRead, 0)
    assert.equal(raised.state.coverageMinNotionalUsd, THRESHOLD)

    // Pan while raised: the next older page is fetched at min_notional=250000,
    // so the coverage chain now belongs to the raised filter.
    const panned = await load({
      cache,
      state: raised.state,
      events: raised.events,
      minNotionalUsd: 250_000,
      requestedOldestTimeMs: (T0 - 5_000) * 1000,
      loadPage: async (params) => {
        calls += 1
        requested.push({ before: params.before, minNotionalUsd: params.minNotionalUsd })
        return page([event(400_000, T0 - 2_000, 'raised-page')], {
          hasMore: false,
          nextBefore: null,
          nextBeforeId: null,
        })
      },
    })
    assert.equal(panned.pagesRead, 1)
    assert.deepEqual(requested.at(-1), {
      before: (T0 - 1_000) * 1000,
      minNotionalUsd: 250_000,
    })
    assert.equal(panned.state.coverageMinNotionalUsd, 250_000)
    assert.deepEqual(band(panned.events), [])

    // Lower back to 100000: below the 250000 the coverage now uses, so exactly
    // one fresh head page at the new filter restores the [100000, 250000) band.
    const lowered = await load({
      cache,
      state: panned.state,
      events: panned.events,
      minNotionalUsd: THRESHOLD,
      requestedOldestTimeMs: (T0 - 5_000) * 1000,
      loadPage: async (params) => {
        calls += 1
        requested.push({ before: params.before, minNotionalUsd: params.minNotionalUsd })
        return page([event(150_000, T0 + 20, 'band-restored')], {
          hasMore: false,
          nextBefore: null,
          nextBeforeId: null,
        })
      },
    })
    assert.equal(lowered.pagesRead, 1)
    // The re-walk is exactly one request, at the head (`before` absent) and at
    // the lowered filter.
    assert.deepEqual(requested.at(-1), { before: null, minNotionalUsd: THRESHOLD })
    assert.equal(lowered.state.coverageMinNotionalUsd, THRESHOLD)
    assert.deepEqual(
      band(lowered.events).map((item) => item.id),
      ['band-restored'],
    )
    // 3 requests in total: cold head (1), no page for the raise (0), one raised
    // filter page (1) and one fresh head page after the lower (1).
    assert.equal(calls, 3)
    assert.deepEqual(
      requested.map((call) => call.minNotionalUsd),
      [THRESHOLD, 250_000, THRESHOLD],
    )
  })

  it('keeps the cursor and costs no request when lowering inside the fetched band', async () => {
    const { cache } = harnessState()
    let calls = 0
    const cold = await load({
      cache,
      minNotionalUsd: 50_000,
      loadPage: async () => {
        calls += 1
        return page([event(60_000, T0 + 10, 'cold')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'cold',
        })
      },
    })
    assert.equal(cold.pagesRead, 1)
    assert.equal(cold.state.coverageMinNotionalUsd, 50_000)

    const raised = await load({
      cache,
      state: cold.state,
      events: cold.events,
      minNotionalUsd: THRESHOLD,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(raised.pagesRead, 0)
    assert.equal(raised.state.coverageMinNotionalUsd, 50_000)

    // 60000 is below the threshold just drawn with (100000) but at or above the
    // filter the covered page was fetched with (50000): the band is already in
    // that page, so the walk keeps its cursor for free.
    const lowered = await load({
      cache,
      state: raised.state,
      events: raised.events,
      minNotionalUsd: 60_000,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(lowered.pagesRead, 0)
    assert.equal(calls, 1)
    assert.equal(lowered.state.coverageMinNotionalUsd, 50_000)
    assert.equal(lowered.state.cursor?.before, (T0 - 1_000) * 1000)
    assert.deepEqual(lowered.events.map((item) => item.id), ['cold'])
  })

  it('keeps a live event inside a raised band across raise and lower', async () => {
    const { cache } = harnessState()
    const head = await load({
      cache,
      loadPage: async () =>
        page([event(150_000, T0 + 10, 'head')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'head',
        }),
    })
    const raised = await load({
      cache,
      state: head.state,
      events: head.events,
      minNotionalUsd: 250_000,
      loadPage: async () => page([]),
    })
    assert.equal(raised.pagesRead, 0)

    // The panel's live merge is unfiltered (the buffer is a superset and paint
    // hides sub-threshold marks), so a live event in [100000, 250000) stays in
    // the buffer while the threshold is raised.
    const withLive = mergeLiquidationEventMarkEvents(
      raised.events,
      [event(150_000, T0 + 20, 'live-band')],
      { candleTimes: [T0, T0 + MINUTE], interval: '1m' },
    )
    assert.ok(withLive.some((item) => item.id === 'live-band'))

    const lowered = await load({
      cache,
      state: raised.state,
      events: withLive,
      minNotionalUsd: THRESHOLD,
      loadPage: async () => page([]),
    })
    assert.equal(lowered.pagesRead, 0)
    assert.ok(lowered.events.some((item) => item.id === 'live-band'))
  })
})

describe('progressive liquidation event marks paging', () => {
  it('requests exactly one page per page boundary and resumes from the cursor', async () => {
    const { cache } = harnessState()
    const calls: Array<{ before: number | null | undefined; minNotionalUsd: number | null | undefined }> = []
    const pages = [
      page([event(150_000, T0 + 600, 'p1')], {
        hasMore: true,
        nextBefore: (T0 + 300) * 1000,
        nextBeforeId: 'p1',
      }),
      page([event(150_000, T0 + 200, 'p2')], {
        hasMore: true,
        nextBefore: (T0 + 100) * 1000,
        nextBeforeId: 'p2',
      }),
      page([event(150_000, T0 - 100, 'p3')], {
        hasMore: true,
        nextBefore: (T0 - 200) * 1000,
        nextBeforeId: 'p3',
      }),
    ]
    const loadPage = async (params: { before?: number | null; minNotionalUsd?: number | null }) => {
      calls.push({ before: params.before, minNotionalUsd: params.minNotionalUsd })
      const next = pages.shift()
      assert.ok(next)
      return next
    }

    const first = await load({
      cache,
      requestedOldestTimeMs: (T0 + 400) * 1000,
      loadPage,
    })
    assert.equal(first.pagesRead, 1)
    // Page 1 covers down to T0+300; T0+400 is already inside it.

    const second = await load({
      cache,
      state: first.state,
      events: first.events,
      requestedOldestTimeMs: (T0 + 250) * 1000,
      loadPage,
    })
    assert.equal(second.pagesRead, 1)
    assert.equal(second.state.cursor?.before, (T0 + 100) * 1000)

    const third = await load({
      cache,
      state: second.state,
      events: second.events,
      requestedOldestTimeMs: (T0 - 150) * 1000,
      loadPage,
    })
    assert.equal(third.pagesRead, 1)
    assert.equal(third.state.cursor?.before, (T0 - 200) * 1000)
    assert.deepEqual(
      third.events.map((item) => item.id),
      ['p3', 'p2', 'p1'],
    )
    assert.deepEqual(
      calls.map((call) => call.before),
      [null, (T0 + 300) * 1000, (T0 + 100) * 1000],
    )
    assert.ok(calls.every((call) => call.minNotionalUsd === THRESHOLD))
  })

  it('issues no request while panning inside loaded data', async () => {
    const { cache } = harnessState()
    let calls = 0
    const first = await load({
      cache,
      requestedOldestTimeMs: (T0 - 500) * 1000,
      loadPage: async () => {
        calls += 1
        return page([event(150_000, T0 + 10, 'covered')], {
          hasMore: true,
          nextBefore: (T0 - 1_000) * 1000,
          nextBeforeId: 'covered',
        })
      },
    })
    assert.equal(first.pagesRead, 1)

    for (const oldest of [T0 - 500, T0 - 200, T0 + 100, T0 + 1_000]) {
      const inside = await load({
        cache,
        state: first.state,
        events: first.events,
        requestedOldestTimeMs: oldest * 1000,
        loadPage: async () => {
          calls += 1
          return page([])
        },
      })
      assert.equal(inside.pagesRead, 0)
    }
    assert.equal(calls, 1)
  })

  it('serves a repeated page from the cache without a request', async () => {
    const cache = createLiquidationEventMarksPageCache()
    let calls = 0
    const loadPage = async () => {
      calls += 1
      return page([event(150_000, T0, 'cached')], {
        hasMore: true,
        nextBefore: T0,
        nextBeforeId: 'cached',
      })
    }
    const params = {
      before: T0 + 500,
      beforeId: 'cursor',
      limit: 100,
      minNotionalUsd: THRESHOLD,
      cache,
      loadPage,
    }
    const first = await fetchLiquidationEventMarksHistoryPage(params)
    const second = await fetchLiquidationEventMarksHistoryPage(params)
    assert.equal(first.page, second.page)
    assert.equal(first.requested, true)
    assert.equal(second.requested, false)
    assert.equal(calls, 1)
    assert.equal(
      liquidationEventMarksPageCacheKey({
        before: T0 + 500,
        beforeId: 'cursor',
        limit: 100,
        minNotionalUsd: THRESHOLD,
      }),
      `${T0 + 500}|cursor|100|${THRESHOLD}`,
    )
  })

  it('shares an in-flight head page but never reuses a settled one', async () => {
    const cache = createLiquidationEventMarksPageCache()
    let calls = 0
    let release: (() => void) | null = null
    const loadPage = async () => {
      calls += 1
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return page([event(150_000, T0, 'head')])
    }

    const first = fetchLiquidationEventMarksHistoryPage({ cache, loadPage })
    const second = fetchLiquidationEventMarksHistoryPage({ cache, loadPage })
    // Two callers on the same cold head share one in-flight request.
    assert.equal(calls, 1)
    assert.ok(release)
    ;(release as () => void)()
    const [a, b] = await Promise.all([first, second])
    assert.equal(a.page, b.page)
    assert.equal(a.requested, true)
    assert.equal(b.requested, false)

    // The head is the live edge, so a settled head page keeps no cache entry: the
    // next read is fresh, and it is the only request that read costs.
    await fetchLiquidationEventMarksHistoryPage({ cache, loadPage })
    assert.equal(calls, 2)
  })

  it('expires cached pages after the TTL and keeps the cache bounded', async () => {
    let now = 0
    const cache = createLiquidationEventMarksPageCache({
      ttlMs: 1_000,
      maxPages: 2,
      now: () => now,
    })
    let calls = 0
    const loadPage = async () => {
      calls += 1
      return page([event(150_000, T0, `p${calls}`)])
    }
    await fetchLiquidationEventMarksHistoryPage({
      before: 1,
      limit: 10,
      cache,
      loadPage,
    })
    await fetchLiquidationEventMarksHistoryPage({
      before: 1,
      limit: 10,
      cache,
      loadPage,
    })
    assert.equal(calls, 1)
    now = 1_001
    await fetchLiquidationEventMarksHistoryPage({
      before: 1,
      limit: 10,
      cache,
      loadPage,
    })
    assert.equal(calls, 2)

    // Fill beyond the bound: the oldest inserted page is evicted, but the page
    // being shared (the current window's page) is not.
    await fetchLiquidationEventMarksHistoryPage({ before: 2, limit: 10, cache, loadPage })
    assert.equal(cache.size(), 2)
    await fetchLiquidationEventMarksHistoryPage({ before: 3, limit: 10, cache, loadPage })
    assert.equal(cache.size(), 2)
    // `before: 1` was the oldest inserted entry, so making room for `before: 3`
    // evicted it; asking again is a real request, not a stale hit.
    await fetchLiquidationEventMarksHistoryPage({ before: 1, limit: 10, cache, loadPage })
    assert.equal(calls, 5)
    assert.ok(cache.size() <= 2)
  })

  it('discards an aborted page instead of applying it to the current window', async () => {
    const { cache } = harnessState()
    const controller = new AbortController()
    let resolvePage: ((value: AggregatedLiquidationsHistoryPage) => void) | null = null
    const promise = load({
      cache,
      signal: controller.signal,
      loadPage: () =>
        new Promise<AggregatedLiquidationsHistoryPage>((resolve) => {
          resolvePage = resolve
        }),
    })
    controller.abort()
    assert.ok(resolvePage)
    ;(resolvePage as (value: AggregatedLiquidationsHistoryPage) => void)(
      page([event(150_000, T0, 'stale')]),
    )
    const result = await promise
    // The request happened, so it is counted; the page is not applied.
    assert.equal(result.pagesRead, 1)
    assert.deepEqual(result.events, [])
    assert.equal(result.failed, null)
  })

  it('does not let one caller abort a page another caller awaits', async () => {
    const { cache } = harnessState()
    const controller = new AbortController()
    let attempts = 0
    const loadPage = async () => {
      attempts += 1
      if (attempts === 1) {
        // The initiating caller's signal fires while the shared page is in
        // flight. The shared run (retry included) must stay signal-free, so the
        // second caller still receives a page instead of a failure.
        controller.abort()
        throw new Error('transient')
      }
      return page([event(150_000, T0 + 10, 'shared-ok')], {
        hasMore: false,
        nextBefore: null,
      })
    }

    const aborted = load({ cache, signal: controller.signal, loadPage })
    const waiting = load({ cache, loadPage })
    const [abortedResult, waitingResult] = await Promise.all([aborted, waiting])

    assert.equal(attempts, 2)
    assert.equal(waitingResult.failed, null)
    assert.equal(waitingResult.state.failed, false)
    assert.deepEqual(
      waitingResult.events.map((item) => item.id),
      ['shared-ok'],
    )
    // The caller that aborted reports neither a page nor a failure.
    assert.equal(abortedResult.failed, null)
    assert.deepEqual(abortedResult.events, [])
  })

  it('does not count a cached cursor page as a request', async () => {
    const { cache } = harnessState()
    const calls: Array<number | null> = []
    const loadPage = async (params: { before?: number | null }) => {
      calls.push(params.before ?? null)
      if (params.before === undefined || params.before === null) {
        return page([event(150_000, T0 + 60, 'head')], {
          hasMore: true,
          nextBefore: (T0 - 60) * 1000,
          nextBeforeId: 'head',
        })
      }
      return page([event(150_000, T0 - 120, 'older')], {
        hasMore: false,
        nextBefore: null,
      })
    }

    const first = await load({
      cache,
      requestedOldestTimeMs: (T0 - 600) * 1000,
      loadPage,
    })
    assert.equal(first.pagesRead, 2)
    assert.equal(calls.length, 2)

    // A second walk on the same cache: the head is read fresh (it is the live
    // edge), the cursor page is a cache hit and must not be counted.
    const second = await load({
      cache,
      requestedOldestTimeMs: (T0 - 600) * 1000,
      loadPage,
    })
    assert.equal(second.pagesRead, 1)
    assert.equal(calls.length, 3)
    assert.deepEqual(
      second.events.map((item) => item.id).sort(),
      ['head', 'older'],
    )
  })

  it('stops after the store reports exhaustion', async () => {
    const { cache } = harnessState()
    let calls = 0
    const first = await load({
      cache,
      loadPage: async () => {
        calls += 1
        return page([event(150_000, T0 + 10, 'only')], {
          hasMore: false,
          nextBefore: null,
        })
      },
    })
    assert.equal(first.pagesRead, 1)
    assert.equal(first.state.exhausted, true)
    assert.equal(shouldLoadLiquidationEventMarksHistory(first.state, 0), false)

    const again = await load({
      cache,
      state: first.state,
      events: first.events,
      requestedOldestTimeMs: 0,
      loadPage: async () => {
        calls += 1
        return page([])
      },
    })
    assert.equal(again.pagesRead, 0)
    assert.equal(calls, 1)
  })

  it('retries a failed page once, then reports it without clearing marks', async () => {
    const { cache } = harnessState()
    let calls = 0
    const marked = event(150_000, T0 + 10, 'already-drawn')
    const result = await load({
      cache,
      events: [marked],
      loadPage: async () => {
        calls += 1
        throw new Error('history unavailable')
      },
    })
    assert.equal(calls, 2)
    assert.equal(result.pagesRead, 0)
    assert.ok(result.failed instanceof Error)
    assert.equal(result.state.failed, true)
    assert.deepEqual(
      result.events.map((item) => item.id),
      ['already-drawn'],
    )
    assert.match(LIQUIDATION_EVENT_MARKS_HISTORY_FAILURE_NOTICE, /already on the chart/)
  })

  it('succeeds after one transient failure', async () => {
    const { cache } = harnessState()
    let calls = 0
    const result = await load({
      cache,
      loadPage: async () => {
        calls += 1
        if (calls === 1) throw new Error('transient')
        return page([event(150_000, T0 + 10, 'recovered')], {
          hasMore: false,
          nextBefore: null,
        })
      },
    })
    assert.equal(calls, 2)
    assert.equal(result.failed, null)
    assert.equal(result.pagesRead, 1)
    assert.deepEqual(
      result.events.map((item) => item.id),
      ['recovered'],
    )
  })

  it('stops at the retention bound, reports it and never walks again', async () => {
    const { cache } = harnessState()
    let calls = 0
    const events = Array.from({ length: 5 }, (_, index) =>
      event(150_000, T0 + 10 + index, `e${index}`),
    )
    const loadPage = async () => {
      calls += 1
      return page(events, {
        hasMore: true,
        nextBefore: (T0 + 10) * 1000,
        nextBeforeId: 'e0',
      })
    }

    const result = await load({
      cache,
      maxEvents: 4,
      requestedOldestTimeMs: (T0 - 100_000) * 1000,
      loadPage,
    })
    assert.equal(result.events.length, 4)
    assert.equal(result.state.truncated, true)
    assert.equal(result.state.exhausted, true)
    assert.equal(result.retentionMaxEvents, 4)

    const oldestRetained = result.events[0].tradeTime / 1000
    const notice = (requestedOldestSeconds: number) =>
      describeLiquidationEventMarksCoverage({
        events: result.events,
        truncated: true,
        retentionMaxEvents: result.retentionMaxEvents,
        requestedOldestTimeMs: requestedOldestSeconds * 1000,
      })
    assert.match(String(notice(T0 - 100_000)), /4-event retention limit/)
    // A later, shorter window that the retained events cover reports no gap.
    assert.equal(notice(oldestRetained), null)
    assert.equal(notice(oldestRetained + 1), null)

    // Truncation is terminal: a longer window issues no request until the
    // threshold is lowered (which starts a fresh walk).
    const again = await load({
      cache,
      state: result.state,
      events: result.events,
      maxEvents: 4,
      requestedOldestTimeMs: (T0 - 200_000) * 1000,
      loadPage,
    })
    assert.equal(again.pagesRead, 0)
    assert.equal(calls, 1)
    assert.equal(again.truncated, true)
  })

  it('dedupes the same event across pages and against live', async () => {
    const { cache } = harnessState()
    const first = await load({
      cache,
      events: [event(150_000, T0 + 30, 'shared')],
      loadPage: async () =>
        page(
          [
            event(150_000, T0 + 30, 'shared'),
            event(150_000, T0 + 20, 'page-2'),
          ],
          { hasMore: false, nextBefore: null },
        ),
    })
    assert.deepEqual(
      first.events.map((item) => item.id),
      ['page-2', 'shared'],
    )
  })

  it('never throws on a 70 000-candle window', () => {
    const candleTimes = Array.from({ length: 70_000 }, (_, index) => T0 + index * MINUTE)
    assert.equal(oldestCandleTimeMs(candleTimes), T0 * 1000)
    assert.doesNotThrow(() =>
      mergeLiquidationEventMarkEvents(
        [],
        [
          event(150_000, T0 - 60, 'before'),
          event(150_000, T0 + 10, 'inside'),
          event(150_000, T0 + 70_000 * MINUTE, 'after'),
        ],
        { candleTimes, interval: '1m', maxEvents: 3 },
      ),
    )
  })
})

describe('liquidation event marks merge and retention', () => {
  it('dedupes by event id across history and live messages', () => {
    const shared = event(500_000, T0 + 10, 'same-id')
    const merged = mergeLiquidationEventMarkEvents(
      [shared],
      [event(500_000, T0 + 10, 'same-id'), event(500_000, T0 + 20, 'new-id')],
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['same-id', 'new-id'],
    )
  })

  it('keeps the buffer ascending by trade time', () => {
    const merged = mergeLiquidationEventMarkEvents(
      [event(100_000, T0 + 30, 'c')],
      [event(100_000, T0 + 10, 'a'), event(100_000, T0 + 20, 'b')],
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['a', 'b', 'c'],
    )
  })

  it('appends a live event without rewriting earlier marks', () => {
    const earlier = event(500_000, T0 + 10, 'earlier')
    const later = event(900_000, T0 + 70, 'later')
    const merged = mergeLiquidationEventMarkEvents([earlier], [later])
    assert.equal(merged.length, 2)
    assert.equal(merged[0], earlier)
    assert.equal(merged[1], later)
  })

  it('evicts events farthest from the loaded window first', () => {
    const candles = [T0, T0 + 10 * MINUTE]
    const watched = [
      event(150_000, T0 + 60, 'inside-1'),
      event(150_000, T0 + 120, 'inside-2'),
      event(150_000, T0 + 180, 'inside-3'),
    ]
    const merged = mergeLiquidationEventMarkEvents(
      [event(150_000, T0 - 10 * MINUTE, 'far-before')],
      [
        ...watched,
        event(150_000, T0 + 60 * MINUTE, 'far-after'),
      ],
      { candleTimes: candles, interval: '1m', maxEvents: 3 },
    )
    assert.deepEqual(
      merged.map((item) => item.id),
      ['inside-1', 'inside-2', 'inside-3'],
    )
  })

  it('keeps the newest events when no window is supplied', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      event(100_000, T0 + index, `e${index}`),
    )
    const merged = mergeLiquidationEventMarkEvents([], events, { maxEvents: 3 })
    assert.deepEqual(
      merged.map((item) => item.id),
      ['e7', 'e8', 'e9'],
    )
  })

  it('ignores a notional filter passed to the merge options (the buffer is a superset)', () => {
    // The old live merge took `minNotionalUsd` and dropped sub-threshold events,
    // so `merge([], [150000], { minNotionalUsd: 250000 })` returned `[]`. The
    // option no longer exists; the cast keeps this case compiling whether or not
    // someone reintroduces it, and fails here if the merge starts filtering —
    // paint (`liquidationEventMarks.ts`) is the only place the threshold narrows
    // what is drawn.
    const raisedFilter = 250_000
    const raisedOptions = {
      candleTimes: [T0, T0 + MINUTE],
      interval: '1m' as const,
      minNotionalUsd: raisedFilter,
    } as MergeLiquidationEventMarkEventsOptions
    const kept = mergeLiquidationEventMarkEvents(
      [event(500_000, T0 + 10, 'kept-above')],
      [event(150_000, T0 + 20, 'kept-in-band')],
      raisedOptions,
    )
    assert.deepEqual(
      kept.map((item) => item.id),
      ['kept-above', 'kept-in-band'],
    )

    // A raise → lower cycle cannot lose it: the threshold-only prepare step keeps
    // the covered band, and the merge is still unfiltered at the lower value.
    const raised = prepareLiquidationEventMarksHistoryState(
      createLiquidationEventMarksHistoryState(THRESHOLD),
      raisedFilter,
    )
    assert.equal(raised.coverageMinNotionalUsd, THRESHOLD)
    assert.ok(kept.some((item) => item.id === 'kept-in-band'))
    const lowerOptions = {
      ...raisedOptions,
      minNotionalUsd: THRESHOLD,
    } as MergeLiquidationEventMarkEventsOptions
    const afterLower = mergeLiquidationEventMarkEvents(
      kept,
      [event(120_000, T0 + 30, 'late-in-band')],
      lowerOptions,
    )
    assert.deepEqual(
      afterLower.map((item) => item.id),
      ['kept-above', 'kept-in-band', 'late-in-band'],
    )
    assert.deepEqual(band(afterLower).map((item) => item.id), ['kept-in-band', 'late-in-band'])
  })

  it('never mutates the input buffers', () => {
    const current = [event(100_000, T0 + 10, 'a')]
    const incoming = [event(100_000, T0 + 20, 'b')]
    mergeLiquidationEventMarkEvents(current, incoming)
    assert.equal(current.length, 1)
    assert.equal(incoming.length, 1)
  })
})

describe('liquidation event marks coverage notice', () => {
  it('says nothing when the walk covered the whole window', () => {
    assert.equal(
      describeLiquidationEventMarksCoverage({
        events: [event(100_000, T0)],
        truncated: false,
      }),
      null,
    )
  })

  it('names the retention bound and the real covered range when truncated', () => {
    const notice = describeLiquidationEventMarksCoverage({
      events: [event(100_000, T0), event(100_000, T0 + 120)],
      truncated: true,
      requestedOldestTimeMs: (T0 - 60) * 1000,
    })
    assert.ok(notice)
    assert.match(notice, /40,000-event retention limit/)
    assert.match(notice, /2023-11-14 22:13 UTC to 2023-11-14 22:15 UTC/)
    assert.match(notice, /older candles in the loaded range show no marks/)
  })

  it('reports no gap for a window the retained events already cover', () => {
    const truncated = {
      events: [event(100_000, T0), event(100_000, T0 + 120)],
      truncated: true,
    }
    // The oldest retained event is T0, so a window that starts at or after T0 is
    // fully covered even though the walk state stays truncated.
    assert.equal(
      describeLiquidationEventMarksCoverage({
        ...truncated,
        requestedOldestTimeMs: (T0 + 60) * 1000,
      }),
      null,
    )
    assert.equal(
      describeLiquidationEventMarksCoverage({
        ...truncated,
        requestedOldestTimeMs: T0 * 1000,
      }),
      null,
    )
    assert.ok(
      describeLiquidationEventMarksCoverage({
        ...truncated,
        requestedOldestTimeMs: (T0 - 1) * 1000,
      }),
    )
  })

  it('names the retention bound the walk actually used', () => {
    const notice = describeLiquidationEventMarksCoverage({
      events: [event(100_000, T0)],
      truncated: true,
      retentionMaxEvents: 3,
      requestedOldestTimeMs: (T0 - 60) * 1000,
    })
    assert.ok(notice)
    assert.match(notice, /3-event retention limit/)
    assert.doesNotMatch(notice, /40,000/)
  })

  it('distinguishes an empty truncated window from a complete empty one', () => {
    const notice = describeLiquidationEventMarksCoverage({
      events: [],
      truncated: true,
      requestedOldestTimeMs: (T0 - 60) * 1000,
    })
    assert.ok(notice)
    assert.match(notice, /no events were loaded for this window/)
  })
})

describe('liquidation event marks history state', () => {
  it('prepares a fresh walk without mutating the input', () => {
    const state = createLiquidationEventMarksHistoryState(THRESHOLD)
    const prepared = prepareLiquidationEventMarksHistoryState(state, 500_000)
    assert.equal(prepared.minNotionalUsd, 500_000)
    assert.equal(prepared.coverageMinNotionalUsd, THRESHOLD)
    assert.equal(state.minNotionalUsd, THRESHOLD)
  })

  it('needs a page before the first read and after a coverage gap', () => {
    const state = createLiquidationEventMarksHistoryState(THRESHOLD)
    assert.equal(shouldLoadLiquidationEventMarksHistory(state, 0), true)
    state.started = true
    state.coveredOldestTimeMs = 1_000
    assert.equal(shouldLoadLiquidationEventMarksHistory(state, 1_001), false)
    assert.equal(shouldLoadLiquidationEventMarksHistory(state, 1_000), true)
  })
})
