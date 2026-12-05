// The landing page's theming demo: a row of theme buttons, the grid in that
// theme, and the CSS the theme sets. The grid and the CSS are the demo and
// code panes of the DemoSwap around it, so the CSS shows only on request. A theme is `--nua-*` custom properties
// (and the grid's own data-theme marker for its dark set) on an element
// around the grid, plus, for some, a few plain rules that override the
// grid's layered CSS. That is exactly what an application writes.
import { useState, type CSSProperties, type JSX } from "react";
import HeroGrid from "./hero-grid";
import BrandLedger from "./brand-ledger";

type Theme = {
  id: string;
  label: string;
  scheme: "light" | "dark";
  fontFamily?: string;
  tokens: Record<string, string>;
  /** Plain CSS beyond the tokens, written against `.my-grid`. */
  rules?: string;
  /** The grid this theme dresses; most themes reuse the hero grid. */
  Grid?: () => JSX.Element | null;
};

const themes: Theme[] = [
  { id: "default", label: "Default", scheme: "light", tokens: {} },
  { id: "dark", label: "Dark", scheme: "dark", tokens: {} },
  {
    // A made-up private bank: ivory paper, forest-green ink, a brass accent,
    // a serif face, and roomy rows. It renders its own ledger grid (with the
    // bank's app chrome around it) so it reads as a different product.
    id: "brand",
    label: "Brand: Fernbank",
    scheme: "light",
    fontFamily: `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`,
    tokens: {
      "--nua-surface": "#fbf8f1",
      "--nua-fg": "#1d2b24",
      "--nua-fg-muted": "#7a6f55",
      "--nua-fg-subtle": "#a99f86",
      "--nua-border": "#e7dfcc",
      "--nua-border-soft": "#efe8d8",
      "--nua-border-strong": "#d8cdb2",
      "--nua-row-hover": "#f4eee0",
      "--nua-cell-hover": "rgb(182 138 49 / 0.08)",
      "--nua-selection": "#e9efe2",
      "--nua-accent": "#a8802f",
      "--nua-focus-ring": "rgb(168 128 47 / 0.45)",
      "--nua-positive": "#2c7a4f",
      "--nua-negative": "#a3392c",
      "--nua-font-mono": `"Iowan Old Style", Palatino, Georgia, serif`,
      "--nua-font-size": "15px",
      "--nua-font-size-data": "14px",
      "--nua-font-size-label": "11px",
      "--nua-header-font-weight": "600",
      "--nua-header-letter-spacing": "0.12em",
      "--nua-row-height": "46px",
      "--nua-header-height": "38px",
      "--nua-cell-padding": "0 16px",
      "--nua-header-cell-padding": "0 16px",
    },
    Grid: BrandLedger,
  },
  {
    // An everyday office spreadsheet: system sans, gridlines on every cell,
    // a grey header band in sentence case, blue cursor box, dense rows.
    id: "compact",
    label: "Compact sheet",
    scheme: "light",
    fontFamily: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`,
    tokens: {
      "--nua-surface": "#ffffff",
      "--nua-fg": "#202124",
      "--nua-fg-muted": "#5f6368",
      "--nua-fg-subtle": "#80868b",
      "--nua-border": "#dadce0",
      "--nua-border-soft": "#e3e5e8",
      "--nua-border-strong": "#c4c7cc",
      "--nua-row-hover": "#f8f9fa",
      "--nua-cell-hover": "rgb(160 174 175 / 0.08)",
      "--nua-selection": "#e8f0fe",
      "--nua-accent": "#1a73e8",
      "--nua-focus-ring": "rgb(26 115 232 / 0.4)",
      "--nua-radius-sm": "2px",
      "--nua-font-size": "12px",
      "--nua-font-size-data": "12px",
      "--nua-font-size-label": "12px",
      "--nua-header-font-weight": "500",
      "--nua-header-letter-spacing": "0",
      "--nua-row-height": "24px",
      "--nua-header-height": "26px",
      "--nua-cell-padding": "0 6px",
      "--nua-header-cell-padding": "0 6px",
    },
    rules: `.my-grid [role="grid"] {
  --nua-grid-header-background: #f1f3f4;
  --nua-grid-header-color: #3c4043;
  --nua-grid-header-border-block-end: 1px solid #c4c7cc;
  --nua-grid-cell-border-inline-end: 1px solid #e3e5e8;
  --nua-grid-row-border-block-end: 1px solid #e3e5e8;
  --nua-grid-cell-focus-ring-width: 2px;
  --nua-grid-cell-active-focus-ring-color: #1a73e8;
  --nua-grid-cell-active-focus-background: transparent;
}
.my-grid [data-grid-part="header-cell"] > [data-grid-part="cell-content"] {
  text-transform: none;
}
.my-grid .hero-pill {
  border-radius: 2px;
}`,
  },
  {
    // A green-phosphor terminal: monospace everywhere, pure black, amber
    // headers, dashed rules, a boxed cursor, and pills printed as [tags].
    id: "terminal",
    label: "Terminal",
    scheme: "dark",
    fontFamily: `"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace`,
    tokens: {
      "--nua-surface": "#050805",
      "--nua-fg": "#9df5b3",
      "--nua-fg-muted": "#5fa877",
      "--nua-fg-subtle": "#3f7a52",
      "--nua-border": "#1d3324",
      "--nua-border-soft": "#15261a",
      "--nua-border-strong": "#2c4d36",
      "--nua-row-hover": "#0d1a10",
      "--nua-cell-hover": "rgb(100 201 141 / 0.08)",
      "--nua-selection": "#123a1d",
      "--nua-accent": "#39ff7a",
      "--nua-focus-ring": "rgb(57 255 122 / 0.5)",
      "--nua-positive": "#39ff7a",
      "--nua-negative": "#ff6b5e",
      "--nua-radius-sm": "0",
      "--nua-radius-lg": "0",
      "--nua-font-mono": `"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace`,
      "--nua-font-size": "12.5px",
      "--nua-font-size-data": "12.5px",
      "--nua-font-size-label": "11.5px",
      "--nua-header-font-weight": "700",
      "--nua-header-letter-spacing": "0.08em",
      "--nua-row-height": "28px",
      "--nua-header-height": "30px",
    },
    rules: `.my-grid [role="grid"] {
  --nua-grid-header-color: #ffb547;
  --nua-grid-header-border-block-end: 1px dashed #2c4d36;
  --nua-grid-row-border-block-end: 1px dashed #15261a;
  --nua-grid-cell-focus-ring-width: 1px;
  --nua-grid-cell-active-focus-ring-color: #39ff7a;
  text-shadow: 0 0 6px rgb(57 255 122 / 0.35);
}
.my-grid .hero-pill {
  display: inline-flex;
  padding: 0;
  border-radius: 0;
  background: none;
  white-space: nowrap;
}
.my-grid .hero-pill::before { content: "["; }
.my-grid .hero-pill::after { content: "]"; }
.my-grid .hero-stars { color: #ffb547; }`,
  },
];

