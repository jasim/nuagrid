// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../core/data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../core/types/interaction";
import { makeRowId, rootPath } from "../core/types/identity";
import type { TreeNode } from "../core/types/level-row";
import type { GridSchema, RowHeaderColumn } from "../core/types/schema";
import { GridLevel } from "../core/react/GridLevel";
import { GridRuntimeProvider } from "../core/react/GridRuntimeProvider";
import { text } from "./columns";
import { rowSelectionColumn } from "./row-selection";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("subscribers");
const rowIds = ["s1", "s2", "s3", "s4"].map((key) => makeRowId(path, key));

function createRuntime(rowHeaderColumn: RowHeaderColumn) {
  const schema: GridSchema = {
    rootLevel: "subscribers",
    levels: {
      subscribers: {
        name: "subscribers",
        rowHeaderColumn,
        childLevels: [],
        options: {},
        columns: [rowSelectionColumn(), text({ id: "email", name: "Email" })],
      },
    },
  };
  const tree: TreeNode[] = ["s1", "s2", "s3", "s4"].map((rowKey) => ({
    rowKey,
    levelName: "subscribers",
    columns: { email: `${rowKey}@example.com` },
  }));
  return createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
      schema,
      tree,
      levels: {
        subscribers: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  });
}

// A real pointer press dispatches mousedown before click. `element.click()`
// alone skips mousedown and hides the cell's own press handling.
async function press(
  element: Element,
  init: MouseEventInit = {},
): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, ...init }),
    );
    element.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, button: 0, ...init }),
    );
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, button: 0, ...init }),
    );
  });
}

describe("rowSelectionColumn checkbox presses", () => {
  let mounted: { root: Root; container: HTMLElement } | null = null;

  afterEach(async () => {
    if (!mounted) return;
    const { root, container } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = null;
  });

  async function renderGrid(rowHeaderColumn: RowHeaderColumn) {
    const runtime = createRuntime(rowHeaderColumn);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, { path, presentation: "tabular" }),
        }),
      );
    });
    mounted = { root, container };
    const checkbox = (index: number) => {
      const element = container.querySelector(
        `[data-row-id="${rowIds[index]}"] [data-col-id="__row_selection"] [role="checkbox"]`,
      );
      if (!element) throw new Error(`expected checkbox ${index}`);
      return element;
    };
    return { runtime, checkbox };
  }

  it.each([
    ["the checkbox column is the row header", { column: "__row_selection" }],
    ["there is no row header", "none"],
  ] as const)("ticks two rows when %s", async (_, rowHeaderColumn) => {
    const { runtime, checkbox } = await renderGrid(rowHeaderColumn);

    await press(checkbox(0));
    await press(checkbox(2));

    expect(runtime.level(path).selectedRowIds()).toEqual([
      rowIds[0],
      rowIds[2],
    ]);

    await press(checkbox(0));
    expect(runtime.level(path).selectedRowIds()).toEqual([rowIds[2]]);
  });

  it("extends a Shift-press from the last ticked row", async () => {
    const { runtime, checkbox } = await renderGrid({
      column: "__row_selection",
    });

    await press(checkbox(1));
    await press(checkbox(3), { shiftKey: true });

    expect(runtime.level(path).selectedRowIds()).toEqual([
      rowIds[1],
      rowIds[2],
      rowIds[3],
    ]);
  });
});
