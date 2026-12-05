---
title: "Editing and saving"
description:
  "Connect editor commits to local or remote persistence, and show and report
  what the server did with each write."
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
Numeric editors retain incomplete or invalid text while the user types, but
never write text the column cannot parse: Enter keeps the editor open and marks
the input invalid (`aria-invalid="true"`), so the user can fix the text or press
Escape; blur, Tab and the grid's own closes cancel the edit and leave the old
value. A text editor committed with the text that the cell's value opened
as, untouched or typed back, commits the value the cell held when the editor
opened, which writes nothing, even where that text would parse as another
value. Select editors
retain their search query separately and commit only an option's exact value.
The preset parser runs on each change, so the grid always holds the value the
editor would commit; the row itself changes only when the edit commits.

The grid can close an edit on its own. When the cell cursor moves off the edit
(a click on another cell, a key, a host cursor command, a row activation), the
edit commits the value the editor holds. So does a row with an open editor that
is collapsed or filtered out of view, and so does every edit open in a level
when the page asks for its sort, filter or refetch through `level.data.query`:
a page turn or sort that takes the row off the page saves the typed text
first. An editor opened while that query's fetch is in flight is not saved by
it. When the row leaves the data some other way, by a refresh the source
publishes or a delete, the edit is cancelled.
A custom editor that holds a value before committing it reports that value
with `setValue` when it mounts and on every change, and withdraws it with
`clearValue` when it no longer holds one; an editor that never reports is
cancelled when the grid closes it.

An editor's `commit`, `cancel`, `setValue` and `clearValue` act on the edit it
was opened for. Once that edit has ended, because it closed, another edit
replaced it, or the runtime was disposed, they do nothing. Disposing a runtime
drops its open edit without writing it; a runtime made with
`useGridRuntimeEffect` is disposed when the grid unmounts. An editor that
calls them late, from a timer or a promise, needs no checks of its own.

Generic parsers do not know whether empty means omit, reject, or persist `null`.
A schema-aware host or save handler applies those presence and validation
rules. Text that is not a value at all, such as `abc` in a number column, is
another matter: the parser returns `{ ok: false }`, which carries no value, so
there is nothing to write.

For local grids, the in-memory data source can apply cell changes to local row
state. For server grids, the REST source sends each change to your `commit`
endpoint and shows the answer:

- accept the new value: answer `{}`
- report values the server calculated, for the edited cell or others in its
  row: answer `{ values }`
- refuse the edit with a validation message: answer `refused(reason)`, or
  throw, under `commitEach`
- say the grid can't tell whether it was saved, such as after a timeout:
  answer `unknown(reason)`

