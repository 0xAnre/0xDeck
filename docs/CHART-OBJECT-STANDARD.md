# Chart Tool & Indicator Standard (normative)

Rules for BTC Perp chart tools, indicators and their settings (`src/market/`, `src/widgetSettings/`). They exist so new tools reuse the shared components and interaction modules instead of growing a second picker, a second width control or a second pointer path. Widget-level rules stay in [WIDGET-STANDARD.md](./WIDGET-STANDARD.md).

`MUST` = required for new or changed chart-tool work. `SHOULD` = deviate only with a recorded reason. A requirement that is not met by the current code is a **conformance gap** ([Known conformance gaps](#known-conformance-gaps)), not an exception: an exception needs a recorded technical or functional justification plus its consequence.

---

## Capability matrix by object type (MUST)

Every chart object in `src/market/` + `src/widgetSettings/` belongs to exactly one of four categories. The category decides which capabilities the object MUST expose; an applicable capability that a new object omits is a conformance gap.

| Category | Color | Opacity | Width | Solid / dotted (`Line` / `Dot`) | Fill / background |
|----------|-------|---------|-------|-------------------------------|-------------------|
| **Line-type** — indicator lines, EMA/VWAP series, drawing lines, VWAP anchors, level lines | MUST | MUST | MUST | MUST | Only if the object renders a fill; then through the separate fill control below |
| **Bands** — time-based VWAP bands, Anchored VWAP bands, Rolling VWAP volatility bands | MUST, **per band** when the object has more than one | MUST, per band | MUST, per band | MUST, per band | Only if the object renders a fill; then per band |
| **Background / fill** — rectangle fill, band fills, FRVP histogram | MUST | MUST | Forbidden (stroke width) | Forbidden | This *is* the fill; keeps its own color + opacity pair. A bar-extent control (how far a bar reaches or how tall it is) is geometry, not stroke width; only the FRVP histogram exposes it today |
| **Fixed / semantic** — candles (narrow global color exception below), position markers, Aggregated Liquidations bars, RSI threshold colors (overbought green, oversold red), Rolling VWAP distance threshold fill + reference line, current price line | Forbidden, except the documented global candle rising/falling color exception | Forbidden | Forbidden | Forbidden | Forbidden |

Granularity means "what the user can style independently", not the number of rendered series: a band pair that renders an upper and a lower line may share width and `Line`/`Dot` at pair level as long as each line keeps its own color and opacity, but it MUST NOT collapse into a single chart-wide record. Multi-series line *groups* (3 EMA, 2 EMA) intentionally expose one control set for the whole group and MUST say so in the dialog (`MarketIndicatorStyleDialog` "Chart lines" note, `lineStyleMixed`).

| Object (today) | Category | Capabilities exposed | Style source | Settings surface |
|----------------|----------|----------------------|--------------|------------------|
| Line drawing (`line-*`) | Line-type | Color, Opacity, Width, Line/Dot | `src/market/lineInstances.ts`, `src/market/lineColors.ts` | `src/widgetSettings/LineStyleDialog.tsx` |
| Rectangle / box (`rect-*`) | Background / fill | Color, Opacity; geometry Lock (draft in the same settings dialog, shared with the header lock action) | `src/market/rectangleInstances.ts`, `src/market/rectangleColors.ts` | `src/widgetSettings/RectangleFillStyleDialog.tsx` |
| FRVP histogram bars (up / down) | Background / fill | Color, Opacity per direction; max bar width (% of range) and row fill (% of row) per instance — bar extent, not stroke width; row count stays the genuine price-bin count | `src/market/frvpHistogramStyles.ts`, `src/market/fixedRangeVolumeProfileRenderGeometry.ts` | `src/widgetSettings/FixedRangeVolumeProfileSettingsDialog.tsx` |
| FRVP level lines (point of control, value-area high/low) | Line-type | Color, Opacity, Width, Line/Dot per level | `src/market/frvpInstanceLineStyles.ts`, `src/market/frvpLevelLineColors.ts` | `src/widgetSettings/FixedRangeVolumeProfileSettingsDialog.tsx` |
| Anchored VWAP center line | Line-type | Color, Opacity, Width, Line/Dot | `src/market/anchoredVwapDrawingSettings.ts` (`vwapLine`) | `src/market/AnchoredVwapSettingsDialog.tsx` |
| Anchored VWAP band pairs ×3 (upper / lower) | Bands | Color + Opacity per line, Width + Line/Dot per pair | `src/market/anchoredVwapDrawingSettings.ts` (`band1`–`band3`) | `src/market/AnchoredVwapSettingsDialog.tsx` |
| Anchored VWAP band fill (per pair) | Background / fill | Color, Opacity per pair | `src/market/anchoredVwapBandFillSeriesPrimitive.ts` | `src/market/AnchoredVwapSettingsDialog.tsx` |
| Rolling VWAP center line | Line-type | Color, Opacity, Width, Line/Dot per instance | `src/market/rollingVwapSettings.ts` (`lineWidth`, `lineColor`, `lineOpacity`, `lineStyle`), `src/market/rollingVwapChartSeries.ts` | `src/market/RollingVwapSettingsDialog.tsx` |
| Rolling VWAP bands ×3 (six outlines, three fills; standard-deviation or percentage offsets) | Bands | Band type (Standard deviation / Percentage of VWAP) with an independent distance per band in each mode; Color, Opacity, Width, Line/Dot and an independent Background Color + Opacity per band pair | `src/market/rollingVwapSettings.ts` (`bandType`, `multipliers`, `bandPercentages`, `bandColors`, `bandOpacities`, `bandLineWidths`, `bandLineStyles`, `bandFillColors`, `bandFillOpacities`; legacy `fillColor` / `fillOpacity` are fallback seeds only), `src/market/rollingVwapChartSeries.ts`, `src/market/rollingVwapBandRenderGeometry.ts`, `src/market/rollingVwapBandSeriesPrimitive.ts` | `src/market/RollingVwapSettingsDialog.tsx` |
| Time-based VWAP (daily, weekly, monthly, quarterly, yearly): center line + previous-session band lines | Bands | Color, Opacity, Width, Line/Dot per series (center line, previous-session upper, previous-session lower) | `src/market/sessionVwapChartSeries.ts`, `src/market/vwapChartLineStyles.ts`, `src/market/marketIndicatorPresentationApply.ts`, `src/marketIndicatorPresentationStorage.ts` (`series`) | `src/widgetSettings/MarketIndicatorStyleDialog.tsx` |
| Time-based VWAP band background | Background / fill | Color, Opacity (independent from the line record) | `src/market/sessionVwapBandFillStyle.ts`, `src/market/sessionVwapBandSeriesPrimitive.ts` | `src/widgetSettings/MarketIndicatorStyleDialog.tsx` "Background" |
| 3 EMA / 2 EMA | Line-type (group) | Color, Opacity, Width, Line/Dot for the group | `src/market/marketIndicatorSeriesColors.ts`, `src/market/marketStylePalette.ts` (`MARKET_STYLE_MULTI_LINE_SHADES`, `MARKET_STYLE_DUAL_LINE_SHADES`) | `src/widgetSettings/MarketIndicatorStyleDialog.tsx` |
| RSI line (+ period, overbought/oversold, threshold glow) | Line-type | Color, Opacity, Width, Line/Dot; range fields are non-style settings. The Color/Opacity pair paints the neutral band at the fixed `RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT` (60 %) fade; a fixed minimum-contrast floor (`RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO` = 3:1) blends that stroke toward the theme foreground when the faded presentation colour would fall below the floor against the pane backdrop, computed from theme tokens and never persisted. The floor is best effort inside the user's own Opacity, not a guarantee: a low enough Opacity keeps the in-band stroke under 3:1 (see *Defaults* for the measured reach). At or beyond a threshold the full fixed semantic colour wins, so an Opacity of 0 hides only the in-band stroke; out-of-band threshold points stay fully opaque | `src/market/rsiLineColors.ts`, `src/marketIndicatorPresentationStorage.ts`, `src/market/rsi.ts` | `src/widgetSettings/MarketIndicatorStyleDialog.tsx`, `src/market/rsiChartPane.ts` |
| Rolling VWAP distance pane (distance line + two threshold-bounded fills) | Line-type | Distance line: Color, Opacity, Width, Line/Dot; the pane's own Rolling VWAP time window (Auto or a fixed days/hours/minutes period plus the minimum-bars floor), the upper/lower percentage levels and Threshold Glow are non-style settings. The fills' above/below semantic colours and the two dashed level lines are fixed chrome (no picker). Levels themselves take their side's colour (RSI-style inclusive); a wash at a level has zero height. The line's in-pane last-value badge also names the pane's own window (`15m`, `4H`, `1D`, …), informational only with no control | `src/market/rollingVwapDistance.ts`, `src/market/rollingVwapDistanceLineColors.ts`, `src/market/rollingVwapDistanceChartPane.ts`, `src/rollingVwapDistanceSettingsStorage.ts` | `src/market/RollingVwapDistanceSettingsDialog.tsx`, `src/market/RollingVwapTimeWindowFields.tsx` |
| Candles | Fixed / semantic | **Global Body / Border / Wick appearance only** — each part owns a rising/falling color pair, one visibility switch and one 0–100 opacity shared by that part's two directions; no width, line style, fill, per-direction opacity or per-panel/workspace/exchange override | `src/market/candleColors.ts` (defaults from `btcPerpetualCandleColors.ts`) | `src/AppearanceMenu.tsx` → `src/widgetSettings/CandleColorsDialog.tsx` |
| Position markers | Fixed / semantic | **Size only** — user marker size `0.5×`–`3×` (step `0.25`, default `1×`); color, shape, position and visibility semantics fixed. The *source* (wallet exchange + address) is global header state, not a chart-object style | `src/market/positionMarkers.ts` (`POSITION_MARKER_SIZE_*`, `sanitizePositionMarkerSize`), `src/market/hyperliquidMarkers.ts`, `src/market/marketSemanticColors.ts`, `src/market/positionWallet.ts` + `src/PositionWalletControl.tsx` (wallet), `src/market/lighterFills.ts` (Lighter trades → the same fill pipeline) | `src/widgetSettings/MarketPositionMarkerSettingsDialog.tsx` (gear on the `HeaderIndicatorsMenu.tsx` row) |
| Aggregated Liquidations bars | Fixed / semantic | None — fixed long/short pair; only source and pane position are settings | `src/market/aggregatedLiquidationsColors.ts`, `src/market/aggregatedLiquidationsSettings.ts` | `src/market/AggregatedLiquidationsSettingsDialog.tsx` |
| Liquidation Event Marks (one mark per executed Binance USD-M liquidation, #292/#301) | Fixed / semantic | None — fixed long/short pair; minimum notional, side visibility and label threshold are data/visibility settings, never style. Length, thickness and opacity are notional encodings (see *Liquidation event marks* below) | `src/market/liquidationEventMarks.ts`, `src/market/liquidationEventMarksSettings.ts`, `src/market/liquidationEventMarksLabel.ts`, `src/market/aggregatedLiquidationsColors.ts` | `src/market/LiquidationEventMarksSettingsDialog.tsx` (header gear only; the marks own no hit-testable geometry) |
| Live liquidation levels (MarketLens L4, open-position liquidation prices) | Background / fill (bar histogram) + one fixed cumulative line per side | Color, Opacity per side (long / short); max bar width as bar extent (% of the pane plot width, 5–100) — geometry, not stroke width. Cumulative long/short notional line capped at `plotWidth / 15` (≈6.7 %) from the right price axis, drawn at 50 % opacity in the same per-side bar colour pair (restyling the bars restyles the line; it deliberately ignores the per-side bar opacity) with a visibility toggle; symmetric percentage read-out visibility toggle. Values beyond the cap saturate there instead of crossing it. The line has **no** separate colour, side or scale control. No line style, lock or delete: the profile owns no movable geometry | `src/market/liquidationLevelsSettings.ts`, `src/market/liquidationLevelsCumulative.ts`, `src/market/liquidationLevelsSeriesPrimitive.ts` | `src/market/PriceLevelsSettingsDialog.tsx` (kind `liquidation` only) |
| Stop Loss Levels (MarketLens L4 `tpsl` channel `stop_losses`, resting trigger orders) | Background / fill (bar histogram) | Color, Opacity per side ("closes long" / "closes short"); max bar width (5–100 %); same object category as the liquidation profile | `src/market/liquidationLevelsSettings.ts`, `src/market/priceLevelsKind.ts`, `src/market/tpslLevelsFeed.ts` | `src/market/PriceLevelsSettingsDialog.tsx` (kind `stop-loss`) |
| Take Profit Levels (MarketLens L4 `tpsl` channel `take_profits`) | Background / fill (bar histogram) | Same as Stop Loss Levels, independently persisted | `src/market/liquidationLevelsSettings.ts`, `src/market/priceLevelsKind.ts`, `src/market/tpslLevelsFeed.ts` | `src/market/PriceLevelsSettingsDialog.tsx` (kind `take-profit`) |
| RSI threshold colors + glow | Fixed / semantic | None — fixed semantic pair: overbought green (`#22C55E`) and oversold red (`#EF4444`) for the washes and the out-of-band line segments, while the level lines are neutral palette-secondary dashed chrome; glow is a visibility toggle. The RSI line itself is a separate Line-type object (row 36); its presentation Color/Opacity paints only the in-band stroke at the fixed fade | `src/market/rsiLineColors.ts`, `src/market/rsi.ts` (`thresholdGlow`) | `src/widgetSettings/MarketIndicatorStyleDialog.tsx` |
| Rolling VWAP distance level colors + glow | Fixed / semantic | None — the same fixed semantic pair in the agreed VWAP direction on the signed distance (green at/above the nonnegative upper level, red at/below the nonpositive lower), Threshold Glow is a visibility toggle | `src/market/rollingVwapDistanceLineColors.ts`, `src/market/rollingVwapDistance.ts` (`thresholdGlow`) | `src/market/RollingVwapDistanceSettingsDialog.tsx` |
| Current price line | Fixed / semantic | None — theme foreground @ 50%, dashed, 1px | `src/market/btcPerpetualCurrentPriceLineOptions.ts` | — |
| Selection outlines, handles, hover chrome | Fixed / semantic | None — shared geometry/`drawingCursor`, fixed handle alpha (chart chrome, never user-styled); overlay indicator selection is drawn by `src/market/overlayIndicatorSelectionHalo.ts` (own line color, fixed halo alpha) and the Aggregated Liquidations pane rim, never by writing series options | `src/market/lineColors.ts` (`LINE_HANDLE_FILL_OPACITY`), `src/market/rectangleColors.ts` (`RECTANGLE_HANDLE_FILL_OPACITY`), `src/market/drawingCursor.ts`, `src/market/overlayIndicatorSelectionHalo.ts` | — |

**Why fixed / semantic objects stay out of user styling (MUST).** Their color carries meaning, not preference: candle direction, buy/sell and long/short side, and RSI threshold state must read the same in every theme and every panel, and the current price line is a chart-wide reference whose label the chart auto-derives from its color. Giving them a user color would either break the meaning (a green "long liquidation") or desynchronize the auto-contrast label. They MUST NOT gain a color, opacity, width, style or fill control; they MAY have a visibility toggle (`Position Markers`, `Threshold Glow`, event toggles). The one exception is the explicitly requested, narrowly scoped global candle appearance preference below; it MUST NOT be treated as precedent for any other fixed/semantic object.

**Fixed / semantic candle appearance exception (MUST).** The user's explicit candle-style request supersedes the old no-color/no-opacity prohibition **only** for the one global candle appearance preference below. It does not relax the rule for position markers, Aggregated Liquidations, RSI thresholds, the current price line or any other object, and it does not turn candles into a Line-type or Background/fill object.

- Three native parts, independently switchable and styled: **Body**, **Borders** and **Wick**. Every part stores its own rising/falling color pair, one visibility flag and one 0–100 opacity shared by that part's two directions. Width, line style, fills, per-direction opacity and per-panel/workspace/exchange overrides stay forbidden.
- Defaults and legacy compatibility: `#DBDBDB` / `#808080`, Body and Wick visible, Borders hidden, every opacity 100. A legacy `0xdeck-candle-colors` record with only `{ rising, falling }` seeds all three parts in memory; loading, opening or cancelling never rewrites it. Only `Save` writes the whole sanitized record. `Reset` edits the draft; Save is still required.
- The record is global (`0xdeck-candle-colors`) and applies to every current and new BTC Perp panel in every workspace, on both candle exchanges. The canonical record keeps the legacy top-level `rising`/`falling` names mirroring Body plus `body`/`border`/`wick` part records; it never persists native `upColor`/`downColor` names. Missing/invalid part fields fall back per field without discarding valid legacy/custom choices; opacity clamps to 0–100 and non-finite/non-number values fall back to 100.
- Native mapping: `upColor`/`downColor` (Body), `wickUpColor`/`wickDownColor` + `wickVisible`, `borderUpColor`/`borderDownColor` + `borderVisible`. Installed lightweight-charts 5.2.0 has no `bodyVisible`, so Body visibility is an alpha-0 Body color; Border and Wick keep their colors and use their native visibility switch. A hidden or 0%-opacity part keeps its chosen color, so re-enabling restores it. The border remains the native 1px border; do not add a width setting or a custom candle renderer.
- Native rendering couples body and border at extreme bar spacing: when the bar is at most twice the native border width, the installed library draws only the border and skips the body. Record this installed-library limit instead of emulating a body with custom geometry.
- Opacity is per part, never canvas or series-wide alpha: a partially transparent part is an RGBA color of that part only. At 100% each visible part uses its exact `#RRGGBB`, so defaults and opaque legacy/custom pairs render pixel-identically.
- `Save` applies the whole record in place through `candlestickSeries.applyOptions(...)`: no chart recreation, no series creation, no `setData`, no history/VWAP refetch, no viewport reset and no subscription change. Subscriptions, equality checks and cross-tab `storage` sync compare the whole record, so visibility- or opacity-only changes are not ignored when the direction colors are unchanged.
- The dialog is the shared shadcn `Dialog` with the shared width/spacing/overlay constants and one compact row per part: a native checkbox inside `Field`, one `ColorOpacityField` per direction in its color-only `showOpacity={false}` mode (the shared palette/custom HEX picker) and one shared `Slider` per part. There is no second picker and no per-direction opacity.
- Semantic UI tokens (`--up`/`--down`) and every other series, marker, pane, indicator and chart object keep their existing color sources. Candle appearance is a user preference, not a theme token.

**Fixed / semantic size exception (MUST).** A fixed/semantic object MAY expose a **size** control only where size carries no category meaning, and only through a dialog that follows [Settings dialogs](#settings-dialogs-must). Today that is exactly one object: **position markers**, whose arrow size (`0.5×`–`3×`, step `0.25`, default `1×`) is a presentation preference that never changes side, shape, position or color, and is the only size control of its kind in the matrix. Size does not relax the color rule: the buy/sell pair stays fixed and the marker size MUST NOT become a per-side or a color/opacity/width/fill setting. A second fixed/semantic object MUST NOT gain a size control without updating this matrix and recording why size is meaningful there; position markers are not precedent for candle, liquidation or RSI chrome sizing. Position markers have no hit-testable on-chart footprint (they are series markers, not geometry), so their settings entry is the header gear only; there is no double-click target to mirror and no interaction contract is bypassed.

**Fixed / semantic geometry-less data overlays (MUST).** A fixed/semantic overlay whose individual marks are data, not editable objects, exposes its settings from the header gear only and has no on-chart single-click selection, double-click target, drag, resize, lock or delete. Today that is exactly two objects: **Position Markers** (series markers) and **Liquidation Event Marks** (#292, one draw-only horizontal mark per executed liquidation). Justification: selecting a per-event mark would create an object the user can select but cannot move, edit or delete, and the Issue explicitly forbids treating an event as an editable chart object. Consequence: there is no on-chart settings entry and no selection halo; the header gear is the only settings surface, and a click or double click on the marks never selects, opens settings or blocks pan/zoom. This exception is scoped to objects with **no hit-testable geometry** — any chart object that does own geometry MUST still implement the shared `ChartObjectSettingsTarget` entry for both the gear and the on-chart double click.

**Data-source labelling (MUST).** An indicator whose numbers do not come from the chart's own
candles states that source on **every** chart and on **three** surfaces: the menu row (and its gear
label), the indicator's dialog/notice/hover text, and the **pane label painted on the chart itself**
— so the source is readable while the Indicators menu is closed and the chart body never reads as
the chart's own exchange. For every indicator in the table below, the chart exchange never disables
or hides the row; only the interval can. That sentence is the rule for these indicators, not a
licence to enable a one-exchange source on the other chart: a source-scoped object is listed in the
table and states its feed on both charts — [Liquidation Event Marks](#liquidation-event-marks-292-must)
(#292/#301) joined it that way, so no indicator is exchange-gated today and
`MARKET_INDICATOR_EXCHANGE_ONLY` is empty. The data path stays exactly as scoped by the indicator,
with no cross-exchange fetch and no synthetic values.

| Indicator | Availability | Menu / gear label (both charts) | On-chart pane label (both charts) | Data path |
|-----------|--------------|--------------------------------|-----------------------------------|-----------|
| Aggregated Liquidations | Binance and Hyperliquid charts | `Aggregated Liquidations · Binance data` | `AGG LIQ · BINANCE · LIVE <n>s ago` in its own pane (`LIQ · BIN · …` when narrow) | Binance USD-M bucket store only |
| Liquidation Event Marks | Binance and Hyperliquid charts | `Liquidation Event Marks · Binance data` | `LIQ EVT · BINANCE` in the candle pane below the price-level rows (`EVT · BIN` when narrow) | Binance USD-M execution store + the `binance.usdm.btcusdt.liquidations` relay only |
| Liquidation Levels | Binance and Hyperliquid charts | `Liquidation Levels · Hyperliquid data` | `LEV LIQ · HYPERLIQUID · LIVE <n>s ago` in the candle pane (`LEV LIQ · HL · …` when narrow) | MarketLens Hyperliquid L4 `liquidations` |
| Stop Loss Levels | Binance and Hyperliquid charts | `Stop Loss Levels · Hyperliquid data` | `SL · HYPERLIQUID · <status>` (`SL · HL · …` when narrow) | MarketLens Hyperliquid L4 `tpsl/stop_losses` |
| Take Profit Levels | Binance and Hyperliquid charts | `Take Profit Levels · Hyperliquid data` | `TP · HYPERLIQUID · <status>` (`TP · HL · …` when narrow) | MarketLens Hyperliquid L4 `tpsl/take_profits` |
| Rolling VWAP Distance | Binance and Hyperliquid charts | `Rolling VWAP Distance` (no suffix) | none — the pane's own window badge only | The chart's own candles |

**Pane label (MUST).** A pane label reads `<title> · <SOURCE> · <status>` and is painted by the one
shared painter (`src/market/paneStatusLabel.ts`) with the same font, insets, right alignment, top
offset, stacking step and tone colours in every pane — a pane never grows its own label style. An
overlay with no read of its own to age states `<title> · <SOURCE>` instead of inventing a status
word, and needs no repaint timer: today that is only the Liquidation Event Marks label
(`LIQ EVT · BINANCE`, documented in [its section](#liquidation-event-marks-292-must)). The
status keeps the existing vocabulary and tones (`LIVE <n>s ago`, `STALE <n>s`, `SYNCING`,
`OFFLINE`; a polled pane adds `STALE` once its last applied read leaves the staleness window). The
label is composed **at paint time** from the pane's current inputs (its applied timestamp plus
`Date.now()`), never stored as a finished string, so `LIVE <n>s ago` keeps aging and `STALE` is
reachable; a polled pane therefore repaints once per second while it is shown
(`PANE_STATUS_LABEL_REFRESH_MS` in `src/market/paneStatusLabel.ts`), which keeps the age honest even
when a failing read changes no data. The label is measured with `measureText` against the pane's
usable width and degrades to the **shorter
title/source token** (`HL`, `BIN`, `LIQ`) instead of clipping or dropping the source, and it fits
inside the pane's existing padding — no pane height, layout, bar or profile geometry changes. It is
presentation only: no setting, no persistence key and no data path. The token comes from the
indicator's feed (`MARKET_INDICATOR_DATA_SOURCE` / `MARKET_EXCHANGE_SOURCE_TOKEN` in
`src/market/indicators.ts`, and for Aggregated Liquidations from its own `source` setting) — **never**
from the candle exchange.

**No new category (MUST).** A new chart object reuses one of these four categories. If it genuinely needs a fifth (for example a new fixed semantic accent), update this matrix in the same PR and state the reason; do not invent an object type with a partial set of capabilities.

---

## Appearance & settings

**One color control (MUST).** Every color input uses `ColorOpacityField` (`src/widgetSettings/ColorOpacityField.tsx`) with palette, HEX normalization, opacity normalization and preview geometry from `src/widgetSettings/colorPickerPalette.ts`. Never add a bespoke picker, a raw `<input type="color">`, or a private swatch grid.

- Color and opacity are one control: pass `color` + `opacityPercent` together and emit 0–100 integer percentages. The only color-only surfaces are the global candle dialog's six part swatches (`ColorOpacityField` with `showOpacity={false}`): each part has one shared opacity `Slider` beside its rising/falling swatches, so the picker itself omits a per-color slider. It still uses the same palette, HEX and opacity normalization; every other chart object passes both values.
- The `Line`/`Dot` row (`lineStyle` + `onLineStyleChange`) is added only where the object's stroke style is user-selectable; use `lineStyleMixed` for indeterminate multi-series state instead of picking a series value. Fills, backgrounds and band/level strokes that have no persisted line-style value (rect fill, FRVP histogram, VWAP band fill) MUST omit the style row. Rolling VWAP band styles are per band (independent `solid`/`dotted`), matching their per-band color and opacity.
- Fills and backgrounds MUST use this same Color + Opacity control wherever the tool supports them.

**Separate fill control (MUST).** Any chart object that renders a configurable fill or background MUST expose a separate `Background` / `Fill` Color + Opacity setting through `ColorOpacityField` — one color + opacity pair, with no `Line`/`Dot` row and no stroke-width control. The FRVP histogram's max-width and row-fill controls are bar-extent geometry (see the capability matrix), not a stroke width. The fill setting is independent of the object's stroke color/opacity/width/style settings, persists per widget instance / chart object, and starts from **that object's own default** — there is no single universal fill default, see *Background / fill defaults per object* below. `0%` opacity means no visible fill. Examples: rectangle fill, Anchored VWAP band fill, Rolling VWAP band fill, FRVP histogram bars, time-based VWAP band background. Objects without a fill MUST NOT gain one just to satisfy this rule, and fixed semantic colors (candles, position markers, Aggregated Liquidations, plus the RSI threshold pair in `rsiLineColors.ts` — documented under Defaults) stay out of user fill styling.

**Background / fill defaults per object.** The shared palette fill role (`MARKET_STYLE_DEFAULTS.fill` = `MARKET_STYLE_PALETTE.medium` `#A3A3A3` @ `MARKET_STYLE_OPACITY_PERCENT.fill` = 25%) is the default for rectangle fill and time-based VWAP band background only. Each other fill-owning object has its own intentional default:

| Object | Default background / fill |
|--------|---------------------------|
| Rectangle fill (`readRectangleFillStyle` in `rectangleColors.ts`, from `DEFAULT_RECTANGLE_FILL_HEX` / `DEFAULT_RECTANGLE_FILL_OPACITY_PERCENT`) | palette fill role: `#A3A3A3` @ 25% |
| Time-based (daily/weekly/monthly/quarterly/yearly) VWAP band background (`MARKET_INDICATOR_BAND_FILL_IDS` in `indicators.ts`; `resolveSessionVwapBandFillStyle` in `sessionVwapBandFillStyle.ts`) | the same palette fill role, `#A3A3A3` @ 25% (it reuses `readRectangleFillStyle`) |
| Anchored VWAP band fill (`defaultBandPair` in `anchoredVwapDrawingSettings.ts`) | the same fill color (`MARKET_STYLE_DEFAULTS.fill.color`) with `fillOpacity: 0` — off by default |
| FRVP histogram bars (`frvpHistogramStyles.ts`, `fixedRangeVolumeProfileRenderGeometry.ts`) | candle up/down colors (`FRVP_HISTOGRAM_DEFAULT_UP_COLOR` = `#DBDBDB`, `FRVP_HISTOGRAM_DEFAULT_DOWN_COLOR` = `#808080`) at `FRVP_HISTOGRAM_DEFAULT_OPACITY_PERCENT` = 50% configured opacity, drawn at `FRVP_VALUE_AREA_ROW_OPACITY_PERCENT` = 55% of it inside and `FRVP_OUTSIDE_VALUE_AREA_ROW_OPACITY_PERCENT` = 25% of it outside the Value Area (alpha 0.275 / 0.125 at the default); the configured percent is the Value-Area ceiling, not the rendered row alpha. Missing width/height fields render the legacy maximum of `FRVP_HISTOGRAM_MAX_WIDTH_FRACTION_OF_RANGE` = 1/6 of the selected range and a full (`FRVP_HISTOGRAM_DEFAULT_BAR_HEIGHT_PERCENT` = 100%) price row; optional per-instance `histogramWidthPercent` (1–100% of the range) and `histogramBarHeightPercent` (1–100% of the row, centered in the bin) change only that bar extent |
| Rolling VWAP band fills (`rollingVwapSettings.ts`, `rollingVwapChartSeries.ts`, `rollingVwapBandSeriesPrimitive.ts`) | the palette fill role color `#A3A3A3` at a Rolling-VWAP-only `DEFAULT_ROLLING_VWAP_FILL_OPACITY` of 15% (not the role's 25%): each of the three upper/lower band pairs owns its own Background color + opacity, and all three start from that color/opacity. The nested pairs compound where they overlap (three default 15% layers reach ~39% in the innermost region), which is the pre-#282-extension legacy appearance exactly; per-band line colors, opacities and `solid`/`dotted` styles stay independent; its Info Box was removed in #175 |

These per-object differences are intentional (W7): MUST NOT be flattened by copying the palette fill role onto an object with a different default, and an object without a fill MUST NOT gain one. The Rolling VWAP Background is per band pair (three independent `Background` color + opacity controls); this does not change the per-band Rolling VWAP `solid`/`dotted` styles or the `Line`/`Dot` omit list above, and a fill control never becomes a shared surface-level override.

**Chart scale label text (MUST).** The BTC Perpetual chart's time-axis, price-scale and pane value-scale label text all use one theme-derived label ink: the existing `--muted-foreground` role rendered at **50 % opacity** (`CHART_LABEL_TEXT_OPACITY` / `chartLabelTextColor()` in `src/market/chartThemeChrome.ts`; `readThemeColors().labelText` in `src/BtcPerpetualChartPanel.tsx` resolves the token → `layout.textColor` + `rightPriceScale.textColor`), applied both at chart creation and on theme change. Keep the gray role exactly as it is and change only its alpha: the helper folds the opacity into the resolved token as an `rgba()` value, because the library hands the colour to a 2D context — no `color-mix()`, no new CSS variable, no per-theme hex, no setting and no second theme. A token that cannot be parsed keeps the previous opaque ink instead of breaking. It is chart chrome, never a style control: no picker, no setting and no per-indicator override. Label plate/box backgrounds, the current price line and its label box, the pane-separator hover, grid, candles and indicator geometry keep their existing sources and MUST NOT change with it. Last-value/pane-value plate glyphs and crosshair labels are library-derived `generateContrastColors()` auto-contrast (the plate colour plus automatic black/white text) and have no public option, so they are outside the label-gray treatment; restyling them would require changing a plate colour, which is forbidden. The Liquidation Event Marks value labels read that same `layout.textColor` key (`src/market/liquidationEventMarksSeriesPrimitive.ts`), so they follow the muted role as well — painted at the primitive's own 90 % label opacity, which replaces rather than multiplies the axis 50 %, so event labels stay crisper than axis ticks. That is the same single ink source, not a second appearance path, and no geometry, setting or persistence changes with it.

**Price labels are integers (MUST).** On the BTC Perpetual candle price scale every price label renders as a nearest-integer price with no decimal point (`48000`, `46751`): `formatPriceLabelInteger` / `PRICE_LABEL_INTEGER_FORMAT` in `src/market/priceLabelFormat.ts` is attached per series — the candle series and the rolling-/anchored-VWAP centre series whose last-value plates show a price there — and never through the chart-wide `localization.priceFormatter`, so percentage, RSI and volume panes keep their own formats. The format omits `minMove`, leaving the library's default price tick spacing (`1 / minMove`) unchanged: price tick positions, autoscale and scale margins stay exactly as before. What does change is the label text and the label-derived price-axis width — shorter labels shrink the axis (measured 80 → 64 px on a 766 px panel), so the plot area widens (686 → 702 px) and the time axis fits one more tick at the same panel width. Colours and crosshair semantics do not change. **Extreme-zoom trade-off:** because tick spacing stays at the library default, a price scale dragged in to a ~$1–2 visible range can place adjacent ticks a fraction of a dollar apart while every label rounds to the same whole dollar (e.g. several ticks reading `45406`). That is the accepted cost of integer labels without changing tick spacing — do NOT "fix" it with `minMove: 1`, which would change the scale's tick spacing. A fractional-tick symbol must pass its own `priceFormat` instead of reusing the integer one.

**One width control (MUST).** Stroke width comes from `LineChartStrokeSelectFields` (`src/widgetSettings/LineChartStrokeSelectFields.tsx`) over `LINE_CHART_STROKE_WIDTHS` in `src/market/lineChartStroke.ts` (1–4px, `DEFAULT_LINE_CHART_STROKE_WIDTH`). Do not introduce a competing width toggle or width range.

**Defaults (MUST).** Starting styles come from `src/market/marketStylePalette.ts`: `MARKET_STYLE_PALETTE`, `MARKET_STYLE_OPACITY_PERCENT` (`full` / `secondary` / `fill`) and `marketStyleRoleDefault(role)`; multi-series lines use `MARKET_STYLE_MULTI_LINE_SHADES` / `MARKET_STYLE_DUAL_LINE_SHADES`, volatility bands use `MARKET_STYLE_ROLLING_BAND_SHADES`. Feature files MUST NOT declare new hex literals — import palette values. Semantic colors that carry meaning are an explicit exception to the grayscale defaults; the shared pair is defined once in `marketSemanticColors.ts` (`#22C55E` positive/buy/short-liquidation, `#EF4444` negative/sell/long-liquidation, identical in every theme). The exceptions are candle up/down (`btcPerpetualCandleColors.ts` — default `#DBDBDB` / `#808080`, overridable only through the global candle appearance exception above), buy/sell position markers (`positionMarkers.ts`), Aggregated Liquidations (`aggregatedLiquidationsColors.ts` — `LIQUIDATION_LONG_COLOR` = `#EF4444` for long liquidations, `LIQUIDATION_SHORT_COLOR` = `#22C55E` for short liquidations), RSI threshold colors (`rsiLineColors.ts` — the same fixed pair, bound by RSI threshold state rather than trade side: overbought = semantic positive green `#22C55E` and oversold = semantic negative red `#EF4444`, which matches the Rolling VWAP distance pane's green-above / red-below direction and does not redefine the pair for markers or liquidations) and the Rolling VWAP distance level pair (`rollingVwapDistance.ts` / `rollingVwapDistanceLineColors.ts` — the same semantic pair in the agreed VWAP direction on the signed distance, green at/above the nonnegative upper level and red at/below the nonpositive lower, used for the per-point line color and for the two one-sided fills at the fixed 25 % RSI-style fill opacity, with a wash at a level painting nothing because it is a zero-height baseline, plus palette-secondary dashed level lines). These objects carry their own fixed source or the documented candle preference; they MUST NOT be restyled through the neutral palette roles, the shared semantic pair MUST NOT be redefined per theme, and candles remain the only one with a user color preference. The RSI threshold glow reuses those colors at the fixed 25 % fill opacity behind a visibility toggle, not a user color picker. The RSI line itself uses the same overbought-green / oversold-red binding for its out-of-band segments; between the thresholds it is drawn at the fixed `RSI_NEUTRAL_BAND_LINE_OPACITY_PERCENT` = 60 % fade, which multiplies the line's presentation opacity, so the Line-type Color/Opacity control still applies there. The same fixed treatment applies a `RSI_NEUTRAL_BAND_MIN_CONTRAST_RATIO` = 3:1 floor against the actual pane backdrop: the chart's own `--chart-background` when it paints an opaque colour, otherwise the `--card` the transparent canvas shows through (the two are the same colour in all seven shipped themes, so this reads the real pane token, not a proxy). When the faded presentation colour would fall below the floor — the `cream` light pane is the case at the default opacity — the stroke is blended toward the theme foreground by the smallest amount that reaches it. Both the fade and the floor are fixed, have no control and are computed from theme tokens, never persisted. **The floor is best effort inside the user's own Opacity, not a guarantee:** it is computed from the resolved theme tokens and folded with the presentation opacity, so it can only reach 3:1 while that opacity leaves enough effective alpha. At the default 100 % every shipped theme reaches it (only `cream` is adjusted); the last presentation opacity that still reaches it is theme-specific — `cream` 83 %, `black` 60 %, `neutral`/`stone`/`mauve`/`taupe` 57 %, `olive` 56 % — and below its own value even the fully blended theme foreground composites under 3:1 (measured: `cream` at 50 % → 1.84:1, at 25 % → 1.33:1), so a user-lowered Opacity may reintroduce a low-contrast in-band stroke. The floor also adjusts dark-theme strokes at reduced opacity (black at 60 % presentation opacity rewrites `rgba(212,212,212,0.36)` to `rgba(248,248,248,0.36)`, 3.01:1); it is not a cream-only rule. **Recorded trade-off on `cream`:** the rescued in-band stroke (3.01:1 computed, 3.03:1 measured in the browser) is higher-contrast than the fixed semantic overbought green (2.11:1) on the only light theme, so the RSI's normal state is the more prominent stroke there in luminance terms. That is deliberate: returning the in-band stroke below 2.11:1 would restore the invisibility this rule exists to prevent, the full semantic stroke still dominates through hue and saturation, and the threshold colours themselves stay the fixed semantic pair. Lightweight Charts styles each line segment by its first point, so the colour joins on the first bar at or beyond a threshold, not exactly on the level line: the full semantic stroke can extend up to one bar into the band and the faded stroke up to one bar out. Point classification itself is exact at the threshold (inclusive). RSI level price lines (overbought/oversold) are internal `dashed` neutral palette-secondary chrome, are not user-configurable, and are outside the `Line`/`Dot` vocabulary.

**Settings dialogs (MUST).** Every chart tool and indicator settings dialog follows the contract in [Settings dialogs](#settings-dialogs-must): one shell, one width scale, a transparent non-blackout overlay, one label vocabulary and draft → `Save` semantics. Do not build a second modal/popover shell, a second spacing scale or a live-commit dialog.

---

## Color picker (shared control + dismissal contract)

**One control (MUST).** `ColorOpacityField` (`src/widgetSettings/ColorOpacityField.tsx`) over `src/widgetSettings/colorPickerPalette.ts` is the only color input for chart objects; opacity and color are one pair, and the 0–100 integer percentage is the persisted unit. The popover contains the palette grid, the optional `Custom HEX` form (`normalizeColorPickerHexInput`, invalid input shows a `FieldError` and commits nothing) and the opacity slider (`normalizeColorPickerOpacityPercent`). The `Line` / `Dot` row renders only when `onLineStyleChange` is passed, so fills never get a style row.

**Dismissal contract (MUST).** Verified against the implementation; a new color surface MUST behave the same way.

| Interaction | Behavior | Implemented by |
|-------------|----------|----------------|
| Swatch click | Applies the color immediately to the caller's draft; the popover stays open so color + opacity can be tuned together | `ColorOpacityField` `onColorChange` |
| Custom HEX (`Set`, `Enter` or blur) | Normalizes and applies; invalid hex highlights the field and applies nothing | `ColorOpacityField` `commitCustomInput` |
| Opacity slider | Applies immediately, integer 0–100 | `ColorOpacityField` + `normalizeColorPickerOpacityPercent` |
| Trigger press | Toggles the popover open/closed — this is the in-place close affordance; the popover has no separate close or `Cancel` button | `PopoverTrigger` (`src/components/ui/popover.tsx`) |
| Outside press | A press inside the dialog panel closes **only** the popover and the surrounding dialog stays open; a press on the transparent overlay (outside the dialog panel) dismisses the popover and the dialog together | Radix `usePointerDownOutside` in the unified `radix-ui` package |
| `Esc` | Closes **only** the popover (first `Esc`), because only the highest dismissable layer handles `Esc`; the dialog and its draft survive. A second `Esc` closes the dialog and discards the draft | Radix `DismissableLayer` (`isHighestLayer` escape handler) + `src/components/ui/dialog.tsx` |
| Commit vs discard | The popover never writes storage: it edits the dialog draft. Dismissing the popover keeps the edited draft; only the dialog decides (see [Settings dialogs](#settings-dialogs-must)) | `ColorOpacityField` + `*Draft` modules |
| No click-through | The popover is portaled above the dialog; the dialog overlay is transparent but still receives pointer events, so a dismissing press can never reach the chart and create/move an object. Modal `Select`s inside a dialog are absorbed once by `isPointInsideDialogPanel` (`src/lib/dialogOutsideClick.ts`) | `src/components/ui/dialog.tsx` |

**Where it may appear (MUST).** Only inside a chart settings dialog (today: `LineStyleDialog`, `RectangleFillStyleDialog`, `MarketIndicatorStyleDialog`, `FixedRangeVolumeProfileSettingsDialog`, `RollingVwapSettingsDialog`, `AnchoredVwapSettingsDialog`, `RollingVwapDistanceSettingsDialog`, `CandleColorsDialog`). Adding the popover directly to a header menu would need its own verified no-click-through story; do not assume the dialog contract transfers.

---

## Settings dialogs (MUST)

One shell and one vocabulary, so a tool dialog and an indicator dialog are interchangeable for the user.

- **Shell.** Use the shadcn `Dialog` in `src/components/ui/dialog.tsx`; never a parallel modal/popover shell.
- **Structure.** `DialogHeader` (`DialogTitle` + `DialogDescription`) → grouped, labelled body sections → `DialogFooter` with required `Save`/`Cancel`. `FieldGroup`/`Field` + `FieldLabel` is the preferred labelling where the control is a form field; a labelled `<section>` group is the accepted body form where the controls are not form fields (used by the Rolling VWAP, Anchored VWAP and Aggregated Liquidations dialogs).
- **Width and spacing.** Pass `CHART_SETTINGS_DIALOG_CONTENT_CLASS` and `CHART_SETTINGS_DIALOG_BODY_CLASS` from `src/widgetSettings/chartSettingsDialogLayout.ts`. Those constants are the only width/spacing scale (wider than the shadcn default `sm:max-w-sm`, viewport-capped by `max-h-[calc(100dvh-2rem)]`); the body scrolls inside the dialog while header and footer stay pinned. Do not hardcode a per-dialog width.
- **Overlay.** Pass `CHART_SETTINGS_DIALOG_OVERLAY_CLASS`: the chart MUST stay readable while editing — no near-opaque scrim and no blur. The overlay is transparent but still intercepts pointer events, which is what makes "no click-through" true.
- **Labels.** Same wording everywhere: `Color`, `Opacity`, `Width`, `Line` / `Dot`, `Fill` / `Background`, `Cancel`, `Save`. `DialogDescription` names the concrete object/instance where the dialog has one (`formatLineInstanceLabel`, `formatRectangleInstanceLabel`, `formatFixedRangeVolumeProfileInstanceLabel`, `formatAnchoredVwapInstanceLabel`, `rollingVwapInstanceDisplayLabel`), not only the tool kind.
- **Open/close symmetry.** The header gear (`HeaderIndicatorsMenu.tsx`, `HeaderToolsMenu.tsx` through `ChartObjectListRow`) and the on-chart double click open the *same* dialog through one `ChartObjectSettingsTarget`; `X`, `Esc`, outside click and `Cancel` all close it; focus returns to the control that opened it (`returnFocusId` + `onCloseAutoFocus`). The documented exception is fixed/semantic objects that own no hit-testable geometry: Position Markers (`MarketPositionMarkerSettingsDialog.tsx`) and Liquidation Event Marks (`LiquidationEventMarksSettingsDialog.tsx`, #292). Those dialogs open from the header gear only and have no on-chart double-click twin (see *Fixed / semantic size exception* and *Fixed / semantic geometry-less data overlays*). The exception is scoped to objects without geometry — any chart object that *does* own geometry MUST still implement the single shared `ChartObjectSettingsTarget` entry, and the gear + double click MUST NOT diverge.
- **Nested modal controls.** `Select` and other modal dropdowns close only themselves: an in-dialog press must not dismiss the dialog or click through to the control underneath. `DialogContent` handles this once (`isPointInsideDialogPanel`); do not add per-dialog outside-click handlers.

**Draft + Save is mandatory (MUST).** Every chart tool and indicator settings dialog is draft-based — there are no exceptions. All edits stay in a local draft; only `Save` commits, through the existing instance-update → persist path.

- `Cancel`, the `X` close button, `Esc` and outside click MUST all discard the draft and leave the stored object unchanged.
- Live or per-keystroke committing in a tool or indicator settings dialog is explicitly non-conforming.
- A draft may sanitize values on blur/`Enter`, but sanitizing MUST NOT write to storage.
- The rectangle dialog's draft also carries the object's existing geometry `locked` flag (the fill color/opacity pair is unchanged). It opens with the persisted lock state and `Save` commits a changed lock through the same per-instance update path as the header lock action; that commit never rewrites geometry, `hidden`, the fill pair or sibling objects. A target that disappears closes the dialog without a commit, and a different target remounts the draft.

---

## Mouse & keyboard interactions

Shared behavior below applies to every drawing tool and to interactable indicators. One action has exactly one meaning on every tool, pane and indicator; tool-specific extra capabilities may differ, but these MUST NOT.

| Action | Required behavior |
|--------|-------------------|
| Single click | Selects the object under the pointer and releases every other tool's selection. Selection is a pure state change: it never creates, moves or cancels a drawing. A click is a press released within `pointerMovementWithinClickTolerance` (`src/market/chartObjectState.ts`), so a press that becomes a pan selects nothing. Shared helpers: `applyRectangleSelection` / `applyLineSelection` / `applyFixedRangeVolumeProfileSelection` / `applyAnchoredVwapDrawingSelection` for drawings, `applyOverlayIndicatorSelection` (`src/market/overlayIndicatorSelection.ts`) for overlay indicators, arbitrated by `preferDrawingPointerTargetAmongPeers` (`src/market/drawingPointerArbitration.ts`) and released through `clear*SelectionForPeerClaim` (`src/market/drawingSelection.ts`). Precedence is the settings hit-test order, so a click on a drawing never selects the overlay indicator behind it |
| Double click | Opens that object's settings, resolved by `src/market/chartObjectSettingsHitTest.ts` and bound per pane by `src/market/chartObjectSettingsPanePointer.ts` (native `dblclick` on the pane element). New objects MUST extend `ChartObjectSettingsTarget` (`src/market/chartObjectSettingsTypes.ts`) so the header gear and double click open the same dialog. The handler binds to every pane element that owns an object (candle pane, RSI pane, Aggregated Liquidations pane) and follows panes being added, removed or reordered (`src/market/chartPaneRoles.ts`). Locked and hidden objects keep their settings entry |
| Drag body | Moves the object when the tool supports moving and the object is unlocked |
| Drag handle | Resizes / adjusts endpoints, corners or anchors where the tool supports handles |
| Outside click (chart) | Deselects every tool through `clearDrawingSelections` (`src/market/drawingSelection.ts`) and releases the overlay indicator selection; it applies to the RSI and Aggregated Liquidations panes as well (`src/market/drawingPaneDeselect.ts`) and never creates, moves or cancels an armed drawing |
| Outside click (settings surface) | Dismisses only the topmost surface and discards its draft: a press outside the settings dialog closes it (`DialogContent` outside pointer-down), a press outside an open color popover but inside the dialog panel closes only the popover and keeps the dialog, while a press on the transparent dialog overlay (outside the dialog panel) dismisses both. The press never reaches the chart or the control underneath (transparent-but-interactive overlay, `isPointInsideDialogPanel` for nested modal `Select`s) |
| `Esc` | Cancels the active create/resize/move operation and discards the draft, keeping the current selection (`cancel*Interaction` in `rectangleInteraction.ts`, `lineInteraction.ts`, `fixedRangeVolumeProfileInteraction.ts`, `anchoredVwapDrawingInteraction.ts`). Inside a dialog it closes the dialog (discarding the draft); while a color popover is open the first `Esc` closes only the popover. When no dialog or popover consumed the key, `Esc` releases the overlay indicator selection, gated on the same active-panel scope |
| `Delete` / `Backspace` | Deletes the selected object when it is unlocked; MUST be ignored while focus is in a form control (`isEditableKeyboardTarget`, `isRectangleKeyboardFocusOnOutsideControl`) |
| Lock | Object stays visible; MUST NOT be moved, resized or deleted on the chart. Lock is a geometry/ownership guard, so style settings and the header object list stay reachable (`isChartObjectLocked` / `setChartObjectLocked`, and per-instance guards such as `isRectangleInstanceTransformable`, `isLineInstanceTransformable`, `isAnchoredVwapInstanceLocked`); deleting a locked object from the header object list is the deliberate recovery path, the on-chart `Delete`/`Backspace` shortcut is not. The rectangle settings dialog shows and drafts the same `locked` flag; only its `Save` commits through the existing lock update path, while `Cancel`, `X`, `Esc` and outside click discard the draft |
| Hide | Object stops rendering but is kept in storage, and can be shown, unlocked, re-styled or deleted (`isChartObjectHidden` / `setChartObjectHidden`; FRVP and rolling VWAP use the instance `enabled` flag) |

**Overlay indicators.** An overlay indicator has no geometry of its own, so it participates in single click (selection), double click (settings) and the shared `Esc` / outside-press dismissal, but NOT in drag, resize, handles, on-chart `Delete` or `Lock`. The deliberate exception is the *fixed / semantic geometry-less data overlay* above: Liquidation Event Marks paint per-event ink that is not hit-testable at all, so it has no selection, halo or on-chart settings path; its gear-only entry is recorded below. Single click resolves the target through the same `hitTestChartObjectSettingsTarget` as double click and is decided on pointer up (a press that becomes a pan selects nothing); the selection is transient UI state only — it is never persisted and never written back into the object's stored color, opacity, width or style, and it is released on deselect, on press elsewhere, when the object is hidden or removed, and by `Esc`. A press that resolves a drawing, the empty pane or an armed/in-progress drawing gesture releases or never creates the overlay selection. New overlay objects MUST implement this selection plus the double-click settings entry through the shared hit test and pane binding — no second pointer path or selection store.

**Keyboard ownership (MUST).** Exactly one panel handles drawing shortcuts at a time — `src/market/rectangleKeyboardScope.ts` (`claimRectangleKeyboardPanel` / `isActiveRectangleKeyboardPanel`). New tools MUST gate their `keydown` handler on the same active-panel check rather than adding an unscoped global listener.

**Chart navigation (MUST).** Pan/zoom works normally whenever the pointer is not interacting with a drawing. Navigation locking comes from the interaction modules (`isRectangleChartNavigationLocked`, `isLineChartNavigationLocked`, `isFixedRangeVolumeProfileChartNavigationLocked`, `isAnchoredVwapDrawingNavigationLocked`) applied through `src/market/chartDrawingInteractionMode.ts`. Hit resolution across overlapping objects MUST go through `src/market/drawingPointerArbitration.ts` (`preferDrawingPointerTarget`, `preferDrawingPointerTargetAmongPeers`, `*HitAtPanePoint`) and peer selection release through `src/market/drawingSelection.ts`; do not attach competing pane pointer handlers for a new tool. The candle pane additionally supports a right-button press-and-hold two-axis scaling gesture (pure math `src/market/rightDragChartScaling.ts`, pointer lifecycle `src/market/rightDragChartScalingPointer.ts`): horizontal movement scales only logical time (right = wider/fewer bars, left = narrower/more bars), vertical movement scales only the candle price range around the pressed point (up = taller/smaller span, down = shorter/larger span), both compose diagonally, scaling starts only after `pointerMovementWithinClickTolerance`, and a horizontal-only gesture never disables candle-price autoscale. It binds to the candle pane by series identity (`candlePane.ts`), never to the RSI or Aggregated Liquidations panes, stays out of the way while a drawing interaction owns the pointer, and never selects, moves, creates, deletes or edits a chart object. Vertical scaling uses the public manual price-range mode and participates in the existing per-widget/per-interval viewport capture. A new tool MUST NOT add a competing right-button pane handler and MUST keep native-menu suppression scoped to the candle pane's own right-button gesture: `contextmenu` is suppressed while a right press is pending or a right drag is active and for the short `RIGHT_DRAG_CONTEXT_MENU_TAIL_MS` window (750 ms) after a drag ends, because Chromium on macOS/Linux requests the menu on press (before any movement can be measured) while Chromium on Windows requests it on release; no other pane, widget or gesture may suppress the menu. It must keep the gesture pointer lifecycle (pointer capture, `pointercancel`, lost capture, outside release) leak-free.

**Feedback (MUST).** Selection outline and drag preview come from the shared per-tool render geometry and handle lists, so selection looks the same across tools. Overlay indicators, which own no geometry, render the same "selected object is outlined" language through a transient chart-chrome halo: the selected lines are stroked wider in their own color (`src/market/overlayIndicatorSelectionHalo.ts`) and the bar-based Aggregated Liquidations overlay outlines its pane. Both are draw-only — no series option and no storage is written, so a selection can never overwrite a persisted style. The hover cursor is likewise one shared mapping: `src/market/drawingCursor.ts` (`resolveDrawingCursor`, `updateDrawingCursor`) maps a hit target to a CSS cursor — `move` for a draggable body, `pointer` for a selectable/locked body or a selectable overlay indicator (`overlay-indicator` slot), `nwse-resize`/`nesw-resize`/`ns-resize`/`ew-resize` for resize handles, `crosshair`/`grab` for line endpoints and VWAP anchors, `default` for empty pane space and hidden objects. Each tool only feeds the hit target it won through `preferDrawingPointerTargetAmongPeers`; the pane cursor returns to `default` on pointer leave, while a draft/drag is active and after pointer up/cancel. New tools MUST reuse this mapping and render selection/handles through the same pattern instead of a tool-only visual language.

---

## Persistence (settings MUST render and MUST survive reload)

**Both halves are required (MUST).** Every setting a user can edit MUST (a) change what is rendered on the chart and (b) come back unchanged after a reload. Two failure modes are equally non-conforming:

- **Persisted but unrendered** — the control writes storage that no render path reads (dead setting, e.g. a style written for an object kind the renderer deliberately ignores).
- **Rendered but unpersisted** — the object renders from defaults or in-memory state only, so the next reload silently loses the setting (including drafts that were never committed, or a control that only mutates local dialog state).

`0%` opacity is a valid, persisted value meaning "invisible"; it MUST NOT be treated as "unset" and MUST NOT be dropped by a sanitizer.

**Write path (MUST).** A setting change goes through the existing instance update path (patch instance → `saveWidget*` → `localStorage`) so header menu, dialog and on-chart state cannot diverge. A new setting added to a persisted record but not to that record's sanitizer is a poison pair by definition: the sanitizer would drop it on the next reload.

**Per-family storage (MUST).** These are the only storage modules for chart object settings; a new setting family needs its own row here in the same PR.

| Setting family | Storage module | Key | Sanitizer | Rendered by |
|----------------|----------------|-----|-----------|-------------|
| Rectangle geometry, lock/hidden, fill color + opacity | `src/rectangleInstancesStorage.ts` | `0xdeck-widget-rectangle-instances` | `sanitizeRectangleInstances` (`src/market/rectangleInstances.ts`) | `src/market/rectangleSeriesPrimitive.ts`, `src/market/rectangleColors.ts` |
| Line geometry, lock/hidden, stroke color/opacity/width/style | `src/lineInstancesStorage.ts` | `0xdeck-widget-line-instances` | `sanitizeLineInstances` (`src/market/lineInstances.ts`) | `src/market/lineSeriesPrimitive.ts`, `src/market/lineColors.ts` |
| FRVP range/rows/value area/extend-right, per-level line styles, per-direction histogram styles, max bar width and row fill | `src/fixedRangeVolumeProfileInstancesStorage.ts` | `0xdeck-widget-fixed-range-vp-instances` | `sanitizeFixedRangeVolumeProfileInstances` + `sanitizeFrvpInstanceHistogramStyles` (`src/market/frvpHistogramStyles.ts`) | `src/market/fixedRangeVolumeProfileSeriesPrimitive.ts`, `src/market/fixedRangeVolumeProfileRenderGeometry.ts` |
| Rolling VWAP instances (period, band type, standard-deviation multipliers, percentage distances, per-band outline and Background colors/opacities/widths/line styles, center-line width/style, enabled/locked) | `src/rollingVwapInstancesStorage.ts` | `0xdeck-widget-rolling-vwap-instances` | `sanitizeRollingVwapInstances` → `sanitizeRollingVwapSettings` (`src/market/rollingVwapSettings.ts`); missing/invalid `bandType` ⇒ `stdev`, missing/invalid `bandPercentages` ⇒ 0 per band, a missing/invalid per-band Background ⇒ that band takes the legacy `fillColor` / `fillOpacity` seed | `src/market/rollingVwapChartSeries.ts` (native centre), `src/market/rollingVwapBandSeriesPrimitive.ts` (six outlines + three fills) |
| Rolling VWAP distance pane: the pane's own Rolling VWAP window (`windowSettings` — `fixedTimePeriod`, `minBars`), signed upper+lower percentage levels, Threshold Glow, distance-line color/opacity/width/style | `src/rollingVwapDistanceSettingsStorage.ts` | `0xdeck-widget-rolling-vwap-distance-settings` | `sanitizeRollingVwapDistanceSettings` (`src/market/rollingVwapDistance.ts`; per field, non-finite/numeric-string level ⇒ that field's default, a pair not anchored at zero ⇒ the default `+1 %/-1 %`, earlier unsigned `upperThresholdPercent`/`lowerThresholdPercent` ⇒ `+upper`/`-lower` and single `thresholdPercent` ⇒ `+t`/`-t`, window fields through `sanitizeRollingVwapSettings`, the earlier `standardWindowSettings` name accepted as the window's legacy alias, the retired `sourceInstanceId`/`standardWindowSource` fields dropped, 0 % opacity kept) | `src/market/rollingVwapDistanceChartPane.ts` |
| Anchored VWAP anchor, lock/hidden, line + band pair styles and fills | `src/anchoredVwapInstancesStorage.ts` | `0xdeck-widget-anchored-vwap-instances` | `sanitizeAnchoredVwapInstances` → `sanitizeAnchoredVwapDrawingSettings` (`src/market/anchoredVwapDrawingSettings.ts`) | `src/market/anchoredVwapDrawingChartSeries.ts`, `src/market/anchoredVwapBandFillSeriesPrimitive.ts` |
| Indicator line styles, per-series time-based VWAP line styles + time-based VWAP band background | `src/marketIndicatorPresentationStorage.ts` | `0xdeck-widget-market-indicator-presentation` | `sanitizeMarketIndicatorPresentation` (flat fields + `series`) + `sanitizeLineChartStrokeStyle`, `sanitizeMarketStyleOpacityPercent` | `src/market/marketIndicatorPresentationApply.ts` |
| RSI period / overbought / oversold / threshold glow | `src/marketRsiSettingsStorage.ts` | `0xdeck-widget-market-rsi-settings` | `sanitizeRsiSettings` (`src/market/rsi.ts`) | `src/market/rsiChartPane.ts` |
| Aggregated Liquidations source + pane position | `src/liquidationsSettingsStorage.ts` | `0xdeck-widget-liquidations-settings` | `sanitizeAggregatedLiquidationsSettings` | `src/market/aggregatedLiquidationsChartSeries.ts`, `src/market/aggregatedLiquidationsPaneLayout.ts` |
| Liquidation Event Marks minimum notional, long/short toggles and label threshold | `src/liquidationEventMarksSettingsStorage.ts` | `0xdeck-widget-liquidation-event-marks-settings` (per panel instance; whole-object visibility is the enabled-indicator set `0xdeck-widget-market-indicators`, not a field in this record). The record is identical on both candle exchanges and contains no exchange field (Issue #301) | `sanitizeLiquidationEventMarksSettings` (`src/market/liquidationEventMarksSettings.ts`: thresholds clamp to 1 000–1 000 000 000 USD, label threshold to 0–1 000 000 000, side flags stay boolean) | `src/market/liquidationEventMarksSeriesPrimitive.ts` (paint), `src/market/LiquidationEventMarksSettingsDialog.tsx` (write path) |
| Live liquidation-level profile long/short color + opacity, max bar width, cumulative-line visibility and symmetric read-out visibility | `src/liquidationLevelsSettingsStorage.ts` | `0xdeck-widget-liquidation-levels-settings` (unchanged key) | `sanitizeLiquidationLevelsSettings` (`src/market/liquidationLevelsSettings.ts`, field-by-field; 0 % opacity is valid, width clamps to 5–100, missing/invalid `showCumulativeLine` / `showSymmetricReadout` ⇒ default `true`) | `src/market/liquidationLevelsSeriesPrimitive.ts` (bars + cumulative line), `src/market/PriceLevelsSettingsDialog.tsx` (write path, liquidation kind only) |
| Stop Loss Levels color + opacity and max bar width | `src/liquidationLevelsSettingsStorage.ts` | `0xdeck-widget-stop-loss-levels-settings` | same `sanitizeLiquidationLevelsSettings` | same primitive (kind `stop-loss`), same dialog |
| Take Profit Levels color + opacity and max bar width | `src/liquidationLevelsSettingsStorage.ts` | `0xdeck-widget-take-profit-levels-settings` | same `sanitizeLiquidationLevelsSettings` | same primitive (kind `take-profit`), same dialog |
| Enabled indicator set | `src/marketIndicatorStorage.ts` | `0xdeck-widget-market-indicators` | `sanitizeIndicatorList` (module-local, includes the `ema-200` → `dual-ema` legacy id) | `src/BtcPerpetualChartPanel.tsx` series visibility |
| Position Markers visibility + marker size | `src/marketPositionMarkersStorage.ts` | `0xdeck-widget-market-position-markers` | `sanitizePositionMarkerSettings` → `sanitizePositionMarkerSize` (`src/market/positionMarkers.ts`); a legacy boolean record is migrated (toggle kept, size ⇒ default), anything invalid ⇒ OFF at the default size | `src/market/hyperliquidMarkers.ts` (markers), `src/widgetSettings/MarketPositionMarkerSettingsDialog.tsx` (write path) |
| Global Position Markers wallet (exchange + address + Lighter account) | `src/market/positionWallet.ts` | `0xdeck-position-wallet` (global, **not** workspace/panel scoped) | `sanitizePositionWalletSelection` → `positionWalletAddressError`; unknown exchange/bad address/lighter index falls back to the built-in Hyperliquid wallet, invalid Lighter index ⇒ auto-resolve | `src/PositionWalletControl.tsx` (write path), `src/market/usePositionWallet.ts` (read), `src/market/lighterFillsStore.ts` (Lighter session) |
| Chart viewport per interval, exchange, interval | `src/marketChartViewportStorage.ts`, `src/marketExchanges.ts`, `src/marketIntervalStorage.ts` | `0xdeck-widget-market-chart-viewports`, `0xdeck-widget-market-exchanges`, `0xdeck-widget-market-intervals` | per-module load guards | `src/market/marketChartViewport.ts`, chart panel |
| Global candle appearance (Body/Border/Wick colors, visibility, opacity) | `src/market/candleColors.ts` + `src/market/useCandleColors.ts` | `0xdeck-candle-colors` (global, **not** workspace/panel scoped): legacy top-level `rising`/`falling` mirror of Body + `body`/`border`/`wick` records `{ visible, rising, falling, opacity }` | `sanitizeCandleColors` (per field, legacy pair seeds all parts, opacity clamps 0–100) | `src/BtcPerpetualChartPanel.tsx` (in-place candlestick series `applyOptions`); UI `src/AppearanceMenu.tsx` + `src/widgetSettings/CandleColorsDialog.tsx` |

**Visibility semantics: `hidden` vs `enabled` (MUST).** Two storage vocabularies express the same render/no-render concept with inverted polarity, and both stay as they are — no migration, no rename and no storage-key change:

- `hidden` (rectangle, line, anchored VWAP): opt-in hiding. Absent or `false` = rendered; the field is deleted when the object is shown again (`isChartObjectHidden` / `setChartObjectHidden` in `src/market/chartObjectState.ts`).
- `enabled` (FRVP, rolling VWAP instances): opt-out enabling. Missing/`true` = rendered; `false` = kept in storage but not rendered (the `sanitize*` functions default it to `true`, render paths skip disabled instances, and `isFixedRangeVolumeProfileInstanceHidden` is the existing FRVP bridge to the `hidden` vocabulary). Rolling VWAP reads its instance `enabled` flag directly in `rollingVwapChartSeries.ts`.

Both fields only gate rendering: a hidden/disabled object keeps its geometry, its settings and its header list row, so it can be shown, restyled or deleted. No shared helper is warranted today: the two vocabularies meet at exactly one bridge (`isFixedRangeVolumeProfileInstanceHidden`) and a generic `!enabled ⇒ hidden` wrapper would add a third name without removing real duplication. New objects MUST pick one of the two and record it in the table above.

**Legacy read-only paths (MUST stay read-only).** `0xdeck-widget-rolling-vwap-settings` (`src/rollingVwapSettingsStorage.ts`) is read only to migrate a pre-instance overlay into instances (`migrateLegacyRollingVwapToInstances` in `src/market/rollingVwapInstancesMigration.ts`) and MUST NOT receive new fields; its `saveWidgetRollingVwapSettings` export currently has no UI call site and new code MUST NOT call it. Legacy `rolling-vwap` entries in the indicator presentation map are never applied to rendering: `applyMarketIndicatorPresentationToBundle` returns early for that id, and `syncWidgetMarketIndicatorPresentations` skips it. New settings MUST NOT be added to either legacy path.

**Sanitizers are the storage contract (MUST).** Shared controls sanitize on load (`sanitizeLineChartStrokeStyle`, `sanitizeMarketStyleOpacityPercent`, `isLineChartStrokeWidth`, `isRollingVwapHexColor`), so hand-edited or older storage cannot render an invalid style; an unknown value falls back to the object's default instead of failing the whole record. Defaults themselves follow [Defaults](#appearance--settings): one palette role set, no feature-local hex literals.

---

## Series primitive redraw lifecycle (MUST)

A lightweight-charts series/pane primitive is a *view* of caller-owned state. Its `updateAllViews()` — and every `renderer()` / view `update()` it calls — MUST be view-only: it may rebuild geometry and paint the next frame, but it MUST NOT schedule another chart redraw, directly or indirectly. No `requestUpdate()`, no series `applyOptions` / `setData`, no public setter, and no timer, `requestAnimationFrame` chain or microtask that ends in a request may originate inside the render pass. A self-scheduling render path turns one library update into a permanent frame loop: the chart repaints forever while nothing changes.

**Legitimate invalidation (MUST remain).** Only these call sites may call `requestUpdate()`, one call per explicit change:

- attachment initialization (`attached()`), so the primitive paints its first frame — via its own `invalidate()`, not from `updateAllViews()`;
- an external data, style or visibility change made outside the chart (`set*` / `invalidate()` on the attachment, context replacement);
- the object's public update / apply path that the chart cannot observe;
- user interaction that changes what must be drawn (pan/zoom, hover, selection, drag).

**Requests vs painted frames (MUST be distinguished).** One `requestUpdate()` call per explicit external change is correct and is what the reference primitives do; a test MUST NOT require two setters to produce one request. Coalescing requested updates into painted frames is the chart library's job, not the primitive's: several `requestUpdate()` calls before the next paint become one frame inside lightweight-charts, so the primitive MUST NOT add its own batching, debounce or timer layer to reduce request counts. This standard makes no promise about a fixed number of painted frames per interaction, and a test MUST NOT assert one; what matters is that requests stay bounded by real external events (a pan/zoom may request once per pointer event) and that an idle chart settles to zero further requests and zero further frames. Library-driven `updateAllViews()` is never an invalidation source, and it MUST still rebuild the visible model from the current context, because the library calls it for its own layout passes (data change, pan/zoom, resize, pane reorder).

**Disposal (MUST).** `detached()` clears the chart, series and `requestUpdate` references and every timer or listener the primitive installed, so no later callback can schedule a frame; the attach helper's `dispose()` detaches. After disposal a public setter or library update MUST be a no-op — never a throw and never a paint.

**Lifecycle tests (MUST for a new or changed primitive).** Unit tests count `requestUpdate()` calls and canvas draws as separate signals; painted-frame behaviour needs the real-library browser harness (below):

- **Idle settles:** after the initial paint, repeated library `updateAllViews()` calls on an unchanged context add **zero** further `requestUpdate()` calls — including the hidden (`visible: false`), zero-opacity (`fillOpacity: 0`), empty (no models) and multiple-primitive mounted states.
- **External changes paint:** each external data/style/visibility setter and each public update adds exactly one `requestUpdate()` call, and the next library update renders the new state.
- **Interaction paints:** pan/zoom, hover or selection that must repaint adds requests bounded by the gesture's own events — never a fixed machine-frame number and never a self-sustaining chain; the library's own pass stays view-only.
- **Dispose stops scheduling:** after detach/dispose no callback adds a request or a frame, and later setters do not resurrect one.

Unit tests count the primitive's own `requestUpdate()` / `invalidate()` calls **separately** from canvas clears and draws; a Node test cannot observe real painted frames. Painted-frame coalescing and idle quiescence are covered by the real-library Playwright harness, which wraps `requestAnimationFrame` around the installed `lightweight-charts` package and counts real canvas fills per frame: [e2e/anchored-vwap-redraw.spec.ts](../e2e/anchored-vwap-redraw.spec.ts) and [e2e/vwap-band-fill.spec.ts](../e2e/vwap-band-fill.spec.ts) over [e2e/fixtures/anchored-vwap-redraw.ts](../e2e/fixtures/anchored-vwap-redraw.ts) and [e2e/fixtures/vwap-band-fill.ts](../e2e/fixtures/vwap-band-fill.ts). A render pass legitimately clears and repaints once per frame, so a draw counter alone cannot distinguish "one frame per interaction" from "one frame forever". Distinguish live ticks from idle: a live kline tick must repaint; a settled hidden, zero-opacity or empty chart must not.

**Scope.** #254 and #259 fixed this defect class; their lifecycle tests in `sessionVwapBandSeriesPrimitive.test.ts` and `anchoredVwapBandFillSeriesPrimitive.test.ts` are the reference pattern, not a request to rewrite unrelated primitives, their numerical code or their performance characteristics. A source-text scan for `requestUpdate` cannot prove the absence of an indirect loop (for example through a library API that itself triggers a layout pass), so review MUST NOT accept a grep claim as evidence — only the counting lifecycle test is evidence.

---

## Rolling VWAP band primitive (#262, MUST)

A Rolling VWAP instance renders its six deviation-band outlines and three band
fills through **one** official series primitive attached to its native centre
`LineSeries` (`src/market/rollingVwapBandSeriesPrimitive.ts`, geometry in
`src/market/rollingVwapBandRenderGeometry.ts`). This is a supported
implementation of the **Bands** category, not a new object type or a capability
gap; every user-facing capability above stays the same.

- **Why.** Before #262 the instance owned six native band `LineSeries` plus
  three fill primitives. Installed lightweight-charts 5.2.x rebuilds one raw
  item and style object per loaded row for **every** `series.update()`, so one
  live tick over N loaded bars cost seven full-history rebuilds per instance.
  The centre stays native for series identity, the last-value label and the
  price line; the outlines/fills move into the primitive.
- **Layers.** Fills paint at `'bottom'`, outlines at `'normal'`, the selection
  halo at `'top'`, matching the former fill primitives and native band series.
- **Interaction stays shared.** `chartObjectSettingsHitTest.ts` resolves a
  band-part hit through the primitive's official `hitTest`/geometry and the
  native centre first (same precedence as the old series order). Single click,
  double click, the per-instance settings dialog, outside press, `Esc`, the
  header hide/show/delete rows and the per-band halo all reuse
  `chartObjectSettingsTarget`, `overlayIndicatorSelection` and
  `overlayIndicatorSelectionHalo`; there is no second pointer path, picker or
  store. A band whose selected distance is zero (a 0 multiplier in
  standard-deviation mode or a 0 % distance in percentage mode), a hidden/disabled
  instance or an unsupported timeframe has no geometry and cannot be selected.
- **Per-first-visible-base projection.** Percentage and IndexedTo100 convert
  each native source with that source's own first visible value. The primitive
  reproduces this through official APIs by projecting each outline value
  through the centre conversion base, and its `autoscaleInfo` merges the
  per-outline ratio ranges (fills through the centre base) before returning the
  raw range. The former 3.95 %/3.99 % divergence is resolved; the remaining
  same-input residual is a last-bit floating-point difference in the merged
  price range (≤0.05 % of pixels, identical ink, ~1e-12 px coordinates), not a
  base or geometry difference.
- **Redraw lifecycle.** `updateAllViews()` rebuilds the visible window (plus
  neighbours) and never requests a paint; external data/style/visibility/public
  updates and the attach hook each call `invalidate()` once; `detached()`
  clears every reference, so disposal stops scheduling. Counting tests:
  `src/market/rollingVwapBandSeriesPrimitive.test.ts`; real-library frames and
  same-input pixel/coordinate comparators: `e2e/rolling-vwap-band-primitive.spec.ts`.

### Band type: standard deviation or percentage of VWAP (#282, MUST)

Each Rolling VWAP instance selects its band offsets with one **Band type**
control in `RollingVwapSettingsDialog.tsx`: `Standard deviation` (`stdev`) or
`Percentage of VWAP` (`percentage`). This is a per-instance offset definition,
not a new chart object; the centre line, the band styling, the primitive
pipeline and every interaction stay exactly as they are.

- **Storage and migration.** `bandType` and `bandPercentages` (`band1`–`band3`)
  live in the existing per-instance record, sanitized by
  `sanitizeRollingVwapSettings`. `bandType` defaults to `stdev` and every
  percentage defaults to `0`, so a pre-#282 record keeps its exact
  standard-deviation bands and gains no visible percentage bands. Loading is a
  read only: the legacy record is not rewritten until the user adds an instance
  or saves settings, and the legacy read-only keys stay untouched.
- **Both parameter sets are kept.** `multipliers` (Pine σ multiples) and
  `bandPercentages` are stored separately; the dialog's `Band type` switch and a
  later Save keep the inactive mode's values, so switching back restores them.
  Only the selected mode positions the bands: a `0` distance hides that pair
  while the other mode's non-zero value stays stored.
- **Percentage formula.** `upper = VWAP * (1 + p / 100)` and
  `lower = VWAP * (1 - p / 100)` around the instance's own rolling VWAP. It is
  not a percentage of candle price, not an ATR or stdev distance, and it is
  independent of the chart's **Percentage / IndexedTo100 price-scale mode** —
  the band primitive keeps its existing per-first-visible-base projection for
  every price-scale mode.
- **Validation.** A percentage is a finite number `0 <= p <= 100`
  (`MAX_ROLLING_VWAP_BAND_PERCENTAGE`, the whole VWAP distance). Fractional
  values are supported; missing, `NaN`/Infinity, numeric-string, negative and
  `> 100` values fall back to that band's `0` default in the sanitizer.
- **Unchanged math.** VWAP/stdev centre, rolling window, `minBars`, warmup,
  volume weighting, zero-volume and gap handling, and every other indicator are
  untouched by the band type: only the band offsets read the selected set.
- **Unchanged presentation.** Per-band color/opacity/width/`Line`/`Dot`, the
  Background fills, halo, hit test, gear/double-click settings,
  hide/show/delete and per-instance isolation behave the same in both modes;
  autoscale and hit testing read the resolved selected distances through the
  one primitive.
- **Per-band Background (#282 extension, MUST).** Each band pair owns an
  independent Background color + opacity through the shared
  `ColorOpacityField`, stored as `bandFillColors` / `bandFillOpacities` and
  rendered only for that pair's upper/lower fill. There is no general
  chart-surface Background control. A missing/invalid per-band field takes the
  legacy shared `fillColor` / `fillOpacity` value (and the documented default
  when that is invalid too), so a pre-extension record renders exactly the old
  shared fill without an eager storage rewrite; explicit per-band values always
  win over the legacy seed. `0%` makes that pair's fill transparent; a zero
  multiplier/percentage still suppresses the pair's outline and fill together.
  The nested fill geometry, draw order (fills behind candles/outlines/halos)
  and one-native-centre-plus-one-primitive architecture are unchanged.

## Rolling VWAP distance pane (#288, MUST)

A separately selectable `rolling-vwap-distance` indicator renders the signed
percentage distance between each candle close and its own Rolling VWAP centre in
its own native pane. It behaves like the normal Rolling VWAP indicator: it always
computes its own centre from its own persisted window and has **no source
selection** of any kind.

- **Formula.** Signed `100 * (close - centre) / centre` per candle: positive
  while the price trades above the centre, negative while it trades below it
  and exactly zero on the centre. `centre` is the
  `computeRollingVwap`/`computeRollingVwapPointsForSettings` result for the
  pane's own persisted window — resolved period, fixed days/hours/minutes,
  `minBars` and volume weighting — the same calculation, settings record and
  interval-compatibility table an overlay instance uses. The pane never reads a
  Rolling VWAP overlay instance, never creates one, renders no second centre
  series and never substitutes a session-based or anchored VWAP. A
  missing/zero/non-finite centre drops that point instead of drawing a synthetic
  zero.
- **Pane and series order.** `chart.addPane()` → the upper `BaselineSeries`
  wash, the lower `BaselineSeries` wash (`baseValue` = that level each) →
  `LineSeries` last, so the distance line paints above both fills. Each fill
  uses RSI's threshold treatment: `relativeGradient: false`, `lineVisible:
  false`, `lastValueVisible: false`, `priceLineVisible: false`,
  `crosshairMarkerVisible: false`, full opacity on the level-adjacent gradient
  stop fading to 0 % towards the pane edge, and transparent stops on the other
  side so only the side that exceeds its own level can paint. Two dashed
  `IPriceLine`s mark the levels with `axisLabelVisible: false`, so no level text
  appears on the axis; the line's series `title` adds the window label to its
  in-pane last-value plate immediately left of the percent axis label (see
  **Window badge**). The line's
  `autoscaleInfoProvider` merges both signed levels and the 0 % anchor into
  the data range (the RSI mechanism, widening rather than replacing the base
  implementation), so a level outside the visible distances still draws its
  reference row; with no data in the visible range it keeps the library's
  `null`, so an empty pane grows no scale of its own. Removal goes through
  `chart.removeSeries`; no fixed pane index is used.
  The pane registers the `rolling-vwap-distance` role
  (`chartPaneRoles.ts`) on its line series, so header gear, double click, single
  click selection, outside click and `Esc` use the shared paths.
- **No source selection.** The pane has exactly one centre: its own Rolling VWAP
  for its own window. There is no source dropdown, no Automatic choice, no
  explicit `Standard window` source, no persisted instance id and therefore no
  "unavailable source" state or notice. Enabling or disabling, adding or deleting
  a Rolling VWAP overlay instance changes nothing the pane draws, and the pane
  never adds an overlay series, a `bundle.rollingVwaps` entry or a persisted
  instance. A record written before this decision loads cleanly with its
  `sourceInstanceId`/`standardWindowSource` fields dropped — no crash, no
  migration prompt and no dangling selection.
- **Own Rolling VWAP window.** The pane owns the same Rolling VWAP time window an
  overlay instance owns — Auto or a fixed days/hours/minutes period plus the
  minimum-bars floor — sanitized by the shared `sanitizeRollingVwapSettings` and
  computed by the shared `computeRollingVwapPointsForSettings`. It is edited with
  the shared `RollingVwapTimeWindowFields` component, the same controls, bounds
  and defaults the overlay dialog renders, so matching settings produce exactly
  the centre an overlay instance would render (unit-tested). The window is
  checked against the shared interval-compatibility table: when the active
  interval cannot support it the pane is cleared and the panel shows the explicit
  reason ("its Rolling VWAP time period needs 4h chart timeframe"), never a
  silently different window.
- **Window badge (informational, MUST stay presentation-only).** The distance
  line's series `title` is the pane's own resolved window, derived from the
  persisted Time period through `rollingVwapDistanceWindowLabel`: `15m`, `30m`,
  `1H`, `4H`, `1D`, `1W`, the Pine month marker `1M`, and one stable
  space-separated form for a non-round value (`1D 2H 30m`). An automatic window
  resolves against the active chart interval (`1H` on `1m`, `4H` on `5m`, …) and
  reads `Auto` only until the first interval is known. Lightweight Charts paints
  the title on the **in-pane last-value plate**: a box inside the right edge of
  the pane immediately left of the price-axis percent label. The two are
  adjacent boxes on the same row, not one plate, and they do not overlap. The
  level rows keep `axisLabelVisible: false`, so no level text competes with the
  badge, and there is no DOM overlay outside the chart. Because the title plate
  is painted inside the pane, it can cover the rightmost part of a dashed level
  line when the last distance is within the plate height of that level; the
  level line is otherwise unchanged. A settings edit writes the title in the
  same `applyOptions` call as the line's presentation, and an interval change
  rewrites it only when the text actually changes. It has no hover or
  click target, no colour/size control, does not change the distance math,
  levels, threshold wash, reference rows or percent last-value format, and does
  no history, derivation, data or viewport work of its own.
- **Two signed percentage levels + fills.** Two independently editable,
  persisted signed percentage levels (upper `+1 %`, lower `-1 %` by default)
  mirror the RSI range around the zero anchor: at or above the nonnegative upper
  level the line takes the semantic positive green (price that far above the
  centre), at or below the nonpositive lower level the semantic negative red
  (price that far below it), and anything strictly between — every value across
  the zero crossing — stays on the neutral distance line color. The persisted
  pair must satisfy `lower <= 0 <= upper`; any other pair (including the earlier
  unsigned shapes) is migrated per the rules in **Persistence** and an invalid
  pair falls back to the default `+1 % / -1 %`. The levels themselves are
  inclusive, exactly like RSI's overbought/oversold points; a wash at a level
  has zero height. Two one-sided native baseline fills (one per level,
  `baseValue` = that level) paint only the side beyond its own level, so the
  band between the levels is never painted. Colors are fixed/semantic (no
  picker) at the same 25 % opacity RSI uses, the two dashed level lines are
  palette-secondary chrome with `axisLabelVisible: false`, so the distance
  line's in-pane last-value plate (see **Window badge**) is the pane's only
  badge inside the plot area. Threshold Glow
  (default on) is the visibility toggle for both washes, like RSI's glow.
  Changing a level moves that fill's `baseValue`, moves its level line and
  recolors the line's already-loaded points from the series' own data — no
  candle refetch, no viewport reset and no centre re-derivation.
- **Persistence.** `0xdeck-widget-rolling-vwap-distance-settings` stores
  `{ windowSettings, upperLevelPercent, lowerLevelPercent, thresholdGlow,
  lineColor, lineOpacity, lineWidth, lineStyle }` per panel instance; reads
  sanitize per field (non-finite or numeric-string levels ⇒ that field's default,
  a pair not anchored at zero (`upper < 0` or `lower > 0`) ⇒ the default
  `+1 % / -1 %`, window fields through `sanitizeRollingVwapSettings`, 0 %
  opacity valid, glow off only on an explicit `false`). Earlier unsigned records
  keep their magnitudes: `upperThresholdPercent`/`lowerThresholdPercent` migrate
  to `+upper`/`-lower`, and a single `thresholdPercent` to `+t`/`-t`. The window
  is read from `windowSettings`, with the earlier `standardWindowSettings` name
  accepted as its legacy alias so a saved period and minimum-bars floor survive
  the rename; the retired `sourceInstanceId`/`standardWindowSource` fields are
  dropped. The dialog uses the shared `Dialog` + `chartSettingsDialogLayout`,
  `ColorOpacityField`/`colorPickerPalette`, `LineChartStrokeSelectFields` and
  `RollingVwapTimeWindowFields`, with draft → `Save`. It stays minimal — Time
  period, Minimum window size, Levels (upper/lower), Threshold Glow, Distance
  line, Cancel/Save — with no source block and no explanatory paragraphs.
- **Settings dialog controls (MUST).** Time period (fixed-period switch plus
  Days/Hours/Minutes), Minimum window size (Bars), the two signed levels (the
  upper rejects negatives, the lower positives, and a repaired pair shows one
  transient validation message), Threshold Glow and the distance line's
  Color/Opacity/Width/Line-or-Dot. Every one of them changes the chart and
  survives a reload.
- **Cost.** Only while enabled: two extra native baseline fills + line, no
  primitive, no per-paint history walk in this repository, and no new chart
  history or context request. The pane's own window costs one
  Rolling-VWAP-equivalent derivation per history apply and per live tick — the
  same O(N log N) candle normalize plus O(N) window walk one overlay instance
  costs (`applyRollingVwapLiveFromCandles` also derives per tick) — so its cost
  matches one instance; with the pane disabled it does nothing.

## Pane chrome (#303, MUST)

Indicator panes have **no boundary line at their edge**. Lightweight Charts
draws one shared 1 px separator row between panes
(`layout.panes.separatorColor`); the app paints that row with the chart
background through `chartPaneLayoutOptions` in
`src/market/chartPaneChrome.ts`, which `themeChartOptions` in
`BtcPerpetualChartPanel.tsx` applies to the whole chart. One layout-level value
therefore covers every pane indicator — Aggregated Liquidations, RSI, Rolling
VWAP Distance and any future pane that shares the layout — instead of a
per-indicator suppression. The candle pane keeps its own chrome; only the
shared separator between it and the first indicator pane is removed.

- **What stays.** The separator row keeps its 1 px height, `enableResize` and its
  9 px resize/hover handle, so pane drag, resize, stacking and hit-testing are
  unchanged. `separatorHoverColor` remains the theme-derived foreground @ 24 %,
  so hovering the boundary still shows the hover highlight.
- **What is untouched.** Overlay selection feedback (the line halo and the
  Aggregated Liquidations pane rim), pane heights, grid lines, price-scale
  borders, axes, candles and pane backgrounds are not part of this rule.
- **No setting.** The separator colour always follows the chart background, in
  every theme (including Cream, whose chart background is a solid colour); there
  is no toggle and no per-indicator override. A theme change re-applies the same
  layout option with the new background.
- **Tests.** `src/market/chartPaneChrome.test.ts` pins the layout option and
  `e2e/chart-pane-separators.spec.ts` verifies the separator is invisible while
  the panes still paint, the hover highlight still appears, pane resize works and
  the liquidations pane's `Top` stacking survives a reload.

## Live price-level profiles (#280, MUST)

Three opt-in profiles render live MarketLens Hyperliquid L4 books as right-anchored, leftward bar
profiles on the candle pane through **one** primitive and one index/geometry/settings scaffold
(`src/market/liquidationLevelsSeriesPrimitive.ts`, kinds in `src/market/priceLevelsKind.ts`):

- **Liquidation Levels** — open positions at their liquidation price (own socket, own feed);
- **Stop Loss Levels** / **Take Profit Levels** — resting trigger orders at their trigger price, one
  channel each of a single shared `tpsl` socket.

They are supported **Background / fill** objects (bars), not a new category: per-side Color + Opacity
plus one bar-extent control, and no stroke width, line style, lock or delete, because they own no
movable geometry. Each kind has its own toggle, settings record and storage key; the trigger-order
magnitudes are the **position-covered** size (`size === 0` = whole position, fixed orders cap at
`min(order size, position)`), never the raw order size alone. Full source semantics, side wording,
verified live schema and provenance are in
[MARKETLENS-LIQUIDATION-LEVELS.md](./MARKETLENS-LIQUIDATION-LEVELS.md).

- **Fixed defaults, user-restylable bars.** Long `#22C55E` / short `#EF4444` (the shared semantic
  pair) at 60 % opacity, 25 % max bar width. The user may restyle the pair because a bar drawn over
  candles is a legibility preference; the *sides* never change meaning. Defaults come from
  `marketSemanticColors.ts`; no feature-local hex literal exists.
- **Current profile, not a time series.** Bars are drawn at their liquidation price with the current
  candle price scale, so panning into old candles keeps showing today's book. The primitive paints
  `LEV LIQ · HYPERLIQUID · LIVE/STALE/SYNCING` at the top of the column (see **Data-source
  labelling**; the source token shortens to `HL` in a narrow pane), and the panel notice states
  connecting/reconnecting/resyncing/stale explicitly; a reset clears the book before the reconnect.
  It never writes candle data, adds a price/time scale, or returns `autoscaleInfo`.
- **Per-paint bound.** Only the visible price band is binarized, into one row per CSS pixel of the
  candle pane (cap 2 000 rows), through a price-sorted index answered by binary search; per-paint work
  is bounded by the pane height and the positions inside the visible band, never by loaded candle
  history or the whole ≈ 32 k-position book. There is no native series per row. When the row cap
  applies the row height is derived as `paneHeight / rowCount`, so paint and hit test keep covering
  the whole pane instead of clipping the bottom price band.
- **Mixed rows and empty windows.** A row that holds both long and short positions paints the longer
  side first and the second side at half alpha, so the overlap reads as both sides instead of hiding
  one. The status label is painted even when the visible window holds no positions, so an empty
  window is not mistaken for a disabled indicator.
- **Honest hover totals and readiness.** The trigger-order readout never prints a bare "requested"
  total: fixed-size orders keep their requested size, whole-position orders (`size === 0`) report the
  position they close, and uncovered orders are counted separately. A profile is `LIVE` only after
  its own channel applied a snapshot; before that it is `SYNCING` ("waiting for the snapshot"), and a
  decode failure is attributed and shown, not swallowed.
- **Hover cost (recorded, bounded).** A crosshair move inside the bar column re-derives the
  visible-band profile of the profiles it probes (the same bounded derivation as a paint, stopping at
  the first resolved profile in hit order); moves outside the column are rejected without derivation.
  This is an accepted bounded cost, not a measured frame budget.
- **Several profiles at once.** Paint order is fixed (liquidation → stop loss → take profit) and hit
  order is the reverse, so the pointer resolves the profile painted on top; each profile keeps its own
  label line and header gear row, so none becomes inaccessible. Bar lengths are normalised *within*
  one profile — no cross-type unit or scale claim exists.
- **Cumulative liquidation line (liquidation kind only).** Each side gets one thin solid line in the
  same bitmap pass and candle pane, anchored to the same right price axis. Long covers rows at/below
  spot, short rows above spot; cumulative is zero at spot and grows outward. **Spot is the close of
  the newest applied candle** (read at paint time, so it follows the live candle tick); there is no
  separate mark-price feed. Notional is USD (`|size| × liquidation price`), not the histogram's BTC
  size. Each side's scale domain is that side's cumulative at the **outermost visible level** (the
  lowest visible price on the long side, the highest visible price on the short side), recomputed on
  every paint from the same visible-band walk the rows come from, so the outermost visible point
  always reaches the fixed `LIQUIDATION_LEVELS_CUMULATIVE_WIDTH_FRACTION` = `plotWidth / 15`
  (≈6.7 %) of the plot width. A cumulative value at or beyond that full scale clamps at the cap, so
  the line saturates with a straight end segment instead of clipping or crossing it.
  The line therefore rescales when the visible price band changes — the same visible-band contract as
  the histogram's `domain` — and that is what keeps it legible at a normal viewport; it stays
  independent of the histogram's `maxWidthPercent` and per-row `domain`. The book-wide prefix/suffix
  sums are still required: they give the baseline when spot is outside the visible band (the line
  enters at the notional between the band edge and spot) and every read-out value. The line is
  painted at **50 % opacity** in the bars' own long/short colour pair (`settings.longColor` /
  `shortColor`), independently of the per-side *bar* opacity: 0 % bars still show the line, because
  it is a separate object (one cumulative series per side), and it has no separate colour control. A level exactly at
  spot contributes to neither side; an out-of-side position (long above spot, short below) is
  excluded from the line but still paints as a bar. A row whose price band straddles spot is
  attributed to one whole side by its centre price, so at most one row of notional is filed under
  that side; every drawn value is still the exact cumulative at that row's outer edge, and the zero
  vertex sits at the exact spot. The line never goes negative or decreases outward. The status label
  is painted last, so the line never covers it.
- **Symmetric percentage read-out (liquidation kind only).** For read price `p` and spot `s`,
  `pct = |p − s| / s`; the mirror is `s × (1 ± pct)`, so both sides report the same magnitude by
  construction. If no level sits exactly at the mirror, the nearest available level strictly on that
  side is used; a distance tie goes to the lower price, then to the lexicographically smaller user id.
  Both cumulative values come from the book-wide prefix/suffix sums, so an off-band paired level is
  still correct. The transient paired-level tick at the axis is drawn only while that level is inside
  the visible price band; an off-band pair is named in the DOM read-out but has no chart mark. It is
  pointer-driven only: no persistent label, no clickable/draggable object, no new hit-test target.
- **Transforms per paint, index on updates.** Price→row and row→price conversions are recomputed in
  every view rebuild from `coordinateToPrice`/`priceToCoordinate`; the sorted price index is
  price-domain derived state rebuilt lazily, at most once per read after the book changed. The
  cumulative line adds two binary searches per side (the visible-band domain and the book-wide
  baseline) plus O(visible rows); with the line off it performs **zero** cumulative queries and draws
  neither line nor marker.
- **Redraw lifecycle.** `updateAllViews()` is view-only; one `invalidate()` per external change (new
  file, settings, visibility, status, selection, hovered liquidation row — the last one only while
  the line **and** the symmetric read-out are both on, because nothing else paints differently);
  pan/zoom/resize/pane-reorder/manual scale repaint through the library's own passes; `detached()`
  clears every reference. Counting tests: `src/market/liquidationLevelsSeriesPrimitive.test.ts`
  (visible-band line scale, line-off zero-work and paired-marker cases). Real-library painted frames:
  `e2e/liquidation-levels-primitive.spec.ts` covers both line strokes at the axis and the allowance,
  line-off with no ink and no hover request, the marker in and out of the band, idle quiescence and
  dispose; `e2e/liquidation-levels-primitive-dpr2.spec.ts` covers the 1-CSS-px stroke on a DPR-2
  bitmap. Pure cumulative/pairing arithmetic, including the visible-band domain and the spot
  boundary: `src/market/liquidationLevelsCumulative.test.ts`.
- **Interaction stays shared.** The bars are hit-tested through
  `hitTestChartObjectSettingsTarget` (rebuilt geometry, same price conversions), so single click
  selects them as an overlay indicator (halo drawn by the primitive in its own colors), double click
  opens `LiquidationLevelsSettingsDialog`, and outside click / `Esc` release the selection. Hover uses
  `chart.subscribeCrosshairMove` and only reads state, so pan/zoom/crosshair/drawing tools are
  untouched.
- **Chart availability and source label.** The feed is Hyperliquid BTC data, and the three profiles
  are offered and paint on **both** candle exchanges (Issue #306): the chart exchange never disables,
  hides or gates a profile. The menu row and its gear always carry the unconditional source suffix
  (`Liquidation Levels · Hyperliquid data`, and the same for Stop Loss / Take Profit Levels), and so
  does the profile's own pane label (`LEV LIQ · HYPERLIQUID · LIVE 2s ago`), so a Binance chart
  states that the numbers are Hyperliquid L4 data in the chart body as well as in the menu instead
  of drawing them as Binance values. There is no exchange-unavailable notice and no other data path:
  the profile still reads the MarketLens L4 feed on either chart.

## Liquidation event marks (#292, MUST)

`Liquidation Event Marks` is a **fixed / semantic** overlay on the candle pane. It draws **one
horizontal mark per real Binance USD-M `BTCUSDT` liquidation execution**, at the event's real
execution price, in the column of the candle that contains it. It is not Aggregated Liquidations
(which aggregates a bucket) and not the live liquidation-level profile (which shows resting prices):
every event is independent, and two events in one candle produce two marks.

- **Source and scope.** Real execution events from the stored `liquidation_events` feed plus the
  existing `binance.usdm.btcusdt.liquidations` relay. No synthetic, interpolated or fallback marks
  ever. The object is available on **both** candle exchanges (Issue #301): it draws the same Binance
  events on a Hyperliquid chart, exactly as on a Binance chart, and states its source on all three
  labelling surfaces — the menu row/gear (`Liquidation Event Marks · Binance data`), the settings
  dialog and the hover readout (`Binance liquidations`), and the pane label painted in the candle
  pane (`LIQ EVT · BINANCE`, `EVT · BIN` when narrow; line 3, below the three price-level lines
  0–2). It has no polled read of its own to age, so that label states title and source without a
  status word and needs no repaint timer: one `measureText` + one `fillText` per paint, composed at
  paint time like the profiles' labels. It must never read as Hyperliquid liquidations.
- **Placement — raw price, no clamp (Issue #301).** The mark's price channel is the event's own
  Binance execution price mapped on the current chart's price scale. It is **not** clamped into the
  containing candle's `low…high` band, not scaled and not rebased ("option 1 — draw as-is"); the raw
  price is what the readout and labels report. On a Binance chart the execution price lies inside its
  own candle's band by construction (the kline aggregates that trade), so this is not a behaviour
  change there. On a Hyperliquid chart the two venues' basis can put a mark just outside the candle
  band — **accepted**, and the settings dialog states it. A price far outside the current price scale
  is painted off-pane and clipped, which is the same rule, not a second one. The candle is resolved
  from the event's `T` trade time and the chart interval; a mark whose candle is outside the loaded
  range is not drawn.
- **No exchange-specific settings or fetches.** The persisted record
  (`minNotionalUsd`, `showLong`, `showShort`, `labelThresholdUsd`) is identical on both exchanges and
  contains no exchange field. The walk reads only `/liquidations/history` (Binance USD-M) and the
  relay only `binance.usdm.btcusdt.liquidations`, so enabling the overlay on a Hyperliquid chart
  adds **no** Hyperliquid kline, context or liquidation request and never a second history fetch.
- **Three data channels, one fixed log scale.** Length, thickness and opacity encode the event's USD
  notional against the **persisted minimum-notional filter**, never against the visible window:

  | Channel | Mapping | Range |
  |---------|---------|-------|
  | Length | `barSpacing × (0.25 + 1.25 × min(1, log10(usd / threshold) / 2))`, centred on the candle | ×0.25 at the threshold → ×1.50 at ≥100× |
  | Thickness | `2 + 2 × min(2, log10(usd / threshold))` CSS px | 2 px at the threshold → 6 px at ≥100× |
  | Opacity | `0.55 + 0.22 × log10(usd / threshold)`, clamped to 100 % | 55 % at the threshold → 99 % at 100× → 100 % above ≈112× |

  The Issue's table rows state both the explicit formulas and a descriptive thickness range
  (`2 → 7 px`). The formulas are authoritative and reach 6 px at their own two-decade cap; the
  module, its tests and the dialog use that resolved range. Do not change the mapping without the
  user's explicit decision.
- **Not style controls.** Because length, thickness and opacity *are* the data, this object MUST NOT
  gain a colour, opacity, width, line-style or fill control — its side pair is the fixed semantic
  long `#EF4444` / short `#22C55E` from `marketSemanticColors.ts`. The only settings are the filter
  threshold, the two side toggles and the label threshold; whole-object visibility is the header
  Indicators toggle (`0xdeck-widget-market-indicators`), not a second `enabled` field.
- **Filters and threshold-keyed history.** One minimum notional (single threshold, default
  `$100,000`, editable and persisted); events **below** it are not drawn and an event exactly at it is
  drawn. Independent long / short visibility toggles. The threshold is also the backend
  `min_notional` floor of every history page. Side toggles and the label threshold persist and repaint
  the existing buffer only: they MUST NOT refetch event history, klines or the viewport. The minimum
  notional follows the threshold-keyed contract, measured against the threshold the **covered pages
  were actually fetched with** (never a historical minimum): **raising** it never refetches and only
  narrows what the existing buffer draws; **lowering** it to a value at or above that fetched
  threshold is also free, because those pages already contain the band; **lowering** it below that
  fetched threshold starts exactly one new walk from the head at the new `min_notional` and re-reads
  the covered range. The raise → pan → lower sequence is the case this wording exists for: raise
  `$100,000 → $250,000` (**0** requests), pan so older pages load at `min_notional=250000`, then lower
  back to `$100,000` — the walk re-reads once so the `[100000, 250000)` band those pages skipped is
  restored. Live events are never filtered by the current threshold; the buffer is a superset and
  paint hides sub-threshold marks, so a raise/lower cycle cannot lose a live event in the band.
- **Hover and pointer target (MUST).** Every mark owns a pointer target of at least
  **10 px in its shorter dimension**, independent of the painted thickness: at the default 1 m zoom a
  mark paints as a sub-pixel tick (≈ 0.2 px wide × 2–3 px tall), so a target bound to the paint would
  only answer within ≈ 2 px of its centre. The visible mark, its encoding and its labels are
  unchanged by the target. Hover shows the exact notional, side, event time, execution price, the
  resolved size class / length / thickness / opacity and the source line `Binance liquidations ·
  drawn at its raw Binance execution price` for **every** mark; the readout is the same panel overlay
  pattern as the price-level and account-fill readouts. Where targets overlap (dense
  candles, adjacent prices) the **nearest** mark's painted rect wins, and an exact tie keeps the last
  drawn (top-most) mark — deterministic, never draw-order-dependent for distinct distances. Outside
  every target the crosshair, the candles and the drawing tools are untouched, and the readout never
  resolves over the price scale. The panel's cheap event-window pre-filter widens the pointer's
  candle by ±2/+3 candles **and** by the target's own reach, converting that reach from bars to
  seconds with the active candle interval (`liquidationEventMarkHitReachBars(barSpacing) ×
  intervalSeconds`, returned as an epoch-ms window by `liquidationEventMarkPrefilterWindowMs`). Every
  term is interval-scaled, so the window is a superset of what the hit test accepts and can never
  discard a mark the target accepts; a bar count used directly as a time offset would widen it by a
  couple of seconds instead of a couple of candles.
- **Labels.** The same hover readout above applies to labelled and unlabelled marks alike. A
  **fixed** persisted label threshold
  (default `$5,000,000`, `0` labels every drawn mark) decides which marks keep a permanent compact
  value label — never "the largest few in view", so panning cannot change which marks are labelled.
  Label placement tries right-above, right-below, left-above and left-below and rejects a slot that
  overlaps its mark, another mark's rect, any candle body, an already-placed label or the plot edge;
  when every slot collides the **label** is dropped, never the mark. Labels are suppressed below a
  6 px bar spacing because a 10 px label cannot be read over narrower candles; hover still covers
  every mark. Label text uses the chart's theme label ink — the muted gray
  (`--muted-foreground`) that `layout.textColor` carries, the colour the chart chrome takes from the
  active theme, never a fixed light gray — at the primitive's own 90 % opacity, so the `cream`
  theme stays legible. That 90 % is the label's own alpha and replaces, rather than multiplies, the
  50 % the axis ticks use, so event labels stay crisper than axis text; collision width is a 6
  px-per-character estimate.
- **History and progressive loading.** History is paged newest-first through the existing keyset
  endpoint (`before` / `before_id` / `min_notional`, limit ≤ 1 000). The walk is tied to the existing
  loaded-candle-window revision, not to a timer: the first page starts at the head, and a window that
  reaches past the covered cursor requests the **next older page only**, then resumes from the cursor
  the server returned. At most one history request is in flight per panel, and consecutive page
  requests of **one walk** are spaced by 250 ms
  (`LIQUIDATION_EVENT_MARKS_HISTORY_MIN_REQUEST_INTERVAL_MS`) — a per-walk spacing against a burst of
  window changes, not a global request rate. Panning inside the loaded coverage — the common case —
  issues **0** requests. Pages are cached by `(before, before_id, limit, min_notional)` for `600 s`,
  bounded to `64` pages with oldest-inserted eviction (the page being shared is protected), so a
  return to an already-read page is also 0. The **head** key (`before` absent) is the one exception:
  it has no keyset below it, so only its in-flight request is shared and a settled head page is never
  reused — a walk that restarts at the live edge reads it exactly once.
- **Prefetch margin (Issue #299 scope item 1): deliberately omitted — recorded scope decision, not
  a cost argument.** Each older page is read only when the loaded candle window reaches the covered
  cursor (`next_before`); there is **no** separate one-screen prefetch margin. The architecture the
  PE fixed for this PR triggers the walk on the loaded-candle-window revision with no separate
  margin, and adding one changes the request counts this PR verifies (exactly one page per newly
  crossed boundary), so it belongs in a follow-up Issue rather than a silent change here. Under
  filtered density a one-screen margin is cheap (figures below): the omission is scope, not cost.
  **Measurement basis.** Every page count, byte and page-span figure measured in the preview comes
  from a backend that still runs pre-#312 code and therefore **ignores `min_notional`**. Its
  1 000-event pages are **unfiltered**-density pages and the figures are **page-bounded**: they
  describe the unfiltered walk and MUST NOT be read as the filtered one. Measured there: a cold walk
  reads **4 pages (≈0.93 MB) at 1m, 14 (≈3.25 MB) at 5m and 28 (≈6.49 MB) at 15m**, with
  ≈7.9 / ≈4.7 / ≈7.6 h per unfiltered page (derived from the measured 1.32 / 2.74 / 8.92 d of
  coverage over 4 / 14 / 28 pages; today's store snapshot implies ≈8.9 / ≈6.3 / ≈7.6 h because it
  grows live). On that density one screen was ≈1 / ≈9 / ≈16 pages — the basis on which earlier
  revisions of this section quoted ≈+25 / +64 / +57 %.
  **With the filter active — derived, not measured.** A read-only query of the canonical store
  (`backend/.liquidations.sqlite3`, `WHERE notional >= 100000 ORDER BY trade_time DESC, id DESC
  LIMIT 1000` — the endpoint's own filter and keyset order) on 2026-12-07T04:14Z spans the newest
  1 000 events **≥ $100 000** over **≈55.8 h**, with cumulative boundaries at **≈95.1 h** and
  **≈355.3 h**. Against the candle windows the browser cold loads actually held
  (32.1 / 66.1 / 213.7 h at 1m / 5m / 15m) the filtered walk needs **≈1 / ≈2 / ≈3 pages**, and one
  filtered page is **≈3 346 / ≈669 / ≈223 bars** of the 500-bar
  presentation (`MARKET_CHART_INITIAL_VISIBLE_BARS`) — **≈6.7 / ≈1.3 / ≈0.45 screens**. A one-screen
  margin (500 bars = ≈8.3 / ≈41.7 / ≈125 h more coverage) costs **≈0 / ≈+1 / ≈0 extra pages**, since
  ≈40.4 / ≈107.8 / ≈338.7 h of required coverage stays inside the same page boundaries —
  **≈0 / ≈+50 / ≈0 %** of that ≈1 / ≈2 / ≈3-page walk, not ≈+25 / +64 / +57 %. At the page-bounded
  ≈232 000 B/page the filtered cold load is ≈0.23 / ≈0.46 / ≈0.70 MB (derived arithmetic). These are
  a store-snapshot proxy, not a browser run: no `min_notional`-enforcing backend is deployed for this
  PR, so the server-side win stays unobservable until #312 ships.
  **Architecture, not cost.** A margin would still not remove the gap: one older candle page is
  `HISTORY_BATCH_BARS` = **500 bars** (exactly one screen), so it buys one candle page of lead and a
  drag that crosses a second boundary outruns it again. The gap is closed instead by the uncapped
  cursor walk above — one page per newly crossed boundary, 250 ms apart within one walk — with no
  misleading state shown while a multi-page extension is still arriving.
- **Retention and honest states.** The marks buffer has its own **40 000-event** bound
  (`LIQUIDATION_EVENT_MARKS_RETENTION_MAX_EVENTS`), decoupled from the Aggregated Liquidations pane's
  20 000. When it is reached, events **farthest from the loaded candle window** are evicted first, so
  a pan inside the loaded range keeps what the user is looking at. States are explicit: covered/idle
  shows no notice; loading older shows no notice; exhaustion stops silently; a failed page is retried
  once, then the non-blocking failure notice appears and every mark already drawn stays. A retention
  truncation stops backfill from the truncated edge — no further page is requested for that walk,
  because another page would only evict what it fetched. It is not the panel's only restart path:
  a new walk starts when the minimum notional is **lowered** below the threshold the covered pages
  were actually fetched with, and also when a **truncated reconnect gap fill** resets the cursor to
  the head. The gap fill keeps its own legacy bound, `AGGREGATED_LIQUIDATIONS_HISTORY_MAX_PAGES`
  pages of `AGGREGATED_LIQUIDATIONS_HISTORY_MAX_LIMIT` = 1 000 events (12 000 events); that cap is
  never the progressive window walk's bound, and when a reconnect gap reaches it the panel resets the walk to
  the head (`BtcPerpetualChartPanel.tsx:3700-3706`) even for a walk a retention truncation had
  stopped — so "terminal" describes backfill from the truncated edge, not every later request.
  Disabling the indicator drops the buffer and the walk state, so re-enabling always starts a fresh
  walk. The truncation notice names the retention bound that actually stopped that walk and is shown
  only while the loaded candle window still reaches **older than the oldest retained event**; a
  window the retained events fully cover shows no notice even though the state stays truncated.
- **Live and dedupe.** The existing shared liquidation relay appends events into the same buffer;
  identity is the relay event id, so a page and a live message draw once. A live event appears
  without refetching klines or resetting the viewport.
- **Performance and redraw lifecycle.** `updateAllViews()` is view-only and rebuilds from the current
  chart state; visible candles are sliced by binary search plus one neighbour each side and events by
  their trade-time window, so per-paint work is bounded by the visible window, never by the loaded
  history or the whole buffer. Transforms are recomputed per paint; no coordinate is cached. One
  `invalidate()` per external change (new event, settings, visibility, attach), no request from a
  render pass, and `detached()` clears every reference. Disabled means zero work: the panel drops the
  buffer and the view paints nothing. The source label is part of that paint: composed from the
  current context on every frame (no stored string, no per-second repaint timer, because it carries no
  age) and painted through the shared pane-label painter, so it costs one `measureText` + one
  `fillText` per frame and adds no geometry, mark or request. Evidence:
  `src/market/liquidationEventMarksSeriesPrimitive.test.ts` (request/draw counting, visible-window
  bound, source label with and without marks), `src/market/liquidationEventMarksLabel.test.ts` (the
  labelling copy and the shared venue tokens) and `e2e/liquidation-event-marks-primitive.spec.ts`
  (real library frames, raw-price geometry, the `LIQ EVT · BINANCE` paint, idle quiescence, pan,
  threshold/toggle repaint, dispose). Hover re-derives the
  visible-bounded geometry per crosshair move behind a reach-aware event-window pre-filter, the same
  accepted bounded cost as the #280 profiles.

## Performance and cost contracts (MUST)

Chart-object cost claims are reviewable only when the counted unit is named. The current inventory,
the measured evidence and the unmeasured risks are in
[CHART-PERFORMANCE-AUDIT.md](./CHART-PERFORMANCE-AUDIT.md); this section is the rule set that
follows from it. These rules constrain *how* chart objects are built and how performance is claimed —
they do not pick an architecture, a worker, a cache or a page cap.

**Name the layer (MUST).** A claim, test or review must say which cost layer it is about:
**(1)** source derivation over candles, **(2)** a native series data update (`setData`/`update`),
**(3)** a primitive view rebuild (`updateAllViews()` geometry), or **(4)** paint (canvas draw calls in
bitmap space, ×DPR). Requests (`requestUpdate()`/`invalidate()`) are a separate axis from painted
frames and MUST NOT be reported as frames. "The formula is O(N)" is not a time claim; "the page took
120 ms" is not evidence about which layer caused it.

**Per-paint work MUST be bounded by what is drawn (MUST).** A renderer, view `update()` or geometry
build MUST NOT walk the loaded candle history on every painted frame. It MUST be bounded either by
the visible window plus its chronological neighbours (the pattern in
[session band geometry](../src/market/sessionVwapBandRenderGeometry.ts), #252, and
[Rolling VWAP band primitive](#rolling-vwap-band-primitive-262-must), #262) or by a bounded model
count (number of drawings, instances, profile rows). Bounding by V is required for *paint* work; it
is NOT a requirement for source derivation that runs once per history page or once per live tick —
full-buffer EMA/RSI/VWAP recomputation is legitimate (see *Not requirements*).

**Transforms are per paint; price-domain state may be incremental (MUST).** Coordinate and logical
conversions (`timeToCoordinate`, `priceToCoordinate`, `logicalToCoordinate`, `coordinateToTime`) MUST
be recomputed during the view rebuild for the current chart state; MUST NOT be cached across paints,
frames, pans or resizes. A stale coordinate cache is a correctness bug, not an optimisation. Price-
domain derived state (EMA recursion, rolling sums, session accumulators, anchor-sliced VWAP) MAY be
maintained incrementally instead of recomputed, but only when it is exact and preserves the seeds,
session boundaries, anchor terms and prepend behaviour below; the incremental result MUST equal the
full recompute, and a counting/equality test MUST ship with it.

**Native series first; a primitive needs evidence (MUST).** Prefer documented native series and
official APIs. Moving native series into a series primitive is justified only by measured per-update
cost, as #262 did for the Rolling VWAP bands (7 → 1 native updates per instance per tick). Object
count alone is not a reason to build a primitive, and a new primitive MUST NOT replace a capability
the official API already provides. When counting cost, count native series per rendered line: one
native series per instance is one O(N) data update per tick in the installed 5.2.x line.

**Inactive objects: no hidden history writes, exact hydration (MUST).** History application MUST NOT
derive or write series data for a chart object that is not rendered in the current panel state
(inactive indicator, disabled/hidden instance), except where that work is required for a rendered
object. Deferring the work MUST NOT leave a renderable object stale: enabling a previously inactive
object MUST hydrate it from the full loaded history before (or atomically with) making it visible, and
from then on live ticks MUST keep it identical to an always-active reference — same seeds, session
boundaries, anchor math and final values. A latest-point live update MUST NEVER be applied to a series
that was not hydrated, and a deferral MUST NOT change the final loaded candles or the saved viewport.
The existing RSI pane creation (`syncRsiPane` → `setRsiPaneHistoryData`) is the hydration reference.
Status at base `6544e96`: not met — see the conformance gap P1 below; the fix is owned by the open
task, not by this rule.

**History and viewport invariants (MUST).** Any change on the history, live or paint path MUST
preserve: the final requested candle count and pages actually honoured; the exact saved viewport
(visible time range plus logical anchors and right offset); the EMA SMA seed and warmup; the RSI
Wilder seed; UTC VWAP session boundaries (day, Monday week, calendar month/quarter/year); the Rolling
VWAP window and `minBars` floor; the Anchored VWAP anchor and anchor-sliced walk; candle order,
dedupe and live-bar final state; every colour, opacity, width, style and default; and the provider
availability metadata (`available_from`, `history_unavailable`) that the notices rely on. Dropping
requested pages, clamping the saved viewport, lowering history caps, disabling defaults or merely
wrapping an unbounded task in a timer are NOT acceptable ways to improve responsiveness.

**Availability provenance (MUST).** Interval support is source data, not UI preference
(`src/market/indicators.ts`). An object that cannot compute or render for the current interval,
history horizon or anchor position MUST show the existing explicit state/notice and MUST NOT render a
silently empty or fabricated result; a context or profile request older than the provider horizon must
surface that provenance. A performance change MUST NOT hide, widen or fake availability.

**Evidence for a performance claim (MUST).** A PR that claims a performance improvement must include:
immutable raw results per cell with script/asset hashes, source SHA, host (CPU model and count), DPR,
viewport and cadence; timing windows anchored after warm-up; matched controls (same candles, same final
N and V, interleaved repeats); counted units named separately (requests, native updates, canvas
fills/clears, long tasks, frame pacing); an explicit statement whether it measured the real application
or an isolated fixture; DPR 1 and DPR 2 pixel identity whenever geometry changes (including alpha
seams); and the installed `lightweight-charts` version. Absolute milliseconds are host-dependent:
targets are assessments, not CI gates, and only counters may gate. Upstream fixes are version-scoped
and a library upgrade is never an unmeasured performance fix.

**Not requirements (explicit).** Nothing here requires or authorises:

- an arbitrary page cap (the current 40-page viewport and preload constants are implementation
  behaviour, not a contract);
- a yield/`setTimeout`/`requestIdleCallback` timer around history application;
- a blanket "no caching" or, conversely, a mandatory cache;
- O(visible) complexity for all indicators — only per-paint work must be V-bounded;
- workers, conflation, decimation, batching or a rewrite of the numerical code;
- a blanket ban on full recomputation for EMA/RSI/session VWAP;
- an automatic Principal Engineer review or a new approval flow.

**Current status at base `6544e96`.** Redraw lifecycle: met for the primitives that ship the counting
tests (see [Series primitive redraw lifecycle](#series-primitive-redraw-lifecycle-must)). Visible-
window paint bounding: met for session VWAP bands, Rolling VWAP bands, the Aggregated Liquidations
overlay (visible time range, #300) and the live liquidation-level profile (visible price band + pane
rows); not yet measured/gated for the anchored VWAP band fill (audit risk R5). Inactive-object
derivation: **not met** (P1). Box visibility for a start that predates loaded history is a product
geometry decision tracked separately; it is a visibility limitation, not a performance contract.

## Feature parity (MUST)

Functionally equivalent chart objects MUST expose the same capabilities and the same interaction vocabulary. Parity is checked against the [capability matrix](#capability-matrix-by-object-type-must) and against existing objects of the same category — not against a new object's own ambition.

1. **Same category ⇒ same capability set.** A new band MUST have per-band color, opacity, width and `Line`/`Dot` like the existing bands; a new line MUST have color, opacity, width and `Line`/`Dot` like the existing lines; a new fill MUST have color + opacity and no width/style. Before adding a control, check how the existing objects of that category expose it and reuse the same control, labels and defaults.
2. **Same interaction vocabulary.** Select, double click to settings, outside click, `Esc`, lock, hide and delete behave as in [Mouse & keyboard interactions](#mouse--keyboard-interactions). A new tool that opens settings only from the header, or that adds a third way to dismiss a dialog, is non-conforming.
3. **Missing capability = conformance gap.** Omitting a capability that the matrix requires is not an intentional exception and MUST NOT be described as one in a PR. Either implement it, or record it in [Known conformance gaps](#known-conformance-gaps) with the owning module and the consequence.
4. **Exception policy.** An exception is allowed only with a recorded technical or functional justification *and* its consequence for the user, e.g. "the band pair shares one width because the primitive draws both lines with a single stroke; consequence: upper and lower band width cannot differ". Justification must be in this document (or an ADR it links to), not only in a PR comment.
5. **Default parity.** Equivalent objects default to equivalent roles (`MARKET_STYLE_DEFAULTS`, `MARKET_STYLE_ROLLING_BAND_SHADES`) except where [Background / fill defaults per object](#appearance--settings) records a deliberate per-object default. Fixed semantic styling stays fixed for every object of that class.

---

## Known conformance gaps

Audit of the current code (base `origin/main` at the time of writing). These are deviations from the rules above, listed as work items — not approved exceptions, and not claims that the standard is already enforced. Re-audit and update this list whenever a chart object's settings change.

| ID | Gap | Where (verified) | User-visible consequence |
|----|-----|------------------|--------------------------|
| P1 | History application derives and writes indicator/instance series even when the object is not rendered (inactive indicator, disabled/hidden instance) | `src/market/applyChartHistorySeries.ts:39-60` writes the candle, 5 EMA and 5 session VWAP levels (21 native `setData` calls) plus every Rolling and Anchored instance, and RSI when its pane exists | Panning back and restoring a deep viewport pay full-series derivation and native updates for objects the user cannot see; measured page and restore cost grows with loaded N — owned by the open history-application task (#264) |

#288 adds no gap: the distance pane uses native series only, exposes the line style plus its own non-style Rolling VWAP window, level and glow settings, and derives its centre with the shared Rolling VWAP calculation for that window instead of a parallel implementation. At base `6544e96` one gap is open: **P1**, the inactive-object derivation contract above, which the open history-application task owns. #194 (Rolling VWAP per-band widths, per-series time-based VWAP styling) and #195 (overlay indicator single-click selection, `hidden` / `enabled` semantics) stay resolved. A gap removed from this table MUST NOT be cited as precedent for a new object. **#292 adds no row to this table:** its fixed side colours, data-encoded geometry and gear-only settings are recorded exceptions (see *Fixed / semantic geometry-less data overlays* and *Liquidation event marks*), and its progressive history with a 40 000-event retention bound is a stated data limit, not a capability gap. **#299 adds no row either:** its deliberately omitted prefetch margin (scope item 1) is a recorded scope decision, with the filtered-store cost derived under *Liquidation event marks → History and progressive loading*, not a missing capability the matrix requires. **#301 adds no row:** the marks became a source-labelled overlay available on both candle exchanges, so they join the data-source labelling table instead of being an exempt single-exchange object, and the accepted raw-price consequence (a Binance price may sit outside a Hyperliquid candle's band) is recorded in their own section rather than as a gap.

---

## Reference components (do not duplicate)

| Concern | Use |
|---------|-----|
| Color + opacity (+ Line/Dot) popover | `src/widgetSettings/ColorOpacityField.tsx`, `src/widgetSettings/colorPickerPalette.ts` |
| Popover/modal dismissal (outside click, `Esc`, no click-through) | `src/components/ui/popover.tsx`, `src/components/ui/dialog.tsx`, `src/lib/dialogOutsideClick.ts` |
| Stroke width select | `src/widgetSettings/LineChartStrokeSelectFields.tsx`, `src/market/lineChartStroke.ts` |
| Object row (hide / lock / settings / delete) | `src/widgetSettings/ChartObjectListRow.tsx` (used by `HeaderIndicatorsMenu.tsx`, `HeaderToolsMenu.tsx`) |
| Palette + role defaults + opacity folding | `src/market/marketStylePalette.ts` |
| Hidden / locked flags | `src/market/chartObjectState.ts` |
| Cross-tool selection & pointer arbitration | `src/market/drawingSelection.ts`, `src/market/drawingPointerArbitration.ts` |
| Overlay indicator single-click selection + feedback | `src/market/overlayIndicatorSelection.ts`, `src/market/overlayIndicatorSelectionHalo.ts` |
| Settings target + hit test + pane double-click | `src/market/chartObjectSettingsTypes.ts`, `chartObjectSettingsHitTest.ts`, `chartObjectSettingsPanePointer.ts` |
| Pane element registry (candle / RSI / liquidations / Rolling VWAP distance) | `src/market/chartPaneRoles.ts`, `src/market/candlePane.ts` |
| Hover cursor mapping | `src/market/drawingCursor.ts` (`resolveDrawingCursor`, `updateDrawingCursor`) |
| Empty-space deselect on non-candle panes | `src/market/drawingPaneDeselect.ts` |
| Keyboard ownership | `src/market/rectangleKeyboardScope.ts` |
| Navigation lock application | `src/market/chartDrawingInteractionMode.ts` |
| Per-tool interactions | `rectangleInteraction.ts`, `lineInteraction.ts`, `fixedRangeVolumeProfileInteraction.ts`, `anchoredVwapDrawingInteraction.ts` |
| Settings dialogs | `src/widgetSettings/LineStyleDialog.tsx`, `RectangleFillStyleDialog.tsx`, `MarketIndicatorStyleDialog.tsx`, `FixedRangeVolumeProfileSettingsDialog.tsx`, `CandleColorsDialog.tsx`, `src/market/RollingVwapSettingsDialog.tsx`, `src/market/RollingVwapDistanceSettingsDialog.tsx`, `src/market/AnchoredVwapSettingsDialog.tsx`, `src/market/AggregatedLiquidationsSettingsDialog.tsx`, `src/market/LiquidationLevelsSettingsDialog.tsx`, `src/market/LiquidationEventMarksSettingsDialog.tsx`, `src/widgetSettings/MarketPositionMarkerSettingsDialog.tsx`, `src/components/ui/dialog.tsx` |
| Dialog width/spacing + non-blackout overlay | `src/widgetSettings/chartSettingsDialogLayout.ts` (`CHART_SETTINGS_DIALOG_CONTENT_CLASS`, `CHART_SETTINGS_DIALOG_OVERLAY_CLASS`, `CHART_SETTINGS_DIALOG_BODY_CLASS`) |
| Dialog draft/diff/sanitize logic | `src/widgetSettings/lineStyleDraft.ts`, `rectangleFillStyleDraft.ts`, `marketIndicatorStyleDraft.ts`, `fixedRangeVolumeProfileSettingsDraft.ts`, `src/market/aggregatedLiquidationsSettingsDraft.ts`, `src/market/liquidationEventMarksSettingsDraft.ts` |
| Global candle appearance preference | `src/market/candleColors.ts`, `src/market/useCandleColors.ts`, `src/AppearanceMenu.tsx`, `src/widgetSettings/CandleColorsDialog.tsx` |
| Redraw-request lifecycle tests (unit: `requestUpdate` calls + canvas draws) | `src/market/sessionVwapBandSeriesPrimitive.test.ts`, `src/market/anchoredVwapBandFillSeriesPrimitive.test.ts`, `src/market/lineSeriesPrimitive.test.ts`, `src/market/rectangleSeriesPrimitive.test.ts`, `src/market/fixedRangeVolumeProfileSeriesPrimitive.test.ts`, `src/market/liquidationEventMarksSeriesPrimitive.test.ts` |
| Live feed sharing (one socket per page, ordered decode, ref-count) | `src/market/liquidationLevelsFeed.ts` (liquidation), `src/market/tpslLevelsFeed.ts` (both trigger-order channels), `src/market/liquidationLevelsStreamClient.ts`, `src/market/liquidationLevelsProtocol.ts` |
| Price-indexed profile geometry + hit test | `src/market/liquidationLevelsIndex.ts`, `src/market/liquidationLevelsProfileGeometry.ts` |
| Profile kinds, labels, storage keys, paint/hit order | `src/market/priceLevelsKind.ts` |
| Shared pane status/source label (one painter, one fit-degradation rule) | `src/market/paneStatusLabel.ts` |
| Painted-frame coverage (real library: rAF + real canvas fills) | [e2e/anchored-vwap-redraw.spec.ts](../e2e/anchored-vwap-redraw.spec.ts), [e2e/vwap-band-fill.spec.ts](../e2e/vwap-band-fill.spec.ts), [e2e/fixtures/anchored-vwap-redraw.ts](../e2e/fixtures/anchored-vwap-redraw.ts), [e2e/fixtures/vwap-band-fill.ts](../e2e/fixtures/vwap-band-fill.ts), [e2e/liquidation-event-marks-primitive.spec.ts](../e2e/liquidation-event-marks-primitive.spec.ts) |
