import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LIQ3D_BALLS_PER_CANDLE,
  LIQ3D_LEGEND,
  LIQ3D_MAX_RENDERED_BALLS,
  LIQ3D_MAX_RENDERED_CANDLES,
  LIQ3D_VISIBLE_CANDLES,
  emptyLiq3dBudget,
  formatLiq3dUsd,
  liq3dBallCapNotice,
  liq3dBudgetSnapshot,
  LIQ3D_ZOOM_HINT,
  liq3dCountsLine,
  liq3dEvictionNotice,
  liq3dViewBudgetNotice,
  LIQ3D_COUNTS_HINT,
  LIQ3D_SOURCE_SCOPE,
  type Liq3dSceneBudget,
} from './liquidations3dRender.ts'

function budget(overrides: Partial<Liq3dSceneBudget> = {}): Liq3dSceneBudget {
  return { ...emptyLiq3dBudget(), ...overrides }
}

describe('scene caps', () => {
  it('exposes one number for every cap the scene applies', () => {
    assert.equal(LIQ3D_VISIBLE_CANDLES, 8)
    assert.equal(LIQ3D_BALLS_PER_CANDLE, 96)
    assert.equal(
      LIQ3D_MAX_RENDERED_BALLS,
      LIQ3D_MAX_RENDERED_CANDLES * LIQ3D_BALLS_PER_CANDLE,
    )
    // A visible-window ceiling, not a 40-candle data window.
    assert.equal(LIQ3D_MAX_RENDERED_CANDLES, 192)
  })

  it('starts every counter at zero', () => {
    const empty = emptyLiq3dBudget()
    for (const value of Object.values(empty)) {
      assert.equal(value, 0)
    }
  })
})

describe('liq3dBallCapNotice', () => {
  it('says nothing when every visible retained event is drawn', () => {
    assert.equal(liq3dBallCapNotice(budget({ renderedBalls: 400, retainedBalls: 400 })), null)
  })

  it('reports held-but-undrawn events with the exact cap', () => {
    const notice = liq3dBallCapNotice(
      budget({ cappedBalls: 54, cappedCandles: 2, retainedBalls: 3000 }),
    )
    assert.match(notice ?? '', /54 retained event\(s\) are held but not drawn/)
    assert.match(notice ?? '', /2 visible candles/)
    assert.match(notice ?? '', new RegExp(`can draw at most ${LIQ3D_BALLS_PER_CANDLE} events each`))
  })
})

describe('liq3dCountsLine', () => {
  const counts = {
    visibleCandles: 8,
    drawnBalls: 412,
    retainedBalls: 900,
    heldBalls: 30,
    evictedBalls: 40,
    loadedBalls: 970,
  }

  it('labels every scope so loaded/retained/drawn/held/evicted cannot be confused', () => {
    assert.equal(
      liq3dCountsLine(counts),
      'visible 8 candles · drawn 412 · retained 900 · held 30 · evicted 40 · loaded 970',
    )
    for (const scope of ['visible', 'drawn', 'retained', 'held', 'evicted', 'loaded']) {
      assert.match(LIQ3D_COUNTS_HINT, new RegExp(scope))
    }
  })

  it('names the history-walk coverage only when it is known', () => {
    assert.match(
      liq3dCountsLine({ ...counts, historyCoverage: '2026-01-05 12:00 UTC → 2026-01-05 15:30 UTC' }),
      /history 2026-01-05 12:00 UTC → 2026-01-05 15:30 UTC$/,
    )
    assert.doesNotMatch(liq3dCountsLine({ ...counts, historyCoverage: null }), /history/)
  })

  it('uses a singular candle for a one-candle frame (Single stage)', () => {
    assert.match(
      liq3dCountsLine({ ...counts, visibleCandles: 1 }),
      /^visible 1 candle · /,
    )
  })

  it('stays readable for a fresh panel', () => {
    assert.equal(
      liq3dCountsLine({
        visibleCandles: 0,
        drawnBalls: 0,
        retainedBalls: 0,
        heldBalls: 0,
        evictedBalls: 0,
        loadedBalls: 0,
      }),
      'visible 0 candles · drawn 0 · retained 0 · held 0 · evicted 0 · loaded 0',
    )
  })
})

