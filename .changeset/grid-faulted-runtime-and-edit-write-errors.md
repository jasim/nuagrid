---
"@nuagrid/grid": patch
---

A runtime that faults while its grid is mounted now wakes the grid at once:
the fault wakes every `level.data` listener, the grid reads again and meets
the "faulted" refusal in render, where the host's error boundary takes it off
the page. Before, nothing re-rendered the grid until some unrelated render, so
it stayed on screen and every key or click on it threw "GridRuntime has
faulted" uncaught.

The input ports of a controller (`handleKey`, `handleCellPointer`,
`handleRowPointer`, `handleRowSelectorPointer`, `handleRowSelectorKey`) now
return `false`, handling nothing, once the runtime is disposed or faults, as
they already did once their level unregistered. Before, they threw the
runtime's "disposed" or "faulted" error. Commands and state reads still throw
that error.

A write that throws when an edit closes is now reported through
`onObserverError` whichever route closed it, the user's Enter, Tab or blur
and a host's `commitEdit` included, and so is one from the Delete key's clear.
The edit stays closed. Before, only the grid's own closes reported; a user's
commit threw out of the key press, for example committing an edit opened
before its level's source published a snapshot with broken row identity.

Under React StrictMode, typing a letter on a cell opens the editor holding it,
as without StrictMode. Before, StrictMode's second attach moved focus out of
the new editor, whose blur committed the letter and closed the edit.

The README now says to stop rendering a grid before or as its runtime is
disposed, and to wrap `GridRuntimeProvider` in an error boundary for faults.
