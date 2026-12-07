import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildMarketIndicatorOptions,
  DEFAULT_MARKET_INDICATORS,
  indicatorContextLevel,
  indicatorDataSource,
  indicatorDataSourceLabel,
  indicatorExchangeRequirement,
  indicatorExchangeRequirementLabel,
  isIndicatorSupportedOnExchange,
  indicatorDataSourceToken,
  isIndicatorSupportedOnInterval,
  isMarketIndicatorId,
  MARKET_EXCHANGE_SOURCE_TOKEN,
  MARKET_INDICATOR_BAND_FILL_IDS,
  MARKET_INDICATOR_DATA_SOURCE,
  MARKET_INDICATOR_DEFINITIONS,
  marketIndicatorListLabel,
  marketIndicatorSupportsBandFill,
  MARKET_INDICATOR_IDS,
  requiredVwapContextLevel,
  type MarketIndicatorId,
} from './indicators.ts'
import { CANDLE_INTERVALS, MARKET_EXCHANGES } from './types.ts'

describe('DEFAULT_MARKET_INDICATORS', () => {
  it('is empty so new BTC Perp panels open without indicators', () => {
    assert.deepEqual(DEFAULT_MARKET_INDICATORS, [])
  })
})

describe('market indicator ids', () => {
  it('accepts long-horizon vwap indicators', () => {
    assert.equal(isMarketIndicatorId('monthly-vwap'), true)
    assert.equal(isMarketIndicatorId('quarterly-vwap'), true)
    assert.equal(isMarketIndicatorId('yearly-vwap'), true)
  })

  it('accepts rolling-vwap', () => {
    assert.equal(isMarketIndicatorId('rolling-vwap'), true)
  })

  it('accepts dual-ema', () => {
    assert.equal(isMarketIndicatorId('dual-ema'), true)
  })

  it('rejects removed sma and legacy ema-200 indicator ids', () => {
    assert.equal(isMarketIndicatorId('sma-20'), false)
    assert.equal(isMarketIndicatorId('sma-50'), false)
    assert.equal(isMarketIndicatorId('sma-100'), false)
    assert.equal(isMarketIndicatorId('sma-200'), false)
    assert.equal(isMarketIndicatorId('ema-200'), false)
  })
})

describe('time-based VWAP band fill support', () => {
  it('exposes background fill for exactly the five time-based VWAPs', () => {
    assert.deepEqual([...MARKET_INDICATOR_BAND_FILL_IDS], [
      'daily-vwap',
      'weekly-vwap',
      'monthly-vwap',
      'quarterly-vwap',
      'yearly-vwap',
    ])
    for (const id of MARKET_INDICATOR_BAND_FILL_IDS) {
      assert.equal(marketIndicatorSupportsBandFill(id), true)
    }
    for (const id of ['triple-ema', 'dual-ema', 'rolling-vwap', 'rsi', 'aggregated-liquidations'] as const) {
      assert.equal(marketIndicatorSupportsBandFill(id), false)
    }
  })
})

describe('dual-ema registry', () => {
  it('lists 2 EMA after 3 EMA with all-interval support', () => {
    const tripleIndex = MARKET_INDICATOR_IDS.indexOf('triple-ema')
    const dualEmaIndex = MARKET_INDICATOR_IDS.indexOf('dual-ema')
    assert.equal(tripleIndex >= 0, true)
    assert.equal(dualEmaIndex, tripleIndex + 1)
    const def = MARKET_INDICATOR_DEFINITIONS['dual-ema']
    assert.equal(def.label, '2 EMA')
    assert.equal(def.contextLevel, null)
    for (const interval of CANDLE_INTERVALS) {
      assert.equal(isIndicatorSupportedOnInterval('dual-ema', interval), true)
    }
  })

  it('exposes 2 EMA in indicator menu options', () => {
    const options = buildMarketIndicatorOptions('1m', 'binance')
    const dualEma = options.find((o) => o.value === 'dual-ema')
    assert.equal(dualEma?.label, '2 EMA')
    assert.equal(dualEma?.disabled, false)
  })
})

describe('rolling-vwap registry', () => {
  it('is enabled on all chart intervals with no context level', () => {
    const def = MARKET_INDICATOR_DEFINITIONS['rolling-vwap']
    assert.equal(def.label, 'Rolling VWAP')
    assert.equal(def.contextLevel, null)
    assert.equal(indicatorContextLevel('rolling-vwap'), null)
    for (const interval of CANDLE_INTERVALS) {
      assert.equal(isIndicatorSupportedOnInterval('rolling-vwap', interval), true)
    }
  })

  it('does not widen requiredVwapContextLevel when only rolling-vwap is selected', () => {
    assert.equal(requiredVwapContextLevel(['rolling-vwap'], '1m'), 'daily')
    assert.equal(requiredVwapContextLevel(['rolling-vwap'], '1w'), 'daily')
  })
})

