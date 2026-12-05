// @vitest-environment happy-dom
//
// A child level whose refetch failed (`refreshError`) keeps its rows and
// draws its status band above its `Grid` (bug 38). The band carries the
// level's `data-grid-path`, as the level's root does. When the virtualizer
// took the first child with that path for the level's root, it found the
// band, found no body in it, and counted the whole box (band, header and
// rows) as the chrome above the rows. The model then held the level's rows
// twice: the scroll range grew by their height once the block left the row
// window, and a key move onto the level's rows scrolled to where the model
// put them, that much below where they are drawn.
//
// happy-dom has no layout: `heightOf` and `contentTopOf` below stack the
// grid's parts in document order with fixed heights (rows at the model's
// 33 px estimate, so only the chrome is measured differently from the
// estimate), and the scroll box gets a browser's sizes. No stylesheet is
// loaded, so the header does not stick: the reveal check is the box's
// visible part, and the repro's `key-scroll.mjs` covers the sticky header.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath, type GridPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import type { GridDataSource } from "../../data-sources/types";
import { syncGridDataSource } from "../../sync/level";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";
import { defaultGridLevelChrome } from "../default-grid-level-chrome";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [{ id: "n", name: "N", renderCell: ({ value }) => String(value ?? "") }],
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [{ id: "n", name: "N", renderCell: ({ value }) => String(value ?? "") }],
      options: {},
      childLevels: [],
    },
  },
};

const ROOT_ROWS = 60;
const LINES = 4;
const VIEWPORT = 300;
const ROW = 33;
const HEADER = 62;
const BAND = 46;

const orders = rootPath("orders");

// Heights of the parts that have one of their own; anything else is as
// tall as its children, stacked.
const PART_HEIGHT: Record<string, number> = {
  row: ROW,
  header: HEADER,
  "level-status": BAND,
};

function heightOf(el: Element): number {
  const part = el.getAttribute("data-grid-part");
  if (part !== null && part in PART_HEIGHT) return PART_HEIGHT[part]!;
  if (part === "spacer") return Number.parseFloat((el as HTMLElement).style.height) || 0;
  let sum = 0;
  for (const child of Array.from(el.children)) sum += heightOf(child);
  return sum;
}

// Offset of an element's top from the top of the box's content.
function contentTopOf(el: Element, box: Element): number {
  let top = 0;
  let node: Element = el;
  while (node !== box && node.parentElement) {
    for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
      top += heightOf(s);
    }
    node = node.parentElement;
  }
  return top;
}

const saved = {
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
  rect: Element.prototype.getBoundingClientRect,
};
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      return this.id === "box" ? VIEWPORT : 0;
    },
  });
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get(this: Element) {
      return this.id === "box" ? heightOf(this) : 0;
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest("#box");
    if (!box || box === this) return new DOMRect(0, 0, 0, this === box ? VIEWPORT : 0);
    return new DOMRect(0, contentTopOf(this, box) - box.scrollTop, 0, heightOf(this));
  };
});

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = null;
  }
  if (saved.clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", saved.clientHeight);
  if (saved.scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", saved.scrollHeight);
  Element.prototype.getBoundingClientRect = saved.rect;
});

const node = (levelName: string, rowKey: string, n: number): TreeNode => ({
  rowKey,
  levelName,
  columns: { n },
});

// The first root row's lines: ready, then a refetch that fails over them.
function setup() {
  const roots = Array.from({ length: ROOT_ROWS }, (_, i) => node("orders", `r${i}`, i));
  const lineRows = Array.from({ length: LINES }, (_, j) => node("lines", `r0-${j}`, j));
  let linesFail = false;
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: orders,
    level: (path) => ({
      fetch: () => {
        if (path === orders) return { request: {}, answer: { nodes: roots } };
        if (linesFail) throw new Error("refetch failed");
        return { request: {}, answer: { nodes: lineRows } };
      },
    }),
    canHaveChildRows: (_path, parent) => parent.rowKey === "r0",
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource,
  });
  return {
    runtime,
    async failRefetch(linesPath: GridPath) {
      linesFail = true;
      await runtime.level(linesPath).data.query!.refetch!();
      expect(runtime.level(linesPath).data.state().status).toBe("refreshError");
    },
  };
}

