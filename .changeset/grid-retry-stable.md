---
"@nuagrid/grid": patch
---

`GridStatusContext.retry` keeps its identity across renders again, while the
level stays mounted and its source is not replaced or disposed, so status
chrome that memoizes on `ctx.retry` no longer re-runs on every render. A level
that remounts, such as a child level collapsed and expanded again, gets a new
`retry`. It is still undefined when the source has no `refetch`.

Retry's focus rule now ends once the fetch settles. A Retry control that
stays on the page, such as a toolbar button calling `ctx.retry`, and is
removed later for another reason no longer moves focus into the grid.
