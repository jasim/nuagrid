---
"@nuagrid/grid": minor
---

A custom editor can handle Tab and Shift+Tab itself. Set `handlesTab = true`
on the editor component (`NotesEditor.handlesTab = true`). While that editor is
open, in any column that uses it, the grid leaves both keys to it, browser
default included, instead of committing and moving to the next cell. The
editor leaves the cell with `commit(value, "next")` or `commit(value, "prev")`.
Set the flag on the component passed as `editor`: a wrapper such as `memo`
does not carry it. Nothing changes for editors that do not set it. Editors
are now typed `CellEditor` (a component that receives `CellEditorProps`,
with the optional `handlesTab`), used by `CellEditBehavior.editor` and the
column preset's `edit.editor`.

The earlier advice to stop Tab in `onKeyDownCapture` did not work: React runs
capture handlers above the editor, so stopping the event there also kept it
from the editor's own handlers.
