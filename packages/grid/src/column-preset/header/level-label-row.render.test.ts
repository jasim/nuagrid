// @vitest-environment happy-dom
//
// A nested level's label row under a column window (r3-review, finding 8):
// its header and body cells carry `aria-colindex`, so the label cell, which
// spans every column, is column 1 and spans them all. Without a window no
// cell carries a column index, the label cell included.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../core/data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../core/types/interaction";
import { rootPath } from "../../core/types/identity";
import type { GridSchema } from "../../core/types/schema";
import { GridLevel } from "../../core/react/GridLevel";
import { GridRuntimeProvider } from "../../core/react/GridRuntimeProvider";
import type { GridVirtualization } from "../../core/react/column-layout/types";
import { chrome } from "./chrome";
import { identifier, text } from "../columns";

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

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [identifier({ id: "code", name: "Code" })],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "empty-selectable-cell",
      columns: [
        identifier({ id: "sku", name: "Sku" }),
        text({ id: "memo", name: "Memo" }),
        text({ id: "note", name: "Note" }),
      ],
      frozenColumns: 1,
      options: {},
      childLevels: [],
    },
  },
} as GridSchema;

async function render(virtualization: GridVirtualization | false): Promise<HTMLElement> {
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        {
          rowKey: "o1",
          levelName: "orders",
          columns: { code: "O1" },
          children: {
            lines: [{ rowKey: "l1", levelName: "lines", columns: { sku: "S1", memo: "m", note: "n" } }],
          },
        },
      ],
      levels: {
        orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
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
          path: rootPath("orders"),
          presentation: "tabular",
          chrome: chrome(),
          virtualization,
        }),
      }),
    ),
  );
  mounted = { container, root };
  const nested = container.querySelector<HTMLElement>('[data-grid-depth="1"]');
  expect(nested).not.toBeNull();
  return nested!;
}

describe("a nested level's label row", () => {
  it("is column 1 and spans every column under a column window", async () => {
    const level = await render({});
    const label = level.querySelector('[data-grid-part="level-label-cell"]')!;
    // The gutter plus three data columns.
    expect(level.getAttribute("aria-colcount")).toBe("4");
    expect(label.getAttribute("aria-colindex")).toBe("1");
    expect(label.getAttribute("aria-colspan")).toBe("4");
    // Its sibling header row numbers from 1 as well.
    const gutter = level.querySelector('[data-grid-part="row-header-header-cell"]')!;
    expect(gutter.getAttribute("aria-colindex")).toBe("1");
  });

  it("carries no column index without a window, like its siblings", async () => {
    const level = await render(false);
    const label = level.querySelector('[data-grid-part="level-label-cell"]')!;
    expect(label.hasAttribute("aria-colindex")).toBe(false);
    expect(label.hasAttribute("aria-colspan")).toBe(false);
    expect(level.querySelector("[aria-colindex]")).toBeNull();
  });
});
