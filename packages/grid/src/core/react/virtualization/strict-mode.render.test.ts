// @vitest-environment happy-dom
//
// Under StrictMode (and Fast Refresh, and <Activity>), React cleans up the
// grid's effects and runs them again on the same objects. The virtualization
// host is disposed by that cleanup and must bind again: before r3-finish the
// row virtualizer kept the disposed geometry model, and after the first sort
// the rows no longer followed the runtime (r3-review, finding 1).

import { StrictMode, act, createElement } from "react";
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

// More rows than the window holds, so a sort brings in rows not drawn yet.
const ROWS = 400;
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
      columns: [
        {
          id: "n",
          name: "N",
          renderCell: ({ value }) => String(value ?? ""),
          compare: (a, b) => Number(a) - Number(b),
        },
      ],
      options: {},
      childLevels: [],
    },
  },
};

async function render(strict: boolean) {
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: Array.from({ length: ROWS }, (_, i) => ({
        rowKey: `r${i}`,
        levelName: "t",
        columns: { n: i },
      })),
      levels: { t: { sortMode: "client", filterMode: "none", paginationMode: "none" } },
    }),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const grid = createElement(GridRuntimeProvider, {
    runtime,
    children: createElement(GridLevel, {
      path: rootPath("t"),
      presentation: "tabular",
      virtualization: {},
    }),
  });
  await act(async () => root.render(strict ? createElement(StrictMode, null, grid) : grid));
  mounted = { container, root };
  return { runtime, container };
}

const domRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-grid-part="row"]')).map((r) =>
    (r.getAttribute("data-row-id") ?? "").split("#").pop(),
  );

describe("virtualization under StrictMode", () => {
  for (const strict of [false, true]) {
    it(`rows follow a sort (${strict ? "StrictMode" : "plain"})`, async () => {
      const { runtime, container } = await render(strict);
      const before = domRows(container);
      expect(before.length).toBeGreaterThan(0);
      expect(before.length).toBeLessThan(ROWS);
      expect(before.slice(0, 3)).toEqual(["r0", "r1", "r2"]);
      await act(async () => {
        await runtime.root.data.query!.sort!.set([{ colId: "n", direction: "desc" }]);
      });
      const after = domRows(container);
      expect(after.slice(0, 3)).toEqual([`r${ROWS - 1}`, `r${ROWS - 2}`, `r${ROWS - 3}`]);
      expect(after.length).toBe(before.length);
    });
  }
});
