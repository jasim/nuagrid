---
"@nuagrid/grid": minor
---

`controllerFor` and `cursorManagerFor` are now stable public API, exported
from `@nuagrid/grid`, and the `@nuagrid/grid/advanced` entry point is
removed. Change the import:

```diff
-import { controllerFor, cursorManagerFor } from "@nuagrid/grid/advanced";
+import { controllerFor, cursorManagerFor } from "@nuagrid/grid";
```

`controllerFor` returns a `GridController`, which replaces the
`GridControllerPublic` type; `cursorManagerFor` returns a `CursorManager`.
Both types, and `GridReadonlyStore`, the store shape a controller and its
`effects` share, are exported from `@nuagrid/grid`. `createPhantomChannel`
also moves to `@nuagrid/grid`, so a host can create the draft channel that
`RuntimeArgs.phantoms` accepts.

The other `./advanced` exports are no longer public: `cellActivationFor`,
`materializedChildren`, `planCursorContinuationForRowRemoval`,
`applyCursorContinuation`, and `createPhantomRowLifecycle`.
`runtime.rowOperations.remove` removes rows and moves the cursor off them.
To find a row's registered child levels, build each path with
`childPath(parentPath, rowKey, childLevelName)` and look it up in
`runtime.registeredLevels()`.
