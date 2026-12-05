---
title: "Cursor and controller commands"
description:
  "Move cursors, set selections, and drive editing from code with cursorManagerFor and controllerFor."
---

The grid's own keyboard and pointer handling runs commands on two objects: the
runtime's cursor manager and each level's controller. Every key press, press,
click and edit the grid's React components handle reaches the runtime through
one of these commands. Code outside the grid, such as a custom renderer, a
toolbar, a test, or a coding agent, can run the same commands and get the
same result. Both functions and their return types are exported from
`@nuagrid/grid`:

```ts
import {
  controllerFor,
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
  currentCursorPath(): GridPath | null;

  subscribe(listener: () => void): () => void;
}
```

A cursor command takes DOM focus for the grid, as a key press or a click does.

`subscribe` calls its listener after the cell cursor or the row cursor moves,
whatever moved it: a key, a press, a command, or the grid moving the cursor off
a row that left. Read the cursors with `currentCellCursor` and
`currentRowCursor`. `currentCursorPath` is the level the grid treats as active:
the cell cursor's level in a cell grid, the row cursor's in a row list.

```ts
const off = cursors.subscribe(() => {
  status.textContent = String(cursors.currentCellCursor()?.colId ?? "");
});
```

`moveCellCursorTo` and `clearCellCursor` drop the cell range, as a plain key
or click move does.

In a cell grid with `selectedCells: "none"` the runtime stores no cell range:
`extendCellSelectionTo` moves the cell cursor as `moveCellCursorTo` does, and
`setCellRange` throws.

Cursor commands move the keyboard target. Selection commands choose the rows or
cells an operation applies to. The row cursor only lands on displayed rows that
can be selected, so `moveRowCursorTo` and `extendRowSelectionToCursor` throw for
a subtotal, opening, closing or footer row, or for a row that is not displayed. A row-selection checkbox, for example, calls
`setRowSelection` without moving the row cursor. The cell cursor never lands on
a footer row, so `moveCellCursorTo`, `extendCellSelectionTo` and
`setCellRange` throw when the cursor cell is in a footer row or in a row that
is not displayed.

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
`handleKey`, `handleCellPointer`, `handleRowPointer`,
`handleRowSelectorPointer`, `handleRowSelectorKey`, `editorCallbacks`, `clearCellSelection`, `clearRowSelection`, `focus`,
`revealCell`, and `revealRow`.

### Input as the grid receives it

`handleKey`, `handleCellPointer`, `handleRowPointer`,
`handleRowSelectorPointer` and `handleRowSelectorKey` take the same input the
grid's own elements send, and return `true` when they consumed it. The pointer
handlers act on the primary button only. Use them to replay a user's input exactly:

```ts
const press = {
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
};

// A mousedown on a cell: places the cursor, or with shiftKey extends the range.
controller.handleCellPointer(coord, { ...press, gesture: "press" }, "tabular");
// The click that follows: activates or edits the cell.
controller.handleCellPointer(coord, { ...press, gesture: "click" }, "tabular");
// PageDown by five rows. Without the third argument a page is ten rows.
controller.handleKey(
  new KeyboardEvent("keydown", { key: "PageDown" }),
  "tabular",
  5,
);
```

A `"press"` on the level's row-header cell selects rows instead of placing the
cursor in a range: Shift extends the selection, and Ctrl or Cmd toggles the
row. In a row list, `handleRowPointer(rowId, { gesture: "press", … })` is a
press on the row: it moves the row cursor, and the same modifiers act on the
row selection. In a cell grid the cells take the presses, so a row press
returns `false`.

A cell grid whose level has `rowHeaderColumn: "empty-selectable-cell"` draws a
selector control on each row. `handleRowSelectorPointer(rowId, { ctrlKey,
metaKey, shiftKey })` is a click on it: it clears the cell cursor and cell
ranges and selects the row, with Shift extending and Ctrl or Cmd toggling.
`handleRowSelectorKey(rowId, event)` is a key on it: Shift+Space toggles the
row and Escape clears row selection on every level. Space without Shift, or
with Ctrl, Cmd or Alt, selects nothing but still returns `true`: prevent its
default, or the browser turns it into a click on the selector button.

`editorCallbacks(editId, presentation)` returns the `commit`, `cancel`,
`setValue` and `clearValue` callbacks to give the editor of one edit, named by
`ControllerState.editing.id`. They do nothing once that edit has closed, so an
editor that reports late, such as on blur while it unmounts, cannot change the
next edit. A custom renderer that hosts column editors passes them to the
editor. Code that edits on its own uses `commitEdit` and `cancelEdit`.

A controller is also a `GridReadonlyStore` of the level's interaction state:
`getState()`, `getInitialState()`, and `subscribe(listener)`. Zustand's
`useStore` accepts it as it is; with React's `useSyncExternalStore`, pass
`subscribe` and `getState`. The controller's `effects` field is a second store,
of the effects the controller has queued.

## Lifetimes

Repeated calls return the same object. After `runtime.dispose()`, every
cursor command throws. A controller belongs to one level registration:
collapsing the parent row keeps it, but once the level unregisters, its
commands and state reads throw and its subscriptions stop. Its effects
channel is the exception: on a controller you already hold,
`effects.getState()` and `flushEffects()` keep working, so a renderer that is
tearing down can still run and empty the DOM work it was handed. Call
`controllerFor` again after the path is registered anew.

## Start with draft rows

To create a grid with draft rows already in place, pass them as
`RuntimeArgs.initialDrafts`, a `Map` from each level's `GridPath` to its draft
rows. Draft keys must be unique within a path. See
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
