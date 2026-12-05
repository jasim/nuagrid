// @vitest-environment happy-dom
//
// The grid root names its interaction mode, so a stylesheet can tell a cell
// grid (where the preset tints the hovered cell) from a row list (where the
// row is the unit and only the row hover shows).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { columnPreset } from "../../column-preset";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../runtime/runtime";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_PRIMARY_MASTER_DETAIL,
  type GridInteractionConfig,
} from "../types/interaction";
import { rootPath } from "../types/identity";
import type { GridSchema } from "../types/schema";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";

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
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Item" })],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

async function rootInteraction(interaction: GridInteractionConfig) {
  const runtime = createGridRuntime({
    schema,
    interaction,
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: [{ rowKey: "a", levelName: "items", columns: { name: "A" } }],
      levels: {
        items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          virtualization: false,
          path: rootPath("items"),
          presentation: "tabular",
        }),
      }),
    );
  });
  mounted = { container, root };
  return container
    .querySelector('[data-grid-part="root"]')
    ?.getAttribute("data-grid-interaction");
}

describe("grid root data-grid-interaction", () => {
  it("is cell-grid for a cell grid", async () => {
    expect(
      await rootInteraction(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION),
    ).toBe("cell-grid");
  });

  it("is row-list for a row list", async () => {
    expect(await rootInteraction(ROW_PRIMARY_MASTER_DETAIL)).toBe("row-list");
  });
});
