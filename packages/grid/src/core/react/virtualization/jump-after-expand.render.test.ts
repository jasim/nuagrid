// @vitest-environment happy-dom
//
// A jump key after an expand must not rebuild rows at the window's edge
// (f3b-scroll-tests, item 4; perfNoRemounts on navigate-paged). A child
// level opens above and is later measured taller than its estimate: the rows
// below move down in the model, but the band of pixels the root drew still
// covers the view, so the body does not render and the DOM keeps rows the
// band no longer reaches. (The measurement comes after the expand: the
// expand itself changes the root's rows, and the rows the root drew before
// a change of its rows leave with the render after its commit.) A Ctrl+End then renders the body. Planned at the
// old offset, that render dropped the rows at the band's edge, and the
// reveal's scroll, later in the same task, mounted them again as new
// elements. The row is now revealed when the move queues its scroll, so the
// render plans the band the reveal leaves.
//
// happy-dom has no layout: the scroll box and the child level's box get the
// sizes a browser would give them (below); rows keep the 33 px estimate.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { childPath, makeRowId, rootPath, type RowKey } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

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

const ROWS = 30;
const VIEWPORT = 300;
// The child level's box, as measured once it grows: far taller than the
// model's estimate for its three rows. It opens with no height of its own.
const CHILD_BOX = 400;
let childBox = 0;

const tree: TreeNode[] = Array.from({ length: ROWS }, (_, i) => ({
  rowKey: `r${i}`,
  levelName: "orders",
  columns: { n: i },
  children: {
    lines: Array.from({ length: 3 }, (_, j) => ({
      rowKey: `r${i}-${j}`,
      levelName: "lines",
      columns: { n: j },
    })),
  },
}));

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
      return this.id === "box" ? 100_000 : 0;
    },
  });
  // Everything in the box sits at its content's top and moves up as it
  // scrolls, so the grid's origin stays 0; only the child level has a size.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest("#box");
    const top = box && box !== this ? -box.scrollTop : 0;
    const height =
      this.getAttribute("data-grid-part") === "child-level" ? childBox : 0;
    return new DOMRect(0, top, 0, height);
  };
});

afterEach(async () => {
  childBox = 0;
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

const orders = rootPath("orders");

function rowElements(): Map<string, Element> {
  const out = new Map<string, Element>();
  for (const el of document.querySelectorAll(
    `[data-grid-path="${orders}"] > [data-grid-part="body"] > [data-grid-part="row"]`,
  )) {
    out.set(el.getAttribute("data-row-id")!, el);
  }
  return out;
}

describe("a jump key after an expand", () => {
  it("keeps every row element that stays mounted across expand, then Ctrl+End", async () => {
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: {
          orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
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
            presentation: "tabular",
            virtualization: { scrollElement: box },
          }),
        }),
      ),
    );
    const internals = runtimeInternalsFor(runtime);
    await act(async () => {
      internals.cursorManager.moveCellCursorTo(
        { path: orders, rowId: makeRowId(orders, "r0"), colId: "n" },
        "keep",
      );
    });
    // Open the first row's child level, then grow its box: a write in it
    // commits it, and it measures its box taller than estimated, which moves
    // every row below it down in the model. Only a measurement moved them,
    // so the root body does not render.
    await act(async () => {
      runtime.root.childLevels!.expand(makeRowId(orders, "r0"));
    });
    await act(async () => {});
    childBox = CHILD_BOX;
    const lines = childPath(orders, "r0" as RowKey, "lines");
    await act(async () => {
      runtime.level(lines).writeCell({ rowId: makeRowId(lines, "r0-0"), colId: "n" }, 9);
    });
    const before = rowElements();
    expect(before.size).toBeGreaterThan(10);

    // Rows mounted before the jump that the body inserts again.
    const mountedAgain: string[] = [];
    const body = document.querySelector(
      `[data-grid-path="${orders}"] > [data-grid-part="body"]`,
    )!;
    const collect = (records: MutationRecord[]) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          const id = (n as Element).getAttribute?.("data-row-id");
          if (id && before.has(id)) mountedAgain.push(id);
        }
      }
    };
    const observer = new MutationObserver(collect);
    observer.observe(body, { childList: true });

    const gridRoot = document.querySelector<HTMLElement>(
      `[data-grid-part="root"][data-grid-path="${orders}"]`,
    )!;
    await act(async () => {
      gridRoot.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true }),
      );
    });
    await act(async () => {});
    collect(observer.takeRecords());
    observer.disconnect();

    const after = rowElements();
    // The jump reached the last row and scrolled to it.
    expect(after.has(makeRowId(orders, `r${ROWS - 1}`))).toBe(true);
    expect(box.scrollTop).toBeGreaterThan(0);
    // No row kept mounted across the jump was replaced by a new element.
    const replaced = [...after.keys()].filter(
      (id) => before.has(id) && before.get(id) !== after.get(id),
    );
    expect(replaced).toEqual([]);
    expect(mountedAgain).toEqual([]);
  });
});
