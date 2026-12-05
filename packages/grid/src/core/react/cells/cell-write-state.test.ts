// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { number } from "../../../column-preset/columns";
import { restGridDataSource } from "../../data-sources/rest/rest-grid-source";
import {
  commitEach,
  sourceOwnedRowQuery,
} from "../../data-sources/rest/rest-level-source";
import type { WriteAnswer } from "../../data-sources/types";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("stock");

describe("data-cell-write", () => {
  it("marks a cell pending while it saves and rejected when it is refused", async () => {
    let settle: {
      resolve: (r: WriteAnswer) => void;
      reject: (e: Error) => void;
    } | null = null;
    const schema: GridSchema = {
      rootLevel: "stock",
      levels: {
        stock: {
          name: "stock",
          rowHeaderColumn: "none",
          childLevels: [],
          options: {},
          columns: [number({ id: "count", name: "Count" })],
        },
      },
    };
    const runtime = createGridRuntime({
      schema,
      dataSource: restGridDataSource({
        schema,
        endpoints: {
          stock: () => ({
            fetchPage: async () => ({
              nodes: [
                { rowKey: "bolts", levelName: "stock", columns: { count: 5 } },
              ],
            }),
            rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
            commit: commitEach({
              patchCell: () =>
                new Promise<WriteAnswer>((resolve, reject) => {
                  settle = { resolve, reject };
                }),
            }),
          }),
        },
      }),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, { virtualization: false, path, presentation: "tabular" }),
        }),
      );
    });
    const cell = () =>
      container.querySelector(
        `[data-row-id="${makeRowId(path, "bolts")}"] [data-col-id="count"]`,
      );

    expect(cell()?.getAttribute("data-cell-write")).toBeNull();

    await act(async () => {
      runtime
        .level(path)
        .writeCell({ rowId: makeRowId(path, "bolts"), colId: "count" }, -3);
    });
    expect(cell()?.getAttribute("data-cell-write")).toBe("pending");

    await act(async () => {
      settle!.reject(new Error("Stock cannot be negative"));
    });
    expect(cell()?.getAttribute("data-cell-write")).toBe("rejected");
    expect(cell()?.getAttribute("title")).toBe(
      "Not saved: Stock cannot be negative",
    );
    expect(cell()?.textContent).toBe("5");

    await act(async () => root.unmount());
    container.remove();
  });
});
