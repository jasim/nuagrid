---
"@nuagrid/grid": minor
---

An open editor now closes when its row stops being displayed. A row hidden by
a collapse or a filter commits the value the editor holds; a row removed by a
refetch or a delete cancels the edit. Before, a collapse lost the typed text
and left the level ignoring keys, the editor came back and took focus when the
row returned, and collapsing a tree ancestor threw from the commit.

To let the grid commit an edit it closes, `CellEditorProps` has a new
`setValue(pendingValue)` callback. An editor that holds a value before
committing it reports that value when it mounts and on every change. The
preset text, numeric and date editors do. A custom editor that never calls
`setValue` is cancelled, not committed, when the grid closes it.

Other behaviour changes:

- `level.writeCell` accepts a row hidden under a collapsed tree row. It used
  to throw for any row that was not displayed. A row the level does not hold
  still throws.
- When an edit closes, focus returns to the grid container only if focus was
  in the editor. Committing an editor by clicking outside the grid no longer
  pulls focus back into the grid, and a level that is collapsed while editing
  does not take focus when it is expanded again.
- When the grid closes an edit itself and the write throws, the error is
  reported through `onObserverError` and
  the collapse, filter or refetch still completes. The edit is closed.
- `commitEdit` closes the editor before it writes. A write that throws now
  leaves the editor closed instead of open.
- The preset editors run the column's parser on each change, not only on
  commit, to report the value they hold.
- `EditingState.pending` holds the value the editor last reported, and
  `controllerFor(runtime, path).setEditValue(value)` records it.
