---
"@nuagrid/grid": minor
---

Every data source now runs on one sync engine: the in-memory source, the
REST sources, and any source a host writes. It shows each write at once,
sends writes to the server in the order the user made them, fetches again
after them, and tells the host what became of each write. It replaces the
write paths of 0.10.1 and much of their API.

Data sources of your own (breaking):

- A source that saves writes is now an adapter. A `GridAdapter` gives, per
  level path, an `AdapterLevel`: `fetch(signal)`, which returns the request
  and its answer, a `commit` endpoint when the level can be written, and
  query setters that return `"changed"` or `"unchanged"`.
  `syncGridDataSource(adapter)` makes the `GridDataSource`. An adapter's
  commit always completes, each fetch is a fresh request, an insert's answer
  carries the saved row under its saved key, and row keys are unique across
  clients.
- `WriteCapability` is removed, with `CreateNodeResult` and `ReconcileEvent`.
  `LevelDataSource.write` is now `LevelWrites`, the engine's inputs, which
  only the runtime calls. A read-only `LevelDataSource` of your own still
  works.
- `LevelSourceState` is one shape, `{ status, snapshot, error?, nodesChange?
  }`. The `previous` snapshot of a `refreshing` or `refreshError` state is
  gone, and `nodesChange` is valid in any phase.
- `LevelSnapshot.epoch` is required. It names one subscription to the
  level's query: a sort, filter, page or grouping change, or an expand,
  starts a new one. The engine stamps it; an adapter never states one.
  Snapshots also carry `drafts`, `cellWrites`, `rowWrites`, `updating` and
  the `sort` of the request that brought the rows.
- `GridDataSource.resolveChild` returns a fresh level source on every call,
  which shows the writes made through an earlier one for the same path.
  `GridDataSource` gains optional `hasUnsavedWork`, `onWrite` and `onRename`.
- `query.refetch({ newEpoch: true })` says the host changed a query it keeps
  outside the setters, such as a page.
- To mix built-in levels, such as a REST root level with in-memory child
  levels, return `restLevelAdapter(opts)` or `inMemoryLevelAdapter(...).level`
  from the adapter's `level(path)`. The built-in sources are
  `syncGridDataSource` over `restGridAdapter` and `inMemoryGridAdapter`, for
  a host that wraps their calls (`inMemoryGridDataSourceOver` for the
  in-memory one).

REST endpoints (breaking):

- One endpoint, `commit(ops)`, replaces `patchCell`, `insertNode` and
  `removeNode`. An op is a cell write (`{ kind: "set", rowKey, colId, value,
  row }`), a new row (`{ kind: "insert", node, atIndex? }`) or a deleted row
  (`{ kind: "remove", rowKey }`). A host that saves one call per change
  passes `commit: commitEach({ patchCell, insertNode, removeNode })`, each
  function taking its op; without `insertNode` or `removeNode`, adding or
  removing a row is refused. `restLevelSource` no longer throws at
  construction for a partial set of endpoints.
- A set's answer is `{ values?, footerRows?, parentValues? }`: the values the
  server holds for the row, and the level's footer rows and the parent row's
  values when it restates them, all shown at once. An answer that leaves out
  the edited cell settles it at the submitted value. `PatchCellResponse` and
  its `value`, `patch`, `row` and `reload` answers are gone.
- `fetchPage` receives an `AbortSignal` as its second argument, which aborts
  when a newer fetch replaces the call or the level is disposed.
- `restGridDataSource` takes `refreshDelay`, `refreshMaxWait`,
  `resolveUnknown` and `onObserverError`; `restLevelSource` takes
  `refreshDelay` and `refreshMaxWait`. An endpoint may set
  `refetchOnChildWrite` and, on a tree level, `parentKeyField`. The endpoint
  factory is also called to commit to a path whose level isn't open.
- `PatchCellRequest`, `PatchCellResponse`, `InsertNodeRequest` and
  `RemoveNodeRequest` are replaced by `CommitOp`, `CommitResult`,
  `CommitEndpoint`, `WriteAnswer`, `InsertAnswer` and `CommitEachEndpoints`,
  with `refused`, `unknown`, `Refused` and `Unknown`.

Outcomes:

- A commit returns one result per op, in op order: `fulfilled`, `rejected`
  (refused, with a reason shown verbatim) or `unknown` (the grid can't tell
  whether the server applied it: a timeout, a network error, a 502 or 504).
  Under `commitEach` a function returns its answer, `refused(reason)` or
  `unknown(reason)`, and a throw is a refusal. A commit that throws, rejects
  or returns the wrong number of results makes every op unknown, so a
  transactional endpoint refuses a commit by returning a rejected result for
  each op. An insert answered without a saved row is unknown too.
