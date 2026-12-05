# Grid runtime

The runtime turns a static grid schema and a hierarchy of data sources into a
live grid. It is a plain TypeScript object. React reads it through external
store subscriptions, but the runtime does not depend on React.

Start with `GridRuntime`. It represents the whole running grid. A
`GridLevelRuntime` represents one registered `GridPath`. Most application code
works with a level because rows, selection, drafts, expansion, and writes all
belong to a path.

## What the renderer may use

Every input the grid's React layer handles reaches the runtime through the
public API: `controllerFor(runtime, path)`, `cursorManagerFor(runtime)`, and
`GridLevelRuntime`. That covers every key, press, click, edit, cursor move and
selection change. A toolbar, a test, or a coding agent that makes the same call
gets the same result, in the same order, because it runs the same code. The
controller turns renderer-neutral input (`handleKey`, `handleCellPointer`,
`handleRowPointer`, `handleRowSelectorPointer`, `handleRowSelectorKey`)
into intents. The coordinator composes the steps of each intent. The renderer
only decides which DOM element sends which call.

What the renderer draws comes through the public API too: displayed rows, the
child levels shown under each row (`childLevels.shown()`, `subscribeShown`), a
cell's `activation` render prop (`level.cellActivation`), the level registry
(`registeredLevels`, `subscribeLevels`) and the cursor's level
(`currentCursorPath`). Observers that React releases late check
`runtime.isDisposed()` before they read, because every other read throws once
the runtime is disposed. The renderer takes nothing from the kernel; the
`RuntimeKernel` (`runtimeInternalsFor`) is for `runtime-controls.ts` and the
runtime's own modules.

## The runtime model

A grid schema describes level names and their parent-child relationships. A
`GridPath` identifies one occurrence of a level in the live hierarchy. The root
path contains only the root level name. Each child step adds the parent row key
and the child level name.

For example:

```text
orders
orders.ord-1.lines
orders.ord-1.lines.line-4.notes
```

The schema is static. Paths are dynamic. Expanding `ord-1` can register the
`orders.ord-1.lines` path. The same `lines` schema can appear at a different
path under another order.

Each registered path has four relevant resources:

- A source publishes data and loading state.
- A displayed-row store turns source rows and drafts into the rows the grid
  can render and navigate.
- A controller stores path-local interaction state such as cell selection,
  row selection, focus mirrors, and editing.
- A `GridLevelRuntime` provides the path-bound read, command, and subscription
  surface.

The coordinator belongs to the whole runtime. It stores cross-path state such
as the global cursor and expansion. The cursor manager updates the global
cursor and the matching path-local focus mirror together.

## Construction

`createGridRuntime` performs these steps in order:

1. It snapshots and validates the schema and interaction configuration.
2. It installs the initial host event listeners. They can observe the first
   runtime transition.
3. It creates the source registry, draft lifecycle, displayed-row runtime, and
   mutation boundary.
4. It acquires and registers the root source, then creates the root
   `GridLevelRuntime`.
5. It creates the coordinator, cursor manager, interaction runtime,
   boundary-loading runtime, and row-operation controller.
6. It binds the complete internal graph and returns the public runtime.

Construction either produces a complete runtime or disposes every resource it
already acquired. A caller never receives a partly constructed runtime.

The runtime snapshots the schema. Replacing or mutating the caller's schema
object does not reconfigure a running runtime. Create a new runtime for a new
schema.

## Path registration

The source registry is the authority for which paths currently exist.
`runtime.registeredLevels()` is a path-bound view of the same registry.

The root path is registered eagerly. Child paths are registered when their
parent row is expanded, through `level.childLevels`, or when a row loads into
an expanded state. `registerExpandedChildSources` in `runtime.ts` is the one
place that registers them. Registration happens before the coordinator
publishes the expanded state. A subscriber that observes the expansion can
therefore resolve every declared child level immediately.

A row can expand into child levels when its kind can expand (`rowCanExpand`)
and the data source says one of its level's child levels can hold rows
(`GridDataSource.canHaveChildRows`). `rowExpandsIntoChildLevels` is that rule;
the chevron, the keyboard, the expand verbs and registration read it. Whether a
row shows its child levels is `isChildLevelExpanded`, which both public
`isExpanded` ports answer from. When a snapshot changes a row's answer, the
snapshot handling registers or releases that row's child levels, so the
renderer and visible-order can read the stored expansion and the registered
child paths.

