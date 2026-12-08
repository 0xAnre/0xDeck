import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LIQUIDATION_EVENT_MARKS_LABEL_ROW,
  LIQUIDATION_EVENT_MARKS_LABEL_TITLE,
  LIQUIDATION_EVENT_MARKS_LABEL_TITLE_COMPACT,
  LIQUIDATION_EVENT_MARKS_SOURCE_LABEL,
  LIQUIDATION_EVENT_MARKS_SOURCE_NOTE,
  liquidationEventMarksHoverSourceLine,
  liquidationEventMarksPaneLabel,
} from './liquidationEventMarksLabel.ts'
import {
  indicatorDataSource,
  indicatorDataSourceLabel,
  indicatorDataSourceToken,
  marketIndicatorListLabel,
} from './indicators.ts'
import { PRICE_LEVEL_PAINT_ORDER } from './priceLevelsKind.ts'
import { DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS } from './liquidationEventMarksSettings.ts'
import { MARKET_EXCHANGES } from './types.ts'

/**
 * Issue #301 labelling contract: the overlay draws Binance USD-M events on
 * whichever candle exchange the chart shows, so the source must be stated on
 * every surface — menu row/gear, settings dialog, hover readout and the pane
 * label painted on the chart itself. These tests pin the shared copy those
 * surfaces use; the JSX that renders it is not importable from a node test, so
 * the surfaces read the same exported constants instead of local strings.
 */
describe('liquidation event marks source labelling (Issue #301)', () => {
  it('states Binance in the menu row and its gear label', () => {
    assert.equal(indicatorDataSource('liquidation-event-marks'), 'binance')
    assert.equal(indicatorDataSourceLabel('liquidation-event-marks'), 'Binance data')
    assert.equal(
      marketIndicatorListLabel('liquidation-event-marks'),
      'Liquidation Event Marks · Binance data',
    )
    // The suffix names the feed, never the chart's exchange, so it is identical
    // on both charts.
    for (const exchange of MARKET_EXCHANGES) {
      assert.ok(exchange === 'binance' || exchange === 'hyperliquid')
      assert.equal(
        marketIndicatorListLabel('liquidation-event-marks'),
        'Liquidation Event Marks · Binance data',
      )
    }
  })

  it('states Binance in the settings-dialog copy', () => {
    assert.equal(LIQUIDATION_EVENT_MARKS_SOURCE_LABEL, 'Binance liquidations')
    assert.match(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /Binance USD-M executions/)
    assert.match(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /raw Binance execution price/)
    // The accepted consequence is stated, not hidden: on a Hyperliquid chart the
    // Binance price can fall outside the candle band.
    assert.match(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /Hyperliquid chart/)
    assert.match(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /outside the candle’s high–low band/)
    assert.match(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /never clamped, scaled or rebased/)
    assert.doesNotMatch(LIQUIDATION_EVENT_MARKS_SOURCE_NOTE, /Hyperliquid liquidations/)
  })

  it('states Binance in the hover readout copy', () => {
    const line = liquidationEventMarksHoverSourceLine()
    assert.match(line, /^Binance liquidations/)
    assert.match(line, /raw Binance execution price/)
    assert.doesNotMatch(line, /Hyperliquid liquidation/i)
  })

  it('paints the source on the chart itself as LIQ EVT · BINANCE', () => {
    const label = liquidationEventMarksPaneLabel()
    assert.equal(label.text, 'LIQ EVT · BINANCE')
    assert.equal(label.compactText, 'EVT · BIN')
    assert.equal(label.tone, 'live')
    // Nothing in the on-chart label may read as Hyperliquid data.
    assert.doesNotMatch(label.text, /HYPERLIQUID/)
    assert.doesNotMatch(label.compactText, /HL/)
  })

  it('takes both label tokens from the one venue table', () => {
    // No second hard-coded venue: the pane token is the registry's own token, so
    // the menu suffix and the pane label can never name different feeds.
    const token = indicatorDataSourceToken('liquidation-event-marks')
    assert.deepEqual(token, { label: 'BINANCE', compactLabel: 'BIN' })
    const label = liquidationEventMarksPaneLabel()
    assert.equal(label.text, `${LIQUIDATION_EVENT_MARKS_LABEL_TITLE} · ${token?.label}`)
    assert.equal(
      label.compactText,
      `${LIQUIDATION_EVENT_MARKS_LABEL_TITLE_COMPACT} · ${token?.compactLabel}`,
    )
  })

  it('stacks below the three price-level label lines in the candle pane', () => {
    // The profiles own rows 0–2 (`PRICE_LEVEL_PAINT_ORDER`), so a fixed row keeps
    // either label set from moving when the other indicator is toggled.
    assert.equal(PRICE_LEVEL_PAINT_ORDER.length, 3)
    assert.equal(LIQUIDATION_EVENT_MARKS_LABEL_ROW, PRICE_LEVEL_PAINT_ORDER.length)
  })

  it('keeps the persisted settings free of any exchange-specific field', () => {
    assert.deepEqual(Object.keys(DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS).sort(), [
      'labelThresholdUsd',
      'minNotionalUsd',
      'showLong',
      'showShort',
    ])
  })
})
