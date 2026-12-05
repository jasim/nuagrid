// Test-only page of scroll-element layouts: one
// flat grid with no `scrollElement`, placed in the host layouts the scroll
// element rule has to handle, plus one named element.
//
// URL parameters:
//   layout=window        the grid in the page, the window scrolls
//   layout=box           a 300 px tall `overflow: auto` box
//   layout=wrapper       an `overflow-x: auto` wrapper with no height bound,
//                        in a page that scrolls
//   layout=wrapper-box   that wrapper inside a 300 px tall `overflow: auto` box
//   layout=maxheight     a `max-height: 300px; overflow: auto` box
//   layout=named         the wrapper, with the box above it named through
//                        `scrollElement` (a ref)
//   layout=named-wrapper the wrapper named through `scrollElement`
//   rows=2000            rows
//   cols=8               columns (wide enough to scroll sideways at 30+)
//
// `window.__f3b` exposes the runtime, the root path, the layout's elements
// and `ready`.

import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  CELL_GRID_WITH_ACTIVE_ROW,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rootPath,
  type ColumnSchema,
  type GridPath,
  type GridRuntime,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset } from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";

const params = new URLSearchParams(window.location.search);
const int = (name: string, fallback: number) => {
  const n = Number.parseInt(params.get(name) ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
};
const LAYOUT = params.get("layout") ?? "window";
const ROWS = Math.max(0, Math.min(100000, int("rows", 2000)));
const COLS = Math.max(1, Math.min(1000, int("cols", 8)));

const columns: ColumnSchema[] = Array.from({ length: COLS }, (_, i) =>
  columnPreset.text({ id: `c${i}`, name: `Column ${i}` }),
);
const schema: GridSchema = {
  rootLevel: "t",
  levels: {
    t: { name: "t", rowHeaderColumn: "none", columns, options: {}, childLevels: [] },
  },
};
const tree: TreeNode[] = Array.from({ length: ROWS }, (_, r) => ({
  rowKey: `r${r}`,
  levelName: "t",
  columns: Object.fromEntries(columns.map((c, i) => [c.id, `row ${r} col ${i}`])),
}));

declare global {
  interface Window {
    __f3b?: {
      runtime: GridRuntime;
      path: GridPath;
      box: HTMLElement | null;
      wrapper: HTMLElement | null;
      ready: boolean;
    };
  }
}

function Page() {
  const box = useRef<HTMLDivElement | null>(null);
  const wrapper = useRef<HTMLDivElement | null>(null);
  const [runtime] = useState(() =>
    createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_ACTIVE_ROW,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: { t: { sortMode: "client", filterMode: "none", paginationMode: "none" } },
      }),
    }),
  );
  window.__f3b = {
    runtime,
    path: rootPath("t"),
    get box() {
      return box.current;
    },
    get wrapper() {
      return wrapper.current;
    },
    ready: false,
  };
  const virtualization =
    LAYOUT === "named"
      ? { scrollElement: () => box.current }
      : LAYOUT === "named-wrapper"
        ? { scrollElement: () => wrapper.current }
        : undefined;
  const grid = (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={rootPath("t")}
        presentation="tabular"
        {...(virtualization ? { virtualization } : {})}
      />
    </GridRuntimeProvider>
  );
  const inWrapper = (
    <div ref={wrapper} data-testid="wrapper" style={{ overflowX: "auto" }}>
      {grid}
    </div>
  );
  const header = <h1 style={{ height: 120, margin: 0 }}>Scroll layout: {LAYOUT}</h1>;
  const footer = <p style={{ height: 400 }}>Content after the grid.</p>;
  switch (LAYOUT) {
    case "box":
      return (
        <>
          {header}
          <div ref={box} data-testid="box" style={{ height: 300, overflow: "auto" }}>
            {grid}
          </div>
          {footer}
        </>
      );
    case "maxheight":
      return (
        <>
          {header}
          <div ref={box} data-testid="box" style={{ maxHeight: 300, overflow: "auto" }}>
            {grid}
          </div>
          {footer}
        </>
      );
    case "wrapper":
    case "named-wrapper":
      return (
        <>
          {header}
          {inWrapper}
          {footer}
        </>
      );
    case "wrapper-box":
    case "named":
      return (
        <>
          {header}
          <div ref={box} data-testid="box" style={{ height: 300, overflow: "auto" }}>
            {inWrapper}
          </div>
          {footer}
        </>
      );
    default:
      return (
        <>
          {header}
          {grid}
          {footer}
        </>
      );
  }
}

createRoot(document.getElementById("root")!).render(<Page />);
requestAnimationFrame(() =>
  requestAnimationFrame(() => {
    if (window.__f3b) window.__f3b.ready = true;
  }),
);
