// @vitest-environment happy-dom
//
// A host may dispose the runtime before React unmounts the grid (or before
// React's passive cleanups unsubscribe the grid's store listeners). The
// runtime's observers then still include the row virtualizer's pinned-row
// subscription, and it must not call into the disposed runtime: that raised
// "GridRuntime has been disposed." as an observer error (c2-consolidate's
// gate, noObserverErrors after the fixture's mount toggle).

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";
import type { StoreApi } from "zustand/vanilla";
import type { ControllerState } from "../../types/controller-state";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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

describe("disposing the runtime under a mounted virtualized grid", () => {
  it("leaves the pinned-row observers quiet when the runtime still notifies", async () => {
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: Array.from({ length: 200 }, (_, i) => ({ rowKey: `r${i}`, levelName: "t", columns: { n: i } })),
        levels: { t: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
      }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: rootPath("t"),
            presentation: "tabular",
            virtualization: {},
          }),
        }),
      ),
    );
    const path = rootPath("t");
    const internals = runtimeInternalsFor(runtime);
    // The controller's store, as the runtime's internals write it.
    const controllerStore = internals.controllerFor(path) as unknown as StoreApi<ControllerState>;
    // A cursor row: pinned, so the body retains it after its commit.
    await act(async () => {
      internals.cursorManager.moveCellCursorTo(
        { path, rowId: makeRowId(path, "r3"), colId: "n" },
        "keep",
      );
    });
    // Disposed while the grid is still subscribed, as when the runtime's
    // owner disposes it in a layout cleanup and React unsubscribes in a
    // later passive cleanup. An edit or a source answer that settles in
    // between still updates the level's controller and notifies its
    // observers.
    runtime.dispose();
    expect(() =>
      controllerStore.setState({ ...controllerStore.getState(), editing: null }, true),
    ).not.toThrow();
    await act(async () => root.unmount());
    container.remove();
  });

  it("leaves the geometry binding's coordinator observer quiet", async () => {
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: Array.from({ length: 200 }, (_, i) => ({ rowKey: `r${i}`, levelName: "t", columns: { n: i } })),
        levels: { t: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
      }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: rootPath("t"),
            presentation: "tabular",
            virtualization: {},
          }),
        }),
      ),
    );
    // The coordinator's store, as the runtime's internals write it. The
    // geometry binding subscribes to it for expansion changes
    // (runtime-geometry.ts, `syncExpansionChanges`).
    const coordinator = runtimeInternalsFor(runtime).coordinator as unknown as StoreApi<object>;
    // Disposed in the owner's layout cleanup; React has not yet run the
    // passive cleanup that disposes the virtualization host and its
    // binding. A coordinator update in between (a cursor or expansion
    // write that settles) reached the binding, which read `runtime.level()`
    // and threw "GridRuntime has been disposed." (bug 2 of the
    // virtualization work, fixed).
    runtime.dispose();
    expect(() => coordinator.setState({ ...coordinator.getState() }, true)).not.toThrow();
    await act(async () => root.unmount());
    container.remove();
  });

  it("ignores a row resize that lands between the runtime's dispose and the grid's cleanup", async () => {
    // Every ResizeObserver the grid makes, so the test can deliver a resize.
    type Observed = { callback: ResizeObserverCallback; targets: Set<Element> };
    const observers: Observed[] = [];
    const savedRO = globalThis.ResizeObserver;
    const savedRect = Element.prototype.getBoundingClientRect;
    globalThis.ResizeObserver = class {
      private readonly entry: Observed;
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.add(target);
      }
      unobserve(target: Element) {
        this.entry.targets.delete(target);
      }
      disconnect() {
        this.entry.targets.clear();
      }
    } as unknown as typeof ResizeObserver;
    // happy-dom has no layout: a 300 px scroll box, whose content sits at
    // its top and moves up as it scrolls; rows keep the 33 px estimate
    // until `grown` is measured taller.
    let grown: Element | null = null;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = this.closest("#box");
      const top = box && box !== this ? -box.scrollTop : 0;
      return new DOMRect(0, top, 0, this === grown ? 100 : 0);
    };
    const container = document.createElement("div");
    container.innerHTML = `<div id="box" style="overflow-y: auto"><div id="grid"></div></div>`;
    document.body.append(container);
    const box = container.querySelector<HTMLElement>("#box")!;
    Object.defineProperty(box, "clientHeight", { value: 300 });
    Object.defineProperty(box, "scrollHeight", { value: 100_000 });
    const root = createRoot(container.querySelector("#grid")!);
    try {
      const runtime = createGridRuntime({
        schema,
        interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        dataSource: inMemoryGridDataSource({
          schema,
          tree: Array.from({ length: 200 }, (_, i) => ({ rowKey: `r${i}`, levelName: "t", columns: { n: i } })),
          levels: { t: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
        }),
      });
      await act(async () =>
        root.render(
          createElement(GridRuntimeProvider, {
            runtime,
            children: createElement(GridLevel, {
              path: rootPath("t"),
              presentation: "tabular",
              virtualization: { scrollElement: box },
            }),
          }),
        ),
      );
      // Scrolled to the 11th row: it is the scroll anchor after the frame.
      await act(async () => {
        box.scrollTop = 330;
        box.dispatchEvent(new Event("scroll"));
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
      const first = container.querySelector(`[data-row-id="${makeRowId(rootPath("t"), "r0")}"]`)!;
      const rows = observers.find((o) => o.targets.has(first));
      expect(rows).toBeDefined();
      // Disposed in the owner's layout cleanup; the resize lands before
      // React's passive cleanup disposes the row virtualizer. A live grid
      // would keep the anchor in place by scrolling 67 px; a disposed one
      // must not touch the page.
      runtime.dispose();
      grown = first;
      await act(async () => {
        rows!.callback([{ target: first } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      });
      expect(box.scrollTop).toBe(330);
      grown = null;
      await act(async () => root.unmount());
    } finally {
      container.remove();
      globalThis.ResizeObserver = savedRO;
      Element.prototype.getBoundingClientRect = savedRect;
    }
  });
});
