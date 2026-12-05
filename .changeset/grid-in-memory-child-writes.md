---
"@nuagrid/grid": patch
---

`inMemoryGridDataSource` keeps a child level's edits, inserts and removals.
Before, a child level whose parent row left the displayed rows and came back (a
client filter hid it, then was cleared) was rebuilt from the parent's
`children` in `tree`, and every change made in it, or in levels below it, was
lost. The source now keeps every level's rows in one tree, a child level's
rows in its parent row's `children`, and each level source reads and writes
the rows at its path there.

Further changes follow from that:

- A write in a child level now also notifies the parent level, which
  publishes the parent row with its new `children`: the row renders again and
  a parent-level `aggregator` runs again.
- A row its level shows carries its current child rows, not the ones it was
  created with, so inserting it again after removing it (an undo) brings back
  the edits made under it.
- When a level's rows are replaced (`replaceNodes`), an open child level now
  shows the child rows of the replacement rows, and writes made in it are
  kept. Before, it kept showing the rows it had and its writes were lost when
  it was resolved again.
- Removing a parent row while an edit is open in its child level cancels that
  edit. Before, the edit was written first, and an error was reported.
- `resolveChild` no longer needs the parent level's source to have been
  resolved first. A parent row that is not there throws "no node with rowKey".
