---
title: "In-memory and REST data sources"
description:
  "Configure the built-in local and remote data-source factories and query
  ownership."
---

Use the in-memory source for browser-owned rows, examples, and tests. Use the
REST helpers when application endpoints own remote rows and persistence.

## In-memory source

```ts
const dataSource = inMemoryGridDataSource({
  schema,
  tree: [
    {
      rowKey: "project-1",
      levelName: "projects",
      columns: { name: "Migration" },
    },
  ],
  levels: {
    projects: {
      sortMode: "client",
      filterMode: "none",
      paginationMode: "none",
    },
  },
});
```

The in-memory source is not an authorization boundary.

The source keeps every level's rows in one tree: a child level's rows live in
its parent row's `children`. Every edit, insert and removal in a child level,
at any depth, is written there. The grid drops a row's child levels while the
row is out of the displayed rows, for example hidden by a client filter, and
asks the source for them again when it returns; they start from their rows as
last edited. Removing the parent row (`removeRow`) removes them with it. A row
inserted with its own `children` starts from those. The `tree` passed in is
seed data only: the source keeps its own copy. When a level's rows are
replaced (`replaceNodes`), every open level whose rows changed fetches again,
and an open child level shows the child rows of the replacement rows.

The in-memory source runs on the same sync engine as the REST source. Its
commit and fetch answer at once and its `refreshDelay` is 0, so a write is
saved, fetched again and shown in the call that makes it, with one publish.
It fires `saved` for each write. An open editor holds the level's refresh, as
it does for REST: a row that an edit moved out of sort order stays where it
is until the editor closes. The commit restates the footer rows, so totals
don't wait.

A level's `aggregator` option computes summary rows from the level's rows. The
source calls it with the rows it is about to publish, after the client sort,
filter, and page window, and with the level's columns. It calls it again after
every change to those rows, including each edit, insert, and removal, so the
totals follow the user's edits:

```ts
type InMemoryAggregator = (
  nodes: readonly TreeNode[],
  columns: readonly ColumnSchema[],
) => {
  perRowRollup: Map<RowKey, Record<ColId, unknown>>;
  footerRows: FooterRow[];
};

const levels = {
  lines: {
    sortMode: "client",
    filterMode: "none",
    paginationMode: "none",
    aggregator: (nodes) => ({
      perRowRollup: new Map(),
      footerRows: [
        {
          rowKey: "total",
          columns: {
            description: "Total",
            amount: nodes.reduce(
              (sum, n) => sum + Number(n.columns.amount ?? 0),
              0,
            ),
          },
        },
      ],
    }),
  },
};
```

`footerRows` are added after any `footerRows` the level was given. Each entry in
`perRowRollup` is merged into the `rollup` of the row with that key; see
[Summary rows and footers](/guides/advanced-rows/summary-rows-and-footers/).
Because the aggregator sees only the published rows, a filtered or paged level
totals the rows the user can see, not every row.

On a tree level, a client filter (`filterMode: "client"` with `compileFilter`)
keeps each match's ancestors and, by default, its descendants, and publishes the
ancestors that do not match as `treeContextRowKeys`. The level option
`treeMatchContext: "ancestors"` keeps only the ancestors. A client sort orders
the siblings at every depth.

`filterTreeSourceNodes()` applies the same rule for a custom source:

```ts
const { nodes, contextRowKeys, matchCount } = filterTreeSourceNodes(
  allNodes,
  (columns) => String(columns.name).includes("Tax"),
  { parentKeyField: "parent_id", matchContext: "ancestors" },
);
```

It returns `TreeFilterResult`: the kept nodes in input order, the context row
keys, and the number of rows that match themselves. A parent key that names no
row, or a parent loop, ends the walk. `TreeMatchContext` is
`"ancestors" | "ancestors-and-descendants"`.

### Grouping

