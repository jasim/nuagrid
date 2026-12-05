// @vitest-environment happy-dom
//
// What the column layout renders (lane P6): nothing changes without frozen
// columns or virtualization; frozen columns mark the header and body cells
// alike; virtualization places every cell in its track, sets the ARIA column
// indexes in DOM order, and mounts the same columns in the header and rows.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { childPath, rootPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import { GridLevel, resolveVirtualization } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";
import type { GridVirtualization } from "./types";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const COLS = 30;
let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

async function render(opts: {
  frozenColumns?: number;
  virtualization?: GridVirtualization | false;
}): Promise<HTMLElement> {
  const schema: GridSchema = {
    rootLevel: "t",
    levels: {
      t: {
        name: "t",
        rowHeaderColumn: "empty-selectable-cell",
        columns: Array.from({ length: COLS }, (_, i) => ({
          id: `c${i}`,
          name: `Column ${i}`,
          renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
        })),
        options: {},
        childLevels: [],
        ...(opts.frozenColumns !== undefined ? { frozenColumns: opts.frozenColumns } : {}),
      },
    },
  };
  const nodes: TreeNode[] = Array.from({ length: 4 }, (_, r) => ({
    rowKey: `r${r}`,
    levelName: "t",
    columns: Object.fromEntries(Array.from({ length: COLS }, (_, i) => [`c${i}`, `v${r}.${i}`])),
  }));
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: nodes,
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
          virtualization: opts.virtualization,
        }),
      }),
    ),
  );
  mounted = { container, root };
  return container.querySelector<HTMLElement>("[data-grid-path]")!;
}

const headerIds = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('[data-grid-part="header-cell"]')).map((c) => c.getAttribute("data-col-id"));
const rowIds = (row: Element) =>
  Array.from(row.querySelectorAll('[data-grid-part="cell"]')).map((c) => c.getAttribute("data-col-id"));

describe("column layout rendering", () => {
  it("changes nothing without frozen columns, with virtualization off", async () => {
    const root = await render({ virtualization: false });
    expect(root.querySelector("[data-frozen]")).toBeNull();
    expect(root.querySelector("[aria-colindex]")).toBeNull();
    expect(root.hasAttribute("aria-colcount")).toBe(false);
    const cell = root.querySelector('[data-grid-part="cell"]')!;
    expect(cell.getAttribute("style")).toBeNull();
    expect(headerIds(root)).toHaveLength(COLS);
  });

  it("marks frozen header and body cells and keeps every column", async () => {
    const root = await render({ frozenColumns: 2, virtualization: false });
    const frozenHeader = Array.from(root.querySelectorAll('[data-grid-part="header-row"] > [data-frozen="true"]'));
    expect(frozenHeader.map((c) => c.getAttribute("data-grid-part"))).toEqual([
      "row-header-header-cell",
      "header-cell",
      "header-cell",
    ]);
    const row = root.querySelector('[data-grid-part="row"]')!;
    const frozenBody = Array.from(row.querySelectorAll(':scope > [data-frozen="true"]'));
    expect(frozenBody).toHaveLength(3);
    expect((frozenBody[2] as HTMLElement).style.left).toBe("var(--nua-grid-frozen-left-2, 0px)");
    expect(frozenBody[2].getAttribute("data-frozen-edge")).toBe("true");
    expect(rowIds(row)).toHaveLength(COLS);
    expect(root.querySelector("[aria-colindex]")).toBeNull();
  });

  // Virtualization is on by default.
  it("virtualizes when the option is left out, and not when it is false", async () => {
    const on = await render({});
    expect(on.getAttribute("data-grid-virtualized")).not.toBeNull();
    expect(on.getAttribute("aria-colcount")).toBe(String(COLS + 1));
    // The test DOM is 0 px wide: no scrolling column mounts.
    expect(headerIds(on)).toEqual([]);
    await act(async () => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;

    const off = await render({ virtualization: false });
    expect(off.hasAttribute("data-grid-virtualized")).toBe(false);
    expect(off.hasAttribute("aria-colcount")).toBe(false);
    expect(headerIds(off)).toHaveLength(COLS);
  });

  it("resolves the option to options on the root level only", () => {
    const root = rootPath("t");
    const nested = childPath(root, "r0", "t");
    expect(resolveVirtualization(undefined, root)).toEqual({});
    expect(resolveVirtualization(false, root)).toBeNull();
    const options = { rowHeight: 30 };
    expect(resolveVirtualization(options, root)).toBe(options);
    // A nested level follows the root's host through context.
    expect(resolveVirtualization(undefined, nested)).toBeNull();
    expect(resolveVirtualization(false, nested)).toBeNull();
  });

  it("under virtualization, places cells in their tracks with ARIA indexes in DOM order", async () => {
    const root = await render({ virtualization: {}, frozenColumns: 1 });
    expect(root.getAttribute("aria-colcount")).toBe(String(COLS + 1));
    const header = headerIds(root);
    // The test DOM has no layout, so the viewport is 0 px wide: only the
    // frozen column (and pinned ones) mount.
    expect(header).toEqual(["c0"]);
    for (const row of Array.from(root.querySelectorAll('[data-grid-part="row"]'))) {
      expect(rowIds(row)).toEqual(header);
      const indexes = Array.from(row.children).map((c) => Number(c.getAttribute("aria-colindex")));
      expect(indexes).toEqual([1, 2]);
      expect((row.children[1] as HTMLElement).style.gridColumn).toBe("2");
    }
    expect(root.style.gridTemplateColumns.replace(" minmax(0, 1fr)", "").split(" ")).toHaveLength(COLS + 1);
    expect(root.style.gridTemplateColumns.endsWith(" minmax(0, 1fr)")).toBe(true);
  });
});
