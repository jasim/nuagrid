---
"@nuagrid/grid": minor
---

A custom `LevelDataSource` can now get the same fast cell-write path as the
in-memory source. A state, in any load phase, may carry `nodesChange`, a
`CellsChange` record (exported), `{ kind: "cells", from, at, colIds }`, which says that its
nodes were made from the previous state's frozen list `from` by replacing the
nodes at positions `at`, each keeping its row key and every column outside
`colIds`. A source that leaves it out is rebuilt on every change, as before. A
wrapper that returns its inner source's states keeps their changes.

The grid checks every such change, whichever source sent it: `from` must have
been frozen when the grid read it, the lengths must match, each listed node
must keep its row key and the columns the change does not name, and every
other position must hold the very same node. A change that fails is reported
through `onObserverError` and the level is rebuilt. The check compares each
row of the level by identity, which adds about 0.08 ms to a cell write on a
10,000-row level.

The grid no longer copies rows that are already frozen (the row, its
`columns`, `rollup`, `children` and child lists), from any source:
`level.data.state()` hands such rows on as the source published them.