One expansion registers child levels in schema declaration order. The same
order is used when children render and when visible-order navigation walks the
grid.

Collapsing a row does not unregister its child paths. Their sources,
controllers, and interaction state remain available for a later expansion.
Removing the parent row is different. It unregisters the entire descendant
subtree from deepest path to shallowest path.

Each registration receives an opaque `LevelHandle`. A path can be removed and
later registered again. The new registration receives a new handle. Old level
objects and subscriptions therefore cannot start reading the new resource by
accident.

## Run to completion

The runtime handles its inputs one at a time, in the order they arrive, from
one queue (`mailbox.ts`, the design's "Run to completion"): a command (a
user's or the host's intent through the public API), a source's publish, and
the host being told of a write (`saved`, `failed`). An input raised while
another is handled waits at the back of the queue, and the queue is empty
again before the outermost call returns. A data source publishes inside the
write call that changed it, so a command that writes hands the source its
input at once, and the runtime handles the publish once the command is done:
no step runs inside another. A host listener that writes from `saved` sees
its write handled after the change that told it, and every listener hears of
one write before anything of the write it led to.

A step that reads what its own write did waits for it: it runs behind the
inputs queued so far (`behindQueued`). A cursor move is the main case (see
"Edits and cursor moves"); a draft's save after committing an editor open on
it, and a blank row that leaves once the log shows the draft written into
it, are the others.

