// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { number, text } from "../../../column-preset/columns";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

// A cell range is stored as its anchor and head cells. The cells marked
// `in-selection` are the rectangle between those two rows in the order the
// level shows now, so a reorder under the range moves the marks with it.

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("orders");
const rowId = (key: string) => makeRowId(path, key);
const qty = (key: string) => ({ rowId: rowId(key), colId: "qty" });

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "name", name: "Order" }),
        number({ id: "qty", name: "Quantity" }),
      ],
    },
  },
};

const mounted: { root: Root; container: HTMLElement }[] = [];

afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
});

function sortOf(runtime: ReturnType<typeof createGridRuntime>) {
  const sort = runtime.root.data.query?.sort;
  if (!sort) throw new Error("expected a client-sortable level");
  return sort;
}

// Quantities 10, 20, ... 80: sorted ascending this is also the key order.
async function setup() {
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
        rowKey: `o${i}`,
        levelName: "orders",
        columns: { name: `Order ${i}`, qty: i * 10 },
      })),
      levels: {
        orders: {
          sortMode: "client",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, { path, presentation: "tabular" }),
      }),
    );
  });
  await act(async () => {
    sortOf(runtime).set([{ colId: "qty", direction: "asc" }]);
  });
  return {
    runtime,
    container,
    cursorManager: runtimeInternalsFor(runtime).cursorManager,
  };
}

/**
 * The rows in DOM order, each key followed by its Quantity cell's mark:
 * `*` in-selection, `F` the cursor, nothing otherwise.
 */
function marks(container: HTMLElement): string {
  return Array.from(container.querySelectorAll('[data-grid-part="row"]'))
    .map((row) => {
      const key = row.getAttribute("data-row-id")?.split("#").pop() ?? "?";
      const status = row
        .querySelector('[data-grid-part="cell"][data-col-id="qty"]')
        ?.getAttribute("data-cell-status");
      return (
        key + (status === "in-selection" ? "*" : status === "focus" ? "F" : "")
      );
    })
    .join(" ");
}

describe("range marks after the rows under a range are reordered", () => {
  it("follow a write that makes the sort move rows", async () => {
    const { runtime, container, cursorManager } = await setup();
    await act(async () => {
      cursorManager.setCellRange(path, qty("o2"), qty("o4"), "take");
    });
    expect(marks(container)).toBe("o1 o2* o3* o4F o5 o6 o7 o8");

    // o2 moves to the bottom and o3 to the top; o2..o4 now spans o4 to o2.
    await act(async () => {
      runtime.root.applyChanges([
        { rowKey: "o2", colId: "qty", value: 95 },
        { rowKey: "o3", colId: "qty", value: 5 },
      ]);
    });

    expect(marks(container)).toBe("o3 o1 o4F o5* o6* o7* o8* o2*");
  });

  it("follow a paste into the sorted column", async () => {
    const { runtime, container, cursorManager } = await setup();
    await act(async () => {
      cursorManager.setCellRange(path, qty("o2"), qty("o4"), "take");
    });

    await act(async () => {
      runtime.root.pasteCells([["95"], ["5"], ["35"]], "tabular");
    });

    expect(marks(container)).toBe("o3 o1 o4F o5* o6* o7* o8* o2*");
  });

  it("follow a change of sort order", async () => {
    const { runtime, container, cursorManager } = await setup();
    await act(async () => {
      cursorManager.setCellRange(path, qty("o2"), qty("o4"), "take");
    });

    await act(async () => {
      sortOf(runtime).set([{ colId: "qty", direction: "desc" }]);
    });
    expect(marks(container)).toBe("o8 o7 o6 o5 o4F o3* o2* o1");

    await act(async () => {
      sortOf(runtime).set([{ colId: "name", direction: "desc" }]);
    });
    expect(marks(container)).toBe("o8 o7 o6 o5 o4F o3* o2* o1");
  });

  it("mark a row inserted between the anchor and head", async () => {
    const { runtime, container, cursorManager } = await setup();
    await act(async () => {
      cursorManager.setCellRange(path, qty("o2"), qty("o4"), "take");
    });

    await act(async () => {
      await runtime.root.createRow({
        rowKey: "o9",
        levelName: "orders",
        columns: { name: "Order 9", qty: 25 },
      });
    });

    expect(marks(container)).toBe("o1 o2* o9* o3* o4F o5 o6 o7 o8");
  });

  it("are cleared when the range's anchor row is removed", async () => {
    const { runtime, container, cursorManager } = await setup();
    await act(async () => {
      cursorManager.setCellRange(path, qty("o2"), qty("o4"), "take");
    });

    await act(async () => {
      await runtime.root.removeRow("o2");
    });

    expect(
      runtimeInternalsFor(runtime).controllerFor(path).getState().cellSelection,
    ).toBeNull();
    expect(marks(container)).not.toContain("*");
  });
});
