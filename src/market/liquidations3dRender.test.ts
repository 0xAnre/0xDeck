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
  liq3dRenderSummary,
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
    assert.match(notice ?? '', /54 loaded event\(s\) are held but not drawn/)
    assert.match(notice ?? '', /2 visible candles/)
    assert.match(notice ?? '', new RegExp(`at most ${LIQ3D_BALLS_PER_CANDLE} events each`))
  })
})

describe('liq3dRenderSummary', () => {
  it('shows drawn candles, drawn balls and retained events', () => {
    const summary = liq3dRenderSummary(
      budget({ renderedCandles: 8, renderedBalls: 412, retainedBalls: 900 }),
    )
    assert.equal(summary, '8 candles · 412 balls drawn · 900 events loaded')
  })

  it('singularises a single retained event', () => {
    assert.match(
      liq3dRenderSummary(budget({ renderedCandles: 1, renderedBalls: 1, retainedBalls: 1 })),
      /1 event loaded/,
    )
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
