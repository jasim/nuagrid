---
title: "Copying grid data"
description:
  "Control copied columns, headers, labeled values, and asynchronous clipboard
  values."
---

The clipboard functions are exported from `@nuagrid/grid`. This guide covers
the copy behavior every grid built on GridCore shares.

A grid gets a right-click copy menu when it wraps the rendered levels in
`GridCopyContextMenu`, which is exported from `@nuagrid/grid/column-preset`.
An application that wants its own menu builds it on `prepareGridCopyTarget`
and `serializeGridCopyTargetToCsv`; see the
[Clipboard API](/reference/clipboard/).

The menu has two commands:

- `Copy` copies the active cell or selected cell range as CSV text.
- `Copy with headers` adds a header row before the CSV values.

The selection is the cell-grid selection. A single active cell copies one cell.
A range copies the rectangular range between the selection anchor and head. Row
selection is separate and stays available for row operations such as delete,
export, bulk edit, or opening a side panel.

## Keyboard Copy and Paste

In a cell grid, the keyboard copies and pastes cells while the grid itself has
focus. No wrapper is needed; every `GridLevel` in a cell grid handles both keys.

<!-- grid-demo: copy-paste -->

Cmd+C on macOS, or Ctrl+C elsewhere, copies the selected range, or the active
cell when no range is selected. The browser's Edit > Copy menu item does the
same. The text is tab-separated, one line per row, each ending with a line
break as Excel writes it, so a spreadsheet such as Excel or Google Sheets
pastes it as separate cells. The values come from each
column's copy behavior, the same values the menu's `Copy` command writes, and
the text has no header row.

Cmd+V or Ctrl+V pastes tab-separated text, such as cells copied from a
spreadsheet:

- The pasted block starts at the top-left cell of the selected range, or at the
  active cell when no range is selected.
- One trailing line break is ignored, because copied text ends every row with
  one. A copied range whose last row is empty therefore pastes back with that
  row, and text from an app that does not end its last row reads the same.
- Each value is converted by the column's `edit.parseText` function.
  ColumnPreset columns set it from the preset's `parse`, so a `number` column
  turns `1,250` into `1250`. A column without `parseText` stores the text
  unchanged.
- A value the column cannot parse, such as `abc` in a `number` column, is
  skipped like a cell that cannot be edited.
- A cell that cannot be edited is skipped, and the next value still goes to the
  next cell. This applies to columns without `edit`, such as `edit: "none"`
  columns, and to rows that cannot be edited, such as footer and subtotal rows.
  A level with a read-only source ignores the paste.
- When the selected range is a whole multiple of the pasted block in both
  directions, the block repeats to fill the range. For example, one copied value
  pasted over a selected range of 3 rows and 2 columns fills all six cells, and
  two copied rows pasted over four selected rows fill each pair. Otherwise the
  block is pasted once, at its own size.
- Values for saved rows are one write to the source, so a REST level sends the
  whole paste in one `commit`, after any commit already out. Draft rows
  receive their pasted values as draft cells.

The keys act only when the grid has focus. While a cell editor is open, Cmd+C
and Cmd+V copy and paste text inside the editor as usual.

Application code can paste a block without the clipboard through
`level.pasteCells()`. It takes rows of strings and applies the same rules:

```ts
const block = parseClipboardTable("12\t4\n15\t3");
runtime.root.pasteCells(block, presentation); // [["12", "4"], ["15", "3"]], in the presentation given to GridLevel
```

## Default Clipboard Columns

A plain grid column contributes one clipboard column. The value comes from the
row data at the column id, and `Copy with headers` uses that same column id as
the header.

```ts
const accountColumn: ColumnSchema = {
  id: "account",
  name: "Account",
  renderCell: ({ value }) => String(value ?? ""),
};
```

Copying that column with headers produces:

```csv
account
Cash
```

The display name is still only a grid label. Clipboard headers are data headers,
so they should stay stable when the visible label changes.

## Labeled Values

Some visible columns show a label but store another value. `select`,
`foreignKey`, and `lookupValue` presets all have this shape. Spreadsheet users
usually need the label. Integration and reconciliation workflows often need the
stored value.

Keyboard copy and the menu's `Copy` write one field per column, the label the
cell shows, so keyboard-copied cells paste back into the grid cell for cell,
and into a spreadsheet as the text the user saw. The menu's `Copy` writes
comma-separated text, which the grid's paste reads as one field per line. When a label is not available, the
field is the stored value as the preset formats it.

`Copy with headers` is for reading elsewhere, so for those presets one selected
visible column contributes two clipboard columns there: the stored value and
the label.

```ts
const accountColumn = columnPreset.foreignKey({
  id: "account_id",
  name: "Account",
  valueLookup: accountLookup,
  searchLookup: accountSearch,
});
```

Copying one selected `account_id` cell with headers produces:

```csv
account_id,account_id_label
acct_123,Cash
```

