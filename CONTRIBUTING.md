# Contributing

## Setup

The repository is a pnpm workspace. Use the Node and pnpm versions that
`package.json` names (`engines.node`, `packageManager`):

```sh
corepack enable     # once, so pnpm is the version in packageManager
pnpm install
```

## Commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds `@nuagrid/grid` into `packages/grid/dist` |
| `pnpm typecheck` | Type-checks the package, the plain Vite example and the property fixture (its specs and check scripts too) |
| `pnpm test` | Runs every workspace package's `test` script: the package's Vitest tests and the property fixture's check scripts |
| `pnpm bench` | Runs one quick runtime benchmark (see below) |
| `pnpm example:dev` | Starts the plain Vite example; it reads the grid's source |
| `pnpm example:build` | Builds the grid, then the example against `dist/` |
| `pnpm site:dev` / `pnpm site:build` | Builds the grid, then serves or builds the documentation site |
| `pnpm check:duplicates <app-dir>` | Checks that an app and its `@nuagrid/grid` share React, React DOM and zustand |

Inside `packages/grid`, `pnpm test:watch`, `pnpm typecheck:watch` and
`pnpm build:watch` keep running.

### Benchmarks

`packages/grid/bench` holds headless runtime benchmarks; `bench/README.md`
lists them. `pnpm bench` runs `interaction.moveCell` on the `regular`
dataset. The full suite runs with:

```sh
pnpm --filter @nuagrid/grid bench:runtime:gc -- --dataset regular
```

`--dataset all` runs every benchmark on every dataset; the `large` dataset
takes about a minute. `pnpm typecheck` type-checks `bench/` with Node's types,
through `bench/tsconfig.json`.

## Package layout and boundaries

`packages/grid/src/package-boundaries.test.ts` checks the package's import
boundaries: it imports no `@sapporta/*` package and nothing outside its own
directory, GridCore (`src/core`) does not import ColumnPreset or lookup, and
lookup's caches (`src/lookup`) do not depend on React.

## Source resolution: the `nuagrid:source` condition

Every JavaScript export of `@nuagrid/grid` has three branches in
`package.json`:

```json
".": {
  "types": "./dist/index.d.ts",
  "nuagrid:source": "./src/index.ts",
  "default": "./dist/index.js"
}
```

An app that installs the package from npm uses `default` and `types`, which
point at the build. A tool that enables the custom condition `nuagrid:source`
reads the TypeScript source instead, so edits show up without a package
build. The package's own Vite dev server and tests, and the example's dev
server and type check, enable it.

## Linking a Nuagrid checkout into an app

To work on the grid inside an app (for example a Sapporta app), with hot
reload of grid edits:

1. Depend on the checkout with `link:` in the app's `package.json`, and
   install:

   ```json
   "dependencies": {
     "@nuagrid/grid": "link:../nuagrid/packages/grid"
   }
   ```

   Run `pnpm install` in the Nuagrid checkout too, so the grid's own
   dependencies (`@base-ui/react`, `lucide-react`, `@js-temporal/polyfill`)
   are installed next to it.

2. Make the app resolve the grid to its source. In the app's `vite.config.ts`
   add the condition to `resolve.conditions` (and to `ssr.resolve.conditions`
   if the app renders on the server), followed by Vite's defaults:

   ```ts
   resolve: {
     conditions: ["nuagrid:source", "module", "browser", "development|production"],
     dedupe: ["react", "react-dom", "zustand"],
   },
   ```

   In the app's `tsconfig.json` add it to `compilerOptions.customConditions`
   (this needs `"moduleResolution": "bundler"`):

   ```json
   "customConditions": ["nuagrid:source"]
   ```

   Sapporta's frontend already does both: its `vite.config.ts` and
   `tsconfig.json` list `nuagrid:source` next to `sapporta:source`, so a
   Sapporta app needs only the `link:` dependency and the `dedupe` line.

   Without step 2 the app reads the checkout's `dist/`; then run
   `pnpm --filter @nuagrid/grid build:watch` in the checkout, and reload.

3. Keep one copy of React, React DOM and zustand. The grid's files live in
   the checkout, and a bare `import "react"` in them resolves from the
   checkout's `node_modules`, which holds its own copy (the package's dev
   dependencies). Two copies of React make hooks fail with "Invalid hook
   call", and two copies of zustand split the grid's stores. The
   `resolve.dedupe` line above makes Vite load the app's copy for both.
   Check the result:

   ```sh
   pnpm check:duplicates ../my-app     # from the Nuagrid checkout
   ```

   The script resolves each package from the app's root and from the linked
   grid's real directory, prints both, and fails when they differ and the
   app's `vite.config` does not list the package in `resolve.dedupe`. A
   package that only `dedupe` merges is still loaded twice by anything that
   runs outside Vite, such as a Node script or a test runner with its own
   resolution; give such a runner the same `dedupe` setting (Vitest reads
   the app's Vite config).

4. Before committing the app, switch the dependency back to a version range
   from npm. The `link:` path only exists on your machine.

## Commits

Write commit subjects as `<area>: <what changed>`, for example
`grid: save REST level cells through one batch endpoint` or
`site: switch to the workspace grid`. A change to `@nuagrid/grid` that users
should see also needs a changeset (`pnpm changeset`); see
[PUBLISHING.md](PUBLISHING.md).

## History from Sapporta

The grid was developed in the Sapporta repository until it moved here. The
move is finished: Sapporta no longer carries the package and depends on
`@nuagrid/grid` from npm, or links a Nuagrid checkout with
`pnpm package-sources use:local --nuagrid <path>`. Changes to the grid are
made here, with their changesets here.

The grid's earlier commits were imported with `git-filter-repo`, which kept
the paths the grid lived at in Sapporta (`packages/ui/src/{grid,column-preset,lookup}`,
`packages/grid`, `packages/nuagrid`) and renamed them into `packages/grid/`.
`git log --follow` therefore reaches back to the grid's first commit.
