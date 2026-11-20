---
"@nuagrid/grid": minor
---

`@nuagrid/grid` no longer needs Tailwind or Sapporta's theme. Import
`@nuagrid/grid/index.css` and the grid is styled in any React app (breaking for
apps that restyled it):

- The stylesheet is plain CSS. It has no Tailwind `@source` hint, and the grid's
  components carry no Tailwind classes, so an app's Tailwind pipeline no longer
  needs to scan the package.
- Every rule sits in a cascade layer, `nuagrid` (with `nuagrid.theme`,
  `nuagrid.parts`, and `nuagrid.grid` inside it). An app's unlayered CSS
  overrides any grid rule, whatever the selector's specificity.
- The grid reads `--nua-*` theme tokens instead of `--sap-*` tokens. Each has a
  default in `index.css`, with a dark set that follows `prefers-color-scheme`,
  and `[data-theme="dark"]` or `.dark` (`[data-theme="light"]` or `.light` for
  the light set).
- The app-tunable `--sap-grid-*` values are now tokens: `--nua-cell-padding`,
  `--nua-header-font-weight`, `--nua-header-letter-spacing`,
  `--nua-header-cell-padding`, `--nua-row-header-column-width`,
  `--nua-nested-row-header-column-width`, `--nua-nested-cell-min-height`,
  `--nua-nested-indent`, `--nua-nested-indent-deep`, and `--nua-tree-indent`.
- The per-level variables `--grid-*` are renamed `--nua-grid-*`, for example
  `--grid-background` to `--nua-grid-background` and `--grid-template-columns`
  to `--nua-grid-template-columns`.
- `chrome()` no longer adds the class `sapporta-table-grid` to each level. Pass
  a class of your own with `chrome({ levelClassName })`.

`@sapporta/frontend/index.css` sets the `--nua-*` tokens from the `--sap-*`
tokens, so Sapporta's grids look as before and follow its dark theme. TGrid and
the report grid pass `sapporta-table-grid` through `levelClassName`. The card
variables Sapporta reads itself are renamed: `--grid-card-background`,
`--grid-cards-row-gap`, `--grid-card-separator`, and
`--grid-card-numeric-width` are now `--sap-card-background`,
`--sap-cards-row-gap`, `--sap-card-separator`, and `--sap-card-numeric-width`.