What a step tells the host is an effect, run once the step is done, in the
order raised: the runtime's events (`runtime.on`) and the wake-ups of every
subscription the host makes (a level's, `level.data`'s, the cursors', a
controller's, `subscribeLevels`). A listener therefore sees the state the
whole step left, and one that unsubscribed by then hears nothing. A command a
host listener makes, or host code the runtime calls (a column's activation,
`makeRowKey`), while the runtime is busy waits its turn behind the queued
inputs; the inputs go first, since they only bring the runtime up to what
the sources already hold. A waiting command answers at once: an async one
with a promise that settles once it has run; `writeCell`, `drafts.setCell`
and a controller's input ports with `true` (taken); `focusRow` with whether
a loaded row holds the key then; `tree.addChild` with the new draft's row
id, its parent checked and its key chosen at the call. A void command that
throws while it waits is reported through `onObserverError`.

## A source notification

A `LevelDataSource` must publish its new state through `state()` before it
notifies subscribers. The registry reads that state when the source
notifies, and the runtime handles it in its turn, each publish with its own
state, in this order:

1. The registry snapshots the source state and preserves stable object
   identities where the source data is unchanged.
2. The registry checks that row keys are unique. An identity failure becomes a
   source error state and disables writes for that path.
3. The registry updates row membership generations. Row operation targets use
   these generations to reject stale targets.
4. A row that left the snapshot, by a removal, a page change or a refetch,
   loses its expansion toggle and its child levels are unregistered.
5. The draft lifecycle removes blank append drafts that are no longer eligible
   and creates the blank first-row draft when an empty writable level allows
   one. A blank draft whose open editor holds typed text is not blank: the
   draft, the edit and the cursor on it stay through the refresh, as through
   one a sort starts.
6. An existing displayed-row store derives the next read model. A path with no
   displayed-row store waits and derives from current state on its first read.
7. The draft lifecycle moves each draft whose key a row of the snapshot holds
   off that key, once the displayed rows show the row, so a cursor on the
   draft can follow it (see "Writes and drafts").
8. Independent row selection is normalized before displayed-row subscribers
   run. A subscriber therefore observes selection that matches the new rows.
9. A pending loaded-boundary navigation may land on the newly loaded edge.
10. The runtime emits `levelStatusChanged` when the status changed.
11. `level.data` subscribers run after the runtime has finished the preceding
    bookkeeping.

Step 1 takes rows that are already frozen, as this package's sources publish
them, without a copy (`data-sources/immutable-snapshot.ts`); every source's
row keys are still checked on every reset.

A source may say how a ready state's nodes came from the previous state's
(`LevelSourceState.nodesChange`, whose type `CellsChange` states what the
change promises). When a write only replaced cell values, the refresh is a
"cells" change: the same rows, by key, order and count. The registry follows
it only from the very nodes it last read from the source, with the rest of the
snapshot as it was, and checks it first, the same for every source
(`source-registry.ts` `cacheCellsChange`); otherwise, or when the check fails,
the refresh is a full one. A "cells" refresh copies and validates only the
replaced rows and skips steps 2 to 5, step 7 and tree reconciliation, which have
nothing to do when no row enters or leaves. Step 6 patches the displayed rows
it replaced and wakes only their subscribers. Child levels still follow the
replaced rows, and child levels that failed to register are tried again, as
on every refresh. Steps 8 to 11 run as listed.

This ordering is part of the runtime contract. A listener can re-read related
runtime state without seeing an intermediate source transition.

## Displayed rows

Source snapshots contain source-backed nodes and optional footers. Draft rows
live in a separate phantom channel. The displayed-row store combines those
inputs with the level schema and derives the complete row read model.

A tree level (`LevelSchema.tree`) and a grouped level (`LevelSnapshot.grouping`)
add one more input: which parent rows are expanded (tree rows with children,
or group rows). It is view state held per path by
`displayed-tree-expansion.ts`, apart from the coordinator's `expansion` map,
which decides the rows whose child levels are mounted. Both store an
`ExpansionView` from `types/expansion.ts`: a row is expanded when
`defaultExpanded` differs from whether the user toggled it, so rows and groups
that appear later follow the default, and a row must also have children. The
expansion runtime is the only place that reads the default for tree and group
rows (`levelDefaultExpanded` for a tree level, `groupsDefaultExpanded` for
groups, in `types/schema.ts`); derivation reads only the view it is given. Changing
the view re-derives the path's displayed rows with a `view` reason, and is
reported to `level.tree.subscribe` or `level.groups.subscribe` and to the
`treeExpansionChanged` or `groupExpansionChanged` host event. Every write is
recorded and reported once, by the displayed-rows runtime's
`afterInvalidate` after each invalidation of the path, so a command, a
snapshot's filter reveal and the groups opened around the cursor's row are
all reported after the rows, the cursor and the store's subscribers show
them, in write order. The `withTree`
stage turns the flat source rows into depth-first rows with `row.tree` facts
and leaves out rows under a collapsed ancestor. When a collapse, or a refresh that moves a row under
a collapsed row, hides the cursor's row, the cursor moves to the nearest
displayed ancestor without moving DOM focus, and a cell range is clamped the
same way. Both run on every displayed-rows change, before subscribers wake.
In a grouped level, a change to the rows that puts the cursor's row in a
collapsed group opens only the groups the row entered, so the cursor stays on
it; a group the row was already in stays as the user left it. Closing an
editor whose row a collapse hid commits its value, and the write leaves the
collapse, and the cursor's landing on the group row, as they are.

A child-level collapse, `collapseAll`, or a parent row leaving its level moves
a cursor inside the removed child levels onto the parent row, also without
moving DOM focus (the coordinator's `moveCursorsOutOfCollapsedRow`). Where DOM
focus goes when a child level that holds it unmounts, or a row that holds it
leaves a level that stays, is decided in the React layer, in
`react/internal/level-roots.ts`.

A row can also leave a level: a filter, a refetch or a page change takes it
out of the snapshot, or a saved draft leaves the drafts. Before subscribers
are notified, `keepCursorOffRemovedRows` moves a cursor on such a row to the
nearest row that survives, from the displayed rows the change replaced: the
next row in the old order, else the previous one, in the same column. In a
child level with no row it can land on, the cursor moves onto the parent row,
as when the parent row leaves, so the landing does not depend on whether a
source tells the emptied child level or the parent level first: when the
parent row left too, the parent level's own pass moves the cursor on. The
cursor is cleared only when the root level has no row it can land on, or the
parent row cannot hold it, and a cell range with an end on a removed row is
dropped. DOM focus is not moved.
`rowOperations.remove` plans its own continuation before it removes rows, and
`drafts.commit` moves a cursor on a saved draft to the row the source
returned before the draft leaves.

Each new source snapshot also updates tree expansion before the rows are
derived. Toggles for rows that left the snapshot are dropped. The first ready
snapshot after the source's filter changed expands every row in
`treeContextRowKeys`, so each match of a new filter is visible. Other
snapshots leave expansion alone: an edit that turns a match into a context
row, a new sort or a refetch keeps the rows the user collapsed. A source
without a filter capability reveals its first ready result only.

The store exposes three subscription levels because the consumers have
different work to do:

- `subscribeDisplayedRows` observes the complete displayed-row snapshot. It is
  useful for consumers such as range summaries that depend on several rows and
  need one coherent value when any displayed content or structure changes.
- `subscribeDisplayedRowSequence` observes the ordered `{ id, kind }` list. It
  is useful for code that mounts, removes, or reorders row shells. A cell value
  change does not wake it when the row order and kinds stay the same.
- `subscribeDisplayedRow(rowId, listener)` observes one `LevelRow`. It is
  useful for a row renderer or a consumer that reads that row's cells. It wakes
  only when that row object changes.

`displayedRows()` returns the complete imperative read model, including lookup
maps. Interaction and navigation use it when they need a coherent snapshot of
the whole level. It is a read, not a subscription.

The displayed-row store runs row-selection normalization before notifying
either displayed-row subscription. This prevents a render from observing a
selection that still names a removed or hidden row.

## Edits and cursor moves

An open edit belongs to the cell that holds the cursor. When the cursor moves
off it, by any route (a press, a key, a host cursor command, `focusRow`, a row
activation, `clearCellCursor`), the edit is saved with the value its editor
last reported, or cancelled when it reported none. A move is two messages.
`Move` saves what the move leaves: the open edit, then a draft the cursor
leaves (the runtime's `leaveCell`, the one place this happens). `ResolveMove`
runs behind the inputs those saves raised, so the target resolves against
the state after the save: the cursor lands on the target while it can hold
it; when the save took the target's row away, on the nearest row that
survives from the target's place, as for a row that leaves under the cursor;
and when the save took the target's level away, nowhere, leaving the cursor
where the save left it. A cursor subscriber therefore sees the cursor land
on rows that already show the save. The grid's own landings in the passes
over a change (`relocate*`) are resolved already: they write the cursor at
once and save what they leave after.

A delete is the exception: it cancels edits on the rows it is about to remove,
and in child levels under them, before it moves the cursor off them. Focus
leaving the grid with no cursor move, such as a click outside it, is the
editor's own blur.

## Interaction subscriptions

Interaction has several projections over related state. Each projection has a
separate subscription because it answers a different application question.

- `level.subscribeActiveRow` answers which row currently drives active-row
  behavior on one path. It follows the cell cursor in configured cell grids and
  the row cursor in row lists.
- `runtime.subscribeActiveRow` observes the one global active-row snapshot. The
  snapshot contains the live `level` and displayed `row`. `level.path` locates
  the row and `row.id` is its identity, so the subscription also wakes when the
  current row's displayed values change.
- `subscribeSelectedRows` observes the selection value. That value can be
  disabled, derived from the active row, or stored independently.
- `subscribeSelectedRowIds` observes the selected rows after projecting the
  selection through the current displayed order. It also wakes when displayed
  rows change and that projection changes.
- `subscribeRowInteractionSnapshot` combines the active row and projected
  selected row ids into per-row statuses. It is useful when one consumer needs
  all row interaction decoration from one coherent read.

These subscriptions compare their derived snapshots before notifying. A
change in an underlying controller or coordinator does not wake a listener
when that listener's projection is unchanged.

Cell selection and row selection are separate domains. A cell range identifies
cells for editing and copy behavior. Row selection identifies row operation
targets. A command can change one without moving or changing the other.

The selected cells of a level and its cursor cell always form a rectangle,
because the highlighted cells are the ones copy and Delete act on. A Shift
move of the cell cursor (Shift+arrow, or Shift+click whatever the clicked
column's activation) extends the range to the new cursor cell. Any other
cursor move drops the range, whether the user, the host or the grid made it,
`clearCellCursor` and the continuation of a pending removal included. A
landing the grid makes on the cell that already holds the cursor is no move
and keeps the range. A collapse that hides the cursor's row clamps the range
instead (see "Displayed rows").

Row activation is an optional semantic command on an enabled active-row
configuration. Omission disables it. In cell-grid mode, Enter edits the focused
cell when its source, displayed row, and column are all editable. Otherwise it
runs the cell activation, then falls back to row activation. Space runs a
declared cell activation, including row expansion, while Shift+Space toggles an
independent row selection. In row-list mode, Space toggles expansion and Enter
runs row activation when configured. A row-list click moves the row cursor and
leaves the stored selection alone. Shift-click also extends an independent
selection from the Shift anchor when `shiftArrows` is
`"extend-selected-rows"`; the row-selection reference describes the anchor. Cmd-click or Ctrl-click also toggles the clicked row
in an independent selection, the same way Shift+Space toggles the active row;
with Shift added it is still a toggle. A configuration cannot assign both click
and double-click to row activation because browsers deliver click events before
`dblclick`.

`runtime.activeRow()` and `runtime.subscribeActiveRow()` expose grid-wide
current state. The level interaction reads and subscriptions expose current
state for one path. React renders the grid-wide snapshot through
`useGridActiveRow(runtime)` in a provider-owning component or
`useGridActiveRow()` in a provider descendant.

## Other subscription surfaces

`runtime.subscribeLevels(listener)` observes changes to the set of registered
levels. It wakes when paths are added or removed. Source loading, row changes,
selection, and expansion without new registration do not wake it.

`level.data.subscribe(listener)` observes the source state for one level. It is
useful for loading and error UI and for code that reads query state. It does not
mean that displayed row order or interaction state changed.

`level.drafts.subscribe(listener)` observes draft authoring state for one path.
Drafts do not enter the source until `commit` succeeds.

`level.childLevels.subscribe(listener)` observes child-level expansion for that
path.
It does not wake for expansion changes in another path.

The `controllerFor(runtime, path)` subscription observes the complete path-local
controller state. Its `effects` subscription observes queued imperative work
such as focus and reveal requests. These are separate because controller state
can change without scheduling DOM work, and DOM work can remain queued while a
collapsed level is not mounted.

`RuntimeArgs.on` installs construction-time event listeners before the root
source is acquired. `runtime.on(event, listener)` installs listeners during the
runtime lifetime. Runtime disposal clears both listener sets.

Events describe discrete commands, outcomes, and defined transitions. They are
separate from current-state subscriptions:

- `cellSelectionChanged` reports a transition in the controller's stored cell
  selection.
- `rowSelectionChanged` reports a transition in the controller's stored row
  selection. Derived `selectedRows()`, `selectedRowIds()`, and
  `rowInteractionSnapshot()` values can also change when the active row or
  displayed rows change.
- `levelStatusChanged` reports each source status transition observed by the
  runtime. Source data changes with the same status do not produce this event.
- `rowActivated` reports every successful configured row activation. Repeated
  activation of the same active row produces repeated events. Only a
  row-selectable row (a data, rollup or draft row) activates, in either mode:
  group, subtotal and other structural rows never do. A click on such a row
  under a click activation still moves the cursor.

Host events are not render invalidations: a refresh changes displayed data
without an event. Events and subscription wake-ups are effects of the step
that raised them (see "Run to completion").

Every subscription returns an idempotent unsubscribe function. A level tracks
subscriptions created through its public surface and releases them when that
registration ends. Runtime disposal clears all remaining subscriptions.
Observer errors are reported through `onObserverError`; one observer cannot
interrupt the state transition or prevent later observers from running.

## Writes and drafts

All application writes pass through the runtime. A level exposes
`writeCell`, `applyChanges`, `pasteCells`, `createRow`, `removeRow` and the
draft verbs; the source view on `level.data` exposes query capabilities and
hides the write verbs. A write goes into the level source's log
(`LevelWrites`) and shows at once; the source's sync driver sends the log to
the server in the order it was made, and publishes each change. A write fires
nothing when it is made: the host hears `saved` or `failed` once the source
reports the answer (`GridDataSource.onWrite`, an input of the runtime's
queue).

`writeCell` accepts any row the level holds, including a row hidden under a
collapsed tree row, and a row that left the view while an edit was open on it
(the set carries the row's last shown values); it throws for any other row. A
data row's cell is a set (`LevelWrites.edit`). A draft's cell goes through the
lifecycle's `setPhantomCells`; a draft whose insert was answered is its saved
row, and the edit is a set on that row. It returns true, as `drafts.setCell`
does: every draft takes edits, and an edit to a draft whose insert is out is a
set queued behind the insert (`draftAcceptsEdits`).

An open edit belongs to a displayed cell of a shown level. When its row stops
being displayed, the runtime closes the edit before the change reaches
subscribers. A row the level still holds, such as one hidden by a collapse,
commits the value the editor last reported through `CellEditorProps.setValue`;
an editor that never reported is cancelled. A row that left the source, by a
refresh the source published or a delete, cancels the edit. A sort, filter or
refetch through `level.data.query` saves the edits open in that level and
below when the call is made, before it reaches the source, because a row it
sorts, filters or pages off the page leaves the source snapshot. A page turn
is a refetch, so it saves them too; the host turns the page and calls
`level.data.query.refetch()`, since a refetch called on the source object
itself skips the save. The editor closes even when its row would have stayed;
a host that refetches on a timer can skip a tick while an edit is open. An
editor opened while the query's fetch is in flight is not saved by it, and is
cancelled if the answer takes its row off the page. A regroup does not save
first: a regroup keeps its rows in the source, and an edit whose row it hides
commits as a hidden row's does. A write that throws when an edit closes, by
the user's Enter, Tab or blur or by the grid, is reported through
`onObserverError`, as is one from the Delete key's clear: one the source
refuses, one to a level whose row identity broke (an edit opened before the
snapshot that broke it), one to a runtime that faulted. The edit stays closed,
nothing is thrown out of the key press, and a collapse or query that closed the
edit still completes. When an edit closes while focus is
in the editor, the editor overlay returns focus to the level's container.

`applyChanges` sets cells of rows the level shows as one input: each a set,
queued at the back of the log in order.

`createRow` is a draft the host adds, saved at once (mutations.ts). It
rejects, sending nothing, when a loaded row or a draft of the level holds the
row's key, resolves with the saved row under its saved key once the insert is
answered, and rejects when the server refuses it.

A fault makes every read throw the runtime's
"faulted" refusal and silences host events. Since every read's answer has
changed, it wakes every `level.data` listener once: a grid still mounted reads
again at once and meets the refusal in render (the host's error boundary takes
it off the page), instead of on whatever render comes next.

Drafts are `editing`, `saving`, `failed` or `maybeSaved`, as the source's
log has them. Leaving a non-blank editing draft saves it (`drafts.commit`). A
commit of a draft whose save is out sends nothing again: it waits on the
insert already out. A commit the grid refuses (a blank draft) rejects that
call only. The insert decides the rest: the commit resolves once the insert
is answered, or a fetch shows the draft's key, and the draft is then the
saved row, under its saved key; it rejects when the insert is refused (the
draft stays `failed`, with the values sent and the reason) or in doubt (the
draft is `maybeSaved`, and only an explicit commit sends it again). The host
hears `saved` or `failed` as for any write. A save answered after its level
left (its parent row filtered, refetched or paged away) is still a save; the
saved row shows when the level loads again. `drafts.remove` throws, as
`drafts.setCell` does, when the level has no draft with the key.

A level's blank entry row is its last append draft, when that is blank (owner
ruling 29). Leaving a blank draft removes it unless it is that row and the
level may keep blank append drafts (it can append now, or the lifecycle is not
configured); a blank child draft always goes. Every draft write, typing,
paste or `drafts.setCell`, goes through the lifecycle's `setPhantomCells` as
one change: a draft the change empties while the cursor is elsewhere is judged
the same way once the whole change is written. A draft write does not need a
writable source, only its save does, and it is made while the level refreshes
and after a failed refresh too. `drafts.add` throws on a level without
`allowPhantoms`, which would not display the draft; a blank draft the host
adds stays, just above the entry row.

A draft and a data row never share a key at one level: the level would show
the two side by side, and the draft's save would be refused. A key is taken at
a level when a loaded row, a draft, or a draft's save still in flight in the
level's current registration holds it. The draft lifecycle
(phantom-row-lifecycle.ts) owns the test: `draftHoldsKey` answers for the
drafts and the saves in flight (drafts.ts keeps the saves), and `isTaken` adds
the loaded rows (the source registry's `locateNode`). A save in flight keeps
its key taken until the insert answers, also after its draft gave way to its
row, so no new draft or host row takes the key while the answer may still put
the draft back. Each way a key can arrive meets the test:

- A draft made with a taken key, by `drafts.add` or from a host
  `phantomRows.makeRowKey`, is refused by the lifecycle's `addPhantom`: the
  call that made it throws and no draft is added. For the blank entry row that
  call is the key press or move past the last row, so a colliding host key
  surfaces from the keyboard handler. When the lifecycle makes a draft while
  the runtime handles a source's snapshot (a draft moved off a key, the entry
  row of a level a fetch emptied), there is no such call, and the runtime
  faults.
- A new data row is refused a draft's key at the write boundary
  (mutations.ts `assertCreateNode`, next to its check of the loaded rows):
  `createRow` rejects and `addSavedRow` throws, and nothing reaches the
  source. `addSavedRow` on a source that cannot add saved rows answers false
  first, whatever the key. A draft's save names its draft (`savingDraft`), so
  its own key is not refused.
- A row a snapshot brings with a draft's key (a fetch, a source's answer, the
  first rows against `initialDrafts`) cannot be refused. On every snapshot
  that can bring keys, once the displayed rows show it, and when a level
  registers (`levelRegistered`), the lifecycle's
  `reconcileDraftKeysWithLoadedRows` finds each draft whose key the loaded rows
  hold (`locateNode` for a blank row; a draft in the log hides the loaded row
  of its key, and the snapshot marks it, `PhantomRow.keyTaken`) and moves it
  off the key:
  - A draft the grid has sent stays: the row is taken to be its own (keys
    are unique across clients). A saving draft hides the fetched row until
    its insert is answered, and a `failed` or `maybeSaved` draft whose key a
    fetch shows is retired as saved (the kernel's view).
  - A blank row, or a draft the grid has not sent, moves to a fresh key
    (`makeRowKey`) with its values, and a cursor on it follows. A blank row
    keeps its place; a draft is discarded and its values on screen (an open
    editor's text among them) are written into the blank row at the fresh
    key, which makes it a draft again, at the end of the level's drafts.
    Leaving the old key saves nothing: the lifecycle's leave rule does not
    save a draft whose key a loaded row holds. The runtime emits
    `phantomRowKeyMoved` with the old and the new key, the one event for a
    draft whose key the grid changed, so a host that named the draft can
    follow it.

A draft the grid adds itself (the blank entry row, a `tree.addChild` draft, a
draft moved off a key) takes its key from `phantomRows.makeRowKey` when the
host gives one, checked as above when the draft is added. The host's function
gets `isTaken(rowKey)`. Otherwise the key is a UUIDv7 (`row-keys.ts`), made
again while it is taken. Keys are not reused: a blank entry row removed and
made again gets a new key. The lifecycle's `makeRowKey` owns the choice of
the default key.

A draft is saved with the values it holds when the commit starts. An editor
open on the draft is committed first, with the value it last reported. When
the cursor leaves the draft, the cursor move has already saved that editor
(see "Edits and cursor moves"), so the blank check sees the typed value.
Every draft takes edits, a `saving` one too: the edit is a set queued behind
its insert (`draftAcceptsEdits` in `types/level-row.ts`, which the runtime's
`isCellEditable` applies). When the insert is answered and the saved row
shows, the cursor and an editor open on the draft move to the saved row in
that step, the editor still open; when the saved row does not show, the
edit is committed as a set on it.

## Row operations and removal order

`runtime.rowOperations.targets()` chooses operation targets from each
registered path. Explicit row selection takes precedence. A path with no row
selection can contribute rows covered by its cell selection.

`selectedDataTargets()` returns only source-backed data rows selected through
the row-selection domain. Use it for commands that must not fall back to cell
selection.

Targets are capabilities issued by one runtime registration. The runtime
records the row's membership generation when it creates a target. Removal
rejects a target when the row disappeared, returned with the same key, moved to
another registration, or came from another runtime.

Multi-row removal runs rows of child levels before the rows of the levels
above them. Within the same level depth it uses registry order, displayed-row
order, and caller order as deterministic tie-breakers, so inside one tree
level a parent row goes before its descendants (see the tree paragraph
below). This keeps child sources available while their child rows are
removed.

The runtime plans cursor continuation before the first removal. It moves focus
away from rows that are expected to disappear, as a plain cursor move (see
"Interaction subscriptions"), and drops a cell range with an end on one of
them, as when such a row leaves. Both happen when the removal starts, on
every source, not when the source answers. After the source operations
settle, it corrects the cursor only when the current target is invalid. A
user cursor move made during an asynchronous removal takes precedence when it
still points to a valid row.

A failure stops the sequence. The result identifies removed, failed, and
unattempted targets. The runtime waits for touched paths to settle before it
returns the result.

On a tree level (`LevelSchema.tree`), `removeRow` of a parent row removes only
that row. The source owns the data, so the grid neither cascades, moves rows to
a new parent, nor refuses. Its descendants stay in the source; a row whose
parent key matches no row shows at top level until the host removes or
re-parents it. A host that wants the subtree gone removes the descendants
itself: `removeRow` on each descendant, deepest first, then on the parent, so
no row shows at top level on the way. A source that cascades or refuses on its
own, such as a REST server, shows that result once its write or refetch
settles. Nested child levels differ: removing their parent row unregisters
them (see "Path registration").

## Loaded boundaries

Navigation can reach the edge of the currently loaded rows. The optional
`onLoadedRowsBoundary` callback lets the host load more data. The runtime keeps
one pending boundary intent. An identical repeated request reuses it. A newer
different request supersedes the earlier landing.

The source command promise must settle after the source has published its
state. A ready result makes the runtime sample the new displayed rows and move
to the requested edge. A landing is not cancelled by cursor moves made while
the load waits; the page it lands on has replaced the rows those moves
reached. Loading and error states do not produce a landing. Only
the load's own result lands: a ready snapshot of the path published while the
load waits, such as a host write's or a filter's, leaves the cursor where it
is. Once the load has answered, the landing happens on the first stable ready
state of the path: at once, or, when another load of the path is still
refreshing, when that one settles.

## Disposal

`runtime.dispose()` is idempotent. It first makes the runtime and every level
unavailable to new reads, commands, and notifications. It then releases
level-bound subscriptions, displayed-row stores, controllers, pending boundary
intent, host event listeners, and registry listeners.

Async source operations that already started are allowed to settle. The
runtime suppresses their host events after disposal. Snapshots and reconcile
events that sources publish meanwhile are cached for those operations and
delivered to no one: no runtime work follows them, and `level.data` listeners
are not called. Source objects, the draft
channel, and the parent `GridDataSource` are disposed after the final active
operation settles. This prevents an in-flight source promise from running
against a dependency that was disposed underneath it.

Static values on an old `GridLevelRuntime`, such as `path` and `schema`, remain
readable. Dynamic reads and commands fail after that level registration ends.

## Module guide

- `runtime.ts` assembles the runtime and defines the ordering between parts.
- `source-registry.ts` owns source registrations, source-state snapshots,
  row-membership generations, and registration cleanup.
- `grid-level-runtime.ts` creates the path-bound public API and tracks its
  subscriptions.
- `displayed-rows.ts` owns one displayed-row store per path.
- `displayed-tree-expansion.ts` owns tree-row and group-row expansion state,
  the level's default, and the tree level's source-driven rules.
- `interaction-runtime.ts` owns controllers and memoized interaction
  projections per path.
- `mutations.ts` is the source write boundary.
- `drafts.ts` owns explicit draft commands and pending draft commits.
- `phantom-row-lifecycle.ts` owns automatic append-draft behavior, which keys
  are taken at a level, and the rule that a draft and a data row never share a
  key.
- `row-operations.ts` validates operation targets and orders row removals.
- `loaded-boundary.ts` resumes navigation after a host-owned load.
- `emitter.ts` delivers typed host events.