describe('indicator support matrix', () => {
  it('disables monthly and quarterly on 1w', () => {
    assert.equal(isIndicatorSupportedOnInterval('monthly-vwap', '1w'), false)
    assert.equal(isIndicatorSupportedOnInterval('quarterly-vwap', '1w'), false)
    assert.equal(isIndicatorSupportedOnInterval('yearly-vwap', '1w'), true)
  })

  it('disables yearly on 4h', () => {
    assert.equal(isIndicatorSupportedOnInterval('yearly-vwap', '4h'), false)
    assert.equal(isIndicatorSupportedOnInterval('monthly-vwap', '4h'), true)
  })

  it('disables daily and weekly on 1w', () => {
    assert.equal(isIndicatorSupportedOnInterval('daily-vwap', '1w'), false)
    assert.equal(isIndicatorSupportedOnInterval('weekly-vwap', '1w'), false)
  })

  it('enables daily and weekly on 1h and 2h', () => {
    assert.equal(isIndicatorSupportedOnInterval('daily-vwap', '1h'), true)
    assert.equal(isIndicatorSupportedOnInterval('weekly-vwap', '1h'), true)
    assert.equal(isIndicatorSupportedOnInterval('daily-vwap', '2h'), true)
    assert.equal(isIndicatorSupportedOnInterval('weekly-vwap', '2h'), true)
  })

  it('enables 3 EMA, 2 EMA, daily/weekly and rolling VWAP on 15m', () => {
    for (const id of ['triple-ema', 'dual-ema', 'daily-vwap', 'weekly-vwap', 'rolling-vwap'] as const) {
      assert.equal(isIndicatorSupportedOnInterval(id, '15m'), true)
    }
  })

  it('keeps monthly, quarterly and yearly VWAP unchanged on 15m', () => {
    assert.equal(isIndicatorSupportedOnInterval('monthly-vwap', '15m'), false)
    assert.equal(isIndicatorSupportedOnInterval('quarterly-vwap', '15m'), false)
    assert.equal(isIndicatorSupportedOnInterval('yearly-vwap', '15m'), false)
  })

  it('keeps monthly and quarterly disabled on 1h and 2h', () => {
    assert.equal(isIndicatorSupportedOnInterval('monthly-vwap', '1h'), false)
    assert.equal(isIndicatorSupportedOnInterval('quarterly-vwap', '1h'), false)
    assert.equal(isIndicatorSupportedOnInterval('monthly-vwap', '2h'), false)
    assert.equal(isIndicatorSupportedOnInterval('quarterly-vwap', '2h'), false)
  })
})

describe('buildMarketIndicatorOptions', () => {
  it('marks unsupported indicators disabled on 4h', () => {
    const options = buildMarketIndicatorOptions('4h', 'binance')
    const yearly = options.find((o) => o.value === 'yearly-vwap')
    assert.equal(yearly?.disabled, true)
    const monthly = options.find((o) => o.value === 'monthly-vwap')
    assert.equal(monthly?.disabled, false)
  })
})

describe('requiredVwapContextLevel', () => {
  it('picks yearly when monthly quarterly and yearly are active on 1d', () => {
    assert.equal(
      requiredVwapContextLevel(['monthly-vwap', 'quarterly-vwap', 'yearly-vwap'], '1d'),
      'yearly',
    )
  })

  it('picks quarterly when monthly and quarterly are active on 4h', () => {
    assert.equal(
      requiredVwapContextLevel(['monthly-vwap', 'quarterly-vwap'], '4h'),
      'quarterly',
    )
  })

  it('ignores unsupported indicators when computing context', () => {
    assert.equal(requiredVwapContextLevel(['yearly-vwap'], '4h'), 'daily')
    assert.equal(requiredVwapContextLevel(['yearly-vwap'], '1w'), 'yearly')
  })
})

