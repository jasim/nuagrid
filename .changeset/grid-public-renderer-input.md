---
"@nuagrid/grid": minor
---

Everything the grid does on a key press or a click can now be done with a
public call, everything it draws can be read with one, and the grid's own
React components make exactly those calls:

- `GridPointerInput.gesture` accepts `"press"`, the mousedown before a click.
  `controller.handleCellPointer(coord, { gesture: "press", … }, presentation)`
  places the cursor, extends the range with Shift, or selects rows on the
  level's row-header cell. `controller.handleRowPointer(rowId, { gesture:
  "press", … })` presses a row of a row list; in a cell grid it returns
  `false`, because the cells take the presses.
- `controller.handleRowSelectorPointer(rowId, { ctrlKey, metaKey, shiftKey })`
  is a click on a row's selector control (`rowHeaderColumn:
  "empty-selectable-cell"`), and `controller.handleRowSelectorKey(rowId,
  event)` handles Shift+Space and Escape on it. It also consumes any other
  Space, so the browser does not turn it into a click on the selector.
- `controller.editorCallbacks(editId, presentation)` returns the callbacks for
  the editor of one edit, which do nothing once that edit has closed.
- `cursorManagerFor(runtime).subscribe(listener)` observes the cell and row
  cursors, and `currentCursorPath()` reads the level the grid treats as
  active: the cell cursor's in a cell grid, the row cursor's in a row list.
- `runtime.isDisposed()` says whether `dispose()` has run. Unlike every other
  read it does not throw afterwards, so a renderer's late cleanup or frame can
  check it first.
- `level.childLevels.shown()` maps each expanded row to the child levels shown
  under it, the levels the grid mounts there. The map keeps its identity while
  its contents stay the same, and `childLevels.subscribeShown(listener)`
  observes it, so the two work as a store snapshot and its subscription.
  `childLevels.subscribe` still observes expansion only.
- `level.cellActivation(coord)` returns the `activation` that
  `column.renderCell` receives for a cell, so a renderer of its own can pass
  the same prop. It throws for a row of another level.
- On a controller already held, `effects.getState()` and `flushEffects()`
  keep working after its level unregisters; its other commands and reads
  still throw.

Fixed: the public `controller.handleKey(event, presentation, pageSize)`
ignored `pageSize`, so PageUp and PageDown always moved ten rows. It now moves
`pageSize` rows.

Changed:

- Ctrl, Cmd or Alt with Shift+Space on a row selector no longer toggles the
  row, the same as Shift+Space on a cell.
- `handleCellPointer` ignores a `"click"` or `"doubleClick"` with a button
  other than the primary one, as `handleRowPointer` already did. Browsers send
  click and double-click for the primary button only, so the grid's own cells
  behave as before.
- The `CellNavigationIntent` type no longer includes `rowPressed` and
  `clearRowSelection`; they are the `CellRowSelectionIntent` type.
