# Nuagrid in a plain Vite app

An editable grid built with `@nuagrid/grid` and its column preset, in a Vite +
React app with no CSS framework and no CSS reset. It is not published.

```sh
pnpm -C packages/nuagrid build
pnpm -C packages/nuagrid/examples/plain-vite dev
```

The app reads `@nuagrid/grid` from the package's `dist/`, so build the package
first and again after changing it.