- A refused cell shows the server's value, with a rejected mark that keeps
  the user's value and the reason until the cell is edited again (breaking:
  the typed value used to stay). A host that restored the value itself on
  `rejected` must stop, or it sends a second write.
- An unknown write is never sent again by the grid. Its level fetches at
  once, or asks the host's `resolveUnknown`. A set the fetch shows is saved;
  one the fetch shows with another value is marked `unconfirmed`. A new row
  stays `maybeSaved` until a fetch shows its key.
- Each cell's write state is in `snapshot.cellWrites` and on the cell as
  `data-cell-write` (`pending`, `rejected` or `unconfirmed`); a rejected cell
  has `aria-invalid="true"` and the title `Not saved: <reason>`. The
  ColumnPreset stylesheet dims a pending cell and marks a rejected one
  (`--nua-grid-cell-pending-opacity`, `--nua-grid-cell-rejected-mark-color`).
  `rowWrites` marks a remove that was refused or couldn't be confirmed.

Events (breaking): `saved` and `failed` replace `mutationCommitted`,
`cellReconciled`, `phantomRowCommitted` and `phantomRowCreateFailed`, and
`level.data.onReconcile` is removed. The data source reports the same events
through `GridDataSource.onWrite`.

- `saved { path, op, value?, node?, draftKey? }` fires when a write is
  answered or a fetch confirms it. A set carries the value the server holds
  (`agreed` and `diverged` before); an insert carries the saved row and the
  draft's key (`phantomRowCommitted` before).
- `failed { path, op, mark, reason }` fires when a write gets a mark that
  asks the user to act: `rejected`, `unconfirmed` or `mayHaveBeenSaved`.
- Nothing fires when a write is made: code that recorded user edits from
  `mutationCommitted` listens to `saved`. A `saved` can follow a `failed`
  for the same write.

Order and timing:

- A data source has one queue of writes and one commit in flight; all levels
  of a `restGridDataSource` share them, and a `restLevelSource` has its own.
  A commit holds writes for one level path, so a paste goes out as one
  commit. A newer value for a cell still waiting replaces the waiting one.
  Writes still reach the server after their level is paged, filtered or
  collapsed away.
- Once a write settles, its level and every open level above it (unless it
  sets `refetchOnChildWrite: false`) fetch again when their writes go quiet
  for `refreshDelay` (default 5 s; 0 in memory), or after `refreshMaxWait`
  (default 30 s) when they keep falling behind. An open editor at the level
  holds that refresh. Until it lands, `snapshot.updating` says that the
  footer, group headers or master rows above may be out of date, and an
  edited row stays where it is under the current sort and filter. This
  refresh does not show `refreshing`; a failed one shows `refreshError` and
  is retried with backoff.
- A level has one fetch in flight: a new one aborts the one before. A load a
  caller awaits settles with whichever fetch lands, until a newer sort,
  filter, page or refetch settles it as `superseded`.
- The in-memory source answers at once, so a write there is saved, fetched
  again and shown in the call that makes it, with one publish, and fires
  `saved`.

Drafts and new rows:

- Drafts live in the data source, in `snapshot.drafts`, in the order they
  were made. `PhantomRowState` gains `maybeSaved`: the insert's answer was
  lost, and the grid sends the draft again only on an explicit
  `drafts.commit`, since a second insert may duplicate the row.
- A saving draft takes edits. Each is a set queued behind the insert and
  sent to the saved row.
- When the saved row's key differs from the draft's, the grid moves the
  cursor, the selection, an open editor and the row's expansion to the saved
  key.
- `level.createRow(node)` and `level.drafts.commit(rowKey)` resolve with
  `{ node }`, the saved row under its saved key, once the insert is answered
  (breaking: their `atIndex` argument and the `CreateNodeResult` answer are
  gone). `createRow` is a draft saved at once, in order with the other
  writes.
- `level.addSavedRow` is removed (breaking). To show a row saved elsewhere,
  refetch the level, or have the adapter's `onRowsChanged` name its path.
- A draft can be added and saved in any load phase, including while its
  level loads, refreshes or after a failed load.

Closing: `runtime.dispose()` drops the writes not yet sent and waits for
nothing. Every promise the grid gave for an unsettled write, such as from
`createRow`, `removeRow` or `drafts.commit`, rejects at once with
`DataSourceClosedError`, and `level.data` listeners stop.
`runtime.hasUnsavedWork()` and `GridDataSource.hasUnsavedWork()` say
beforehand whether closing would drop anything: a write queued or out, a
draft, a pending cell or a mark.
