---
"@nuagrid/grid": minor
---

Fixes to draft rows:

- A draft commit the grid refuses (the draft is blank) no longer sticks to
  the draft. Before, every later commit of
  that draft, including the save when the user left the row, returned the
  same rejection and nothing was ever saved.
- `level.drafts.setCell` writes while the level refreshes and after a failed
  refresh, as typing into the draft does. Before, it threw.
- A level's blank entry row is its last draft. Leaving a blank draft removes
  it unless it is that row, so a level keeps one blank entry row, last. A
  draft a write empties while the cursor is elsewhere is judged once the whole
  write is done, and is kept while an editor open on it holds text. A blank
  draft the host adds still stays, just above the entry row.
- `level.drafts.add` and `level.tree.addChild` throw on a level whose options
  do not set `allowPhantoms`. Before, they added a draft the level never
  displayed.
- The empty state counts the rows the level displays, so a draft the level
  does not display no longer hides it.
- A refresh keeps a blank draft whose open editor holds typed text, with the editor and the cursor. Before, the draft
  was removed, the typed text lost and the cursor moved or cleared.

Changes beyond those fixes:

- Breaking: `GridEmptyContext.phantomCount` is removed. `renderEmpty` runs
  only when the level displays no row, so the field could only count drafts
  the level does not display.
- `level.writeCell`, paste and other writes into a draft no longer require a
  writable source; only saving the draft does. A write into a draft on a
  level whose source is readonly or has invalid row identity now writes the
  draft instead of throwing. Writes to source rows are refused as before.
- A draft emptied by the user or the host that is not the level's last draft
  is removed (when the cursor leaves it, or at once when the cursor is
  elsewhere) even when it is the level's only blank draft, and even when the
  grid has no `phantomRows` configuration.