describe('aggregated-liquidations registry', () => {
  it('is registered, selectable on every interval and has no VWAP context', () => {
    assert.equal(isMarketIndicatorId('aggregated-liquidations'), true)
    const def = MARKET_INDICATOR_DEFINITIONS['aggregated-liquidations']
    assert.equal(def.label, 'Aggregated Liquidations')
    assert.equal(def.contextLevel, null)
    assert.equal(indicatorContextLevel('aggregated-liquidations'), null)
    for (const interval of CANDLE_INTERVALS) {
      assert.equal(
        isIndicatorSupportedOnInterval('aggregated-liquidations', interval),
        true,
      )
      const option = buildMarketIndicatorOptions(interval, 'hyperliquid').find(
        (item) => item.value === 'aggregated-liquidations',
      )
      assert.equal(option?.label, 'Aggregated Liquidations · Binance data')
      assert.equal(option?.disabled, false)
    }
  })

  it('does not widen the required VWAP context', () => {
    assert.equal(requiredVwapContextLevel(['aggregated-liquidations'], '1m'), 'daily')
    assert.equal(
      requiredVwapContextLevel(['aggregated-liquidations', 'yearly-vwap'], '1d'),
      'yearly',
    )
  })

  it('reads Binance data without being restricted to a Binance chart', () => {
    // The pane's data is Binance USD-M forceOrder liquidations (Issue #300),
    // but Issue #306 removed the chart-exchange gate: the indicator is offered
    // on both charts and only its label states the source.
    assert.equal(indicatorDataSource('aggregated-liquidations'), 'binance')
    assert.equal(indicatorDataSourceLabel('aggregated-liquidations'), 'Binance data')
  })
})

/** Indicators whose numbers come from one feed instead of the chart's candles. */
const SOURCE_LABELLED_INDICATORS = [
  'aggregated-liquidations',
  'liquidation-levels',
  'stop-loss-levels',
  'take-profit-levels',
  'liquidation-event-marks',
] as const satisfies readonly MarketIndicatorId[]

const AVAILABLE_ON_BOTH_CHARTS: readonly MarketIndicatorId[] = [
  ...SOURCE_LABELLED_INDICATORS,
  'rolling-vwap-distance',
]

describe('indicator availability (Issue #306)', () => {
  it('offers every formerly exchange-scoped indicator on both chart exchanges', () => {
    for (const exchange of MARKET_EXCHANGES) {
      for (const interval of CANDLE_INTERVALS) {
        // This is the exact builder `useMarketWidgetSettings` registers as the
        // header menu's `marketIndicatorOptions`. Every source-labelled indicator
        // (and Rolling VWAP Distance) is enabled on both candle exchanges at every
        // interval; the chart exchange only adds the menu source suffix where an
        // indicator reads another venue's feed.
        const options = buildMarketIndicatorOptions(interval, exchange)
        for (const indicatorId of AVAILABLE_ON_BOTH_CHARTS) {
          const option = options.find((item) => item.value === indicatorId)
          assert.ok(option, `${indicatorId} must be listed at ${interval}`)
          assert.equal(
            option.disabled,
            false,
            `${indicatorId} must be offered on ${exchange} at ${interval}`,
          )
          assert.equal(isIndicatorSupportedOnInterval(indicatorId, interval), true)
        }
      }
    }
  })

  it('labels each source-bound indicator', () => {
    const expected: Array<[MarketIndicatorId, string]> = [
      ['aggregated-liquidations', 'Aggregated Liquidations · Binance data'],
      ['liquidation-levels', 'Liquidation Levels · Hyperliquid data'],
      ['stop-loss-levels', 'Stop Loss Levels · Hyperliquid data'],
      ['take-profit-levels', 'Take Profit Levels · Hyperliquid data'],
      ['liquidation-event-marks', 'Liquidation Event Marks · Binance data'],
      ['rolling-vwap-distance', 'Rolling VWAP Distance'],
    ]
    for (const exchange of MARKET_EXCHANGES) {
      for (const interval of CANDLE_INTERVALS) {
        const options = buildMarketIndicatorOptions(interval, exchange)
        for (const [indicatorId, label] of expected) {
          assert.equal(
            options.find((item) => item.value === indicatorId)?.label,
            label,
            `${indicatorId} label on ${exchange} at ${interval}`,
          )
          assert.equal(marketIndicatorListLabel(indicatorId), label)
        }
      }
    }
  })

  it('keeps Rolling VWAP Distance free of a data-source suffix', () => {
    // The pane computes its own Rolling VWAP from the chart's own candles.
    assert.equal(indicatorDataSource('rolling-vwap-distance'), null)
    assert.equal(indicatorDataSourceLabel('rolling-vwap-distance'), null)
  })

  it('keeps every data path exchange-scoped even though availability is not', () => {
    assert.deepEqual(MARKET_INDICATOR_DATA_SOURCE, {
      'liquidation-levels': 'hyperliquid',
      'stop-loss-levels': 'hyperliquid',
      'take-profit-levels': 'hyperliquid',
      'aggregated-liquidations': 'binance',
      'liquidation-event-marks': 'binance',
    })
  })

  it('gates no indicator by the chart exchange after Issue #301', () => {
    // The last exchange-scoped row was Liquidation Event Marks; it is now
    // source-labelled and offered on both charts, so the table is empty and no
    // row can carry an `· X only` suffix again without a table entry.
    for (const indicatorId of MARKET_INDICATOR_IDS) {
      assert.equal(indicatorExchangeRequirement(indicatorId), null, indicatorId)
      assert.equal(indicatorExchangeRequirementLabel(indicatorId), null, indicatorId)
      for (const exchange of MARKET_EXCHANGES) {
        assert.equal(isIndicatorSupportedOnExchange(indicatorId, exchange), true)
      }
    }
  })
})