The same rule applies to `select` columns:

```ts
const statusColumn = columnPreset.select({
  id: "status",
  name: "Status",
  options: [
    { value: "open", label: "Open" },
    { value: "closed", label: "Closed" },
  ],
});
```

```csv
status,status_label
open,Open
```

The raw output column reads the stored value. The label output column uses the
preset's label source, with the preset value formatter as the fallback when a
lookup label is not available. Without headers, the same column copies as one
field: `Cash`, or `Open`.

A copy behavior gives both at once: `valueAt`, the one field for a copy
without headers, and `columns`, the data columns for `Copy with headers`. The
grid chooses between them, so a copy without headers always has one field per
column.

### Pasting Into Labeled Values

A paste into a `select`, `foreignKey`, or `lookupValue` cell matches the text to
a choice: first an option or entry whose label is the text, then one whose
stored value, written as text, is the text. Surrounding whitespace is ignored,
and empty text clears the cell. Text that names no choice leaves the cell
unchanged, like a value a `number` column cannot parse, and the next value still
goes to the next cell.

Paste does not wait for a lookup to load. A lookup label is matched among the
entries its `searchLookup` already holds (a `StaticSearchLookup` holds them
all), using the row's `lookupForRow` lookup when the column has one; a stored
value is also matched through the `valueLookup`'s loaded entries, when the text
is the value exactly as copy writes it (`16`, not `16.0` or `0x10`). Disabled
entries are never matched, as the editor never offers them. Text that names two
entries, such as two accounts both labelled `Cash`, matches neither and leaves
the cell unchanged.

Every `select` option's label must paste back as that option, because copy
writes the label: the column throws when it is built if two options share a
label, or a label is empty or has surrounding whitespace. A column with its own
`parse` is not checked.

## When To Customize Copy

Start with the default behavior. It gives stable data headers for plain columns,
the label for labeled values, and raw-plus-label output when copying with
headers.

Customize column copy behavior when the rendered cell is not the clipboard
contract you need. Common cases are unit conversion, combining several row
fields behind one visible column, copying an integration code instead of a
badge, or omitting the label column for a workflow that only accepts raw ids.

## Customize ColumnPreset Copy

ColumnPreset helpers also accept `copy`. This is useful when you want preset
display and editing behavior, but a different clipboard value.

```ts
const statusColumn = columnPreset.select({
  id: "status",
  name: "Status",
  options: [
    { value: "open", label: "Open" },
    { value: "closed", label: "Closed" },
  ],
  copy: () => ({
    valueAt: (row) => row.columns.status,
    columns: [
      {
        header: "workflow_status",
        valueAt: (row) => row.columns.status,
      },
    ],
  }),
});
```

For `select`, `foreignKey`, and `lookupValue`, a supplied `copy` replaces the
label and raw-plus-label defaults for that column.

## Customize GridCore Copy

GridCore columns use `ColumnSchema.copy` directly.

```ts
const personColumn: ColumnSchema = {
  id: "person_id",
  name: "Person",
  renderCell: ({ row }) => String(row.columns.person_name ?? ""),
  copy: () => ({
    valueAt: (row) => row.columns.person_name,
    columns: [
      {
        header: "person_id",
        valueAt: (row) => row.columns.person_id,
      },
      {
        header: "person_name",
        valueAt: (row) => row.columns.person_name,
      },
    ],
  }),
};
```

`valueAt` is the column's one field for a copy without headers, here the name
the cell shows. `columns` are its data columns for `Copy with headers`; without
them the grid writes `valueAt` under the column id.

The right-click menu comes from the context menu wrapper, imported from
`@nuagrid/grid/column-preset`:

```tsx
<GridRuntimeProvider runtime={runtime}>
  <GridCopyContextMenu presentation="tabular">
    <GridLevel
      path={runtime.root.path}
      chrome={presetChrome}
      presentation="tabular"
    />
  </GridCopyContextMenu>
</GridRuntimeProvider>
```

Here `presetChrome` is `columnPreset.chrome()`, built once at module level. A
level without ColumnPreset columns can omit `chrome`, but it still passes
`presentation`.

Without a `copy` function, GridCore falls back to one clipboard column using
`column.id` and `row.columns[column.id]`.

## Header And Async Rules

`Copy` omits the header row and writes each selected column's `valueAt`, one
field per column. `Copy with headers` writes the headers of the `columns` the
selected columns' copy behavior returns.

Headers should be stable data names, not display labels. The default header is
the grid column id. Labeled-value presets use `<column_id>_label` for the label
column. If two contributed clipboard columns use the same header, the grid keeps
the first one and appends suffixes such as `_2` and `_3` to later duplicates.

Column copy behavior may be async. The grid waits for each selected column's
copy behavior before it materializes the CSV rows, which lets lookup-backed
columns load labels before writing to the clipboard.

## Next steps

Continue with the [Clipboard API](/reference/clipboard/).
