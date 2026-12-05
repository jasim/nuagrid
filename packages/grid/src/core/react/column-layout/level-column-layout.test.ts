// @vitest-environment happy-dom
//
// The column layout of one level (lane P6), against a stub scroll element
// whose geometry is set by the test: the column window, its early return,
// pinned columns, frozen columns and keyboard reveal from the model.

import { afterEach, describe, expect, it } from "vitest";
import { createGridGeometry, type GridGeometry } from "../../geometry";
import type { GridDataSource } from "../../data-sources/types";
import { syncGridDataSource } from "../../sync/level";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { ColumnSchema, GridSchema, RowHeaderColumn } from "../../types/schema";
import { frozenDataColumnCount } from "./level-columns";
import { createLevelColumnLayout } from "./level-column-layout";
import { ROW_HEADER_GUTTER_ID, type ColumnLayoutHost } from "./types";

const COLS = 100;
const WIDTH = 100;
const path = rootPath("t");

const columns: ColumnSchema[] = Array.from({ length: COLS }, (_, i) => ({
  id: `c${i}`,
  name: `c${i}`,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
}));

function rig(opts: {
  frozenColumns?: number;
  rowHeaderColumn?: RowHeaderColumn;
  clientWidth?: number;
  overscanPx?: number;
  /** The level's x in the scroller's content (a sidebar to its left). */
  originPx?: number;
  /** Every column shares the viewport (`fill`) instead of 100 px. */
  fill?: boolean;
}) {
  const rowHeaderColumn = opts.rowHeaderColumn ?? "empty-selectable-cell";
  const schema: GridSchema = {
    rootLevel: "t",
    levels: {
      t: {
        name: "t",
        rowHeaderColumn,
        columns,
        options: {},
        childLevels: [],
        frozenColumns: opts.frozenColumns,
      },
    },
  };
  const nodes: TreeNode[] = Array.from({ length: 5 }, (_, i) => ({
    rowKey: `r${i}`,
    levelName: "t",
    columns: {},
  }));
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: path,
    level: () => ({ fetch: () => ({ request: {}, answer: { nodes } }) }),
    canHaveChildRows: () => false,
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource,
  });
  const gutter = rowHeaderColumn === "empty-selectable-cell";
  const geometry: GridGeometry = createGridGeometry({
    rootPath: path,
    rowHeight: 30,
    textMeasurer: { measure: (t) => t.length * 7 },
  });
  const frozenData = frozenDataColumnCount(columns, rowHeaderColumn, opts.frozenColumns ?? 0);
  geometry.setLevelColumns(path, {
    columns: [
      ...(gutter ? [{ colId: ROW_HEADER_GUTTER_ID, width: { kind: "px" as const, px: 40 } }] : []),
      ...columns.map((c) => ({
        colId: c.id,
        width: opts.fill
          ? { kind: "fill" as const, minPx: 5 }
          : { kind: "px" as const, px: WIDTH },
      })),
    ],
    frozenCount: (gutter ? 1 : 0) + frozenData,
  });

  const scroller = document.createElement("div");
  const root = document.createElement("div");
  scroller.appendChild(root);
  document.body.appendChild(scroller);
  let scrollLeft = 0;
  Object.defineProperty(scroller, "scrollLeft", {
    get: () => scrollLeft,
    set: (v: number) => {
      scrollLeft = v;
    },
  });
  let clientWidth = opts.clientWidth ?? 1000;
  Object.defineProperty(scroller, "clientWidth", { get: () => clientWidth });
  // The root sits `originPx` right of the scroller's content edge and moves
  // with scrollLeft.
  root.getBoundingClientRect = () => ({ left: (opts.originPx ?? 0) - scrollLeft, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;

  const host: ColumnLayoutHost = {
    options: { overscanColumnsPx: opts.overscanPx ?? 0 },
    scroller: () => scroller,
    onScrollerChange: () => () => {},
    geometry: () => geometry,
    reportExtent: () => {},
    maxExtent: () => 0,
    subscribeExtent: () => () => {},
    onHorizontalScroll: (sc, onFrame) => {
      let frame = 0;
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(() => ((frame = 0), onFrame()));
      };
      sc.addEventListener("scroll", schedule);
      return () => sc.removeEventListener("scroll", schedule);
    },
    binding: () => null,
    knownScroller: () => null,
  };
  const layout = createLevelColumnLayout({
    runtime,
    path,
    schema: columns,
    rowHeaderColumn,
    frozenColumns: opts.frozenColumns,
    host,
  });
  let notified = 0;
  layout.subscribe(() => notified++);
  const detach = layout.attach(root);
  const mounted = () => layout.getSnapshot().mounted.map((c) => c.id);
  const scrollTo = (left: number) => {
    scroller.scrollLeft = left;
    // The rAF callback, run directly.
    scroller.dispatchEvent(new Event("scroll"));
  };
  // A viewport resize as the host delivers it: the width changes, the frame
  // starts by giving the model the new width (host.ts), then the column
  // window runs (happy-dom's ResizeObserver never calls back).
  const resizeTo = (width: number) => {
    clientWidth = width;
    geometry.setViewportWidth(width);
    scroller.dispatchEvent(new Event("scroll"));
  };
  cleanups.push(() => {
    detach();
    scroller.remove();
  });
  return {
    runtime,
    geometry,
    layout,
    root,
    scroller,
    mounted,
    scrollTo,
    resizeTo,
    notified: () => notified,
  };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const ids = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `c${from + i}`);