function cssFor(theme: Theme): string {
  const entries = Object.entries(theme.tokens);
  if (entries.length === 0) {
    return theme.scheme === "dark"
      ? `/* The grid's own dark set */\ndocument.documentElement.dataset.theme = "dark";`
      : `/* No overrides: the grid's default tokens */`;
  }
  const selector =
    theme.scheme === "dark" ? `[data-theme="dark"] .my-grid` : `.my-grid`;
  const lines = entries.map(([k, v]) => `  ${k}: ${v};`);
  if (theme.fontFamily) lines.unshift(`  font-family: ${theme.fontFamily};`);
  const body = lines.join("\n");
  const tokens = `${selector} {\n${body}\n}`;
  return theme.rules ? `${tokens}\n\n${theme.rules}` : tokens;
}

export default function ThemePlayground() {
  const [themeId, setThemeId] = useState("brand");
  const theme = themes.find((t) => t.id === themeId) ?? themes[0];
  const Grid = theme.Grid ?? HeroGrid;
  // The panel shows rules against `.my-grid`; the page scopes them to this
  // theme's stage so they never leak onto the other demos.
  const scopedRules = theme.rules?.replaceAll(
    ".my-grid",
    `.theme-play__stage[data-look="${theme.id}"]`,
  );

  return (
    <div className="theme-play">
      <div className="demo__toolbar" role="group" aria-label="Theme">
        {themes.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === themeId}
            onClick={() => setThemeId(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        className="theme-play__stage"
        data-pane="demo"
        data-theme={theme.scheme}
        data-look={theme.id}
        style={
          {
            ...theme.tokens,
            ...(theme.fontFamily ? { fontFamily: theme.fontFamily } : {}),
          } as CSSProperties
        }
      >
        {scopedRules && <style>{scopedRules}</style>}
        <Grid />
      </div>
      <pre className="theme-play__css" data-pane="code">
        <code>{cssFor(theme)}</code>
      </pre>
    </div>
  );
}
