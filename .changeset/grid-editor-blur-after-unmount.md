---
"@nuagrid/grid": patch
---

The select, lookup and foreign-key editors no longer throw "GridRuntime has
been disposed." when a click on a control that unmounts the grid takes focus
from them. An editor's `commit`, `cancel`, `setValue` and `clearValue` now act
only on the edit the editor was opened for, and do nothing once that edit has
ended: it closed, another edit replaced it, or the runtime was disposed.
`runtime.dispose()` now drops an open edit (nothing is written, no event is
emitted; a subscriber to the controller sees `editing` become `null`), so the
pending edit of a grid whose runtime is disposed with it is dropped.

This also changes a late call while another edit is open: a `cancel` or
`commit` from an earlier edit used to act on the edit open at that moment
(closing it, or writing the earlier value into its cell). It now does nothing.

An edit that opens while another is open in the same column now mounts its
own editor instance, which takes focus and starts from its own state. Before,
it reused the open editor, which kept the earlier edit's text, and the select
and lookup editors did not take focus.

`ControllerState.editing` has a new `id` field that identifies the edit, and
the `START_EDIT` action carries it.
