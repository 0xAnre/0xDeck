# Widget Guide

How to add or customize widgets in 0xDeck. **Normative rules:** [WIDGET-STANDARD.md](./WIDGET-STANDARD.md). **Starter copy-paste:** [../templates/widget/README.md](../templates/widget/README.md). Shell, grid, and themes: [THEME-GUIDE.md](./THEME-GUIDE.md). Backend API: [../backend/README.md](../backend/README.md).

0xDeck is widget-native: start from [templates/widget/](../templates/widget/) or built-in panels, then add your own **reusable** market research widgets.

**Scope:** Widget **body** only — table, chart, KPI content. The shell (title bar, header dropdowns, close, resize) lives in `App.tsx` as a shadcn `Card` and is shared by all widgets.

---

## Reusable widget model

A widget is reusable in three ways:

| Concept | What it means |
|---------|----------------|
| **Template** | One entry in `WIDGET_REGISTRY` (`src/widgets/registry/definitions.tsx`) |
| **Instance** | Each add from the Widgets menu → unique id (`chart-a1b2c3`), own settings and grid slot |
| **Portable** | Body + libs from another project; wire via one registry entry + `*Panel.tsx` |

Example: **Market Times** — session logic in `src/lib/marketSessions.ts`, body in `MarketTimesPanel.tsx`, no backend required.

Rules:

- Register the template once in the registry; users can add as many instances as they need
- Key per-instance state by `panelId` (dataset, range, KPI config) unless `stateScope` is `workspace`
- Do not duplicate shell chrome in widget bodies
- Prefer shadcn semantic tokens over hardcoded colors when porting CSS

---

## Anatomy

| Layer | File | Responsibility |
|-------|------|----------------|
| Shell | `src/App.tsx` | shadcn `Card` — title, header dropdowns, close, drag/resize |
| Registry | `src/widgets/registry/` | `WidgetDefinition` — component, layout, header fields, data metadata |
| Body | `src/*Panel.tsx` | Widget-specific UI + data hooks |

```
┌─ CardHeader ──────────────────────────────────────┐
│  Chart 2   [Dataset ▾] [Range ▾]               ×  │
├─ CardContent ─────────────────────────────────────┤
│  … widget content …                               │
└───────────────────────────────────────────────────┘
```

Data widgets show compact dropdowns in the panel header (`PanelHeaderControls`). `HeaderSelect` covers dataset, time range, metric, and aggregation. `HeaderColumnsSelect` covers table columns.

---

## Widget instances

- `WIDGET_REGISTRY` in `src/widgets/registry/definitions.tsx`
- `panels.ts` derives `PANEL_CATALOG` and instance helpers from the registry
- Each added widget gets a **unique instance id** (`chart-a1b2c3`) via `createPanelInstance()`
- **Widgets** menu → pick type → **adds** a new instance (`WidgetSelect` reads the registry)
- Panel **X** → removes that instance
- Layout `i` field = instance id

---

## Add a new widget

Follow [WIDGET-STANDARD.md](./WIDGET-STANDARD.md), then:

1. Copy [templates/widget/WidgetPanel.tsx](../templates/widget/WidgetPanel.tsx) into `src/` (or author your own body).
2. Add one `WidgetDefinition` in `src/widgets/registry/definitions.tsx`.

### 1. Register in `definitions.tsx`

```tsx
{
  id: 'mywidget',
  title: 'My Widget',
  description: 'Optional subtitle',
  component: MyWidgetPanel,
  grid: { x: 0, y: 0, w: 6, h: 6, minW: 6, minH: 6 },
  headerSettings: {
    dataset: true,
    timeRange: true,
    columns: false,
    metric: false,
    aggregation: false,
  },
  stateScope: 'instance',
  data: { kind: 'rest', queries: ['preview'] },
},
```

