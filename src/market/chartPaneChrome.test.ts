import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CHART_PANE_SEPARATOR_HOVER_OPACITY,
  chartPaneLayoutOptions,
} from './chartPaneChrome.ts'

describe('chartPaneLayoutOptions', () => {
  it('paints every pane separator with the chart background instead of a hairline', () => {
    for (const background of ['transparent', '#fdf6e3', 'rgb(9, 9, 11)']) {
      const options = chartPaneLayoutOptions(background, '#d4d4d8')
      assert.equal(options.separatorColor, background)
    }
  })

  it('keeps the pane resize behaviour and the hover highlight', () => {
    const options = chartPaneLayoutOptions('#fdf6e3', '#d4d4d8')
    assert.equal(options.enableResize, true)
    assert.equal(CHART_PANE_SEPARATOR_HOVER_OPACITY, 0.24)
    assert.equal(options.separatorHoverColor, 'rgba(212, 212, 216, 0.24)')
    assert.notEqual(options.separatorHoverColor, options.separatorColor)
  })

  it('keeps the hover colour theme-derived', () => {
    assert.equal(
      chartPaneLayoutOptions('transparent', 'rgb(250, 250, 250)').separatorHoverColor,
      'rgba(250, 250, 250, 0.24)',
    )
    assert.equal(
      chartPaneLayoutOptions('transparent', 'rgb(24, 24, 27)').separatorHoverColor,
      'rgba(24, 24, 27, 0.24)',
    )
  })
})
