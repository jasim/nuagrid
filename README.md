# Nuagrid

Nuagrid is a keyboard-first data grid for React applications, published on npm
as [`@nuagrid/grid`](packages/grid/). Users edit data in it the way they would
in a spreadsheet: the arrow keys move a cell cursor, typing starts an edit, and
Enter or Tab commits it. Users can also select a range of cells to copy or
paste. For hierarchical data, a row can open nested grids of related rows, and a
grid can also show rows that refer to each other as a tree.

Nuagrid is built as a JavaScript runtime plus React components. The runtime
holds the grid's state and handles sorting, filtering, cursor movement,
selection, editing and row expansion, while the React components render that
state and turn clicks and key presses into runtime actions. Because the runtime
has no UI code, you can test grid behavior without rendering it, and the runtime
could also be used with a UI framework other than React.

The runtime reads and saves rows through a data source object, so Nuagrid works
with any backend. The package includes an in-memory data source for rows the
browser already holds, and a REST data source that calls functions you write to
fetch pages of rows and save edited cells. If neither fits your backend, you can
write your own data source.

The runtime, data sources and React components make up GridCore
(`@nuagrid/grid`), where each column defines its own cell renderer and editor.
On top of GridCore, `@nuagrid/grid/column-preset` provides typed column presets
(`text`, `number`, `currency`, `date`, `select`, `foreignKey`, etc.). Each
preset includes formatting, an editor, a header menu, column sizing and a copy
menu, so you don't have to write these yourself for common column types.

The grid's stylesheet (`@nuagrid/grid/index.css`) is plain CSS, so your app
doesn't need Tailwind or any other CSS framework to use it. Its rules are
wrapped in a CSS cascade layer named `nuagrid`, so your app's own rules override
them without needing higher selector specificity. You can also change colors,
font sizes and spacing by setting `--nua-*` custom properties.

## Installation

Install `@nuagrid/grid` alongside its peer dependencies, React 19 and Zustand 5:

```sh
pnpm add @nuagrid/grid react react-dom zustand
```

For a working example and an overview of the API, see the
[package README](packages/grid/README.md). For guides, live demos and the full
API reference, see [nuagrid.com](https://nuagrid.com).

## Working on Nuagrid

This repository is a pnpm workspace with three projects:

| Path                                           | What it is                                                     |
| ---------------------------------------------- | -------------------------------------------------------------- |
| [`packages/grid/`](packages/grid/)             | The `@nuagrid/grid` package, which is published to npm         |
| [`examples/plain-vite/`](examples/plain-vite/) | An editable grid in a plain Vite and React app (not published) |
| [`site/`](site/)                               | The source of nuagrid.com (not published)                      |

You need the Node and pnpm versions specified in `engines.node` and
`packageManager` in the root [`package.json`](package.json). To install
dependencies, build the package and run the checks, run these commands from the
repository root:

```sh
pnpm install
pnpm build          # builds @nuagrid/grid into packages/grid/dist
pnpm typecheck
pnpm test
```

To try your changes in a browser, run one of these commands:

```sh
pnpm example:dev    # runs the plain Vite example against packages/grid/src, so edits reload without rebuilding
pnpm site:dev       # builds @nuagrid/grid first, then starts the documentation site
```

For the full list of commands, instructions for running the benchmarks, and
steps for linking a Nuagrid checkout into another app, see
[CONTRIBUTING.md](CONTRIBUTING.md). To release a new version of `@nuagrid/grid`,
see [PUBLISHING.md](PUBLISHING.md).

Nuagrid was first developed inside the Sapporta repository. Its git history was
imported from there, so `git log` and
`git blame` include the earlier commits too.

## Licence

Nuagrid is released under the [MIT License](LICENSE).
