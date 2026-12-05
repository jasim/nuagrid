// @vitest-environment happy-dom
//
// A server sort or filter keeps the scroll offset (f5-gate-triage,
// `scrollKeptOnSortAndFilter` on `source=rest`). The request turns the
// level's source from `ready` to `refreshing`, and the answer back to
// `ready` with the rows in their new order. A refresh draws the same chrome
// as `ready` (no status band, LevelStatusBand.tsx), so the measured header
// must hold across both changes. When the status change dropped it, the
// model went back to its estimate (one row height) above the rows, and the
// measurement that followed the answer moved the view by the difference
// (3 px in Chrome, a 30 px header against a 33 px estimate).
//
// happy-dom has no layout: the scroll box gets a browser's sizes, and the
// root's body sits HEADER px below the root's top (below); rows keep the
// 33 px estimate.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { rootPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import type { GridDataSource, LevelDataSource } from "../../data-sources/types";
import type { SortDescriptor } from "../../pipeline/types";
import { syncGridDataSource } from "../../sync/level";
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
      childLevels: [],
    },
  },
};

const ROWS = 100;
const VIEWPORT = 300;
// The root's header as measured: shorter than the model's estimate for it.
const HEADER = 30;
const OFFSET = 1200;

const nodes = (order: number[]): TreeNode[] =>
  order.map((i) => ({ rowKey: `r${i}`, levelName: "orders", columns: { n: i } }));
const ascending = Array.from({ length: ROWS }, (_, i) => i);

// A root level the test drives as a server would: a sort sends a request,
// which makes the level `refreshing` over the rows it has, and the answer
// makes it `ready` with the rows in their new order.
function serverSource() {
  let sort: readonly SortDescriptor[] | undefined;
  let pending: ((nodes: TreeNode[]) => void) | undefined;
  let level: LevelDataSource | undefined;
  const dataSource: GridDataSource = syncGridDataSource(
    {
      rootPath: rootPath("orders"),
      level: () => ({
        fetch: () =>
          sort === undefined
            ? { request: { sort }, answer: { nodes: nodes(ascending) } }
            : {
                request: { sort },
                answer: new Promise<{ nodes: TreeNode[] }>((resolve) => {
                  pending = (rows) => resolve({ nodes: rows });
                }),
              },
        query: {
          sort: {
            current: () => sort,
            set: (next) => {
              sort = next;
              return "changed";
            },
          },
        },
      }),
      canHaveChildRows: () => false,
    },
    {
      extendLevel: (_path, source) => {
        level = source;
        return source;
      },
    },
  );
  return {
    dataSource,
    request() {
      void level!.query!.sort!.set([{ colId: "n", direction: "desc" }]);
      expect(level!.state().status).toBe("refreshing");
    },
    async answer(order: number[]) {
      pending!(nodes(order));
      await Promise.resolve();
      expect(level!.state().status).toBe("ready");
    },
  };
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
      return this.id === "box" ? 100_000 : 0;
    },
  });
  // Everything in the box moves up as it scrolls; the root's body starts
  // HEADER px below the root's top.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest("#box");
    const top = box && box !== this ? -box.scrollTop : 0;
    const below = this.getAttribute("data-grid-part") === "body" ? HEADER : 0;
    return new DOMRect(0, top + below, 0, 0);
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

describe("a server sort", () => {
  it("keeps the scroll offset through the request and the answer", async () => {
    const server = serverSource();
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: server.dataSource,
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
    expect(box.scrollTop).toBe(OFFSET);

    await act(async () => server.request());
    await act(async () => {});
    expect(box.scrollTop).toBe(OFFSET);

    await act(async () => server.answer([...ascending].reverse()));
    await act(async () => {});
    expect(box.scrollTop).toBe(OFFSET);
  });
});