async function nextFrame() {
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
}

describe("frozenDataColumnCount", () => {
  it("counts frozen columns after the row-header column", () => {
    expect(frozenDataColumnCount(columns, "none", 2)).toBe(2);
    expect(frozenDataColumnCount(columns, "empty-selectable-cell", 2)).toBe(2);
    expect(frozenDataColumnCount(columns, { column: "c0" }, 2)).toBe(3);
    expect(frozenDataColumnCount(columns, { column: "c0" }, undefined)).toBe(1);
    // A row-header column further in freezes every column before it.
    expect(frozenDataColumnCount(columns, { column: "c4" }, 1)).toBe(5);
    expect(frozenDataColumnCount(columns, "none", 500)).toBe(COLS);
  });
});

describe("column window", () => {
  it("mounts the frozen columns and the visible scrolling ones, in order", () => {
    // 1,000 px viewport: gutter 40 + 2 frozen (200) leaves 760 px, so
    // scrolling columns c2..c9 show (c9 partly).
    const r = rig({ frozenColumns: 2 });
    expect(r.mounted()).toEqual(ids(0, 9));
    const snap = r.layout.getSnapshot();
    expect(snap.colCount).toBe(COLS + 1);
    expect(snap.placement.get("c0")).toMatchObject({ track: 2, frozenIndex: 1, explicit: true });
    expect(snap.placement.get("c1")).toMatchObject({ frozenIndex: 2, frozenEdge: true });
    expect(snap.placement.get("c2")).toMatchObject({ track: 4, frozenIndex: null });
    expect(snap.gutter).toMatchObject({ track: 1, frozenIndex: 0 });
  });

  it("windows the scrolling part with the frozen width taken off", async () => {
    const r = rig({ frozenColumns: 2 });
    r.scrollTo(3050);
    await nextFrame();
    // Scrolling part from 3050 to 3050 + 760: columns 30.5 .. 38.1 of the
    // scrolling part, which are c32..c40.
    expect(r.mounted()).toEqual(["c0", "c1", ...ids(32, 40)]);
  });

  it("adds the overscan on both sides", async () => {
    const r = rig({ frozenColumns: 0, rowHeaderColumn: "none", overscanPx: 250 });
    r.scrollTo(2000);
    await nextFrame();
    // Visible 2000..3000, mounted 1750..3250: c17..c32.
    expect(r.mounted()).toEqual(ids(17, 32));
  });

  it("starts at the viewport's left edge for a level right of its scroller's edge, without frozen columns", async () => {
    // A 600 px sidebar left of the grid, more than the 240 px overscan.
    // Without frozen columns the level scrolls as a whole: at scrollLeft
    // 2,000 the viewport shows level x 1,400 .. 2,400, columns c14..c23.
    const r = rig({
      frozenColumns: 0,
      rowHeaderColumn: "none",
      overscanPx: 240,
      originPx: 600,
    });
    r.scrollTo(2000);
    await nextFrame();
    // Level x 1,160 .. 2,640 with the overscan: c11..c26.
    expect(r.mounted()).toEqual(ids(11, 26));
  });

  it("returns early while the visible columns stay mounted", async () => {
    const r = rig({ frozenColumns: 0, rowHeaderColumn: "none", overscanPx: 300 });
    r.scrollTo(2000);
    await nextFrame();
    const before = r.notified();
    const snapshot = r.layout.getSnapshot();
    // The window moves once the view is within half the overscan (150 px)
    // of its edge (r2-combine).
    r.scrollTo(2100);
    await nextFrame();
    r.scrollTo(2140);
    await nextFrame();
    expect(r.notified()).toBe(before);
    expect(r.layout.getSnapshot()).toBe(snapshot);
    r.scrollTo(2290);
    await nextFrame();
    expect(r.notified()).toBe(before + 1);
  });

  it("a resize that leaves the mounted columns and their sticky choice as they were notifies nothing", async () => {
    // Fill columns follow the viewport, so a level 16 px right of its
    // scroller's edge overflows it at every width and keeps its row-header
    // column sticky through a resize.
    const r = rig({ fill: true, rowHeaderColumn: { column: "c0" }, originPx: 16 });
    r.geometry.setViewportWidth(1000);
    const snapshot = r.layout.getSnapshot();
    expect(snapshot.placement.get("c0")?.frozenIndex).toBe(0);
    const before = r.notified();
    r.resizeTo(1100);
    await nextFrame();
    expect(r.notified()).toBe(before);
    expect(r.layout.getSnapshot()).toBe(snapshot);
  });

  it("writes pixel tracks and frozen offsets to the root", () => {
    const r = rig({ frozenColumns: 2 });
    expect(r.root.style.gridTemplateColumns.replace(" minmax(0, 1fr)", "").split(" ")).toHaveLength(COLS + 1);
    expect(r.root.style.gridTemplateColumns.endsWith(" minmax(0, 1fr)")).toBe(true);
    expect(r.root.style.gridTemplateColumns.startsWith("40px 100px 100px")).toBe(true);
    expect(r.root.style.getPropertyValue("--nua-grid-frozen-left-0")).toBe("0px");
    expect(r.root.style.getPropertyValue("--nua-grid-frozen-left-2")).toBe("140px");
    expect(r.root.style.getPropertyValue("--nua-grid-frozen-width")).toBe("240px");
  });

  it("keeps a resized column's new width in the model and re-lays the tracks", () => {
    const r = rig({ frozenColumns: 2 });
    expect(r.layout.beginResize("c1")).toBe(true);
    expect(r.mounted()).toEqual(ids(0, 9));
    r.layout.resizeColumn("c1", 400);
    r.layout.endResize();
    expect(r.layout.columnWidth("c1")).toBe(400);
    expect(r.root.style.getPropertyValue("--nua-grid-frozen-width")).toBe("540px");
    // The frozen part is wider, so fewer scrolling columns show: 460 px
    // are left, columns c2..c6.
    expect(r.mounted()).toEqual(ids(0, 6));
  });
});

