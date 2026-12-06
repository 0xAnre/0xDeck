import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AGGREGATED_LIQUIDATIONS_PANE_TITLE,
  AGGREGATED_LIQUIDATIONS_PANE_TITLE_COMPACT,
  aggregatedLiquidationsPaneLabel,
  aggregatedLiquidationsSourceToken,
} from './aggregatedLiquidationsPaneLabel.ts'
import {
  DEFAULT_AGGREGATED_LIQUIDATIONS_SETTINGS,
  sanitizeAggregatedLiquidationsSettings,
} from './aggregatedLiquidationsSettings.ts'
import { PANE_STATUS_LABEL_STALE_AFTER_MS, polledPaneStatus } from './paneStatusLabel.ts'

/**
 * Issue #306: the Aggregated Liquidations pane used to paint bars only, so a
 * Hyperliquid chart showed Binance liquidation bars with nothing stating the
 * source once the Indicators menu was closed. These tests pin the exact pane
 * text, its narrow-pane variant and the fact that the token comes from the
 * pane's own `source` setting rather than the candle exchange.
 */
describe('aggregated liquidations pane label (Issue #306)', () => {
  const LOADED_AT = 1_700_000_000_000

  it('names the pane, the Binance source and the live age', () => {
    assert.deepEqual(
      aggregatedLiquidationsPaneLabel({
        source: 'binance',
        lastAppliedAt: LOADED_AT,
        nowMs: LOADED_AT + 2_000,
      }),
      {
        text: 'AGG LIQ · BINANCE · LIVE 2s ago',
        compactText: 'LIQ · BIN · LIVE 2s ago',
        tone: 'live',
      },
    )
    assert.equal(AGGREGATED_LIQUIDATIONS_PANE_TITLE, 'AGG LIQ')
    assert.equal(AGGREGATED_LIQUIDATIONS_PANE_TITLE_COMPACT, 'LIQ')
  })

  it('never claims a live read before a window applied', () => {
    assert.deepEqual(
      aggregatedLiquidationsPaneLabel({
        source: 'binance',
        lastAppliedAt: null,
        nowMs: LOADED_AT,
      }),
      {
        text: 'AGG LIQ · BINANCE · SYNCING',
        compactText: 'LIQ · BIN · SYNCING',
        tone: 'pending',
      },
    )
  })

  it('goes stale once the last applied window is older than the window', () => {
    const staleAfter = PANE_STATUS_LABEL_STALE_AFTER_MS
    assert.deepEqual(
      aggregatedLiquidationsPaneLabel({
        source: 'binance',
        lastAppliedAt: LOADED_AT,
        nowMs: LOADED_AT + staleAfter + 5_000,
      }),
      {
        // The age keeps growing, which is also how a failing read surfaces: no
        // fresh window means no fresh timestamp. The label is composed at paint
        // time from the paint clock, never stored as a finished string.
        text: 'AGG LIQ · BINANCE · STALE 20s',
        compactText: 'LIQ · BIN · STALE 20s',
        tone: 'stale',
      },
    )
    // Still within the staleness window: live, with its age.
    assert.equal(
      aggregatedLiquidationsPaneLabel({
        source: 'binance',
        lastAppliedAt: LOADED_AT,
        nowMs: LOADED_AT + staleAfter,
      }).tone,
      'live',
    )
  })

  it('composes a fresh age for every paint of the same applied window', () => {
    // The panel keeps only the applied timestamp and the source setting; the
    // label itself is built per paint (PR #309 review M1). Composing the same
    // window at later paint times must therefore age the text and, past the
    // staleness window, go stale without any new data.
    const paintedAt = (offsetMs: number) =>
      aggregatedLiquidationsPaneLabel({
        source: 'binance',
        lastAppliedAt: LOADED_AT,
        nowMs: LOADED_AT + offsetMs,
      })
    assert.equal(paintedAt(0).text, 'AGG LIQ · BINANCE · LIVE 0s ago')
    assert.equal(paintedAt(1_000).text, 'AGG LIQ · BINANCE · LIVE 1s ago')
    assert.equal(paintedAt(12_000).text, 'AGG LIQ · BINANCE · LIVE 12s ago')
    assert.deepEqual(paintedAt(16_000), {
      text: 'AGG LIQ · BINANCE · STALE 16s',
      compactText: 'LIQ · BIN · STALE 16s',
      tone: 'stale',
    })
  })

  it('maps the source token from the pane setting, not the chart exchange', () => {
    // The label function has no exchange input at all; the one value the bucket
    // store can serve is Binance, so a Hyperliquid chart reads `BINANCE`.
    assert.deepEqual(aggregatedLiquidationsSourceToken('binance'), {
      label: 'BINANCE',
      compactLabel: 'BIN',
    })
    assert.deepEqual(aggregatedLiquidationsSourceToken('hyperliquid'), {
      label: 'HYPERLIQUID',
      compactLabel: 'HL',
    })
    // No single venue: no token claimed.
    assert.equal(aggregatedLiquidationsSourceToken('both'), null)
    // The stored value is Binance-only in V1, whatever is saved.
    for (const stored of [DEFAULT_AGGREGATED_LIQUIDATIONS_SETTINGS.source, 'hyperliquid', 'both'] as const) {
      assert.equal(sanitizeAggregatedLiquidationsSettings({ source: stored }).source, 'binance')
    }
  })

  it('keeps the status vocabulary of the L4 pane labels', () => {
    assert.deepEqual(polledPaneStatus({ lastAppliedAt: null, nowMs: 0 }), {
      status: 'SYNCING',
      tone: 'pending',
    })
    assert.deepEqual(polledPaneStatus({ lastAppliedAt: 1_000, nowMs: 1_000 }), {
      status: 'LIVE 0s ago',
      tone: 'live',
    })
    assert.deepEqual(polledPaneStatus({ lastAppliedAt: 1_000, nowMs: 43_000 }), {
      status: 'STALE 42s',
      tone: 'stale',
    })
  })
})