async function mount(runtime: ReturnType<typeof setup>["runtime"]) {
  const container = document.createElement("div");
  container.innerHTML = `<div id="box" style="overflow-y: auto"><div id="grid"></div></div>`;
  document.body.append(container);
  const box = container.querySelector<HTMLElement>("#box")!;
  const root = createRoot(container.querySelector("#grid")!);
  mounted = { root, container };
  await act(async () =>
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          path: orders,
          chrome: defaultGridLevelChrome,
          presentation: "tabular",
          virtualization: { scrollElement: box },
        }),
      }),
    ),
  );
  return box;
}

async function scrollBox(box: HTMLElement, top: number) {
  await act(async () => {
    box.scrollTop = top;
    box.dispatchEvent(new Event("scroll"));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

function linesBlock(path: GridPath): Element | null {
  return document.querySelector(
    `[data-grid-part="child-level"][data-grid-level-path="${path}"]`,
  );
}

describe("a child level in refreshError", () => {
  it("keeps the scroll range as its block leaves and re-enters the row window", async () => {
    const { runtime, failRefetch } = setup();
    const box = await mount(runtime);
    await act(async () => {
      await runtime.root.childLevels!.expand(makeRowId(orders, "r0"));
    });
    const linesPath = runtime.root.childLevels!.shown().get(makeRowId(orders, "r0"))![0]!.path;
    await act(async () => failRefetch(linesPath));
    await act(async () => {});
    expect(linesBlock(linesPath)?.querySelector('[data-grid-part="level-status"]')).not.toBeNull();
    const mountedRange = box.scrollHeight;

    await scrollBox(box, mountedRange - VIEWPORT);
    await scrollBox(box, box.scrollHeight - VIEWPORT);
    expect(linesBlock(linesPath)).toBeNull();
    expect(box.scrollHeight).toBe(mountedRange);

    await scrollBox(box, 0);
    expect(linesBlock(linesPath)).not.toBeNull();
    expect(box.scrollHeight).toBe(mountedRange);
  });

  it("scrolls a key move onto its rows into view", async () => {
    const { runtime, failRefetch } = setup();
    const box = await mount(runtime);
    await act(async () => {
      await runtime.root.childLevels!.expand(makeRowId(orders, "r0"));
    });
    const linesPath = runtime.root.childLevels!.shown().get(makeRowId(orders, "r0"))![0]!.path;
    await act(async () => failRefetch(linesPath));
    await act(async () => {});

    // r1 at the top of the box, r0's block wholly above it.
    const r1 = document.querySelector(`[data-row-id="${makeRowId(orders, "r1")}"]`)!;
    await scrollBox(box, contentTopOf(r1, box));
    const internals = runtimeInternalsFor(runtime);
    await act(async () => {
      internals.cursorManager.moveCellCursorTo(
        { path: orders, rowId: makeRowId(orders, "r1"), colId: "n" },
        "keep",
      );
    });
    const gridRoot = document.querySelector<HTMLElement>(
      `[data-grid-part="root"][data-grid-path="${orders}"]`,
    )!;
    await act(async () => {
      gridRoot.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const last = makeRowId(linesPath, `r0-${LINES - 1}`);
    expect(internals.cursorManager.currentCursorPath()).toBe(linesPath);
    const row = document.querySelector(`[data-row-id="${last}"]`)!;
    const top = contentTopOf(row, box);
    expect(top).toBeGreaterThanOrEqual(box.scrollTop);
    expect(top + ROW).toBeLessThanOrEqual(box.scrollTop + VIEWPORT);
  });
});
