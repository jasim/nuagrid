---
title: "Editing and saving"
description:
  "Connect editor commits to local or remote persistence and reconcile
  authoritative rows."
---

Editable columns declare that the user may change a value:

```ts
text({ id: "title", name: "Title", edit: "default" });
number({ id: "quantity", name: "Qty", edit: "default" });
```

That declaration gives the grid enough information to start editing from the
configured gestures and to keep focus stable while the editor is open. Saving is
still your application boundary.

Preset editors keep presentation drafts separate from committed row values.
Numeric editors retain incomplete or invalid text until commit. Select editors
retain their search query separately and commit only an option's exact value.
The preset parser runs when the editor commits, not on each keystroke.

Generic parsers do not know whether empty means omit, reject, or persist `null`.
They also preserve invalid numeric text instead of silently replacing it with
`null`. A schema-aware host or save handler applies those presence and
validation rules.

For local grids, the in-memory data source can apply cell changes to local row
state. For server grids, send the patch to your own endpoint and reconcile the
result.

Use a server response shape that can represent the normal cases:

- accept the new value
- return a multi-field patch
- return the full row after server-side calculation
- reject the edit with a validation message
- reload the level when the edit changes row membership

## What the user sees while a write is saved

The grid sends each edit to your API. The server can reject the value, or it can
accept it and reply with changes to other fields in the row.

<!-- grid-demo: server-writes -->

With `restLevelSource()`, an edited cell shows its new value at once, before the
server answers. While the write is being saved, the ColumnPreset stylesheet dims
the cell's content. When the server accepts the value, the cell returns to
normal.

When the server rejects the write, the cell shows the last value the server
reported for it, which is usually the value from before the edit. The cell also
gets a small red mark in its top-right corner, and hovering over the cell shows
`Not saved:` followed by the rejection reason. For example, if the server
refuses a stock count of `-3` with the message `Stock cannot be negative`, the
cell goes back to its previous count and its tooltip reads
`Not saved: Stock cannot be negative`. The mark stays until the user edits that
cell again.

The grid draws this mark itself, so the application does not need to handle the
rejection to show it. To also report the failure elsewhere, such as in a toast,
listen for a `rejected`
[reconcile event](/reference/data-sources/writes-and-reconciliation/#reconciliation),
which carries `reason`, `priorValue`, and `optimisticValue`. The event arrives
through `level.data.onReconcile()` on one level, or through
`runtime.on("cellReconciled", ({ path, event }) => …)` for every level. The
`data-cell-write` attribute and the CSS variables that style both states are
listed in the
[Grid DOM state contract](/reference/dom-and-styling-contract/#cell-write-state).

The in-memory source saves each edit synchronously, so its cells are never
pending or rejected.

## Domain rules

Keep domain rules outside the renderer. A renderer can show status, validation,
and pending state, but the save path should be testable without mounting the
React grid.

## Verify

Typecheck the example and exercise its visible loading, ready, interaction, and
failure states. Use only public `@nuagrid/grid` export paths. Continue with
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/).
