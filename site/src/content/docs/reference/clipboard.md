---
title: "Clipboard API"
description:
  "Find the standalone clipboard export boundary and the canonical copy guide."
---

## Identity

The clipboard functions are exported from `@nuagrid/grid`.
`GridCopyContextMenu`, exported from `@nuagrid/grid/column-preset`, adds the
standard right-click copy commands to rendered levels. `ColumnSchema.copy` and the ColumnPreset `copy` option define the
clipboard columns contributed by one visible column.

In a cell grid, Cmd/Ctrl+C and Cmd/Ctrl+V copy and paste tab-separated text
while the grid has focus. `GridLevel` handles both keys; no wrapper is needed.

## Functions

```ts
type GridCopyTarget = {
  path: GridPath;
  selection: CellSelectionState;
  presentation: GridPresentation;
};

type GridCopyCsvOptions = { includeHeaders: boolean };

function prepareGridCopyTarget(
  runtime: GridRuntime,
  eventTarget: EventTarget | null,
  presentation: GridPresentation,
): GridCopyTarget | null;

function serializeGridCopyTargetToCsv(
  runtime: GridRuntime,
  target: GridCopyTarget,
  options: GridCopyCsvOptions,
): Promise<string | null>;

function serializeGridCopyTargetToTsv(
  runtime: GridRuntime,
  target: GridCopyTarget,
  options: GridCopyCsvOptions,
): Promise<string | null>;

function parseClipboardTable(text: string): string[][];
```

`prepareGridCopyTarget()` returns the cells a copy command opened on a DOM
target takes, such as the element a context menu opened on: the selected range
when the target cell is inside it, otherwise that cell alone, which becomes the
active cell unless it is in a footer row, which cannot hold the cursor. A
target outside every cell falls back to the active cell. It returns `null` when the grid is not a cell grid or no cell applies.
`presentation` is the one the level is drawn in, as passed to `GridLevel`; the
target keeps it, and a range covers the fields drawn between its ends (in
`"cards"` the title field comes first). An
application builds its own copy menu by calling it when the menu opens and
passing the result to `serializeGridCopyTargetToCsv()` when a command runs:

```ts
let target: GridCopyTarget | null = null;

function onContextMenu(event: MouseEvent) {
  target = prepareGridCopyTarget(runtime, event.target, presentation);
}

async function copyWithHeaders() {
  if (!target) return;
  const csv = await serializeGridCopyTargetToCsv(runtime, target, {
    includeHeaders: true,
  });
  if (csv != null) await navigator.clipboard.writeText(csv);
}
```

`serializeGridCopyTargetToCsv()` writes the text of the context menu's copy
commands. `serializeGridCopyTargetToTsv()` writes the same cells as
tab-separated text, the format keyboard copy puts on the clipboard. Both read
each column's copy behavior, and both end every line, the header line
included, with a line break, as Excel does: two rows `xy` and an empty one copy
as `"xy\n\n"`. Both resolve to `null` when the target's level
is no longer registered or its selection no longer matches the displayed rows. A
TSV field that holds a tab, a line break, or a double quote is wrapped in double
quotes, with inner quotes doubled, the same way spreadsheets write such a field.

`parseClipboardTable()` splits tab-separated text into rows of fields. It reads
quoted fields the same way, and ignores one trailing line break, because
spreadsheets end a copied range with one:

```ts
parseClipboardTable("a\tb\n1\t2\n"); // [["a", "b"], ["1", "2"]]
```

Pass the result to `level.pasteCells(block, presentation)` to paste it the way Cmd/Ctrl+V
does. See
[GridLevelRuntime](/reference/grid-core/level-runtime/#pasting-cells).

A column converts pasted text through `CellEditBehavior.parseText`:

```ts
type CellEditBehavior = {
  editor: CellEditor;
  startsOn: readonly CellEditGesture[];
  parseText?: (text: string, context: CellTextContext) => ParseResult;
};

type ParseResult =
  | { ok: true; value: unknown }
  | { ok: false };

type CellTextContext = {
  row: LevelRow;
  column: ColumnSchema;
  path: GridPath;
};
```

ColumnPreset columns set `parseText` from the preset's `parse` option. A
GridCore column without `parseText` stores pasted text unchanged. When
`parseText` returns `{ ok: false }`, the text is not a value of the column,
and paste skips that cell; the number, currency and percentage presets return
it for text that is not a number, the date and timestamp presets for text that
is not a date or moment they read (see the column-preset reference), the
boolean preset for text that is neither a yes nor a no word, and the select,
lookup and foreign-key presets for text that matches no choice's label or
value.

A column's copy behavior gives the column's one field and its data columns:

```ts
type GridColumnCopyBehavior = (context: {
  path: GridPath;
  column: ColumnSchema;
  rows: readonly LevelRow[];
}) => GridColumnCopy | Promise<GridColumnCopy>;

type GridColumnCopy = {
  valueAt: (row: LevelRow, rowIndex: number) => unknown;
  columns?: readonly GridCopyColumn[];
};

type GridCopyColumn = {
  header: string;
  valueAt: (row: LevelRow, rowIndex: number) => unknown;
};
```

A copy without headers writes each column's `valueAt`, one field per column,
so keyboard-copied cells paste back cell for cell. A copy with headers writes
the column's `columns`, which default to `valueAt` under the column id.

## Behavior

Use [Copying grid data](/guides/copying-grid-data/) for selection behavior,
keyboard copy and paste, default and labeled-value columns, custom copy
functions, headers, asynchronous values, and CSV materialization.

Row selection is not clipboard selection. See
[Interaction configuration and presets](/reference/interactions/configuration-and-presets/)
for the cell-grid selection model.
