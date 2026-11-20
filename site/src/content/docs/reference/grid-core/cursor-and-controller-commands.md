---
title: "Cursor and controller commands"
description:
  "Move cursors, set selections, and drive editing from code with cursorManagerFor and controllerFor."
---

The grid's own keyboard and pointer handling runs commands on two objects: the
runtime's cursor manager and each level's controller. Code outside the grid,
such as a custom renderer, a toolbar, or a test, can run the same commands.
Both functions, their return types, and `createPhantomChannel` are exported from
`@nuagrid/grid`:

```ts
import {
  controllerFor,
  createPhantomChannel,
  cursorManagerFor,
  type CursorManager,
  type GridController,
  type GridReadonlyStore,
} from "@nuagrid/grid";
```

## Cursor commands

`cursorManagerFor(runtime)` returns the runtime's `CursorManager`. It moves or
clears the cell cursor and the row cursor, and sets or clears cell ranges and
row selections on any registered path:

```ts
const level = runtime.root;
const rowId = makeRowId(level.path, "task-1");
const cursors = cursorManagerFor(runtime);

cursors.moveCellCursorTo({ path: level.path, rowId, colId: "title" });
cursors.extendCellSelectionTo({ path: level.path, rowId, colId: "status" });
cursors.clearCellRange(level.path);
```

```ts
interface CursorManager {
  moveCellCursorTo(target: CellCursor): void;
  extendCellSelectionTo(target: CellCursor): void;
  setCellRange(path: GridPath, anchor: Coord, head: Coord): void;
  clearCellRange(path: GridPath): void;
  clearCellCursor(): void;
  currentCellCursor(): CellCursor | null;

  moveRowCursorTo(target: RowCursor): void;
  extendRowSelectionToCursor(target: RowCursor): void;
  setRowSelection(path: GridPath, selection: RowSelection): void;
  clearRowSelection(path: GridPath): void;
  clearRowCursor(): void;
  currentRowCursor(): RowCursor | null;
}
```

Cursor commands move the keyboard target. Selection commands choose the rows or
cells an operation applies to. A row-selection checkbox, for example, calls
`setRowSelection` without moving the row cursor.

## Controller commands

`controllerFor(runtime, path)` returns the `GridController` of one registered
level. It holds the level's cell and row selection, its focus, and its editor,
and it has the commands that change them:

```ts
const controller = controllerFor(runtime, level.path);
controller.startEdit({ rowId, colId: "title" }, "f2");
controller.cancelEdit();
```

The commands include `startEdit`, `commitEdit`, `cancelEdit`, `activateCell`,
`handleKey`, `handleCellPointer`, `handleRowPointer`, `clearCellSelection`,
`clearRowSelection`, `focus`, `revealCell`, and `revealRow`.

A controller is also a `GridReadonlyStore` of the level's interaction state:
`getState()`, `getInitialState()`, and `subscribe(listener)`. Zustand's
`useStore` accepts it as it is; with React's `useSyncExternalStore`, pass
`subscribe` and `getState`. The controller's `effects` field is a second store,
of the effects the controller has queued.

## Lifetimes

Repeated calls return the same object. After `runtime.dispose()`, every
cursor command throws. A controller belongs to one level registration:
collapsing the parent row keeps it, but once the level unregisters, its
commands throw and its subscriptions stop. Call `controllerFor` again after the
path is registered anew.

## Start with draft rows

To create a grid with draft rows already in place, create the draft channel
with `createPhantomChannel(initial)`, where `initial` is a `Map` from each
level's `GridPath` to its draft rows, and pass it as `RuntimeArgs.phantoms`. See
[Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/).

## Find a row's child levels

To find the child levels registered for a row, build each child path with
`childPath(parentPath, rowKey, childLevelName)` and look it up in
`runtime.registeredLevels()`. To remove rows and move the cursor off them, call
`runtime.rowOperations.remove`.

## Related documentation

- [Interaction configuration and presets](/reference/interactions/configuration-and-presets/)
- [GridRuntime](/reference/grid-core/grid-runtime/)
- [GridLevelRuntime](/reference/grid-core/level-runtime/)
