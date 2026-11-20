---
"@nuagrid/grid": minor
---

The grid package is renamed from `@sapporta/grid` to `@nuagrid/grid`.
`@sapporta/grid` receives no further releases and no package re-exports it
under the old name. Replace the dependency in `package.json` and change every
import, including the stylesheet:

```diff
-import { GridCore } from "@sapporta/grid";
+import { GridCore } from "@nuagrid/grid";
```

```diff
-@import "@sapporta/grid/index.css";
+@import "@nuagrid/grid/index.css";
```

The subpaths are unchanged: `./advanced`, `./column-preset`, `./lookup`,
`./lookup/react` and `./index.css`. `@sapporta/frontend` now depends on
`@nuagrid/grid`, and `sapporta init` scaffolds new projects with it.
