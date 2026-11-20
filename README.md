# Nuagrid

Nuagrid is a data grid for React applications, published on npm as
[`@nuagrid/grid`](packages/grid/). It edits data the way a spreadsheet does:
the arrow keys move a cell cursor, typing starts an edit, and ranges of cells
can be selected, copied, and pasted. It also shows hierarchical data, either as
nested grids of related rows under each row or as a tree of rows that refer to
each other.

Nuagrid does not assume a particular backend. The grid reads rows from a data
source: the package includes an in-memory source and a REST source that calls
functions you write, and you can write your own. Typed column presets supply
formatting, editors, header menus, column sizing, and lookup columns, and the
stylesheet is plain CSS with `--nua-*` theme tokens, so the grid needs no CSS
framework.

```sh
pnpm add @nuagrid/grid react react-dom zustand
```

- The [package README](packages/grid/README.md) has a quick start and an
  overview of the API.
- The documentation site, [nuagrid.dev](https://nuagrid.dev), has the guides,
  the reference, and live demos. Its source is in [`site/`](site/).
- [`examples/plain-vite/`](examples/plain-vite/) is an editable grid in a plain
  Vite and React app.

## This repository

The repository is a pnpm workspace:

| Path                                           | What it is                                             |
| ---------------------------------------------- | ------------------------------------------------------ |
| [`packages/grid/`](packages/grid/)             | The `@nuagrid/grid` package, published to npm          |
| [`examples/plain-vite/`](examples/plain-vite/) | An editable grid in a plain Vite + React app (private) |
| [`site/`](site/)                               | The documentation site (private)                       |

```sh
pnpm install
pnpm build          # build @nuagrid/grid into packages/grid/dist
pnpm typecheck
pnpm test
pnpm example:dev    # the plain Vite example, reading the grid's source
pnpm site:dev       # the documentation site
```

[CONTRIBUTING.md](CONTRIBUTING.md) describes development, including the
benchmarks and how to link a Nuagrid checkout into an app.
[PUBLISHING.md](PUBLISHING.md) describes releases.

The grid was first developed inside the Sapporta repository. Its history was
imported from there with `scripts/import-from-sapporta.sh`.

## Licence

Nuagrid is released under the [MIT License](LICENSE).