- `minW` × `minH` — minimum size **and** default open size
- lg grid: 36 columns, `rowHeight` 11px → height ≈ `h × 11px`
- `data.kind: 'none'` when the widget has no backend queries; use `rest` with `preview` | `series` | `schema` | `kpi` | `candles` for metadata only
- Live data: `stream` (`channel`) or `query-and-stream` (`queries` + `channel` / `channels`) — **BTC Perp** (`btc-perpetual-chart`) uses `query-and-stream` with REST candles and per-interval WebSocket channels (see [WIDGET-STANDARD](./WIDGET-STANDARD.md))
- Market widgets can set `headerSettings.interval`, `indicators`, and `tools`; register values via `useMarketWidgetSettings` in the panel body
- `widgetHasHeaderControls(definition)` in the registry drives header chrome (dataset, time range, columns, metric, aggregation, interval, indicators, **tools**) — no separate configurable set

### 2. Create panel component

```tsx
import type { WidgetInstanceProps } from '@/widgets/registry/types'

export function MyWidgetPanel({ panelId, headerSettings }: WidgetInstanceProps) {
  useParquetWidgetSettings({ headerSettings, panelId, /* … */ })
  // …
}
```

`App.tsx` renders `definition.component` with `panelId` and `headerSettings` from the registry.

### 3. Widget picker

`WidgetSelect.tsx` lists `WIDGET_REGISTRY` — new entries appear automatically.

---

## Data contract

Shared types live in `src/widgets/data/types.ts`:

- **Query names** — `WidgetDataQuerySource` (`preview`, `series`, `schema`, `kpi`, `candles`) appear in each widget’s registry `data` metadata (`definitions.tsx`).
- **Result types** — `WidgetQueryResultMap` links each query name to the matching type in `src/api/types.ts`; use `WidgetQueryResult<'preview'>` (and so on) in ready payloads.
- **Hook state** — `ParquetDataState`, `ParquetCatalogState`, and `KpiCardState` are `WidgetDataState<TReady>` with the same ready fields as before (`dataset`, `preview`, `series`, `kpi`, …). Use `isWidgetDataReady()` or the existing `isParquetReady()` / `isKpiCardReady()` guards.

Registry metadata does **not** run queries in this stage — existing hooks still fetch via `api/client.ts`.

### Data widget UI states

Parquet-backed panels use `WidgetDataStateView` (`src/widgets/components/WidgetDataStateView.tsx`) for every non-`ready` status (`loading`, `offline`, `no-folder`, `empty`, `error`). Pass an optional `loadingFallback` to keep a widget-specific skeleton; otherwise a simple shared loading placeholder is shown. **Ready** chart/table/KPI/dashboard/reports content stays in each panel component. Notes and Market Times do not use this boundary — they have no backend dataset.

### WebSocket stream foundation

Registry `data` kinds `stream` and `query-and-stream` carry `channel` or `channels` for live feeds. Shared transport lives in `src/widgets/stream/` (`WidgetStreamClient`, message types). The client connects to same-origin `/api/ws/{channel}` (Vite proxies WebSocket to the backend on port 57342).

