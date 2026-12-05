# sync: the snapshot causal design

The data layer of the grid, as
[DESIGN.md](DESIGN.md) specifies it. One
kernel serves every data source: the REST adapter, the in-memory adapter, and
any adapter a host writes.

```
state.ts      the clock, the log, the commit in flight, one record per level
relations.ts  includedIn, reaches, needed, dirty, held, covers, replaces,
              the row rule (takeCommit)
view.ts       view, the cell and row marks, updating, hasUnsavedWork
rules.ts      every rule, by name (the reference model's names)
plan.ts       plan(state, input): the steps the input leads to, in order
apply.ts      apply(state, step): carries one step out, decides nothing
driver.ts     the queue of inputs, the effects, the timers, the publishes
level.ts      a level source, as a projection of the state at one path;
              syncGridDataSource(adapter)
```

The first six are the kernel. They are pure: no promise, timer or
subscriber. `scripts/sync-kernel-check.mts` in `examples/property-fixture`
holds the kernel to the reference model (`model/sync-model.ts`): for the
model's scopes, the same events lead both to the same plan, rule for rule,
and the same views, marks, `dirty` and unsaved-work answer.

## The contract (data-sources/types.ts)

- **Adapters, not level sources.** A data source is
  `syncGridDataSource(adapter)`. A `GridAdapter` gives, per level path, an
  `AdapterLevel`: `fetch(signal)` (the request and its answer, or a promise
  of it), `commit` (a `CommitEndpoint`, when the level can be written), the
  query setters (which return `"changed"` or `"unchanged"`),
  `canAppendRow`, `refetchOnChildWrite`, `parentKeyField`. And for the data
  source: `refreshDelay` (default 5 s; in memory 0), `refreshMaxWait`
  (30 s), `resolveUnknown`, `onRowsChanged`.
- **`LevelSourceState`** is `{ status, snapshot, error?, nodesChange? }`:
  the load phase beside the snapshot. Only a load, a landing and a failed
  load change the phase. `nodesChange` is valid in any phase within one
  epoch.
- **`LevelSnapshot.epoch`** is required, and stamped by the grid: a new
  epoch is a new subscription (a query change, a page turn, an expand).
- **Drafts are in the snapshot** (`snapshot.drafts`), in the order they were
  made, with their state: `editing` (unsaved), `saving`, `failed`
  (refused), `maybeSaved`. The runtime keeps only its blank entry rows
  (`runtime/draft-rows.ts`).
- **Marks**: `cellWrites` (pending, rejected, unconfirmed), `rowWrites`
  (a remove refused or unconfirmed), `updating` (`level`: the footer and
  group headers may be out of date; `rows`: master rows above a write).
- **Writes are inputs** (`LevelWrites`): `edit`, `remove`, `addDraft`,
  `saveDraft`, `discardDraft`, `retry`, `keepServerValue`, `editorOpen`,
  `canAppendRow`. Each is shown at once and goes to the server in the order
  the user made it, one commit at a time per data source.
- **Commit results** are per op: `fulfilled`, `rejected` (refused) or
  `unknown`. A commit that throws, rejects or returns the wrong number of
  results makes every op unknown. `commitEach` builds an endpoint from one
  host function per op; a function returns its answer, `refused(reason)` or
  `unknown(reason)`, and a throw is a refusal.
- **An insert's answer carries the saved row** (its key may differ from the
  draft's; the grid renames).
- **Two host events**: `saved` and `failed` (`GridDataSource.onWrite`,
  and the runtime's `saved`/`failed` events). Nothing fires when a write is
  made.
- **Closing** (`dispose`) drops what isn't sent, rejects every unsettled
  write promise with `DataSourceClosedError`, and waits for nothing.
  `hasUnsavedWork()` says beforehand whether that would drop anything.

## Timing

A write is shown at once. Its level, and every live level above it (unless
`refetchOnChildWrite: false`), shows `updating` once the write settles, and
fetches again once its writes go quiet for `refreshDelay`, or after
`refreshMaxWait`. An open editor at the level holds that refresh. A write
whose answer was lost (`unknown`) makes its level fetch at once to find out.
The in-memory adapter answers at once and its delay is 0, so a write there
is answered, fetched again and released in the task it is made in, with one
publish.
