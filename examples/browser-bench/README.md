# The browser bench

The browser bench measures the grid in a real browser at scale. The runtime bench
(`packages/grid/bench`) has no DOM and can't see rendering. This one can.

It lives in `examples/browser-bench`, a private, test-only package. It has
two parts:

- **The bench page** (`index.html`, `src/`). It builds a seeded dataset,
  creates a runtime over the in-memory source and renders one
  `<GridLevel>`. The `flat`, `tree-mixed` and `nested` rows are the property
  fixture's datasets (`examples/property-fixture/src/dataset.ts`, same seed,
  same rows). It adds wide datasets, an expand dataset and switches that
  take things away. It installs `window.__bench`, which the driver calls.
  Nothing in `packages/grid/src` is changed for it.
- **The driver** (`scripts/bench.mjs`). It builds the page with Vite
  (production React, unminified), serves `dist/` on port 4810, starts the
  system Chrome headless with remote debugging on port 4811, and drives it
  over the DevTools Protocol with Node's built-in WebSocket. It has no
  npm dependencies of its own.

## Running it

From the repo root, after `pnpm install`:

```sh
cd examples/browser-bench

# The gate: under 5 minutes on an idle machine.
node scripts/bench.mjs --quick

# Everything (about 20-40 minutes today; most of it is the
# grid falling over at 100k rows and 1,000 columns).
node scripts/bench.mjs --suite full

# The take-things-away comparisons, and the fall-over ladders.
node scripts/bench.mjs --suite takeaway
node scripts/bench.mjs --suite ladder

# Median of three runs, a subset of cases, a label in the file name.
node scripts/bench.mjs --suite full --only flat-10k,wide-200 --repeat 3 --label mybranch

# List a suite's cases without running them.
node scripts/bench.mjs --suite full --list
```

Each run writes `results/<timestamp>-<suite>[-label].json` and a markdown
summary next to it (`results/` is git-ignored; pass `--out DIR` to keep a
run). Re-render a summary from JSON with
`node scripts/summary.mjs results/<run>.json`.

Options: `--quick`, `--suite quick|full|takeaway|ladder|all`, `--only a,b`
and `--skip a,b` (case-id prefixes), `--repeat N` (median of N), `--budget S`
(seconds per case, default 120), `--param k=v` (an extra query parameter on
every page, repeatable), `--port` (4810), `--cdp-port` (4811), `--out`,
`--label`, `--no-build`, `--headful`, `--list`. Set `CHROME_PATH` if Chrome
is not in `/Applications`.

Other lanes: pass your own ports with `--port` and `--cdp-port`.

### Virtualization on and off

The grid virtualizes by default , and so does the bench page.
`--param virtualize=0` passes `virtualization={false}` and measures the grid
with every row and column rendered. `virtualize=1` is still accepted and
means the default. Runs with and without `virtualize=0`, taken back to back,
compare directly. Results from before lane d1-default were taken with the
page off by default and on with `virtualize=1`. A design that needs a
scroll element of its own can use `container=1`: the grid then sits in a
`100vh` element with `overflow: auto`, and the scroll steps, the "in view"
checks and the scrollable size all use that element.

## What it measures

Per case (a dataset and a set of switches), in one fresh tab, in this
order. Every in-page time is `performance.now()`. "Painted" means a task
that runs after the next animation frame, which runs after that frame's
style, layout and paint.

