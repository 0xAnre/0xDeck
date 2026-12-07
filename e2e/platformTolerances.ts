/**
 * Platform-calibrated expectations for canvas pixel assertions (#335).
 *
 * The e2e pixel expectations were measured on a Linux host — not in CI (no
 * workflow runs e2e) and never on the VPS — where
 * Chromium's text rasteriser makes the label core the modal exact RGBA of an
 * axis cell: the neutral 50 % label is `rgba(161,161,161,128)` (324 px on the
 * time axis) and the cream 50 % label is `rgb(178,167,151)` (324 px).
 *
 * macOS Chromium rasterises the same glyphs with a different coverage
 * distribution. On the same cells the modal exact pixel is a faint antialias
 * edge, not the text core: the neutral price axis measured `rgba(0,0,0,1)`
 * with 100 px (core `rgba(161,161,161,128)`); the cream price axis measured
 * `rgb(235,227,209)` with 16 px (core `rgb(178,167,151)`). That is a
 * rasterisation difference, not a different label colour: the core pixel is
 * still the muted token at 50 % alpha.
 *
 * Linux therefore keeps the original modal sampling and every original
 * expected value and tolerance. Only darwin selects the highest-coverage
 * pixel, which expresses the same intent ("the label core is the muted token
 * at 50 % alpha") without depending on Linux-only antialias frequencies.
 *
 * Keep this the single platform-aware place for e2e pixel expectations. A new
 * platform difference belongs here with its measured Linux and darwin values;
 * do not lower a Linux tolerance to make another platform pass.
 */
export const IS_DARWIN = process.platform === 'darwin'

export type LabelInkSampling = 'modal-exact-rgba' | 'highest-coverage'

/**
 * How an axis cell's label ink is picked from its non-background pixels:
 * - `modal-exact-rgba` (Linux): the most frequent exact RGBA, as before #335.
 * - `highest-coverage` (macOS): the pixel whose text coverage is highest —
 *   maximum alpha on a transparent chart canvas (neutral), minimum luminance
 *   on an opaque one (cream) — with pixel count breaking ties.
 */
export const LABEL_INK_SAMPLING: LabelInkSampling =
  IS_DARWIN ? 'highest-coverage' : 'modal-exact-rgba'
