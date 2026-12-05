---
title: "Data-source writes and reconciliation"
description:
  "Write through GridLevelRuntime, and see how the data source orders writes,
  fetches again after them, and tells the host what became of each."
---

Every write goes through the level runtime and becomes an input to the data
source. The data source shows it at once, sends it to the adapter's `commit`
in the order the user made it, and fetches the level again afterwards. What a
level shows is always its last fetch with the user's writes that fetch doesn't
include applied on top, so a fetch never hides a write it didn't see.

## Writes through GridLevelRuntime

Application code writes through the level runtime:

```ts
const level = runtime.root;
const rowId = makeRowId(level.path, "project-1");

level.writeCell({ rowId, colId: "status" }, "done");
level.applyChanges([{ rowKey: "project-1", colId: "status", value: "done" }]);
const { node } = await level.createRow({
  rowKey: "project-2",
  levelName: level.schema.name,
  columns: { name: "Migration" },
});
await level.removeRow(node.rowKey);
```

These commands validate the current level registration and require a writable
source. `writeCell` and `applyChanges` return before the server answers.
`createRow` resolves with the saved row once its insert is answered, under the
key the server saved it with. `removeRow` resolves once the remove is
answered, and rejects when the server refuses it.

On a tree level (`tree.parentKeyField`), `removeRow` of a parent row removes
only that row on the server. Its descendants leave the view with it, and the
next fetch shows what the server kept: the in-memory source keeps them, and
shows them at top level, until the application removes or re-parents them.
`runtime.rowOperations.remove()` deletes a set of rows deepest first, one
commit per layer, so a server that refuses to delete a row while it has
children receives the children's deletes first.

## Order

The grid keeps one queue of writes per data source, in the order they were
made, and has one commit out at a time. A commit holds writes for one level
path, so a paste at one level goes out as one commit. A write to a row whose
insert or remove is in the same commit waits for the next one. Two edits to
one cell that are both waiting are sent as one, with the newer value.

A write to a new row that may have been saved (`maybeSaved`) is held until a
fetch shows the row or the user saves the draft again. Every other write
passes a held one.

## Outcomes

The adapter states the outcome of each write in its commit's results:

| Result      | Meaning                                                       | What the user sees                                                                 |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `fulfilled` | The server applied it. A set may report the values it holds. | The value the answer carries, or the value the user entered.                       |
| `rejected`  | The server refused it, with a reason.                         | The server's value, with a rejected mark that keeps the reason and the user's value. |
| `unknown`   | The grid can't tell: a timeout, a network error, a 502 or 504. | The user's value, pending, while the level fetches at once to find out.            |

A commit that throws, rejects, or returns the wrong number of results makes
every write in it unknown. The grid doesn't resend an unknown write. When the
fetch lands:

- A set whose row the fetch shows with the user's value is saved.
- A set whose row the fetch shows with another value is marked `unconfirmed`:
  the cell shows the server's value, and the mark keeps the user's.
- A remove whose row the fetch still shows is marked `unconfirmed` in
  `rowWrites`.
- A set or remove whose row the fetch doesn't show gets no mark.
- An insert stays `maybeSaved` until a fetch shows its key.

A host that can check a lost write itself, faster or more precisely than a
fetch, passes `resolveUnknown` to the data source. The grid then asks it
instead of fetching:

```ts
type Resolution =
  | { kind: "applied"; answer?: WriteAnswer | InsertAnswer }
  | { kind: "notApplied"; reason?: unknown }
  | { kind: "stillUnknown" };
```

A rejected mark stays until the user edits the cell again. An unconfirmed mark
goes when a later fetch shows the user's value, or when the user edits the
cell again.

## The refresh after a write

The grid can't tell which derived values a write changed, such as a footer
total, a group header, or a total on the master row above. So once a write
settles, its level and every open level above it fetch again:

- A level fetches once no write that reaches it is queued or out, and
  `refreshDelay` has passed since the last one settled (5 seconds for REST, 0
  in memory). A burst of edits costs one fetch per level.
- A level that keeps falling behind fetches after `refreshMaxWait` (30
  seconds), even with writes out.
- A level opts out of fetching after writes below it with
  `refetchOnChildWrite: false`, when no column of it is derived from the rows
  below.
- An open editor at the level holds its refresh, so rows don't move under the
  user while they type. The wait goes on when the editor closes.

Until the fetch lands, the level's snapshot says what may be out of date in
`updating`: `level` is true when the footer and group headers may be, and
`rows` lists the master rows above a write. An edited row stays where it is
under the current sort, filter or grouping, and moves when the fetch lands.

An answer that restates what it changed (`values`, `footerRows`,
`parentValues`) is shown at once. The fetch still follows and confirms it.

## Events

The runtime tells the host about each write with two events. The same events
are on the data source as `GridDataSource.onWrite`.

```ts
type GridEvents = {
  saved: {
    path: GridPath;
    op: CommitOp;
    value?: unknown; // a set: the value the server holds
    node?: TreeNode; // an insert: the saved row, under its saved key
    draftKey?: RowKey; // an insert: the draft's key
  };
  failed: {
    path: GridPath;
    op: CommitOp;
    mark: "rejected" | "unconfirmed" | "mayHaveBeenSaved";
    reason: string;
  };
};

runtime.on("failed", ({ mark, reason }) => {
  if (mark === "rejected") showSaveError(reason);
});
```

- `saved` fires when a write is saved: by the server's answer, by a fetch that
  shows the user's value, or, for an insert, by a fetch that shows its key.
- `failed` fires when a write gets a mark that asks the user to act. While the
  mark stands, nothing more fires for it. A mark that goes and comes back,
  such as an unconfirmed mark on a row the user paged away and back to, fires
  again.
- Nothing fires when a write is made, for a write the user replaced or
  dropped, or for an unknown write until the grid has fetched again.
- A `saved` can follow a `failed` for the same write.

The grid already marks rejected cells itself. Listen for `failed` when the
application should also report the failure elsewhere, such as in a toast or a
status bar.

## Closing

`runtime.dispose()` drops the writes that haven't been sent and doesn't wait
for the one that is out. Every promise the grid gave for an unsettled write
rejects at once with `DataSourceClosedError`. `runtime.hasUnsavedWork()`, and
`GridDataSource.hasUnsavedWork()`, say beforehand whether closing would drop
anything the user is waiting for or can still act on: a write queued or out,
a draft, a pending cell or a mark.

## Related documentation

- [Editing and saving](/guides/editing-and-saving/)
- [Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/)
- [Data-source contracts and state](/reference/data-sources/contracts-and-state/)
- [GridLevelRuntime](/reference/grid-core/level-runtime/)
