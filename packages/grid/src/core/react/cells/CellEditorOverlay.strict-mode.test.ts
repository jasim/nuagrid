// @vitest-environment happy-dom

// StrictMode detaches and attaches the editor overlay again as it mounts. The
// edit is still open then, so focus stays in the editor and its blur does not
// close the edit the user just opened by typing (bug 50).

import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { columnPreset } from "../../../column-preset";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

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
      childLevels: [],
    },
  },
} satisfies GridSchema;
const orders = rootPath("orders");

it.each([false, true])(
  "typing a letter opens the editor holding it (StrictMode: %s)",
  async (strict) => {
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: [
          { rowKey: "1", levelName: "orders", columns: { customer: "Ann" } },
        ],
        levels: {
          orders: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const grid = createElement(GridRuntimeProvider, {
      runtime,
      children: createElement(GridLevel, {
        virtualization: false,
        path: orders,
        presentation: "tabular",
      }),
    });
    await act(async () =>
      root.render(strict ? createElement(StrictMode, null, grid) : grid),
    );
    const coord = { rowId: makeRowId(orders, "1"), colId: "customer" };
    const internals = runtimeInternalsFor(runtime);
    await act(async () =>
      internals.cursorManager.moveCellCursorTo({ path: orders, ...coord }, "take"),
    );
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "v",
          code: "KeyV",
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    const input = document.activeElement as HTMLInputElement | null;
    expect(input?.getAttribute("data-grid-part")).toBe("editor-input");
    expect(input?.value).toBe("v");
    expect(internals.controllerFor(orders).getState().editing).not.toBe(null);
    expect(runtime.root.displayedRow(coord.rowId)?.columns.customer).toBe("Ann");

    await act(async () => root.unmount());
    container.remove();
  },
);
