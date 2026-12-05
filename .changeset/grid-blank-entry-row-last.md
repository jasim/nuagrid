---
"@nuagrid/grid": minor
---

The blank entry row is always the last row of its level. A draft added with
`level.drafts.add`, filled or blank, goes just above it, so ArrowDown or Tab
off the last row always moves down. Before, a draft the host added after the
blank entry row sat below it, and moving past the end jumped the cursor up to
the blank row.

A child draft whose parent is shown still displays under that parent. A child
draft whose parent is not shown now displays above the blank entry row
instead of below it.

Breaking: the runtime is now the only writer of draft rows.
`RuntimeArgs.phantoms` is removed, and so are the `createPhantomChannel`
function and the `PhantomChannel` type. To start a grid with draft rows in
place, pass them as `RuntimeArgs.initialDrafts`, a `Map` from each level's
`GridPath` to its draft rows:

```diff
-createGridRuntime({ ..., phantoms: createPhantomChannel(initial) });
+createGridRuntime({ ..., initialDrafts: initial });
```
