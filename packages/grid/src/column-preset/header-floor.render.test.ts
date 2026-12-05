// @vitest-environment happy-dom
//
// The `fill` floor: no column is ever 0 px wide. A `fill`
// column is floored at its header's width, with virtualization on (the
// geometry model's width) and off (the CSS track list's floor), and both
// paths get the same number from the same definition (`header-floor.ts`).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../core/data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../core/types/interaction";
import { rootPath } from "../core/types/identity";
import type { TreeNode } from "../core/types/level-row";
import type { GridSchema } from "../core/types/schema";
import { GridLevel } from "../core/react/GridLevel";
import { GridRuntimeProvider } from "../core/react/GridRuntimeProvider";
import type { GridVirtualization } from "../core/react/column-layout/types";
import { chrome } from "./header/chrome";
import { identifier, text } from "./columns";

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

async function render(virtualization: GridVirtualization | false): Promise<HTMLElement> {
  const schema: GridSchema = {
    rootLevel: "t",
    levels: {
      t: {
        name: "t",
        rowHeaderColumn: "none",
        columns: [
          // `fill`, frozen so it mounts in a test DOM with no width.
          text({ id: "memo", name: "A rather long memo heading" }),
          identifier({ id: "code", name: "Code" }),
        ],
        frozenColumns: 1,
        options: {},
        childLevels: [],
      },
    },
  } as GridSchema;
  const nodes: TreeNode[] = Array.from({ length: 3 }, (_, r) => ({
    rowKey: `r${r}`,
    levelName: "t",
    columns: { memo: `m${r}`, code: `c${r}` },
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
          chrome: chrome(),
          virtualization,
        }),
      }),
    ),
  );
  mounted = { container, root };
  return container.querySelector<HTMLElement>("[data-grid-path]")!;
}

describe("the fill floor", () => {
  it("floors a fill column at its header width with virtualization off, as with it on", async () => {
    // On: the test DOM is 0 px wide, so the fill column gets no share of
    // the viewport and the model draws it at its floor.
    const on = await render({});
    const onTrack = on.style.gridTemplateColumns.split(" ")[0];
    expect(onTrack).toMatch(/^\d+px$/);
    const floor = Number.parseFloat(onTrack);
    expect(floor).toBeGreaterThan(100);
    await act(async () => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;

    // Off: the CSS track list. Before the floor it was `minmax(0, 1fr)`.
    const off = await render(false);
    const template = off.style.getPropertyValue("--nua-grid-template-columns");
    expect(template.startsWith(`minmax(${floor}px, 1fr) `)).toBe(true);
  });
});
