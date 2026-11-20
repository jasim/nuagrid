# Nuagrid

A keyboard-first React data grid (`@nuagrid/grid`).

| Path | What it is |
| --- | --- |
| [`packages/grid/`](packages/grid/) | The `@nuagrid/grid` package, published to npm |
| [`examples/plain-vite/`](examples/plain-vite/) | An editable grid in a plain Vite + React app (private) |
| [`site/`](site/) | The documentation site (private) |

```sh
pnpm install
pnpm build          # build @nuagrid/grid into packages/grid/dist
pnpm typecheck
pnpm test
pnpm example:dev    # the plain Vite example, reading the grid's source
pnpm site:dev       # the documentation site
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for development, including how to link
a Nuagrid checkout into an app, and [PUBLISHING.md](PUBLISHING.md) for
releases.

The grid's history before this repository was imported from the Sapporta
repository with `scripts/import-from-sapporta.sh`.

Licensed under the [MIT License](LICENSE).