describe('liq3dViewBudgetNotice', () => {
  it('says nothing while the zoomed frame fits the render budget', () => {
    assert.equal(liq3dViewBudgetNotice(budget({ renderedCandles: 9, viewCappedCandles: 0 })), null)
  })

  it('discloses the blocked candles and that they are retained, not discarded', () => {
    const notice = liq3dViewBudgetNotice(
      budget({ renderedCandles: 40, viewCappedCandles: 53 }),
    )
    assert.match(notice ?? '', /visible window holds 93 loaded candles/)
    assert.match(notice ?? '', /newest 40 are drawn/)
    assert.match(notice ?? '', /192-candle ceiling/)
    assert.match(notice ?? '', /retained, not discarded/)
  })
})

describe('LIQ3D_ZOOM_HINT', () => {
  it('names the wheel, the buttons, the 40-candle limit and the history gesture', () => {
    assert.match(LIQ3D_ZOOM_HINT, /wheel/i)
    assert.match(LIQ3D_ZOOM_HINT, /up to 40/)
    assert.match(LIQ3D_ZOOM_HINT, /Shift\+wheel|Horizontal/i)
    assert.match(LIQ3D_ZOOM_HINT, /double-click/i)
  })
})

describe('liq3dEvictionNotice', () => {
  it('says nothing while nothing was evicted', () => {
    assert.equal(liq3dEvictionNotice(0), null)
  })

  it('reports an honest cumulative count and the real cap', () => {
    const notice = liq3dEvictionNotice(12_345, 20_000)
    assert.match(notice ?? '', /oldest 12,345 loaded event\(s\) were evicted/)
    assert.match(notice ?? '', /20,000-event retention buffer/)
    assert.match(notice ?? '', /no longer retained or drawn/)
  })
})

describe('LIQ3D_SOURCE_SCOPE', () => {
  it('never claims a complete market-wide liquidation record', () => {
    assert.match(LIQ3D_SOURCE_SCOPE, /not a complete market-wide liquidation record/)
    assert.match(LIQ3D_SOURCE_SCOPE, /not backfilled/)
    assert.match(LIQ3D_SOURCE_SCOPE, /recorded\/imported Binance USD-M BTCUSDT/)
  })
})

describe('liq3dBudgetSnapshot', () => {
  it('is the JSON diagnostic surface the browser checks read', () => {
    const snapshot = JSON.parse(liq3dBudgetSnapshot(budget({ renderedBalls: 3 }))) as Record<
      string,
      number
    >
    assert.equal(snapshot.renderedBalls, 3)
    assert.equal(snapshot.renderedCandles, 0)
  })
})

describe('formatLiq3dUsd', () => {
  it('formats notional compactly', () => {
    assert.equal(formatLiq3dUsd(1_234_567_890), '$1.23B')
    assert.equal(formatLiq3dUsd(2_500_000), '$2.50M')
    assert.equal(formatLiq3dUsd(12_400), '$12.4K')
    assert.equal(formatLiq3dUsd(850), '$850')
    assert.equal(formatLiq3dUsd(Number.NaN), '—')
  })
})

describe('legend wording', () => {
  it('names the forced order side, not an aggressor side', () => {
    assert.match(LIQ3D_LEGEND.long.detail, /forced SELL/i)
    assert.match(LIQ3D_LEGEND.short.detail, /forced BUY/i)
    assert.equal(LIQ3D_LEGEND.long.label, 'Long liquidation')
    assert.equal(LIQ3D_LEGEND.short.label, 'Short liquidation')
  })
})