| Step | What | How |
| --- | --- | --- |
| open | First contentful paint; "ready" (the first painted frame after the synchronous mount); "ready from grid start"; data, runtime and mount times | Lifecycle event `firstContentfulPaint` minus `init`; page marks. "Ready" (`readyPaintedMs`) counts from the navigation start, so it includes the page building its dataset (`dataMs`; for wide-1000x10k, 10M values and most of the time). "Ready from grid start" (`readyFromGridStartMs`) counts from the `gridStart` mark, set once the dataset is built and just before the runtime is created and the grid mounts: the grid's own time, for judging T1 |
| open | JS heap | `HeapProfiler.collectGarbage`, then `Runtime.getHeapUsage` |
| open | DOM size | Elements, rows, cells, header cells, levels; nodes per cell over 200 cells |
| open | Layer count | `LayerTree.layerTreeDidChange` (all layers, and layers that draw) |
| census | Hooks, store subscriptions, effects and context reads per cell; fibers and elements per cell | A stand-in React DevTools hook in `index.html` keeps the last committed root; `src/census.ts` walks it. Data cells and row-header cells are counted apart |
| remount | Time to mount ~1,000 cells | Unmount and remount the grid on the same runtime inside `flushSync`, 10 times |
| scroll | Frame time p50, p95, max during vertical, horizontal and diagonal scrolls | The page scrolls by a fixed step (200 px down, 120 px across) in each `requestAnimationFrame` for 120 frames or 20 s (quick: 60 frames or 6 s). Frame time is the gap between frames. An axis with nothing to scroll is `n/a`. A run that did not move is marked `scrolled: false`, so it can't pass by not scrolling |
| scroll | Where the frame goes | A Chrome trace around each scroll. Main-thread self time is split into script, style, layout, paint and other, per frame (frame edges from the page's rAF stamps, aligned through a user-timing mark), with p50, p95, max, totals and the top event names |
| keys | ArrowDown, PageDown, Ctrl+End, Ctrl+Home, Tab, End, Home | Trusted keys through `Input.dispatchKeyEvent`. From the event's timestamp to the first painted frame in which a new cell holds `data-cell-status="focus"` and is inside the viewport. A MutationObserver armed only for that key finds the cell, so no document scan sits inside the timing |
| editor | Time to open an editor | Enter on a text cell, to the first painted frame with an input focused |
| resize | Time to resize a column | A real pointer drag on the resize handle (40 px), from the pointermove to the painted width change |
| expand | Time to expand a row with 1,000 children | `level.tree.expand(row)` on the `expand` dataset, to the painted frame with the new rows |
| selectRange | Ctrl+Shift+End from the first cell | Take-away cases only, so range marks are on screen before the scroll |

A case that runs longer than the budget (120 s), or whose tab crashes, is
recorded as `fell-over` with the step and the reason, and is not retried.
In a ladder, the sizes after the first fall-over are skipped.

### Datasets and cases

| Case | Page parameters |
| --- | --- |
| `flat-1k`, `flat-10k`, `flat-100k` | `dataset=flat&rows=N` |
| `tree-mixed-2k`, `tree-mixed-20k` | `dataset=tree-mixed&rows=N`, every row expanded |
| `nested-2k`, `nested-20k` | `dataset=nested&rows=N` (items > lines > notes, about N nodes), every level expanded |
| `wide-50x10k`, `wide-200x10k`, `wide-1000x10k` | `dataset=wide&cols=C&rows=N`. The columns cycle through text (`content` width), number, select (`enum`), date, boolean (`compact`), currency, text (`content`), number: half content-sized (`max-content`), half fixed |
| `nested-wide-200x2k` | `dataset=nested-wide&rows=2000&cols=200`: the child level `lines` has 200 wide columns |
| `expand-1k` | `dataset=expand&rows=200&children=1000`: 200 collapsed roots, the first with 1,000 children |
| `cells-1k` | `dataset=cells&cells=1000`: a flat grid of about 1,000 cells |
| `takeaway/<base>/<variant>` | the base with one switch on (below) |
| `ladder/rows-N`, `ladder/cols-Cx1k` | flat rows from 20k to 1M; wide columns from 200 to 10,000 at 1,000 rows |

The quick suite is `flat-10k`, `tree-mixed-2k`, `nested-2k`, `wide-200x1k`,
`expand-1k` and `cells-1k`, with shorter scrolls and fewer key repeats.

### Take-away switches

Page CSS and column definitions only (`src/bench.css`, `src/scenario.ts`):

| Parameter | Takes away |
| --- | --- |
| `plain=1` | Preset chrome: every data cell renders its value as plain text (`renderCell` returns `String(value)`) |
| `noRange=1` | Range marks: selected cells draw no background |
| `noBorders=1` | Row, cell and header borders |
| `noRowBg=1` | Row and row-header backgrounds |
| `staticInputs=1` | The row-selection checkbox's hidden native `<input>` is `position: absolute` instead of Base UI's inline `position: fixed`. This was the stand-in for the layer-per-row bug (BASELINE.md). Since `a08a8c1` (lane fix-layers) the grid does this itself, so the switch now changes nothing |
| `noRowHeader=1` | The checkbox column itself (the `CELL_EDITING_GRID` preset, which stores no row selection) |

## Reading the numbers

- Frame time is the gap between animation frames. 16.7 ms is a full-speed
  frame. A long frame in headless Chrome is a long frame on screen too, but
  absolute numbers move with machine load: compare only numbers from the
  same run, and note the load average (every report prints it).
- The trace split counts main-thread self time. Raster and GPU work on
  other threads is not in it.
- Key latency starts at the event's own timestamp, so it includes the
  time the event waited for the main thread.

## Files

- `examples/browser-bench/index.html`: the page, with the DevTools-hook stand-in.
- `examples/browser-bench/src/main.tsx`: builds the runtime and renders the grid.
- `examples/browser-bench/src/scenario.ts`: datasets and schemas.
- `examples/browser-bench/src/params.ts`: URL parameters (MAX_ROWS is 2,000,000 here).
- `examples/browser-bench/src/probe.ts`: `window.__bench`.
- `examples/browser-bench/src/census.ts`: the fiber census.
- `examples/browser-bench/src/bench.css`: the take-away switches.
- `examples/browser-bench/scripts/bench.mjs`: the driver.
- `examples/browser-bench/scripts/cdp.mjs`: Chrome launch and the CDP client.
- `examples/browser-bench/scripts/trace.mjs`: trace capture and the per-frame split.
- `examples/browser-bench/scripts/summary.mjs`: the markdown summary.
- `examples/browser-bench/scripts/debug-page.mjs`: open one page and poke it.
- `examples/browser-bench/scripts/layers.mjs`: layer census and checkbox focus check (added by lane fix-layers).

Results: [BASELINE.md](BASELINE.md) (the baseline and the proposed
targets), `baseline/` (its JSON and summaries) and `busy-machine/` (an
earlier set of runs at load 8 to 28).
