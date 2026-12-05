// Test-only page of a wide grid: a flat
// grid with many columns in a fixed-size scroll box, for measuring column
// windowing and frozen columns until the bench's wide datasets land.
//
// URL parameters:
//   cols=200        columns in all (cycling text, number, date, select,
//                   currency, boolean)
//   rows=1000       rows
//   virt=0          turn virtualization off (on by default, as in the
//                   grid; virt=1 is still accepted)
//   frozen=N        LevelSchema.frozenColumns (omit for none)
//   rowheader=none|gutter|checkbox
//   vw=1200&vh=800  scroll box size in px
//   staticInputs=1  move the row-selection inputs out of `position: fixed`
//                   (r0-bench's workaround for one compositor layer per row)
//   overscan=N      overscanColumnsPx
//
// `window.__p6` exposes the runtime, the scroller and `ready`.

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  CELL_GRID_WITH_ACTIVE_ROW,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rootPath,
  type ColumnSchema,
  type GridRuntime,
  type GridSchema,
  type RowHeaderColumn,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  parseTimeZone,
  rowSelectionColumn,
  setDisplayTimeZone,
} from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";

setDisplayTimeZone(parseTimeZone("UTC"));

const params = new URLSearchParams(window.location.search);
const int = (name: string, fallback: number) => {
  const n = Number.parseInt(params.get(name) ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
};
const COLS = Math.max(2, Math.min(5000, int("cols", 200)));
const ROWS = Math.max(0, Math.min(100000, int("rows", 1000)));
const VIRT = params.get("virt") !== "0";
const FROZEN = params.has("frozen") ? int("frozen", 0) : undefined;
const ROW_HEADER = (params.get("rowheader") ?? "none") as "none" | "gutter" | "checkbox";
const VW = int("vw", 1200);
const VH = int("vh", 800);
const OVERSCAN = params.has("overscan") ? int("overscan", 240) : undefined;
if (params.get("staticInputs") === "1") {
  const style = document.createElement("style");
  style.textContent =
    '[data-grid-part="row"] input[aria-hidden="true"] { position: absolute !important; }';
  document.head.appendChild(style);
}

const STATUSES = ["Draft", "Paid", "Shipped", "Cancelled", "On hold", "Returned to sender"];
const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliett", "kilo", "lima"];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function kindOf(i: number) {
  return (["text", "number", "date", "select", "currency", "boolean"] as const)[i % 6];
}

function buildColumns(): ColumnSchema[] {
  const out: ColumnSchema[] = [];
  if (ROW_HEADER === "checkbox") out.push(rowSelectionColumn({ id: "sel", header: "checkbox" }));
  for (let i = 0; i < COLS; i++) {
    const id = `c${i}`;
    const name = `Col ${i} ${kindOf(i)}`;
    switch (kindOf(i)) {
      case "text":
        out.push(columnPreset.text({ id, name }));
        break;
      case "number":
        out.push(columnPreset.number({ id, name }));
        break;
      case "date":
        out.push(columnPreset.date({ id, name }));
        break;
      case "select":
        out.push(columnPreset.select({ id, name, options: STATUSES }));
        break;
      case "currency":
        out.push(columnPreset.currency({ id, name }));
        break;
      case "boolean":
        out.push(columnPreset.boolean({ id, name }));
        break;
    }
  }
  return out;
}

function buildRows(): TreeNode[] {
  const r = rng(42);
  const rows: TreeNode[] = [];
  for (let n = 0; n < ROWS; n++) {
    const columns: Record<string, unknown> = {};
    for (let i = 0; i < COLS; i++) {
      switch (kindOf(i)) {
        case "text": {
          const words = 1 + Math.floor(r() * (r() < 0.02 ? 8 : 3));
          columns[`c${i}`] = Array.from({ length: words }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ");
          break;
        }
        case "number":
          columns[`c${i}`] = Math.floor(r() * 100000);
          break;
        case "date":
          columns[`c${i}`] = `2026-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")}`;
          break;
        case "select":
          columns[`c${i}`] = STATUSES[Math.floor(r() * STATUSES.length)];
          break;
        case "currency":
          columns[`c${i}`] = Math.round(r() * 1e6) / 100;
          break;
        case "boolean":
          columns[`c${i}`] = r() < 0.5;
          break;
      }
    }
    rows.push({ rowKey: String(n), levelName: "wide", columns });
  }
  return rows;
}

const rowHeaderColumn: RowHeaderColumn =
  ROW_HEADER === "gutter"
    ? "empty-selectable-cell"
    : ROW_HEADER === "checkbox"
      ? { column: "sel" }
      : "none";

const schema: GridSchema = {
  rootLevel: "wide",
  levels: {
    wide: {
      name: "wide",
      rowHeaderColumn,
      columns: buildColumns(),
      options: {},
      childLevels: [],
      ...(FROZEN !== undefined ? { frozenColumns: FROZEN } : {}),
    },
  },
};

// `resize=1` turns on column resizing (no storage key: nothing is saved).
const chrome = columnPreset.chrome(
  params.get("resize") === "1" ? { columnSizing: { enabled: true } } : {},
);

declare global {
  interface Window {
    __p6?: {
      runtime: GridRuntime;
      scroller: HTMLDivElement | null;
      ready: boolean;
      timings: Record<string, number>;
    };
  }
}

const t0 = performance.now();
const tree = buildRows();
const tData = performance.now();

function Page() {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [runtime] = useState(() =>
    createGridRuntime({
      schema,
      interaction:
        ROW_HEADER === "none"
          ? CELL_GRID_WITH_ACTIVE_ROW
          : CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: {
          wide: { sortMode: "client", filterMode: "none", paginationMode: "none" },
        },
      }),
    }),
  );
  window.__p6 = {
    runtime,
    get scroller() {
      return scrollerRef.current;
    },
    ready: false,
    timings: { data: tData - t0 },
  };
  return (
    <div
      ref={scrollerRef}
      data-testid="viewport-scroller"
      style={{ width: VW, height: VH, overflow: "auto", border: "1px solid #ccc" }}
    >
      <GridRuntimeProvider runtime={runtime}>
        <GridLevel
          path={rootPath("wide")}
          chrome={chrome}
          presentation="tabular"
          virtualization={
            VIRT
              ? {
                  scrollElement: () => scrollerRef.current,
                  ...(OVERSCAN !== undefined ? { overscanColumnsPx: OVERSCAN } : {}),
                }
              : false
          }
        />
      </GridRuntimeProvider>
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
const tRender = performance.now();
flushSync(() => root.render(<Page />));
const tCommitted = performance.now();
requestAnimationFrame(() =>
  requestAnimationFrame(() => {
    if (!window.__p6) return;
    window.__p6.timings.render = tCommitted - tRender;
    window.__p6.timings.firstFrames = performance.now() - tRender;
    window.__p6.ready = true;
  }),
);
