# Grid feature demos

Twenty live demos, one per feature, each running in the grid guide page that
explains that feature. The site index page (`src/pages/index.astro`) lists them by feature area in the
order a reader meets them (columns, keyboard and selection, sorting and search,
editing and saving, hierarchy, totals, the clipboard) and links to each one.
Each runs on the static site with in-memory rows or an in-file stand-in for an
API.

- One file per demo. The default export is the React island. The page reads
  the same file through a `?raw` import and shows only the lines between
  `// #region excerpt` and `// #endregion` beside the grid, with `// #elide`
  blocks shown as `// …` (see `src/components/grid-page/excerpt.ts`). Mark the
  lines that set up the feature, not the sample rows or the runtime
  boilerplate. A toggle shows the whole file.
- Each demo stages an everyday job (a product catalog, a support inbox), but
  is titled by the feature it shows, in the words people search for.
- They use GridCore (`@nuagrid/grid`) and ColumnPreset
  (`@nuagrid/grid/column-preset`) only, plus `@nuagrid/grid/lookup` for the
  customer picker.
- Built and checked against `@nuagrid/grid` 0.10.1.
- `src/components/grid-page/catalog.ts` records each demo's title, what to
  try, its source file, and the guide page and heading it sits under. The
  guide's Markdown places it with a `<!-- grid-demo: <id> -->` line under that
  heading, and the prose about the feature is the guide's own. The
  `MarkdownContent` override (`src/components/overrides/MarkdownContent.astro`)
  renders `GridDemo.astro` in place of each marker. `GridDemo.astro` imports
  every demo statically, because Astro only hydrates components it can see
  imported, and `CodeAndGrid.astro` lays out the grid with its excerpt and
  styles the `.catalog-demo-toolbar` element several demos render.
- Mount one with `<Demo client:only="react" />`, with
  `src/styles/site.css` (which imports the grid CSS) on the page.

## Demos

| Area | Feature | File | API used |
| --- | --- | --- | --- |
| Columns | Column types | `product-catalog.tsx` | `text`, `select`, `number`, `currency`, `percentage`, `date`, `boolean`, `columnPreset.chrome()`, `inMemoryGridDataSource` with `sortMode: "client"`, `setDisplayTimeZone` |
| Columns | Custom cell rendering | `status-pills.tsx` | `select({ renderCell })` wrapping `defaultContent` |
| Columns | Column resizing | `column-resizing.tsx` | `chrome({ columnSizing: { storageKey } })` |
| Columns | Frozen columns | `frozen-columns.tsx` | `LevelSchema.frozenColumns` per level (2 on reps, 1 on nested accounts), `withRowExpansionColumn`, fixed `width: { min, max }` |
| Keyboard and selection | Selection modes | `selection-modes.tsx` | `CELL_EDITING_GRID`, `CELL_EDITING_NO_SELECTION_GRID`, `ROW_PRIMARY_MASTER_DETAIL`, `ROW_MULTISELECT_LIST`, `useSelectedRowIds`, chrome selection summary |
| Keyboard and selection | Row cursor and activation | `support-inbox.tsx` | `ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION`, `useGridActiveRow`, `runtime.on("rowActivated")` |
| Keyboard and selection | Checkbox selection and bulk actions | `bulk-actions.tsx` | `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`, `level.toggleRowSelection`, `useSelectedRowIds`, `level.applyChanges`, `level.removeRow`, `column({ renderCell })` |
| Sorting and search | Quick filter across columns | `search-filter.tsx` | `filterMode: "client"` + `compileFilter`, `level.data.query.filter.set` |
| Sorting and search | Server-side sorting | `server-sort.tsx` | `restGridDataSource`, `fetchPage({ sort })`, `sourceOwnedRowQuery` |
| Sorting and search | Row grouping | `issue-groups.tsx` | `groupMode: "client"`, `initialGroupBy`, `number({ aggregate: "sum" })`, the preset header menu's grouping verbs, `level.groups.collapseAll/expandAll` |
| Editing and saving | Custom editor | `candidate-ratings.tsx` | `column({ kind, renderCell, compare, width, edit: { editor } })`, `CellEditorProps` (`editStart.typedSeed`, `commit(value, "down")`, `cancel`, `setValue`) |
| Editing and saving | Lookup columns | `customer-lookup.tsx` | `foreignKey`, `CachedValueLookup`, `CachedSearchLookup`, `renderEntry`, `startLoadingValueLookupEntriesForGridRows` |
| Editing and saving | Adding rows | `time-log-drafts.tsx` | `phantomRows: { isBlank }`, `options.allowPhantoms`, REST `commitEach({ insertNode })` + `canAppendRow`, `saved` / `failed` for the insert |
| Editing and saving | Saving edits to a server | `inventory-counts.tsx` | `commitEach({ patchCell })` → `{ values }`, `saved` / `failed`, `timestamp`, `sortable: false` |
| Hierarchy | Tree data | `chart-of-accounts.tsx` | `LevelSchema.tree`, `withTreeColumn`, `filterMode: "client"` + `compileFilter`, `treeMatchContext: "ancestors"`, `level.tree.collapseAll/expandAll` |
| Hierarchy | Master-detail | `orders-and-lines.tsx` | `childLevels`, `children` in the tree, `withRowExpansionColumn`, `runtime.root.childLevels?.expand(makeRowId(...))` |
| Hierarchy | Loading children on demand | `customer-invoices.tsx` | `restGridDataSource` with an `endpoints` factory per level, `ancestors`, `sourceOwnedRowQuery`, preset status band |
| Totals and summary rows | Calculated columns and footer totals | `invoice-lines.tsx` | `runtime.on("saved")`, `level.applyChanges`, in-memory `aggregator` returning `footerRows` |
| Totals and summary rows | Opening and closing rows | `bank-statement.tsx` | `TreeNode.kind: "opening" \| "closing"`, `currency({ colorRule: "signed", strong })`, `readonly: true` |
| Clipboard | Copy and paste | `budget-paste.tsx` | `CELL_EDITING_GRID`, keyboard copy and paste, `chrome()` selection summary, `columnSizing.minWidths`, `GridCopyContextMenu` from `@nuagrid/grid/column-preset` |

