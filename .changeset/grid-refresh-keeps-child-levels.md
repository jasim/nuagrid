---
"@nuagrid/grid": minor
---

A nested level now stays mounted while its source refreshes, like the root:
it keeps showing its rows instead of going blank, so rows below it no longer
jump and the user keeps their place in it. A level that is refreshing carries
`aria-busy="true"` and `data-grid-status="refreshing"` on its root, and the
default stylesheet dims that level's own rows after a short delay. Nested
levels inside it are not dimmed unless they refresh too.

A failed refresh (`refreshError`) now shows the level's status band, at the
root and at nested levels, with the message "Couldn't refresh <level>:
<error>" and a Retry button. Before, a failed refresh showed nothing at the
root and left a nested level blank. Custom `renderStatus` chrome that uses
`levelStatusBandModel` gets the new error model for `refreshError`.

The empty band (`level-empty`) now stays through `refreshing` and
`refreshError` for a level that loaded with no rows, instead of disappearing
for the length of the refresh. `GridEmptyContext.state` is widened from
`ready` to `ready | refreshing | refreshError`, so custom `renderEmpty`
chrome can be called in those states.

When a source publishes rows with duplicate `rowKey`s, the runtime now reports
`refreshError` if the level had loaded before, even with zero rows, and
`initialError` only if it had not. Before, it chose by whether the previous
snapshot had any rows, so a level that loaded empty reported `initialError`
(and a nested one unmounted).
