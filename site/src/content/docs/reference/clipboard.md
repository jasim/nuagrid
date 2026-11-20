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
};

type GridCopyCsvOptions = { includeHeaders: boolean };

function prepareGridCopyTarget(
  runtime: GridRuntime,
  eventTarget: EventTarget | null,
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
active cell. A target outside every cell falls back to the active cell. It
returns `null` when the grid is not a cell grid or no cell applies. An
application builds its own copy menu by calling it when the menu opens and
passing the result to `serializeGridCopyTargetToCsv()` when a command runs:

```ts
let target: GridCopyTarget | null = null;

function onContextMenu(event: MouseEvent) {
  target = prepareGridCopyTarget(runtime, event.target);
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
each column's copy behavior, and both resolve to `null` when the target's level
is no longer registered or its selection no longer matches the displayed rows. A
TSV field that holds a tab, a line break, or a double quote is wrapped in double
quotes, with inner quotes doubled, the same way spreadsheets write such a field.

`parseClipboardTable()` splits tab-separated text into rows of fields. It reads
quoted fields the same way, and ignores one trailing line break, because
spreadsheets end a copied range with one:

```ts
parseClipboardTable("a\tb\n1\t2\n"); // [["a", "b"], ["1", "2"]]
```

Pass the result to `level.pasteCells(block)` to paste it the way Cmd/Ctrl+V
does. See
[GridLevelRuntime](/reference/grid-core/level-runtime/#pasting-cells).

A column converts pasted text through `CellEditBehavior.parseText`:

```ts
type CellEditBehavior = {
  editor: ComponentType<CellEditorProps>;
  startsOn: readonly CellEditGesture[];
  parseText?: (text: string, context: CellTextContext) => unknown;
};

type CellTextContext = {
  row: LevelRow;
  column: ColumnSchema;
  path: GridPath;
};
```

ColumnPreset columns set `parseText` from the preset's `parse` option. A
GridCore column without `parseText` stores pasted text unchanged.

## Behavior

Use [Copying grid data](/guides/copying-grid-data/) for selection behavior,
keyboard copy and paste, default and labeled-value columns, custom copy
functions, headers, asynchronous values, and CSV materialization.

Row selection is not clipboard selection. See
[Interaction configuration and presets](/reference/interactions/configuration-and-presets/)
for the cell-grid selection model.
