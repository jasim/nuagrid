// @vitest-environment happy-dom
//
// A row's subscription lasts while its level and id do: React takes a new
// subscription whenever the subscribe function changes, so a hook that made a
// new one on each render dropped and took the row's subscription on every
// render of the row.

import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, type GridRuntime } from "../runtime/runtime";
import type { GridLevelRuntime } from "../runtime/grid-level-runtime";
import { makeRowId, rootPath, type GridPath } from "../types/identity";
import type { GridSchema } from "../types/schema";
import { GridRuntimeProvider, useDisplayedRow } from "./GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [
        { id: "n", name: "N", renderCell: ({ value }) => String(value ?? "") },
      ],
      options: {},
      childLevels: [],
    },
  },
};

const path = rootPath("items");

// The runtime as the hook sees it, with the level's row subscriptions counted.
function countingRuntime(runtime: GridRuntime) {
  const counts = { subscribes: 0, unsubscribes: 0 };
  const levels = new Map<GridLevelRuntime, GridLevelRuntime>();
  const wrapped = {
    ...runtime,
    level(p: GridPath) {
      const level = runtime.level(p);
      let counting = levels.get(level);
      if (!counting) {
        counting = {
          ...level,
          subscribeDisplayedRow(rowId, listener) {
            counts.subscribes += 1;
            const off = level.subscribeDisplayedRow(rowId, listener);
            return () => {
              counts.unsubscribes += 1;
              off();
            };
          },
        };
        levels.set(level, counting);
      }
      return counting;
    },
  } as GridRuntime;
  return { wrapped, counts };
}

describe("useDisplayedRow", () => {
  it("keeps the row's subscription across renders", async () => {
    const runtime = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: [{ rowKey: "a", levelName: "items", columns: { n: 1 } }],
        levels: {
          items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
    const { wrapped, counts } = countingRuntime(runtime);
    const rowId = makeRowId(path, "a");
    let rerender = () => {};

    function Row() {
      const [, setTick] = useState(0);
      rerender = () => setTick((t) => t + 1);
      const row = useDisplayedRow(path, rowId);
      return createElement("span", null, String(row.columns.n));
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        createElement(GridRuntimeProvider, {
          runtime: wrapped,
          children: createElement(Row),
        }),
      ),
    );
    expect(counts).toEqual({ subscribes: 1, unsubscribes: 0 });

    for (let i = 0; i < 3; i++) await act(async () => rerender());
    expect(counts).toEqual({ subscribes: 1, unsubscribes: 0 });

    // A write still reaches the row.
    await act(async () => {
      runtime.root.writeCell({ rowId, colId: "n" }, 2);
    });
    expect(container.textContent).toBe("2");

    await act(async () => root.unmount());
    expect(counts).toEqual({ subscribes: 1, unsubscribes: 1 });
  });
});
