---
title: "Data-source contracts and state"
description:
  "Look up GridDataSource, LevelDataSource, snapshots, query capabilities, and
  lifecycle."
---

Use these contracts when connecting a backend of your own or adapting an
application store to GridCore. The grid's side is the data source; your side
is an [adapter](#adapters).

## GridDataSource

A `GridDataSource` acquires the root source and resolves one source for each
materialized child path.

```ts
type GridDataSource = {
  rootSource(): LevelDataSource;
  resolveChild(
    parentPath: GridPath,
    parentRowKey: RowKey,
    childLevelName: string,
  ): LevelDataSource;
  canHaveChildRows(
    parentPath: GridPath,
    node: TreeNode,
    childLevelName: string,
  ): boolean;
  hasUnsavedWork?(): boolean;
  onWrite?(listener: (event: WriteEvent) => void): () => void;
  onRename?(listener: (path: GridPath, from: RowKey, to: RowKey) => void): () => void;
  dispose(): void;
};
```

The runtime calls `rootSource()` during construction. It calls `resolveChild()`
the first time a row expands. Collapse retains the resolved source for reuse.
A row that leaves the level's loaded rows, for example on a page change, is
collapsed and its child sources are released. A level source resolved again
for a path shows the user's writes made through the one before it.
`runtime.dispose()` disposes every level source and then the grid source.

`canHaveChildRows()` says whether one child level of a row can hold rows. A row
expands into its child levels only when at least one of them can. Answer from
`node` and the source's configuration only: the grid asks again when a snapshot
of the level replaces the node, and then registers or releases that row's child
levels. A source that learns its child rows by fetching them, or that cannot
tell, returns `true`. `inMemoryGridDataSource` answers `true` when the child
level has children or footer rows for the row, or is writable;
`restGridDataSource` always answers `true`.

`hasUnsavedWork()` says whether disposing the source now would drop something
the user is waiting for or can still act on. `onWrite()` reports the `saved`
and `failed` events the runtime re-emits (see
[Events](/reference/data-sources/writes-and-reconciliation/#events)).
`onRename()` reports a new row whose saved key differs from its draft's key,
before the levels publish the saved row, so the runtime can move the cursor
and an open edit with it.

## Source state

```ts
type LevelSnapshot = {
  readonly nodes: readonly TreeNode[];
  readonly footerRows?: readonly FooterRow[];
  readonly treeContextRowKeys?: readonly RowKey[];
  readonly grouping?: SnapshotGrouping;
  readonly epoch: Epoch;
  readonly sort?: readonly SortDescriptor[];
  readonly drafts?: readonly PhantomRow[];
  readonly cellWrites?: ReadonlyMap<RowKey, ReadonlyMap<ColId, CellWriteState>>;
  readonly rowWrites?: ReadonlyMap<RowKey, RowWriteState>;
  readonly updating?: { readonly level: boolean; readonly rows: readonly RowKey[] };
};

type SnapshotGrouping = {
  readonly by: readonly ColId[]; // grouped columns, outermost first
  readonly groups: readonly SnapshotGroup[];
};

type SnapshotGroup = {
  readonly key: unknown; // the group key of `by[depth]`; null for (Blank)
  readonly label: string;
  readonly count: number; // data rows
  readonly aggregates: Readonly<Record<ColId, unknown>>;
  readonly groups?: readonly SnapshotGroup[]; // inner groups, or
  readonly rowKeys?: readonly RowKey[]; // the group's rows
};

type CellWriteState =
  | { readonly kind: "pending" }
  | { readonly kind: "rejected"; readonly reason: string; readonly value: unknown }
  | { readonly kind: "unconfirmed"; readonly reason: string; readonly value: unknown };

type RowWriteState =
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "unconfirmed"; readonly reason: string };

type LevelSourceState = {
  readonly status:
    | "initialLoading"
    | "ready"
    | "refreshing"
    | "initialError"
    | "refreshError";
  readonly snapshot: LevelSnapshot;
  readonly error?: Error; // in an error phase
  readonly nodesChange?: CellsChange;
};
```

The status is the level's load phase. Until the first load succeeds it is
`initialLoading` or `initialError`. From then on it is `ready`, `refreshing`,
or `refreshError`, and it never returns to an `initial*` phase while the level
is open. Only starting a load, a landing and a failed load change it; a write
never does. A loaded level may have zero rows.

Snapshots contain display-ready rows. Every `TreeNode` includes its own stable
`rowKey`. The runtime renders source order and does not apply a second sort,
filter, or page stage.

On a [tree level](/guides/hierarchical-grids/#tree-data), `nodes` is the
flat list the grid builds the tree from. A filtered tree keeps each match's
ancestors so the match shows in place. `treeContextRowKeys` names the ancestors
that are present only because a descendant matched. The grid marks those rows as
context and, in the first ready snapshot after the source's filter changes,
expands them. Other snapshots under the same filter leave expansion to the
user. A REST source returns the same field from `fetchPage`.

On a grouped level, `grouping` carries the groups the source made (see
[Row grouping](/guides/sorting-and-search/#row-grouping)). The grid shows a
group row for each group, and a value cell on it only for the columns its
`aggregates` name. A tree level's snapshot must not carry `grouping`, and a
tree level's source must not expose `query.group`: the grid throws.

`epoch` names one subscription to the level's query. Two snapshots with the
same epoch are the same rows with newer data; a new epoch is a new
subscription, such as after a sort, filter, page or grouping change, or an
expand. The grid stamps it. `sort` is the sort of the request that brought
the rows, so a header's `aria-sort` describes the rows on screen until a new
sort's rows land.

`drafts` lists the level's new rows that aren't saved yet, in the order they
were made, each with its state; see
[Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/#draft-states).

### Cell write state

`cellWrites` lists the cells whose last write is still being saved, was
refused, or couldn't be confirmed, keyed by row key and then by column id. A
cell that is not in the map has no such write.

- `{ kind: "pending" }` lasts from the edit until the write is saved or marked.
  A write whose answer was lost stays pending until the fetch that finds out
  lands.
- `{ kind: "rejected", reason, value }` lasts from the refusal until the cell
  is edited again. The cell shows the server's value; `value` is the user's.
- `{ kind: "unconfirmed", reason, value }` marks a write whose answer was lost
  when the last fetch shows the row with another value. The cell shows the
  server's value; `value` is the user's. A later fetch that shows the user's
  value, or a new edit of the cell, clears it.

`rowWrites` marks rows whose remove was refused, or couldn't be confirmed
while the last fetch shows the row, in the same way.

`updating` says what may be out of date because a write settled and the level
hasn't fetched since: the footer and group headers (`level`), and the master
rows above a write in a detail level (`rows`).

The grid shows each `cellWrites` entry on the cell as `data-cell-write`; see
the
[Grid DOM state contract](/reference/dom-and-styling-contract/#cell-write-state).
The in-memory source saves each write in the call that makes it, so its cells
are never pending. `CellWriteState` and `RowWriteState` are exported from
`@nuagrid/grid`.

### Saying how the nodes changed

A state may carry `nodesChange`, which says how its `snapshot.nodes` was made
from the nodes of the state the source published before it, when only some of
them were replaced in place, such as by a cell write. Without it, the grid
treats the new nodes as a new level: it validates and copies every row and
derives the displayed rows again, in time proportional to the level's rows.
With it, a cell write costs time proportional to the rows it wrote, apart from
one pointer compare over the level; the level keeps its row sequence, and only
the written rows' subscribers are woken.

The data source publishes these changes itself for the user's cell writes. An
adapter can also say how its fetch answer was made from its previous answer
for the level, with `FetchAnswer.change`, and the level then publishes the
landing as a change. The in-memory adapter does this.

```ts
type CellsChange = {
  kind: "cells";
  from: readonly TreeNode[];
  at: readonly number[];
  colIds: readonly ColId[];
};
```

The change says that `nodes` was made from the list `from` by replacing the
nodes at the positions `at`:

- `from` is the very `nodes` array of the previous answer (or state), not a
  copy, and that array was frozen (`Object.freeze`) when it was handed over, so
  it cannot have changed since. Positions mean nothing against any other list.
  In practice: freeze every `nodes` array you answer with.
- `nodes` has the same length as `from`, and every position not in `at` holds
  the very same node object (`===`).
- A replaced node keeps its row key and the value of every column not in
  `colIds`. Anything else on it (other cell values, its kind, rollup, child
  rows or child footer rows) may change.

The grid follows the change only when `from` is the list it last read, and the
rest of the snapshot is as it was. Otherwise it rebuilds the level. The grid
checks every change it follows. A change that breaks the rules above is a bug
in the adapter: the grid reports it through the runtime's `onObserverError`
(or the environment's `reportError`) and rebuilds the level, so the grid stays
correct.

The grid copies only the replaced nodes. Nodes whose record, `columns`,
`rollup`, `children` and child lists are frozen are taken without a copy.
`CellsChange` is exported from `@nuagrid/grid`.

## LevelDataSource

```ts
type LevelDataSource = {
  state(): LevelSourceState;
  subscribe(listener: () => void): () => void;
  dispose(): void;
  query?: LevelQueryCapabilities;
  write?: LevelWrites;
};
```

A source without `write` is readonly. `write` is the runtime's: the level
runtime calls it, and hosts write through `GridLevelRuntime`. Query capabilities are optional and
awaitable:

```ts
type LevelQueryCapabilities = {
  sort?: {
    current(): readonly SortDescriptor[] | undefined;
    set(sort: readonly SortDescriptor[] | undefined): Promise<SourceLoadResult>;
  };
  filter?: {
    current(): unknown;
    set(filter: unknown): Promise<SourceLoadResult>;
  };
  group?: {
    current(): readonly ColId[] | undefined;
    set(by: readonly ColId[] | undefined): Promise<SourceLoadResult>;
  };
  refetch?: (opts?: { newEpoch?: boolean }) => Promise<SourceLoadResult>;
};

type SourceLoadResult =
  | { kind: "ready"; state: LevelSourceState }
  | { kind: "error"; state: LevelSourceState }
  | { kind: "unchanged"; state: LevelSourceState }
  | { kind: "superseded" }
  | { kind: "disposed" };
```

The promise resolves after the source publishes its resulting state. Pagination
remains a source or host concern. `refetch({ newEpoch: true })` says the host
changed a query it keeps outside the setters, such as a page, so the rows are
a new subscription.

## Adapters

An adapter is the code between the grid and the rows: it fetches a level's
rows and commits writes. `syncGridDataSource(adapter)` makes a
`GridDataSource` of it, with the same write order, refresh and events as the
built-in sources, which are adapters too (`restGridAdapter`,
`inMemoryGridAdapter`).

```ts
type GridAdapter = {
  rootPath: GridPath; // rootPath(schema.rootLevel)
  level(path: GridPath): AdapterLevel;
  canHaveChildRows(parentPath: GridPath, node: TreeNode, childLevelName: string): boolean;
  refreshDelay?: number; // default 5000 ms
  refreshMaxWait?: number; // default 30000 ms
  resolveUnknown?: (
    ops: readonly { path: GridPath; op: CommitOp }[],
  ) => readonly Resolution[] | Promise<readonly Resolution[]>;
  onRowsChanged?: (notify: (path: GridPath) => void) => () => void;
  dispose?: () => void;
};

type AdapterLevel = {
  fetch(signal: AbortSignal): {
    request: unknown;
    sort?: readonly SortDescriptor[];
    answer: FetchAnswer | Promise<FetchAnswer>;
  };
  request?: () => unknown;
  commit?: CommitEndpoint;
  query?: AdapterQuery;
  canAppendRow?: (ctx: {
    request: unknown;
    visibleCount: number;
    totalCount: number | undefined;
  }) => boolean;
  refetchOnChildWrite?: boolean; // default true
  parentKeyField?: ColId;
  dispose?: () => void;
};

type FetchAnswer = {
  nodes: readonly TreeNode[];
  change?: CellsChange;
  footerRows?: readonly FooterRow[];
  treeContextRowKeys?: readonly RowKey[];
  grouping?: SnapshotGrouping;
  totalCount?: number;
};
```

`level(path)` is called when a level opens, and to commit to a path whose
level isn't open, such as one renamed to a saved key. Each call to `fetch`
sends a new request; `signal` aborts when a newer fetch replaces it.
`request()` returns the request a fetch would send now: a refetch whose
request differs from the rows' own is a new subscription. The query setters
in `query` change the level's query state only and return `"changed"` or
`"unchanged"`; the grid fetches after a change. `commit` takes the same
`CommitEndpoint` as a REST level; see
[REST write endpoints](/reference/data-sources/in-memory-and-rest-sources/#rest-write-endpoints).
`onRowsChanged` lets the adapter say that the rows at a path changed outside
the grid, and the grid fetches that path.

An adapter keeps four obligations:

- A commit completes: it fulfils, rejects, or throws.
- Each fetch is a fresh request, not a cached answer from before a write.
- An insert's answer carries the saved row, under its saved key.
- Row keys are unique across clients, including the keys `makeRowKey` makes.

To mix the built-in levels, such as a REST root level with in-memory child
levels, return `restLevelAdapter(opts)` or `inMemoryLevelAdapter(...).level`
from `level(path)`. `restLevelSource`, `inMemoryLevelSource`, and
`inMemoryReadonlyLevelSource` build a single level source on its own, with its
own queue of writes.

## Related documentation

- [Schema, rows, paths, and identity](/reference/grid-core/schema-rows-and-identity/)
- [Runtime data access](/reference/data-sources/runtime-data-access/)
- [Hierarchical grids](/guides/hierarchical-grids/)
