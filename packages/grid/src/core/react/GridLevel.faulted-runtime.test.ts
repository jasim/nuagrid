// @vitest-environment happy-dom

// A runtime that faults while its grid is mounted wakes the grid, which reads
// again, meets the "faulted" refusal and goes to its error boundary, instead
// of staying on screen with handlers that throw on every key (bug 52).

import { act, Component, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { columnPreset } from "../../column-preset";
import { createGridRuntime } from "../runtime/runtime";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeRowId, rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "customer", name: "Customer" })],
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "customer", name: "Customer" })],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;
const orders = rootPath("orders");

class Boundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    return this.state.error
      ? createElement("p", { id: "boundary" }, String(this.state.error))
      : this.props.children;
  }
}

it("a runtime that faults sends its mounted grid to the error boundary", async () => {
  let nodes: TreeNode[] = [
    { rowKey: "1", levelName: "orders", columns: { customer: "Ann" } },
  ];
  // Once broken, `canHaveChildRows` throws. The next snapshot runs the
  // runtime's snapshot handling, which asks it again for the expanded row
  // and throws: the runtime faults. (An insert answered with a row without
  // a key, which faulted it before, is now an answer that isn't a row: the
  // write is unknown, and the runtime doesn't fault.)
  let broken = false;
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: syncGridDataSource({
      rootPath: orders,
      level: (path) => ({
        fetch: () => ({
          request: {},
          answer: { nodes: path === orders ? nodes : [] },
        }),
      }),
      canHaveChildRows: () => {
        if (broken) throw new Error("canHaveChildRows broke");
        return true;
      },
    }),
    onObserverError: () => {},
  });
  runtime.root.childLevels!.expand(makeRowId(orders, "1"));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        Boundary,
        null,
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            virtualization: false,
            path: orders,
            presentation: "tabular",
          }),
        }),
      ),
    ),
  );
  expect(container.querySelector("[data-grid-path]")).not.toBe(null);

  // React logs the error the boundary catches.
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    broken = true;
    nodes = [{ rowKey: "1", levelName: "orders", columns: { customer: "Ann 2" } }];
    await runtime.root.data.query!.refetch!();
  });
  consoleError.mockRestore();

  expect(container.querySelector("[data-grid-path]")).toBe(null);
  expect(container.querySelector("#boundary")?.textContent).toContain(
    "GridRuntime has faulted",
  );
  await act(async () => root.unmount());
  container.remove();
});
