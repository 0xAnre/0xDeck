# Theme Guide

How themes and the terminal shell work in 0xDeck. Widget content rules: [WIDGET-GUIDE.md](./WIDGET-GUIDE.md).

Themes are **color-only palettes** built on [shadcn/ui](https://ui.shadcn.com) CSS variables (OKLCH). Layout, spacing, typography, and component structure stay fixed across themes.

---

## Source files

| File | Role |
|------|------|
| `src/index.css` | shadcn theme token blocks per `[data-theme='…']` |
| `src/App.css` | `react-grid-layout` resize overrides only |
| `src/themeStorage.ts` | Theme IDs, labels, localStorage |
| `src/ThemeSelect.tsx` | Header theme dropdown |
| `components.json` | shadcn project config |
| `index.html` | Initial `data-theme` on `<html>` |

Theme is applied via `document.documentElement.dataset.theme`. Every built-in palette except `cream` is dark: `applyTheme` also adds the shadcn `.dark` class for them (driving every `dark:` variant) and sets the native `color-scheme` to `dark`. `cream` is light, so it removes `.dark` and sets `color-scheme: light`; switching back re-adds both. Default: `neutral`. Unknown saved theme ids fall back to `neutral`.

---

## Built-in themes

| ID | Label | shadcn preset |
|----|-------|---------------|
| `neutral` | Neutral | `b1D0dv86` |
| `stone` | Stone | `bKZTOaNk` |
| `mauve` | Mauve | `b6ZjlcKFk` |
| `taupe` | Taupe | `blTaKtCok` |
| `olive` | Olive | `b6t6ENHec` |
| `black` | Black | Neutral-derived custom palette (`#000000` background) |
| `cream` | Cream | Warm light palette; workspace canvas, panel/card shell and chart canvas `#FDF6E3` (only light theme) |

### Light vs dark palettes

A theme is either dark or light, and `THEME_APPEARANCES` in `src/themeStorage.ts` records which. A light palette must define its own *dark* text, borders, muted text and focus ring, because on a light canvas the dark themes' low-alpha white hairlines and near-white market tokens disappear. It must also keep buy/sell/up/down distinguishable as readable colors, and provide chart tokens that stay legible as lines on light surfaces. `dark:` utility branches only apply to dark themes; a light theme gets shadcn's base (light) branch.

### Core variables

| Variable | Typical use |
|----------|-------------|
| `--background` / `--foreground` | Page and primary text |
| `--card` / `--card-foreground` | Panel surfaces |
| `--popover` | Dropdowns, menus |
| `--muted` / `--muted-foreground` | Secondary text; `--muted-foreground` is also the BTC Perp chart's axis and value-scale label gray, painted at 50 % opacity |
| `--border` / `--input` / `--ring` | Borders and focus |
| `--bid`, `--ask`, `--up`, `--down`, `--long`, `--short` | Market semantics |
| `--chart-glow` | Chart placeholder gradient |
| `--chart-background` | Chart canvas/pane background (`transparent` by default so the card shows through; Cream paints `#FDF6E3`, matching its workspace canvas) |

Full token blocks: `src/index.css`.

---

## Add a new theme

### 1. Get preset colors

Create a preset at [ui.shadcn.com/create](https://ui.shadcn.com/create), then extract the `.dark` block:

```bash
npx shadcn@latest preset decode <code>
```

### 2. Add CSS block in `src/index.css`

```css
[data-theme='my-theme'] {
  --background: oklch(...);
  --foreground: oklch(...);
  /* copy full token set from an existing theme and adjust colors only */
}
```

Include market tokens (`--bid`, `--ask`, etc.) and `--chart-glow`.

### 3. Register in `src/themeStorage.ts`

```ts
export const THEMES = ['neutral', 'stone', 'mauve', 'taupe', 'olive', 'black', 'my-theme'] as const

export const THEME_LABELS: Record<Theme, string> = {
  // ...
  'my-theme': 'My Theme',
}

export const THEME_APPEARANCES: Record<Theme, ThemeAppearance> = {
  // every existing dark theme stays 'dark'
  'my-theme': 'light', // 'light' removes `.dark` and sets color-scheme: light
}
```

`ThemeSelect` picks up `THEMES` automatically.

### 4. Keep shell fixed

Do not change spacing, font sizes, radius, or layout per theme. Themes change color tokens only.

---

## Shell & grid (theme-independent)

| Topic | Value |
|-------|-------|
| Grid | `react-grid-layout` v2 |
| Breakpoints | lg 36 cols / md 24 / sm 12 |
| Row height | 11px |
| Overlap | Enabled — last dragged panel on top |
| Layout storage | `localStorage` key `0xdeck-workspace` (one lg layout per workspace; only `lg` is persisted) |
| Resize | 8 invisible handles (edges + corners) |
| Workspace scroll | Outer `main.workspace-scroller` (`App.tsx`) scrolls when panels extend below the viewport |
| Scrollbars | Hidden for `.workspace-scroller` and `.panel-body` (`App.css`); regions remain scrollable |
| Screen shortcuts | `m` then `1`–`9` jumps to workspace screens 1–9 (`screenNavigationShortcuts.ts`) |
| Screen Lock | Header toggle (`App.tsx`, in-memory) pins the workspace to the active screen; `m` + `1`–`9` still jumps, resize re-aligns |

---

## Design rules

1. **No hardcoded colors in widgets** — use shadcn/Tailwind semantic tokens (`text-up`, `text-bid`, `bg-card`, …)
2. **One shell for all widgets** — shadcn `Card` panel chrome in `App.tsx`
3. **Color palettes only** — no per-theme layout overrides
4. **Tabular nums** — trading data stays aligned
