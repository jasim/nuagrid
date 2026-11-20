# Nuagrid in a plain Vite app

An editable grid built with `@nuagrid/grid` and its column preset, in a Vite +
React app with no CSS framework and no CSS reset. It is not published.

From the repository root:

```sh
pnpm example:dev     # dev server; reads the grid from packages/grid/src
pnpm example:build   # builds the grid, then this app against the grid's dist/
```

In dev the app resolves `@nuagrid/grid` through the package's `nuagrid:source`
export condition, so a change in `packages/grid/src` reloads the page without a
package build. The production build reads the package's `dist/`, as an app that
installs `@nuagrid/grid` from npm does. Type checking also reads the source.
