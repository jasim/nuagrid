---
"@nuagrid/grid": patch
---

A press on a child-level row no longer throws `Grid level is no longer
registered.` out of the row's mousedown handler when the same press ends that
level. The press moves the cursor off an edit open on the parent row, and when
the saved value filters the parent row out, its child level unregisters before
the press reaches the row. The press now does nothing on the level that went
away; the cursor lands where the grid moves a cursor off a removed level, and
the saved value stands.

- A controller's input ports (`handleKey`, `handleCellPointer`,
  `handleRowPointer`, `handleRowSelectorPointer`, `handleRowSelectorKey`)
  return `false`, handling nothing, once the controller's level has
  unregistered. Its commands and reads still throw.
- A cell cursor move whose save takes the target's row or level away sends
  focus to, clears the range of, and (for a key move) reveals the cell where
  the cursor landed. Before, it acted on the target's level, and for a level
  that had unregistered it left state behind that a later registration of the
  same path inherited, such as a pending focus of that level. When the save
  leaves no cell cursor at all, no level takes focus.