Not shown, because GridCore does not have them yet: per-column filter UI, column
reordering and hiding, header groups, pagination or infinite
loading, export, and undo. Virtualization for large row counts is in GridCore
and on by default, but no demo here is large enough to show it.

Each demo was checked in the browser: it renders, and its headline interaction
works. The search narrows the contact list. Server sort reorders on each
header click. Each selection mode switches the grid's behaviour, with range
sums in Spreadsheet and Shift+Arrow row selection in Multi-select list. Edits update the derived amount and the footer. Header sort works. The
tree filter keeps context rows. A failed child load is retried. A rejected
count is marked and shows the server's value. A draft fails, is corrected, then saves. Customer search and
Copy with headers return `customer_id,customer_id_label`. Ticked rows can be
deleted. The inbox preview follows the cursor. Range sums appear and Cmd/Ctrl+V
pastes cells. The rating editor works.

## API gaps

- **Labels for `CachedValueLookup` don't load by themselves.** A `foreignKey`
  column shows raw ids until something calls `loadMissingEntries`. The helper
  for that, `startLoadingValueLookupEntriesForGridRows` from
  `@nuagrid/grid/lookup`, is exported but not documented.
- **Draft rows need three switches.** All three must be set:
  - `phantomRows` on `createGridRuntime`;
  - `options.allowPhantoms: true` on the level;
  - a source whose `write.canAppendRow()` returns true. For REST, that means
    passing `canAppendRow`, which defaults to false.

  If any one is missing, no draft row appears, and nothing reports why.
- **Date and timestamp columns throw until a time zone is published.**
  `setDisplayTimeZone()` must run before the first render. Its `TimeZone`
  argument comes from `deviceTimeZone()` or `parseTimeZone()`, both exported
  from `@nuagrid/grid/column-preset`.
- **Clicking any cell clears the stored row selection** in
  `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`. To add a row to the selection, use
  a checkbox or Shift+Space, not a cell click.
- **Shift-click range selection extends from the row cursor.** It does not
  extend from the last ticked row, so a checkbox that stops `mousedown` cannot
  offer a useful Shift-click.
- **Dev only:** a hot update of a demo module logs "GridRuntime has been
  disposed" from components still subscribed to the old runtime. A full reload
  is clean.

## Where the docs and code disagree

- **ColumnPreset columns are editable by default.** `edit` defaults to
  `"default"`. The docs write `edit: "default"` everywhere, which reads as
  opt-in, and never state the default. A read-only column needs
  `edit: "none"`.
- **The keyboard config shape differs.** The interaction docs show the
  keyboard config without its real shape: presets use
  `activeCell.keyboard.arrows: { tabular, cards }`, and the docs never
  mention `presentation: "cards"`.
- **`selectedRows.keyboard` is not always present.** The docs show it as
  part of `SelectedRowsConfig`. `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`
  omits it, and Shift+Space still toggles there.
