---
title: "Phantom rows and inserts"
description: "Manage unsaved insert rows through the path-local draft API."
---

Use phantom rows for local insertion state before the data source creates an
authoritative row. They are separate from source data, so the data source does
not see them until a level runtime commits a nonblank draft into a real source
row.

## Phantom states

A phantom can be:

- `editing` while the user is filling in a draft row
- `saving` while the create request is in flight
- `failed` when create failed and the draft should remain visible with an error

Keep phantom validation and persistence in the source or save path. The grid
keeps the draft row visible and stable; your host code decides when a draft is
blank, how to create the authoritative row, and how to show failure text.

## Turn on the blank add-row

In the demo, the user fills in the blank row below the last row, and the grid
saves it when the user moves out of it. When the save fails, the row keeps the
values the user entered.

<!-- grid-demo: adding-rows -->

A level can show a blank row after its last row, where the user types a new row.
When the user moves the cursor out of that row after filling it in, the grid
saves it as a new source row. Moving past the last cell of the level also lands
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
  the level's endpoints. Without that option they answer `false`.
  `restLevelSource` throws at construction when `canAppendRow` is given without
  `insertNode`, because the new row is saved through `insertNode`.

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
      // ...fetchPage, rowQuery, and the other write handlers
      insertNode: async ({ node }) => createEntry(node), // throw to fail the draft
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

When `insertNode` throws, the draft stays in the `failed` state with the values
the user typed. The user can correct it and leave the row again to retry. The
runtime emits `phantomRowCommitted` after a save and `phantomRowCreateFailed`
after a failure.

## Draft API

Use the path-local draft API for imperative workflows:

```ts
const level = runtime.root;

level.drafts.add("new-account", { name: "New account" });
level.drafts.setCell("new-account", "name", "Travel");
await level.drafts.commit("new-account");
```

The draft remains path-local. Its commit uses the current level source's create
capability and returns the resulting authoritative row.

## Verify

Typecheck the example and exercise its visible editing, saving, and failure
states. Use only public `@nuagrid/grid` export paths.

See [GridLevelRuntime](/reference/grid-core/level-runtime/) for the
complete draft API and
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the persistence boundary.
