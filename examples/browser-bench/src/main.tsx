// The bench page: builds the dataset and runtime once, renders the grid
// synchronously, and installs `window.__bench` for the driver. Nothing here
// changes the grid: the take-away switches are page CSS (bench.css) and
// column definitions (scenario.ts).

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rootPath,
  type InMemoryLevelOpts,
} from "@nuagrid/grid";
import { columnPreset, parseTimeZone, setDisplayTimeZone } from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";
import "./bench.css";
import { readParams } from "./params";
import { ROOT_LEVEL, buildScenario } from "./scenario";
import { afterPaint, installProbe, type Marks } from "./probe";

setDisplayTimeZone(parseTimeZone("UTC"));

const scriptStart =
  (window as unknown as { __benchScriptStart?: number }).__benchScriptStart ?? 0;
const params = readParams(window.location.search);

const html = document.documentElement;
html.classList.toggle("bench-no-range", params.noRange);
html.classList.toggle("bench-no-borders", params.noBorders);
html.classList.toggle("bench-no-rowbg", params.noRowBg);
html.classList.toggle("bench-container", params.container);
html.classList.toggle("bench-static-inputs", params.staticInputs);

const dataStart = performance.now();
const built = buildScenario(params);
// `frozen=N`: every level freezes N columns (lane P6).
const scenario =
  params.frozen === undefined
    ? built
    : {
        ...built,
        schema: {
          ...built.schema,
          levels: Object.fromEntries(
            Object.entries(built.schema.levels).map(([k, v]) => [k, { ...v, frozenColumns: params.frozen }]),
          ),
        },
      };
const dataEnd = performance.now();

const levels: Record<string, InMemoryLevelOpts<unknown>> = {};
for (const name of Object.keys(scenario.schema.levels)) {
  levels[name] = { sortMode: "client", filterMode: "none", paginationMode: "none" };
}
// The grid's own time starts here (Marks.gridStart).
const gridStart = performance.now();
performance.mark("bench-grid-start");
const runtime = createGridRuntime({
  schema: scenario.schema,
  dataSource: inMemoryGridDataSource<unknown>({
    schema: scenario.schema,
    tree: scenario.nodes,
    levels,
  }),
  // `noRowHeader=1`: a cell-grid preset with no stored row selection, so no
  // checkbox column.
  interaction: params.noRowHeader ? CELL_EDITING_GRID : CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
});
const runtimeEnd = performance.now();

// Column resizing on, with no storage key: widths are never saved.
const chrome = columnPreset.chrome({ columnSizing: { enabled: true } });

let setMounted: (mounted: boolean) => void = () => {};

function BenchApp() {
  const [mounted, set] = useState(true);
  setMounted = set;
  const grid = mounted ? (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={rootPath(ROOT_LEVEL)}
        chrome={chrome}
        presentation="tabular"
        virtualization={
          !params.virtualize
            ? false
            : params.container
              ? { scrollElement: () => document.querySelector<HTMLElement>(".bench-scroller") }
              : {}
        }
      />
    </GridRuntimeProvider>
  ) : null;
  return params.container ? (
    <div className="bench-scroller" data-testid="bench-scroller">
      {grid}
    </div>
  ) : (
    <main>{grid}</main>
  );
}

const marks: Marks = {
  scriptStart,
  dataStart,
  dataEnd,
  gridStart,
  runtimeEnd,
  mountStart: 0,
  mountEnd: 0,
  painted: 0,
};

const root = createRoot(document.getElementById("root")!);
marks.mountStart = performance.now();
flushSync(() => root.render(<BenchApp />));
marks.mountEnd = performance.now();

const bench = installProbe({
  marks,
  info: {
    dataset: params.dataset,
    rows: params.rows,
    cols: params.cols,
    rootRows: scenario.rootRows,
    totalNodes: scenario.totalNodes,
    columnsPerLevel: Object.fromEntries(
      Object.entries(scenario.schema.levels).map(([k, v]) => [k, v.columns.length]),
    ),
    variant: {
      plain: params.plain,
      noRange: params.noRange,
      noBorders: params.noBorders,
      noRowBg: params.noRowBg,
      noRowHeader: params.noRowHeader,
      staticInputs: params.staticInputs,
      container: params.container,
    },
  },
  runtime,
  container: () => document.querySelector<HTMLElement>(".bench-scroller"),
  remount: () => {
    const t0 = performance.now();
    flushSync(() => setMounted(false));
    const t1 = performance.now();
    flushSync(() => setMounted(true));
    const t2 = performance.now();
    return { unmountMs: t1 - t0, mountMs: t2 - t1 };
  },
  expandRowKey: scenario.expandRowKey,
});

const ready = afterPaint().then((t) => {
  marks.painted = t;
  return marks;
});
(bench as unknown as { ready: Promise<Marks> }).ready = ready;
