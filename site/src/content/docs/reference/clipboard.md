---
title: "Clipboard API"
description:
  "Find the standalone clipboard export boundary and the canonical copy guide."
---

## Identity

Clipboard and copy-menu exports are available from `@nuagrid/grid`.
`GridCopyContextMenu` adds the standard copy commands to a standalone GridCore
composition. `ColumnSchema.copy` and the ColumnPreset `copy` option define the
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
