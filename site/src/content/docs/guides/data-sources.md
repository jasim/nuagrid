---
title: "Data sources"
description:
  "Connect local, remote, and custom data while keeping query and write
  ownership explicit."
---

Use `inMemoryGridDataSource()` when rows already live in browser state or when
you are building a local prototype:

```ts
const dataSource = inMemoryGridDataSource({
  schema,
  tree,
  levels: {
    tasks: {
      sortMode: "client",
      filterMode: "none",
      paginationMode: "none",
    },
  },
});
```

This source is useful for demos, import review screens, local drafts, and tests.
It is not an authorization boundary.

For server data, connect the runtime to endpoints you own. The grid can keep row
identity, focus, editing, nested paths, and displayed row snapshots stable, but
your server still owns access control, validation, persistence, and conflict
handling.

## Data source contract

A grid data source gives the runtime one `LevelDataSource` for each level path
it shows: the root level, and each child level when a row expands. For nested
data, resolving a child level starts from the parent row path and row key.

Each level source publishes `LevelSourceState`: a load phase and a snapshot.

```ts
type LevelSourceState = {
  status: "initialLoading" | "ready" | "refreshing" | "initialError" | "refreshError";
  snapshot: LevelSnapshot;
  error?: Error; // in an error phase
  nodesChange?: CellsChange;
};
```

The snapshot holds the rows to show, already filtered, sorted and paged, and
what describes them: footer rows, grouping, the level's new rows that aren't
saved yet (`drafts`), and the state of the user's writes (`cellWrites`,
`rowWrites`, `updating`). The core runtime renders the published rows as-is
and does not run a second filter, sort, or page stage over them. Only a load,
a landing and a failed load change the phase; a write never does.

The built-in sources are `inMemoryGridDataSource()` and
`restGridDataSource()`. Both run on the same sync engine, which shows each
write at once, sends writes to the rows' owner in the order the user made
them, and fetches again after them. To connect another kind of backend,
write an adapter: the code that fetches a level's rows and commits writes.
`syncGridDataSource(adapter)` turns it into a data source with the same
behaviour as the built-in ones. See
[Adapters](/reference/data-sources/contracts-and-state/#adapters).

Query behavior is optional. A source can expose sort, filter, group, and
refetch capabilities through `source.query`. These commands return
`Promise<SourceLoadResult>` and resolve after the source has published the
resulting state. Pagination is not a core runtime command. A source can keep
page state in its own query storage and publish a new snapshot after a page
turn. To turn a page, set the page in that storage and call
`level.data.query.refetch()`: through the level, the refetch saves open edits
first, while the `refetch` of the source object itself does not.

Write behavior is also optional. A level that cannot commit is readonly.
Hosts write through path-local methods such as `level.writeCell()`,
`level.applyChanges()`, `level.createRow()`, and `level.removeRow()`. These
methods validate the current registration and pass the write to the data
source, which tells the host when it is saved or needs the user through the
runtime's `saved` and `failed` events. See
[Editing and saving](/guides/editing-and-saving/#what-the-user-sees-while-a-write-is-saved).

The source read facade is available as `level.data`. Query capabilities remain
source-owned:

```ts
const level = runtime.root;

await level.data.query?.sort?.set([{ colId: "dueDate", direction: "asc" }]);
await level.data.query?.filter?.set({ status: "open" });
await level.data.query?.refetch?.();
```

## REST helper concepts

`restLevelSource` separates mutable query state from request construction:

- `rowQuery` stores page, page size, sort, and filter values.
- `buildRowsRequest` adds fixed filters, parent-row constraints, or transport
  defaults before `fetchPage` runs.
- `sourceOwnedRowQuery(initial)` keeps query state inside a level source.
- `hostBackedRowQuery(state)` adapts a host store to the same source contract.

Use source-owned query state for child levels and embedded grids without visible
controls. Use host-backed query state when toolbar controls, URL state, export
links, and row fetches must share the same query values.

## REST write endpoints

A REST level without a `commit` endpoint is read-only. `commit` saves every
change the grid makes to the level: edited cells, new rows and deleted rows.
The grid sends one commit at a time for the whole data source. Changes the
user makes while one is out wait for the next, so the server takes them in
the order they were made. Once a level's writes go quiet for `refreshDelay`
(5 seconds by default), the level fetches its rows again, together with every
open level above it, so totals and other values the server derives from the
rows catch up.

Most backends save one change per request. `commitEach` builds `commit` from
one endpoint per kind of change:

- `patchCell` saves a cell edit. A grid in which the user only edits existing
  rows needs no other endpoint.
- `insertNode` saves a new row and returns it as saved, under the key the
  server gave it. Without it, adding a row is refused.
- `removeNode` deletes a row. Without it, removing a row is refused.

Each function returns its answer, or says what went wrong:

- `refused(reason)` when the server said no, such as a validation error. A
  thrown error is a refusal too, with its message as the reason. The grid
  marks the cell or row and shows the reason.
- `unknown(reason)` when the grid can't tell whether the server applied the
  change: a timeout, a network error, a 502 or a 504. The grid fetches the
  level at once to find out.

`canAppendRow` decides whether the grid offers a draft row at the bottom of the
level, which is saved through `insertNode`.

For example, a stock-count level that lets the user correct quantities, but not
add or delete products, supplies `patchCell` only:

```ts
const products = restLevelSource({
  rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
  fetchPage: (request) => api.listProducts(request),
  commit: commitEach({
    patchCell: async (op) => {
      const response = await api.patchProduct(op.rowKey, op.colId, op.value);
      if (response.status === 422) return refused(await response.text());
      if (!response.ok) return unknown(response.statusText);
      return { values: await response.json() };
    },
  }),
});
```

A backend that saves a batch in one transaction implements `commit` itself.
See
[REST sources](/reference/data-sources/in-memory-and-rest-sources/#rest-write-endpoints)
for the `commit` signature and
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the order of writes and fetches.

Design the backend around the same questions:

- Which level is being requested?
- Which parent path and parent row does it belong to?
- Which filters, sort, and page should apply?
- Which user is allowed to read or write those rows?

Do not put authorization in hidden columns, fixed filters, or row keys. Treat
those as UI state. Enforce access on the server endpoint that reads and writes
the data.

## Next steps

Continue with the [Data-source reference](/reference/data-sources/).