`groupMode: "client"` gives the level a
[group capability](/reference/data-sources/runtime-data-access/#grouping), and
`initialGroupBy` starts it grouped. The default, `"none"`, gives it none, and
`initialGroupBy` is then ignored.

```ts
const levels = {
  issues: {
    sortMode: "client",
    filterMode: "client",
    compileFilter,
    paginationMode: "none",
    groupMode: "client",
    initialGroupBy: ["status"],
  },
};
```

After its filter and sort, the source groups the rows by each column's
`group.key` (the value itself by default), orders the groups by the column's
`group.compare` (the column's `compare` when it has no `group.key`; otherwise
the order the groups' first rows came in), descending when the sort holds the
column descending, with the `(Blank)` group last, and keeps the sorted order
of rows inside each group. It labels each group with the column's
`group.label`, counts the group's data rows, and computes the `aggregate` of
every column that sets one over them. It publishes the grouped columns and
the groups as `snapshot.grouping`, and lists each group's rows together in
`snapshot.nodes`.

Construction throws for `groupMode: "client"` with `paginationMode: "client"`,
whose groups would cover one page only, and on a tree level, which cannot be
grouped. It also throws when `initialGroupBy` names a column the level does
not have, or one that is not groupable, and for a `"min"` or `"max"`
aggregate on a column without `compare`.

## REST sources

`restLevelSource()` and `restGridDataSource()` separate mutable query state from
request construction:

- `rowQuery` stores mutable page, page-size, sort, and filter values.
- `buildRowsRequest` adds fixed filters, parent-row constraints, or transport
  defaults before a fetch runs.
- `fetchPage` returns
  `{ nodes, totalCount?, footerRows?, treeContextRowKeys? }`. A tree level's
  endpoint sets `treeContextRowKeys` when it returns a filtered tree.
- `sourceOwnedRowQuery(initial)` keeps query state inside a level source.
- `hostBackedRowQuery(state)` adapts application query state to the same source
  command contract.

Use source-owned query state for embedded levels and child levels without
visible controls. Use host-backed query state when toolbar controls, URL state,
exports, and row loading must read the same query store.

Remote endpoints remain responsible for authorization, validation, persistence,
and conflict handling.

## REST write endpoints

```ts
type RestLevelSourceOpts<F = unknown> = {
  fetchPage: (
    req: FetchPageRequest<F>,
    signal: AbortSignal,
  ) => Promise<FetchPageResponse>;
  commit?: CommitEndpoint;
  rowQuery: RowQueryState<F>;
  buildRowsRequest?: BuildRowsRequest<F>;
  canAppendRow?: (ctx: {
    request: FetchPageRequest<F>;
    visibleCount: number;
    totalCount: number | undefined;
  }) => boolean;
  refetchOnChildWrite?: boolean; // default true
  parentKeyField?: string;
  onObserverError?: (error: unknown) => void;
};

type CommitEndpoint = (
  ops: readonly CommitOp[],
) => readonly CommitResult[] | Promise<readonly CommitResult[]>;

type CommitOp =
  | {
      kind: "set";
      rowKey: RowKey;
      colId: ColId;
      value: unknown;
      row: Readonly<Record<ColId, unknown>>;
    }
  | { kind: "insert"; node: TreeNode; atIndex?: number }
  | { kind: "remove"; rowKey: RowKey };

type WriteAnswer = {
  values?: Readonly<Record<ColId, unknown>>;
  footerRows?: readonly FooterRow[];
  parentValues?: Readonly<Record<ColId, unknown>>;
};

type InsertAnswer = TreeNode | (WriteAnswer & { node: TreeNode });

type CommitResult =
  | { status: "fulfilled"; value?: WriteAnswer | InsertAnswer | void }
  | { status: "rejected"; reason: unknown }
  | { status: "unknown"; reason: unknown };
```

`commit` makes the level writable; without it the level is read-only. It saves
the changes of one commit: cell edits (`set`), new rows (`insert`) and deleted
rows (`remove`), in any order or at once, such as in one transaction. It
returns one result per op, in op order:

- `fulfilled`: the server applied the op. A `set` may be answered with the
  values the server holds for the row (`{ values }`). The edited cell shows the
  submitted value unless `values` says otherwise. `row` is the row as the grid
  showed it when the edit was made, with the new value and any other unsaved
  values in it. An `insert` is answered with the saved row, which may carry a
  key or values the server chose. A `remove` is answered with nothing.
- `rejected`: the server refused the op. The reason is shown verbatim.
- `unknown`: the grid can't tell whether the server applied the op, such as
  after a timeout, a network error, a 502 or a 504.

Any answer may also restate the level's `footerRows` and the parent row's
values (`parentValues`), which the grid shows at once, before the refresh that
follows the write. To refuse a whole commit, return a rejected result for each
op. A commit that throws, rejects, or returns the wrong number of results
makes every op unknown. `atIndex` is a hint: the saved row shows where the
draft was until the next fetch shows where the server put it.

An endpoint that saves each change with its own request builds `commit` with
`commitEach`:

```ts
import { commitEach, refused, unknown } from "@nuagrid/grid";

commit: commitEach({
  patchCell: (op) => api.patchCell(op.rowKey, op.colId, op.value),
  insertNode: (op) => api.createRow(op.node),
  removeNode: async (op) => {
    const response = await api.deleteRow(op.rowKey);
    if (response.status === 409) return refused(await response.text());
    if (response.status >= 500) return unknown(response.statusText);
  },
}),
```

`commitEach` sends the ops of one commit together and settles each on its
own. Each function returns its answer, `refused(reason)`, or
`unknown(reason)`. A thrown error is a refusal, with the error's message as the
reason. `insertNode` and `removeNode` are optional: without them, adding or
removing a row is refused. `canAppendRow` decides whether the grid offers a
draft row at the end of the level; without it, it offers none.

`fetchPage` receives an `AbortSignal`. The signal aborts when a newer fetch of
the level replaces this one, or when the level is disposed. The grid ignores
the answer of a replaced fetch either way, so an endpoint can pass the signal
on to `fetch()` or leave it.

## Nested REST levels

`restGridDataSource()` builds one REST level per level path from an endpoint
factory, and runs every level on one queue of writes. The factory is called
each time a level opens, and to commit to a path whose level isn't open, such
as one renamed to a saved key. A child level's factory receives `ancestors`, the row keys of the rows
above it, from the root down to the parent row. Read one ancestor's row key with
`ancestor(ancestors, levelName)`:

```ts
import {
  ancestor,
  commitEach,
  restGridDataSource,
  sourceOwnedRowQuery,
} from "@nuagrid/grid";

const dataSource = restGridDataSource({
  schema,
  endpoints: {
    customers: () => ({
      rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
      fetchPage: (request) => api.listCustomers(request),
    }),
    invoices: ({ ancestors }) => {
      const customerId = ancestor(ancestors, "customers");
      return {
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
        fetchPage: (request) => api.listInvoices(customerId, request),
        commit: commitEach({
          patchCell: (op) => api.patchInvoice(customerId, op),
        }),
      };
    },
  },
});
```

`ancestor()` throws when the chain has no entry for the level name, and the
error message lists the chain, for example
`No ancestor at level 'customer' — chain is [customers→c-17]`. A misspelled or
renamed level therefore fails where the endpoint is built. The root level's
factory receives an empty chain.

```ts
type AncestorEntry = { levelName: string; rowKey: RowKey };
type AncestorChain = ReadonlyArray<AncestorEntry>;

function ancestor(chain: AncestorChain, levelName: string): RowKey;
```

`ancestor`, `AncestorEntry`, and `AncestorChain` are exported from
`@nuagrid/grid`.

## Timing

`restGridDataSource()` takes `refreshDelay` (default 5000 ms), `refreshMaxWait`
(default 30000 ms) and `resolveUnknown`; `restLevelSource()` takes the first
two. A write is shown at once. Once it settles, its level and every open level
above it (unless `refetchOnChildWrite: false`) show `updating`, and fetch
again once their writes go quiet for `refreshDelay`, or after
`refreshMaxWait`. An open editor at the level holds that refresh. A write
whose answer was lost makes its level fetch at once to find out. See
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the order of writes, the outcomes and the events.

A level has at most one fetch in flight: a new one aborts the one before,
whose answer is ignored. A load that a caller awaits (a page turn, a sort, a
refresh) settles with whichever fetch lands, until a newer load settles it as
`superseded`. A failed refresh after a write is retried with backoff; a failed
first load shows the error with Retry and waits for the user.

## Related documentation

- [Data sources guide](/guides/data-sources/)
- [Data-source contracts and state](/reference/data-sources/contracts-and-state/)
- [Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