The REST source sends one commit at a time and fetches the level again once
its writes go quiet, so an edit that changes which rows the level holds, or
where the edited row sorts, shows after that fetch. See
[The refresh after a write](/reference/data-sources/writes-and-reconciliation/#the-refresh-after-a-write).

## Tab in an open editor

Tab never leaves a cell grid. In any open editor, the grid handles Tab and
Shift+Tab itself: it commits the value the editor reported, or cancels the edit
when the editor reported none, and moves to the next or previous cell. Focus
stays in the grid.

A custom editor that needs Tab for itself, such as a rich text editor that
indents with Tab, says so by setting `handlesTab = true` on the editor
component. The grid then leaves Tab and Shift+Tab to that editor, in every
column that uses it, and the editor receives them as it would anywhere on the
page, browser default included. The editor leaves the cell by calling
`commit(value, "next")` or `commit(value, "prev")`, which saves the value and
moves the cursor. An editor that wants Tab only some of the time, say inside a
code block, sets the flag and makes that call itself when Tab should move on:

```tsx
function NotesEditor({ value, commit }: CellEditorProps) {
  return (
    <RichText
      initialValue={value}
      onKeyDown={(event, editor) => {
        if (event.key !== "Tab" || editor.inCodeBlock()) return;
        event.preventDefault();
        commit(editor.value(), event.shiftKey ? "prev" : "next");
      }}
    />
  );
}
NotesEditor.handlesTab = true;

columnPreset.text({ id: "notes", name: "Notes", edit: { editor: NotesEditor } });
```

An editor with several inputs, such as an address with street and city fields,
or one that embeds another focusable component, sets the flag so Tab moves
between its own inputs. On its last input, Tab should leave the cell, so the
editor calls `commit(value, "next")` there and, on its first input, Shift+Tab
calls `commit(value, "prev")`. A Tab the editor does not prevent works as it
does anywhere on the page: focus moves to the next focusable element, which
may be outside the grid.

The flag hands over the key completely. The grid does not close the edit when
focus leaves the editor; the edit stays open until the editor calls `commit` or
`cancel`, for example from its own blur handler. So set the flag only on an
editor that handles Tab, and leave it off an editor that only wants the grid's
usual commit and move.

Set the flag on the component you pass as `editor`. A wrapper such as `memo`
does not carry it, so set it on the wrapped result. Escape and Enter are always
the editor's to handle, with or without the flag.

## What the user sees while a write is saved

The grid sends each edit to your API. The server can accept the value, accept
it and store something else, or refuse it. Sometimes the answer is lost, and
the grid cannot tell what the server did.

<!-- grid-demo: server-writes -->

With `restGridDataSource()` or `restLevelSource()`, an edited cell shows its new
value at once, before the server answers. While the write is being saved, the
ColumnPreset stylesheet dims the cell's content. The edits go to the server in
the order the user made them, one request at a time, so an edit made while
another is out waits for it. An edit on a row that leaves the view, such as by
a sort, a filter or another user's change, is still sent.

When the server accepts the value, the cell returns to normal. If the answer
reports another value for the cell (`{ values }`), such as a count the server
capped, the cell shows that value. An answer without values settles the cell
at the value the user entered.

When the server refuses the write, the cell shows the value the server holds,
which is usually the value from before the edit. The cell also gets a small red
mark in its top-right corner, and hovering over the cell shows `Not saved:`
followed by the reason. For example, if the server refuses a stock count of
`-3` with the message `Stock cannot be negative`, the cell goes back to its
previous count and its tooltip reads `Not saved: Stock cannot be negative`. The
mark stays until the user edits that cell again, even if its row is collapsed
and expanded meanwhile.

When the grid cannot tell whether the server applied the write, the cell stays
pending and the level fetches its rows at once. If the fetch shows the user's
value, the write counts as saved. If it shows another value, the cell shows
the server's value and is marked `data-cell-write="unconfirmed"`: the grid
couldn't confirm the write. A later fetch that shows the user's value clears
the mark, and so does a new edit of the cell.

The grid draws the pending and rejected states itself. The `data-cell-write`
attribute and the CSS variables that style them are listed in the
[Grid DOM state contract](/reference/dom-and-styling-contract/#cell-write-state).

### Values that depend on the edit

Values the server computes from the edited rows, such as a footer total, a
group header, or a total on the master row above, catch up when the level
fetches again. A REST level does that once its writes go quiet for
`refreshDelay` (5 seconds by default), and the open levels above it do the
same. Until then the snapshot's `updating` field says what may be out of date.
An edited row also stays where it is under the current sort, filter or
grouping until that fetch lands, and then moves; the cursor follows it.

An answer may restate the values it changed: the row's `values`, the level's
`footerRows`, and the parent row's `parentValues`. The grid shows them at
once, and the fetch confirms them.

### Telling the application

The runtime tells the application about each write with two events:

- `saved` when the write is saved: the server answered it, or a fetch shows it.
  For a cell it carries the value the server holds; for a new row, the saved
  row under its saved key.
- `failed` when the write needs the user: the server refused it, the grid
  couldn't confirm it, or a new row may have been saved.

```ts
runtime.on("saved", ({ path, op, value }) => {
  if (op.kind === "set") audit.record(path, op.rowKey, op.colId, value);
});
runtime.on("failed", ({ op, mark, reason }) => {
  toast(mark === "rejected" ? `Not saved: ${reason}` : reason);
});
```

Nothing fires when a write is made, and a write whose answer was lost fires
nothing until the grid has fetched again. A `saved` can follow a `failed` for
the same write, when a later fetch shows that the server had saved it.

### Closing the grid

Disposing the runtime drops the writes that haven't been sent. Only a request
already out can still reach the server, and every promise the grid gave for an
unsettled write, such as from `createRow()`, rejects at once with
`DataSourceClosedError`. A screen that must not lose edits asks
`runtime.hasUnsavedWork()` before it unmounts the grid:

```ts
window.addEventListener("beforeunload", (event) => {
  if (runtime.hasUnsavedWork()) event.preventDefault();
});
```

### The in-memory source

The in-memory source saves each edit in the call that makes it, so its cells
are never pending. It fires `saved` for each write, as a REST source does. An
open editor holds the level's refresh: while one is open, a row that an edit
moved out of sort order stays where it is, and group headers show `updating`,
until the editor closes. Footer totals from the level's `aggregator` don't
wait.

## Domain rules

Keep domain rules outside the renderer. A renderer can show status, validation,
and pending state, but the save path should be testable without mounting the
React grid.

## Next steps

Continue with
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/).
