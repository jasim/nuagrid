---
title: "Phantom rows and inserts"
description: "Add new rows through drafts, and follow their saves."
---

Use phantom rows, or drafts, for new rows the user is typing before the data
source saves them. A draft is shown in its level like a row, with its own
state, until its insert is answered. It is then a data row under the key the
server saved it with.

## Draft states

A draft can be:

- `editing` while the user is filling it in and it hasn't been sent.
- `saving` while its insert is queued or out. A saving draft still takes edits:
  each one is sent to the saved row after the insert is answered.
- `failed` when the server refused the insert, with the reason. The draft keeps
  the values the user typed.
- `maybeSaved` when the insert's answer was lost and no fetch has shown the
  row since. The grid doesn't send the draft again on its own, because the
  server may have saved it. A later fetch that shows the draft's key retires
  it as saved.

Each draft row carries its state as `data-row-phantom-state`. The ColumnPreset
stylesheet dims a saving draft and tints a failed one.

Keep validation and persistence in the save path. The grid keeps the draft row
visible and stable; your host code decides when a draft is blank, how the
server saves the row, and how to show failure text.

## Turn on the blank add-row

In the demo, the user fills in the blank row below the last row, and the grid
saves it when the user moves out of it. When the save fails, the row keeps the
values the user entered.

<!-- grid-demo: adding-rows -->

A level can show a blank row after its last row, where the user types a new row.
When the user moves the cursor out of that row after filling it in, the grid
saves it as a new source row. A value still in an open editor is part of the
save, so clicking another row while typing saves what was typed. Moving past
the last cell of the level also lands
on the blank row. The blank row appears only when all three of these switches
are on:

1. `phantomRows` is passed to `createGridRuntime`. `isBlank` decides which
   drafts count as empty; an empty draft is not saved when the user leaves it.
2. The level's `options.allowPhantoms` is `true`. A level without it renders no
   draft rows at all, including drafts added through `level.drafts`.
3. The level's source answers `true` from `write.canAppendRow()`, which means a
   new row can be appended to the rows loaded now.

The two built-in sources answer the third switch differently:

- `inMemoryGridDataSource` answers `true` when the level's `paginationMode` is
  `"none"`. With client pagination it answers `true` only on the last page. A
  level with `readonly: true` has no write capability and never shows the row.
- `restLevelSource` and `restGridDataSource` call the `canAppendRow` option of
  the level's endpoints. Without that option they answer `false`. The new row
  is saved through the level's `commit`, so with `commitEach` the level needs an
  `insertNode`.

If any switch is off, no blank row appears and nothing reports why. Check all
three when the row is missing.

```ts
const schema: GridSchema = {
  rootLevel: "entries",
  levels: {
    entries: {
      name: "entries",
      rowHeaderColumn: "none",
      childLevels: [],
      columns: [
        text({ id: "project", name: "Project" }),
        text({ id: "task", name: "Task" }),
        number({ id: "hours", name: "Hours" }),
      ],
      options: { allowPhantoms: true }, // switch 2
    },
  },
};

const dataSource = restGridDataSource({
  schema,
  endpoints: {
    entries: () => ({
      // ...fetchPage and rowQuery
      commit: commitEach({
        patchCell: (op) => saveCell(op),
        insertNode: async ({ node }) => createEntry(node), // throw to fail the draft
      }),
      canAppendRow: () => true, // switch 3
    }),
  },
});

const runtime = createGridRuntime({
  schema,
  dataSource,
  phantomRows: {
    // switch 1
    isBlank: (columns) =>
      !columns.project && !columns.task && columns.hours == null,
  },
});
```

When `insertNode` throws or returns `refused(reason)`, the draft stays
`failed` with the values the user typed. The user can correct it and leave the
row again to save it with the values on screen. When `insertNode` returns
`unknown(reason)`, the draft is `maybeSaved` and is sent again only by an
explicit save, such as `level.drafts.commit()`, because a second insert may
make a duplicate row.

The runtime fires `saved` for the insert once it is answered, with the saved
row (`node`) and the draft's key (`draftKey`), and `failed` when the draft is
refused or may have been saved. A save that is answered after the draft's level
went away (its parent row filtered, refetched or paged away) is still a save,
and the row shows when the level loads again.

```ts
runtime.on("saved", ({ op, node }) => {
  if (op.kind === "insert" && node) showMessage(`Saved ${node.columns.name}.`);
});
runtime.on("failed", ({ op, reason }) => {
  if (op.kind === "insert") showMessage(`Not saved: ${reason}`);
});
```

Removing a draft whose save is out, or may have been saved, deletes the row
on the server once the save is answered or a fetch shows it. The row stays
gone meanwhile. Discarding such a draft with `level.drafts.remove()` sends
nothing: if the server saved it, the row shows at the next fetch.

## Draft API

Use the path-local draft API for imperative workflows:

```ts
const level = runtime.root;

level.drafts.add("new-account", { name: "New account" });
level.drafts.setCell("new-account", "name", "Travel");
await level.drafts.commit("new-account");
```

A draft can be added in any load phase, including while the level loads or
after its load failed. `drafts.commit()` saves the draft with the values on
screen and resolves with the saved row (`{ node }`) once its insert is
answered. It rejects when the server refuses the insert or the save may have
happened, and at once for a blank draft. For a draft whose save is already
out, it waits on that save instead of sending another.

### Draft keys

A draft and a data row never share a key in one level. A draft's key must not
be one that a loaded row of the level or another of its drafts already holds.
`level.drafts.add` throws on such a key and adds no draft, and so does the grid
when `phantomRows.makeRowKey` returns one for a draft it makes (a new blank
row or a `tree.addChild` draft). `makeRowKey` receives `isTaken(rowKey)` to
check a key. Without `makeRowKey`, the grid makes a UUIDv7 key. The other way
round, `level.createRow` rejects on a key a draft of the level holds.
`level.drafts.remove` throws when no draft holds the key.

Keys must be unique across clients, because a fetch that shows a row under a
draft's key is taken to be that draft's own row. A saving draft hides a
fetched row with its key, and a failed or `maybeSaved` draft whose key a fetch
shows is retired as saved.

The server may save the row under another key. The insert's answer carries
the saved row, and the grid moves the cursor, the selection, an open editor
and the row's expansion to the saved key in the same step. Edits made to the
draft meanwhile are sent to the saved key.

A key collision comes only from a `makeRowKey` whose keys are not unique: a
loaded row arrives with the key of a blank row the grid holds, or of a draft
it has not sent. The grid then moves the row to a fresh key, with its values,
and tells the host with `phantomRowKeyMoved`, which carries the old and the
new key:

```ts
runtime.on("phantomRowKeyMoved", ({ path, from, to }) => {
  if (path === runtime.root.path && from === pendingKey) pendingKey = to;
});
```

## Next steps

See [GridLevelRuntime](/reference/grid-core/level-runtime/) for the
complete draft API and
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the persistence boundary.