Subscribe with `subscribeWidgetStream(channel, handlers)` from `@/widgets/stream/sharedClient`, **not** with a fresh `WidgetStreamClient` per widget: the channel name is the subscription identity, so a ref-counted hub (`src/lib/streamSubscriptionRegistry.ts`) keeps exactly one socket per channel while any panel needs it, fans messages and connection state out to every subscriber, and closes it with the last unsubscribe (Issue #238 measured two panels dialing two identical sockets). Use `WidgetStreamClient` directly only for a deliberately unshared connection.

Identical reads are shared too: `createRequestCache` (`src/lib/requestCache.ts`) joins in-flight requests and reuses a settled response for a short TTL, which is what the market klines/context/history, liquidation page and bucket clients use. A widget that would otherwise re-request the same payload on a remount or a sibling panel should route through the same helper.

**BTC Perpetual** is the built-in live widget: it loads history via REST (`candles` query → `/api/market/binance/usdm/btcusdt/klines` and VWAP context routes) and subscribes to `binance.usdm.btcusdt.kline.{interval}` for candle updates. Parquet-backed widgets continue to use REST hooks only.

---

## Wire Parquet / live data

### Settings pattern

1. `ParquetDataProvider` in `App.tsx` — global dataset catalog
2. `useWidgetParquetData(panelId)` or `useKpiCardData(panelId)` — per-instance data
3. `useParquetWidgetSettings({ headerSettings, ... })` — register header fields for this instance
4. `PanelHeaderControls` — renders fields when `headerSettings` has any flag set

| Setting | Used by |
|---------|---------|
| Dataset | Table, Chart, KPI, Dashboard, Reports |
| Time range | Table, Chart, KPI, Dashboard, Reports |
| Columns | Table |
| Metric | KPI |
| Aggregation | KPI |

Header controls:

- `HeaderSelect` — dataset, time range (`15m | 1h | 6h | 24h | 7d | All`), metric, aggregation
- `HeaderColumnsSelect` — table columns

### Data journey (recommended)

1. **Data source** → set Parquet folder
2. Registry refreshes automatically
3. Add a widget
4. Use the dropdowns in that widget's header
5. Choose dataset, range, and widget-specific fields

### Formatting

| Helper | Use |
|--------|-----|
| `formatTime.ts` | Epoch ms/s → `HH:mm`, `MM/DD HH:mm:ss` |
| `formatCellValue.ts` | Table cells, long id truncation |
| `formatKpi.ts` | KPI value, caption, change % |

---

## Built-in widgets

| Widget | id | Data hook | Header fields |
|--------|------|-----------|------------------|
| Notes | `notes` | `notesStorage` | — |
| Market Times | `market-times` | `marketSessions` lib | — |
| Data Table | `data-table` | `useWidgetParquetData` | dataset, range, columns |
| Chart | `chart` | `useWidgetParquetData` | dataset, range |
| KPI Card | `kpi-card` | `useKpiCardData` | dataset, range, metric, aggregation |
| Dashboard | `dashboard` | `useWidgetParquetData` | dataset, range |
| Reports | `reports` | `useWidgetParquetData` | dataset, range |
| BTC Perp | `btc-perpetual-chart` | `BtcPerpetualChartPanel` (REST + `WidgetStreamClient`) | exchange, interval, indicators, tools (panel header shows no static title — `hideHeaderTitle`) |
| 3D Liquidations | `3d-liquidations` | `Liquidations3DPanel` (REST + `subscribeWidgetStream`; lazy `src/liquidations3d/` scene) | — (the body toolbar owns timeframe/stage/layout/replay/tune: `1m`/`5m`/`15m`/`1h`/`4h`, so the shared interval dropdown is not enabled) |

BTC Perp tools (when `headerSettings.tools` is true): Fixed Range Volume Profile, Rectangle / Box, Line — instances persist per `panelId` (`0xdeck-widget-fixed-range-vp-instances`, `0xdeck-widget-rectangle-instances`, `0xdeck-widget-line-instances`). Rolling VWAP overlay instances (settings embedded per instance) persist under `0xdeck-widget-rolling-vwap-instances`; `0xdeck-widget-rolling-vwap-settings` is legacy migration input only. See [README BTC Perpetual](../README.md#btc-perpetual-widget).

### 3D Liquidations

`3d-liquidations` is a separate widget, not a BTC Perp mode. One real liquidation event is one ball: the relay event `id` is its identity, `notional` is its USD size (radius ∝ ∛notional, normalised per candle) and `price` is its real forced-order execution price, which the ball hangs at. Long liquidations (forced SELL) are red, short liquidations (forced BUY) are green. Candles are the real Binance USD-M `BTCUSDT` OHLC the BTC Perp chart already loads; the widget never derives a candle or a price path from liquidations.

- Data: `/klines` + `/klines/history` + the shared `binance.usdm.btcusdt.kline.{1m,5m,15m,1h,4h}` channel, and the `binance.usdm.btcusdt.liquidations` relay channel + raw-event history walk. Nothing new on the backend; `1m` was already served by both.
- Scope: only the events this backend recorded/imported (Binance USD-M `BTCUSDT` forceOrder); that is not “all Binance liquidations” and collector gaps are not backfilled. No **source-side** side or notional filter exists — ingestion keeps every valid parsed event, so tiny and huge notionals are both balls; the optional per-panel **display filter** below only hides bubbles on screen and never changes the retained buffer or asks the API again.
- Camera: plain wheel (or the toolbar `−` / `+`) zooms the orthographic camera, so the **visible candle count is adjustable** — roughly 8–12 at the default framing depending on the panel size (8 is the home-layout slot count, not a cap: every in-frame loaded candle is drawn), fewer when zoomed in, more of the loaded history when zoomed out; horizontal or Shift+wheel keeps scrolling history and a zoom never reloads or re-walks the retained events. **Every loaded candle whose geometry intersects the canvas is drawn** — there is no candle-count cap; the instanced ball capacity grows to the visible window and crowded frames lower physics detail only.
- Counts the panel shows separately: `visible` candles (whatever the camera frames — 8 is only the home-layout slot count, and every in-frame loaded candle is drawn), `drawn` balls this frame, `retained` events in the buffer, `held` (retained but over the 96/candle draw cap), `evicted` (oldest dropped past the 20,000-event cap, counted cumulatively and removed from the scene too) and `loaded` (unique events ingested this generation). The history walk is additionally capped at 12 pages × 1,000 events and says so when it truncates.
- History states: a page-capped event walk, the provider candle floor, "no events recorded", a capped reconnect gap fill and the per-candle draw cap each have their own notice; a failed read is an error, never an empty chart.
- Display filter: per instance, a minimum USD notional (strictly greater) and Both/Long/Short. Bubbles only — candles, the retained buffer, fetching and replay data are unaffected, so clearing it restores retained bubbles instantly; the 96/candle draw cap counts eligible events only. Persisted in the existing per-instance settings keys.
- Replay: recorded events by execution time against final OHLC (disclosed in the footer). No intra-candle path is fabricated.
- Bounds: no candle-count cap (the camera and the loaded history decide the visible set, up to what the padded frame intersects); 96 drawn balls per candle with held-but-undrawn events counted in the notice; the exact event buffer is retained separately, and instance capacity grows on demand to the visible balls.
- Lifecycle: the three.js chunk is lazy; the render loop and physics pause off screen or on a hidden tab; `dispose()` releases listeners, GPU resources and the WebGL context.
- Persistence: `0xdeck-widget-liquidations3d-*` per panel instance only.

### KPI aggregations

`Last | Avg | Sum | Min | Max | Count | Change %` — computed server-side via `GET /api/datasets/{name}/kpi`.

---

## Semantic colors

| Token / class | Meaning |
|---------------|---------|
| `text-foreground` | Primary data |
| `text-muted-foreground` | Labels, secondary text |
| `text-bid` / `text-ask` | Buy / sell side |
| `text-up` / `text-down` | Positive / negative change |
| `text-long` / `text-short` | Position side |

Typography: Inter (theme default), `text-xs`, `tabular-nums` for numbers.

---

## Checklist

- [ ] Entry in `WIDGET_REGISTRY` with `grid.minW` / `grid.minH` and `headerSettings`
- [ ] Panel component accepts `WidgetInstanceProps`
- [ ] shadcn components; no hardcoded colors
- [ ] Per-widget state keyed by `panelId` (instance id) when `stateScope: 'instance'`
- [ ] No widget-specific shell chrome in `App.tsx`
