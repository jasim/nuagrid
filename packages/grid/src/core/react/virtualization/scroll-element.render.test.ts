// @vitest-environment happy-dom
//
// `scrollElement: () => ref.current` with the ref on an ancestor: React
// attaches that ref after the grid's own layout effects, so the function
// returns null when the grid first resolves its scroll element. The grid
// must resolve it again after the commit and listen to the named element,
// not to a nearer scrolling ancestor (r3-review, finding 3: with an
// `overflow-x: auto` wrapper in between, every row was mounted). The wrapper
// scrolls sideways, so it does get the columns' one listener (lane f3b).

import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

const schema: GridSchema = {
  rootLevel: "t",
  levels: {
    t: {
      name: "t",
      rowHeaderColumn: "none",
      columns: [{ id: "n", name: "N", renderCell: ({ value }) => String(value ?? "") }],
      options: {},
      childLevels: [],
    },
  },
};

describe("a scroll element named through a ref", () => {
  it("is listened to once the ref attaches, past a nearer scrolling wrapper", async () => {
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: Array.from({ length: 50 }, (_, i) => ({ rowKey: `r${i}`, levelName: "t", columns: { n: i } })),
        levels: { t: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
      }),
    });
    const scrollListeners = new Map<Element, number>();
    const add = Element.prototype.addEventListener;
    Element.prototype.addEventListener = function (this: Element, type: string, ...rest: unknown[]) {
      if (type === "scroll") scrollListeners.set(this, (scrollListeners.get(this) ?? 0) + 1);
      return (add as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof Element.prototype.addEventListener;
    const remove = Element.prototype.removeEventListener;
    Element.prototype.removeEventListener = function (this: Element, type: string, ...rest: unknown[]) {
      if (type === "scroll") scrollListeners.set(this, (scrollListeners.get(this) ?? 0) - 1);
      return (remove as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof Element.prototype.removeEventListener;

    function Page() {
      const box = useRef<HTMLDivElement | null>(null);
      return createElement(
        "div",
        { ref: box, "data-testid": "box", style: { overflow: "auto", height: "300px" } },
        createElement(
          "div",
          { "data-testid": "wrapper", style: { overflowX: "auto" } },
          createElement(GridRuntimeProvider, {
            runtime,
            children: createElement(GridLevel, {
              path: rootPath("t"),
              presentation: "tabular",
              virtualization: { scrollElement: () => box.current },
            }),
          }),
        ),
      );
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(Page)));
      mounted = { container, root };
      const box = container.querySelector('[data-testid="box"]')!;
      const wrapper = container.querySelector('[data-testid="wrapper"]')!;
      expect(scrollListeners.get(box) ?? 0).toBeGreaterThan(0);
      expect(scrollListeners.get(wrapper) ?? 0).toBe(1);
    } finally {
      Element.prototype.addEventListener = add;
      Element.prototype.removeEventListener = remove;
    }
  });
});
