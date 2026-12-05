// @vitest-environment happy-dom
//
// The host keeps the model's viewport width (what `fill` columns share) at
// the width of the root level's column scroll element, and gives it to the
// model at the start of a frame, before any column window of that frame reads
// the model. A window that compared the new width with column widths shared
// out from the old one turned an auto-frozen row header off and back on, and
// every mounted row rendered twice per resize.

import { afterEach, expect, it } from "vitest";
import type { GridDataSource } from "../../data-sources/types";
import { syncGridDataSource } from "../../sync/level";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { createVirtualizationHost } from "./host";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const fillPath = rootPath("fill");

function rig() {
  const schema: GridSchema = {
    rootLevel: "t",
    levels: {
      t: { name: "t", rowHeaderColumn: "none", columns: [], options: {}, childLevels: [] },
    },
  };
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: rootPath("t"),
    level: () => ({ fetch: () => ({ request: {}, answer: { nodes: [] } }) }),
    canHaveChildRows: () => false,
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource,
  });
  const host = createVirtualizationHost({
    runtime,
    getOptions: () => ({}),
    getLevelColumnWidths: () => undefined,
    rowHeaderColumnFor: () => "none",
  });
  // A scroll element of a given width holding a level root.
  const box = (width: number) => {
    const scroller = document.createElement("div");
    scroller.style.overflowX = "auto";
    const root = document.createElement("div");
    scroller.appendChild(root);
    document.body.appendChild(scroller);
    let clientWidth = width;
    Object.defineProperty(scroller, "clientWidth", { get: () => clientWidth });
    const resizeTo = (next: number) => {
      clientWidth = next;
      // The frame a resize brings (happy-dom's ResizeObserver never calls
      // back; a scroll event schedules the same frame).
      scroller.dispatchEvent(new Event("scroll"));
    };
    return { scroller, root, resizeTo };
  };
  const outer = box(1000);
  expect(host.columns.scroller(outer.root)).toBe(outer.scroller);
  const geometry = host.columns.geometry(outer.root);
  // One `fill` column: its width is the model's viewport width.
  geometry.setLevelColumns(fillPath, {
    columns: [{ colId: "a", width: { kind: "fill", minPx: 5 } }],
    frozenCount: 0,
  });
  const modelWidth = () => geometry.levelColumns(fillPath)?.totalWidth();
  cleanups.push(() => {
    host.dispose();
    runtime.dispose();
    document.body.replaceChildren();
  });
  return { host, outer, box, modelWidth };
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

it("a resize frame gives the model the new width before the column windows run", async () => {
  const r = rig();
  expect(r.modelWidth()).toBe(1000);
  const seen: (number | undefined)[] = [];
  const off = r.host.columns.onHorizontalScroll(r.outer.scroller, () =>
    seen.push(r.modelWidth()),
  );
  cleanups.push(off);
  r.outer.resizeTo(1100);
  await nextFrame();
  expect(seen).toEqual([1100]);
});

it("a nested level's own column scroll element does not set the model's width", async () => {
  const r = rig();
  const inner = r.box(400);
  expect(r.host.columns.scroller(inner.root)).toBe(inner.scroller);
  const off = r.host.columns.onHorizontalScroll(inner.scroller, () => {});
  cleanups.push(off);
  inner.resizeTo(300);
  await nextFrame();
  expect(r.modelWidth()).toBe(1000);
});