describe('liquidation-event-marks registry', () => {
  it('is registered, selectable on every interval and needs no VWAP context', () => {
    assert.equal(isMarketIndicatorId('liquidation-event-marks'), true)
    const def = MARKET_INDICATOR_DEFINITIONS['liquidation-event-marks']
    assert.equal(def.label, 'Liquidation Event Marks')
    assert.equal(def.contextLevel, null)
    assert.equal(indicatorContextLevel('liquidation-event-marks'), null)
    for (const interval of CANDLE_INTERVALS) {
      assert.equal(
        isIndicatorSupportedOnInterval('liquidation-event-marks', interval),
        true,
      )
      for (const exchange of MARKET_EXCHANGES) {
        const option = buildMarketIndicatorOptions(interval, exchange).find(
          (item) => item.value === 'liquidation-event-marks',
        )
        // The row states the feed on both charts; it never names the chart's own
        // exchange, so a Hyperliquid chart cannot read as Hyperliquid data.
        assert.equal(option?.label, 'Liquidation Event Marks · Binance data')
        assert.equal(option?.disabled, false)
      }
    }
  })

  it('is offered on both chart exchanges and says its data is Binance (Issue #301)', () => {
    assert.equal(indicatorExchangeRequirement('liquidation-event-marks'), null)
    assert.equal(indicatorExchangeRequirementLabel('liquidation-event-marks'), null)
    for (const exchange of MARKET_EXCHANGES) {
      assert.equal(isIndicatorSupportedOnExchange('liquidation-event-marks', exchange), true)
    }
    // One venue table feeds the menu suffix, the dialog/hover wording (through
    // `liquidationEventMarksLabel`) and the on-chart pane token.
    assert.equal(indicatorDataSource('liquidation-event-marks'), 'binance')
    assert.equal(indicatorDataSourceLabel('liquidation-event-marks'), 'Binance data')
    assert.deepEqual(indicatorDataSourceToken('liquidation-event-marks'), {
      label: 'BINANCE',
      compactLabel: 'BIN',
    })
    for (const exchange of MARKET_EXCHANGES) {
      for (const interval of CANDLE_INTERVALS) {
        const option = buildMarketIndicatorOptions(interval, exchange).find(
          (item) => item.value === 'liquidation-event-marks',
        )
        assert.equal(option?.label, marketIndicatorListLabel('liquidation-event-marks'))
        assert.equal(option?.disabled, false)
      }
    }
  })

  it('does not widen the required VWAP context', () => {
    assert.equal(
      requiredVwapContextLevel(['liquidation-event-marks'], '1m'),
      'daily',
    )
    assert.equal(
      requiredVwapContextLevel(['liquidation-event-marks', 'yearly-vwap'], '1d'),
      'yearly',
    )
  })
})

describe('pane-label data-source tokens (Issue #306)', () => {
  it('spells each venue once and keeps a narrow-pane fallback', () => {
    assert.deepEqual(MARKET_EXCHANGE_SOURCE_TOKEN, {
      binance: { label: 'BINANCE', compactLabel: 'BIN' },
      hyperliquid: { label: 'HYPERLIQUID', compactLabel: 'HL' },
    })
  })

  it('tokens the feed of every source-bound indicator and nothing else', () => {
    for (const indicatorId of SOURCE_LABELLED_INDICATORS) {
      const source = indicatorDataSource(indicatorId)
      assert.ok(source)
      // The pane label and the menu suffix name the same feed.
      assert.deepEqual(indicatorDataSourceToken(indicatorId), MARKET_EXCHANGE_SOURCE_TOKEN[source])
      assert.match(marketIndicatorListLabel(indicatorId), new RegExp(`· ${indicatorDataSourceLabel(indicatorId)}$`))
    }
    // Chart-derived data carries no venue token, so no pane can claim one.
    assert.equal(indicatorDataSourceToken('rolling-vwap-distance'), null)
    assert.equal(indicatorDataSourceToken('rsi'), null)
    assert.equal(indicatorDataSourceToken('daily-vwap'), null)
  })
})
