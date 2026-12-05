---
title: Run them yourself
description: The commands that run Nuagrid's property tests, fuzz the grid, and replay, shrink and inspect a recorded failure.
---

The property tests run from a clone of the [Nuagrid repository](https://github.com/jasim/nuagrid). Install once from the repository root:

```bash
pnpm install
```

Every command below runs from the repository root. Spec and trace paths are relative to `examples/property-fixture`. The first run downloads a pinned Chrome headless shell into `examples/property-fixture/.browsers/`.

## Run a spec

```bash
pnpm property:test spec/smoke.ts "?shape=flat" --port 4630
```

A run builds the test page from the grid's source, serves it, and drives it for two minutes, checking every property in the spec after each action. It exits with Bombadil's code: `0` when no property failed, `2` when one did, `1` on an error such as a spec that fails to load. It writes the trace to `traces/NAME.bin`, beside `NAME.args.json` (every option used, so a replay repeats them exactly) and `NAME.log`.

The query string configures the grid on the test page:

| Parameter | Values | Default |
| --- | --- | --- |
| `shape` | `flat`, `tree-deep`, `tree-wide`, `tree-mixed`, `nested` (tables inside rows), `empty`, `single`, `ledger` (opening, subtotal, closing and footer rows) | `flat` |
| `rows` | Row count, up to 20000 | `200` |
| `source` | `memory`, or `rest` (a mock server in the page) | `memory` |
| `latency` | Milliseconds per server call | `0` |
| `failRate` | `0` to `1`: the share of server writes and refreshes that fail | `0` |
| `seed` | Integer | `1` |
| `interaction` | One of the grid's ten interaction presets, such as `CELL_EDITING_GRID` or `ROW_MULTISELECT_LIST` | `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION` |
| `presentation` | `tabular`, `cards` | `tabular` |
| `drafts` | `1` to show a blank row for new entries | `0` |
| `pageSize` | Rows per page, with `source=rest` | One page |

Options:

- `--time-limit 5m` sets the run time (default `2m`, or `5m` for a fuzz pass).
- `--keep-going` records every failure instead of stopping at the first.
- `--no-build` reuses the last build of the test page.
- `--headed` runs in a visible, full Chrome window.
- `--name NAME` names the trace.
- `--port N` sets the port the test page is served on (default `4630`).
- Anything after `--` goes to Bombadil as is.

## The specs

Each spec pairs a set of properties with a mix of actions.

| Spec | Properties | Main actions |
| --- | --- | --- |
| `spec/smoke.ts` | Structure | A small mix of everything |
| `spec/navigate.ts` | Structure, keyboard and selection, rendering | Keys and clicks |
| `spec/edit.ts` | Structure, keyboard and editing | Typing, paste, copy then paste back |
| `spec/tree.ts` | Structure, trees, leaks | Expand and collapse, unmounting the grid |
| `spec/sort-filter.ts` | Structure, sort and filter | Header clicks, filter terms |
| `spec/all.ts` | Every property except the known failures | Every action |
| `spec/known-properties.ts` | Only the properties that fail today because of an open bug | The `all.ts` mix |
| `spec/known-crashes.ts` | The uncaught-exception check, weighted toward the actions that once crashed (bugs 02, 04 and 05, all fixed) | Actions that once crashed |

Some examples:

```bash
pnpm property:test spec/all.ts "?shape=nested" --port 4630 --time-limit 5m
```

```bash
pnpm property:test spec/edit.ts "?source=rest&latency=400" --port 4630 --time-limit 3m
```

```bash
pnpm property:test spec/navigate.ts "?interaction=ROW_MULTISELECT_LIST" --port 4630
```

To watch the known failures fail:

```bash
pnpm property:test spec/known-properties.ts "?shape=flat" --port 4630 --time-limit 3m --keep-going
```

## Fuzz

A fuzz pass starts many short runs. With `--swarm`, each run switches off a random subset of action types, which reaches states an even mix rarely hits.

```bash
pnpm property:fuzz spec/all.ts "?shape=tree-mixed" --port 4630 --time-limit 25m -- --swarm --time-limit-run 60s
```

## Replay, shrink and inspect a failure

Replay a recorded trace with the options it was recorded with:

```bash
pnpm property:reproduce traces/NAME.bin --port 4630 --no-build
```

Shrink it to the shortest run that still fails one property. This writes `traces/NAME.min.bin`:

```bash
pnpm property:shrink traces/NAME.bin --property NAME_OF_PROPERTY --port 4630 --no-build
```

Print a trace as JSON, one object per state with every extractor's output:

```bash
pnpm property:trace traces/NAME.bin --json
```

Step through a trace in Bombadil's browser viewer:

```bash
pnpm property:inspect traces/NAME.bin --port 4631 --no-open
```

A replay bundles the current version of the spec, so a trace recorded before a spec changed may no longer replay.

## Try the test page by hand

```bash
pnpm property:dev
```

This serves the test page with hot reload on port 4601. Open it with any query from the table above, for example `http://localhost:4601/?shape=tree-mixed`.
