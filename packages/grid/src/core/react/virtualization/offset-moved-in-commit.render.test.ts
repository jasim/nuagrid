// @vitest-environment happy-dom
//
// A change that reorders a level keeps the scroll offset, so its render
// plans the windows at the offset the grid last read. The offset can still
// move before that render's commit is laid out: Chromium's scroll anchoring,
// anchored on an element of the page that holds the grid, applies there an
// adjustment the scroll range clamped earlier (bug 28: collapse the last
// group at the end of the page, then ungroup). The windows then follow the
// new offset in a second render of the same task. Rows drawn before the
// change that only the second window reaches must keep their elements:
// the first render keeps them mounted (perfNoRemounts).
//
// happy-dom has no layout: the scroll box gets a browser's sizes, rows keep
// the 33 px estimate, and the first layout read after the change moves the
// offset, as the browser's adjustment does.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { rootPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import type {
  GridDataSource,
  LevelDataSource,
  LevelSourceState,
} from "../../data-sources/types";
import { GridLevel } from "../GridLevel";
import { DEFAULT_OVERSCAN_PX, DEFAULT_ROW_HEIGHT_PX } from "./row-virtualizer";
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
      childLevels: [],
    },
  },
};

const ROWS = 100;
const VIEWPORT = 300;
const OFFSET = 1200;
// Where the offset lands in the commit of the reorder.
const MOVED = 2200;

const nodes = (order: number[]): TreeNode[] =>
  order.map((i) => ({ rowKey: `r${i}`, levelName: "orders", columns: { n: i } }));
const ascending = Array.from({ length: ROWS }, (_, i) => i);

// A root source whose rows the test replaces, in a new order.
function reorderingSource() {
  let state: LevelSourceState = {
    status: "ready",
    snapshot: { nodes: nodes(ascending), epoch: 1 },
  };
  const subscribers = new Set<() => void>();
  const source: LevelDataSource = {
    state: () => state,
    subscribe: (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    dispose: () => subscribers.clear(),
  };
  const dataSource: GridDataSource = {
    rootSource: () => source,
    resolveChild: () => {
      throw new Error("no child levels");
    },
    canHaveChildRows: () => false,
    dispose: () => {},
  };
  return {
    dataSource,
    reorder(order: number[]) {
      // A reorder within one subscription: the same epoch.
      state = { status: "ready", snapshot: { nodes: nodes(order), epoch: 1 } };
      for (const fn of [...subscribers]) fn();
    },
  };
}

const saved = {
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
  rect: Element.prototype.getBoundingClientRect,
};
let mounted: { root: Root; container: HTMLElement } | null = null;
// Set to an offset: the next layout read moves the box there.
let moveOnLayout: number | null = null;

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
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest("#box") as HTMLElement | null;
    if (box && moveOnLayout !== null) {
      box.scrollTop = moveOnLayout;
      moveOnLayout = null;
    }
    const top = box && box !== this ? -box.scrollTop : 0;
    return new DOMRect(0, top, 0, 0);
  };
});

afterEach(async () => {
  moveOnLayout = null;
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

const rowElements = (box: HTMLElement) =>
  new Map(
    Array.from(box.querySelectorAll<HTMLElement>('[data-grid-part="row"]')).map(
      (el) => [el.getAttribute("data-row-id")!, el] as const,
    ),
  );

describe("an offset that moves in the commit of a reorder", () => {
  it("keeps the elements of rows drawn before and after", async () => {
    const source = reorderingSource();
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: source.dataSource,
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
            path: rootPath("orders"),
            presentation: "tabular",
            virtualization: { scrollElement: box },
          }),
        }),
      ),
    );
    await act(async () => {
      box.scrollTop = OFFSET;
      box.dispatchEvent(new Event("scroll"));
    });
    await act(async () => {});
    const before = rowElements(box);

    // Reversed, the rows drawn at OFFSET lie partly below the band drawn
    // there, where the moved offset's band reaches.
    moveOnLayout = MOVED;
    await act(async () => source.reorder([...ascending].reverse()));
    expect(box.scrollTop).toBe(MOVED);
    const after = rowElements(box);

    const both = [...after.keys()].filter((id) => before.has(id));
    expect(both.length).toBeGreaterThan(0);
    const rebuilt = both.filter((id) => after.get(id) !== before.get(id));
    expect(rebuilt).toEqual([]);

    // The retention has ended (at the commit that read the moved offset, or
    // at the frame after it): the level draws the band at the moved offset
    // and none of the rows retained from OFFSET above it.
    const bandTop = Math.floor((MOVED - DEFAULT_OVERSCAN_PX) / DEFAULT_ROW_HEIGHT_PX);
    const outside = [...after.keys()].filter(
      (id) => ROWS - 1 - Number(/r(\d+)$/.exec(id)![1]) < bandTop,
    );
    expect(outside).toEqual([]);
  });
});
