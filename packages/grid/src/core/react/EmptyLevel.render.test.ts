// @vitest-environment happy-dom
//
// The empty state counts the rows the level displays (bug 26 of
// the property-testing plan (git history)). Rendered with
// `virtualization: false`: happy-dom has no layout.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../runtime/runtime";
import { rootPath } from "../types/identity";
import type { GridSchema } from "../types/schema";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";
import { defaultGridLevelChrome } from "./default-grid-level-chrome";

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
        {
          id: "name",
          name: "Name",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};
const items = rootPath("items");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

async function render(withDraftLifecycle: boolean) {
  const runtime = createGridRuntime({
    schema,
    ...(withDraftLifecycle ? { phantomRows: {} } : {}),
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: [],
      levels: {
        items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () =>
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          virtualization: false,
          path: items,
          presentation: "tabular",
          chrome: defaultGridLevelChrome,
        }),
      }),
    ),
  );
  return { runtime, container };
}

const emptyShown = (container: HTMLElement) =>
  container.querySelector('[data-grid-part="level-empty"]') !== null;

it("an empty level that displays its blank draft shows no empty state", async () => {
  const { runtime, container } = await render(true);
  expect(runtime.root.displayedRows().rows).toHaveLength(1);
  expect(emptyShown(container)).toBe(false);
});

it("an empty level that displays no row shows its empty state", async () => {
  const { runtime, container } = await render(false);
  expect(runtime.root.displayedRows().rows).toHaveLength(0);
  expect(emptyShown(container)).toBe(true);
});
