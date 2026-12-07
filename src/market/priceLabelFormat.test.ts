import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatPriceLabelInteger,
  PRICE_LABEL_INTEGER_FORMAT,
} from './priceLabelFormat.ts'

describe('formatPriceLabelInteger', () => {
  it('renders an integer price without a decimal point', () => {
    assert.equal(formatPriceLabelInteger(48000), '48000')
    assert.equal(formatPriceLabelInteger(46751), '46751')
    assert.doesNotMatch(formatPriceLabelInteger(48000), /[.,]/)
  })

  it('rounds a fractional price to the nearest integer', () => {
    assert.equal(formatPriceLabelInteger(46751.4), '46751')
    assert.equal(formatPriceLabelInteger(46751.5), '46752')
    assert.equal(formatPriceLabelInteger(46750.5), '46751')
    assert.equal(formatPriceLabelInteger(48000.001), '48000')
    assert.equal(formatPriceLabelInteger(-46751.4), '-46751')
  })

  it('never emits a decimal point or a trailing .00 on price labels', () => {
    for (const price of [48000, 48000.0, 46751.4, 46751.5, 1.999, 0, -0.4]) {
      const label = formatPriceLabelInteger(price)
      assert.ok(!label.includes('.'), `expected no decimal point in ${label}`)
      assert.ok(!label.includes('.00'), `expected no .00 in ${label}`)
      assert.ok(!label.includes(','), `expected no grouping separator in ${label}`)
    }
  })

  it('falls back to a safe placeholder for non-finite input instead of NaN', () => {
    for (const price of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const label = formatPriceLabelInteger(price)
      assert.equal(label, 'n/a')
      assert.ok(!label.includes('NaN'))
      assert.ok(!label.includes('Infinity'))
    }
  })

  it('is a custom formatter with no suffix (percent, RSI and volume keep their own)', () => {
    assert.equal(PRICE_LABEL_INTEGER_FORMAT.type, 'custom')
    assert.equal(PRICE_LABEL_INTEGER_FORMAT.formatter, formatPriceLabelInteger)
    assert.ok(!formatPriceLabelInteger(1.234).includes('%'))
    assert.ok(!formatPriceLabelInteger(1.234).includes('K'))
    assert.ok(!formatPriceLabelInteger(1.234).includes('M'))
  })

  it('omits minMove so the price scale keeps its library default tick spacing', () => {
    assert.equal('minMove' in PRICE_LABEL_INTEGER_FORMAT, false)
  })
})
