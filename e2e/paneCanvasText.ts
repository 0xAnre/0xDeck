import type { Page } from '@playwright/test'

/**
 * Canvas-text capture for the chart app specs (Issue #306).
 *
 * A pane's title/status line is painted on a canvas, so a DOM assertion cannot
 * see it and a menu row is not the chart body. This installs a `fillText` hook
 * *before* the app boots and records every string the canvases paint, which is
 * what proves a pane label is really on the chart — not only in the Indicators
 * menu. Strings stay unique and capped, so a long-lived page cannot grow the
 * array without bound; a reload re-installs the hook with an empty recording.
 */
export type PaneCanvasText = {
  /** Every distinct string painted since the last document load. */
  texts: () => Promise<string[]>
}

type CanvasTextWindow = { __paneCanvasTexts?: string[] }

export async function capturePaneCanvasText(page: Page): Promise<PaneCanvasText> {
  await page.addInitScript(() => {
    const recorded: string[] = []
    ;(window as unknown as CanvasTextWindow).__paneCanvasTexts = recorded
    const original = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (
      this: CanvasRenderingContext2D,
      text: string,
      x: number,
      y: number,
      maxWidth?: number,
    ) {
      const value = String(text)
      if (!recorded.includes(value) && recorded.length < 200) recorded.push(value)
      return maxWidth === undefined
        ? original.call(this, text, x, y)
        : original.call(this, text, x, y, maxWidth)
    }
  })
  return {
    texts: () =>
      page.evaluate(
        () => [...((window as unknown as CanvasTextWindow).__paneCanvasTexts ?? [])],
      ),
  }
}

/** True when one painted string matches `pattern`. */
export async function panePaints(
  capture: PaneCanvasText,
  pattern: RegExp,
): Promise<boolean> {
  return (await capture.texts()).some((text) => pattern.test(text))
}
