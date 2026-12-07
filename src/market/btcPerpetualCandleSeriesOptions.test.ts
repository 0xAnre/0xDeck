import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  btcPerpetualCandleSeriesColorOptions,
  btcPerpetualCandleSeriesCreateOptions,
} from './btcPerpetualCandleSeriesOptions.ts'
import { DEFAULT_CANDLE_COLORS, sanitizeCandleColors } from './candleColors.ts'
import {
  formatPriceLabelInteger,
  PRICE_LABEL_INTEGER_FORMAT,
} from './priceLabelFormat.ts'

const THEME_FOREGROUND = '#E6E6E6'

/**
 * The panel creates the candle series with the "create" options and later writes the
 * "colour" options through `applyOptions`. Dropping the integer format from either
 * builder makes its test below fail, which is the wiring coverage the formatter and
 * the Rolling/Anchored VWAP factory suites cannot provide.
 */
describe('BTC-perp candle series options carry the integer price labels', () => {
  it('creation options use the shared integer price format', () => {
    const options = btcPerpetualCandleSeriesCreateOptions(
      DEFAULT_CANDLE_COLORS,
      THEME_FOREGROUND,
    )
    assert.equal(options.priceFormat, PRICE_LABEL_INTEGER_FORMAT)
    assert.equal(options.priceFormat.formatter, formatPriceLabelInteger)
    assert.equal(options.priceFormat.formatter(46751.4), '46751')
    assert.ok(!options.priceFormat.formatter(48000).includes('.'))
  })

  it('colour-refresh options keep the shared integer price format', () => {
    const options = btcPerpetualCandleSeriesColorOptions(DEFAULT_CANDLE_COLORS)
    assert.equal(options.priceFormat, PRICE_LABEL_INTEGER_FORMAT)
    assert.equal(options.priceFormat.formatter, formatPriceLabelInteger)
    assert.equal(options.priceFormat.formatter(46751.5), '46752')
  })

  it('keeps the user candle colours and the current-price line on creation', () => {
    const colors = sanitizeCandleColors({
      body: { visible: true, rising: '#111111', falling: '#222222', opacity: 100 },
      border: { visible: false, rising: '#333333', falling: '#444444', opacity: 100 },
      wick: { visible: true, rising: '#555555', falling: '#666666', opacity: 100 },
    })
    const options = btcPerpetualCandleSeriesCreateOptions(colors, THEME_FOREGROUND)
    assert.equal(options.upColor, '#111111')
    assert.equal(options.downColor, '#222222')
    assert.equal(options.wickUpColor, '#555555')
    assert.equal(options.wickDownColor, '#666666')
    assert.equal(options.borderVisible, false)
    assert.equal(options.wickVisible, true)
    assert.equal(options.priceLineVisible, true)
    assert.equal(typeof options.priceLineColor, 'string')
  })

  it('colour-refresh options never rewrite the theme-owned price line', () => {
    const options = btcPerpetualCandleSeriesColorOptions(DEFAULT_CANDLE_COLORS)
    assert.equal('priceLineColor' in options, false)
    assert.equal('priceLineVisible' in options, false)
    assert.equal(
      options.upColor,
      btcPerpetualCandleSeriesColorOptions(DEFAULT_CANDLE_COLORS).upColor,
    )
  })
})