describe("pinned columns", () => {
  it("keeps the cursor and selection-anchor columns mounted, in column order", async () => {
    const r = rig({ frozenColumns: 1 });
    const internals = runtimeInternalsFor(r.runtime);
    const row = makeRowId(path, "r1");
    internals.cursorManager.moveCellCursorTo({ path, rowId: row, colId: "c70" }, "take");
    expect(r.mounted()).toContain("c70");
    r.scrollTo(5000);
    await nextFrame();
    const m = r.mounted();
    expect(m).toContain("c70");
    expect(m[0]).toBe("c0");
    const order = m.map((id) => Number(id.slice(1)));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps a column being resized mounted", async () => {
    const r = rig({ frozenColumns: 0 });
    r.layout.beginResize("c3");
    r.scrollTo(6000);
    await nextFrame();
    expect(r.mounted()).toContain("c3");
    r.layout.endResize();
    expect(r.mounted()).not.toContain("c3");
  });
});

describe("revealCell", () => {
  it("scrolls a column to the right into view from the model, then mounts it", () => {
    const r = rig({ frozenColumns: 2 });
    const internals = runtimeInternalsFor(r.runtime);
    const coord = { rowId: makeRowId(path, "r0"), colId: "c50" };
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
    expect(r.layout.revealCell(coord)).toBe(true);
    // c50 is scrolling column 48: right edge 4,900 in the scrolling part,
    // aligned to the right of a 760 px scrolling viewport.
    expect(r.scroller.scrollLeft).toBe(4900 - 760);
    expect(r.mounted()).toContain("c49");
  });

  it("scrolls a column to the left clear of the frozen width", () => {
    const r = rig({ frozenColumns: 2 });
    r.scroller.scrollLeft = 4000;
    r.layout.revealCell({ rowId: makeRowId(path, "r0"), colId: "c20" });
    // Scrolling column 18 starts at 1,800 in the scrolling part, which the
    // frozen part covers from scrollLeft: so scrollLeft becomes 1,800.
    expect(r.scroller.scrollLeft).toBe(1800);
  });

  it("aligns a column to the viewport's left edge in a level right of its scroller's edge", () => {
    // No frozen columns, the level at x 600: c20 sits at content x 2,600.
    const r = rig({ frozenColumns: 0, rowHeaderColumn: "none", originPx: 600 });
    r.scroller.scrollLeft = 4000;
    r.layout.revealCell({ rowId: makeRowId(path, "r0"), colId: "c20" });
    expect(r.scroller.scrollLeft).toBe(2600);
    // To the right: c40's right edge (content x 4,700) aligned to the right.
    r.layout.revealCell({ rowId: makeRowId(path, "r0"), colId: "c40" });
    expect(r.scroller.scrollLeft).toBe(4700 - 1000);
    // In view: left alone.
    r.layout.revealCell({ rowId: makeRowId(path, "r0"), colId: "c35" });
    expect(r.scroller.scrollLeft).toBe(3700);
  });

  it("does not scroll for a frozen column", () => {
    const r = rig({ frozenColumns: 2 });
    r.scroller.scrollLeft = 4000;
    r.layout.revealCell({ rowId: makeRowId(path, "r0"), colId: "c1" });
    expect(r.scroller.scrollLeft).toBe(4000);
  });
});
