---
"@nuagrid/grid": patch
---

Retry on a level's error band no longer drops keyboard focus on `<body>`.
Retry starts a fetch, which removes the band and the focused button; focus
now moves to that level's grid, or, for a nested level that has not loaded
yet, to its parent row's level. Focus outside the band is left alone.

The level's `retry` in `GridStatusContext` does this, so it covers the
default chrome, `columnPreset.chrome()`, and status chrome an app supplies
through `renderStatus` when its Retry calls `ctx.retry`. Chrome that calls
the source's `refetch` directly is not covered.
