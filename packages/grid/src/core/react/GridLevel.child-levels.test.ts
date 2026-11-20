// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryLevelSource } from "../data-sources/memory/in-memory-level-source";
import type {
  GridDataSource,
  LevelDataSource,
  LevelSourceState,
} from "../data-sources/types";
import { createGridRuntime } from "../runtime/runtime";
import { rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { ColumnSchema, GridSchema } from "../types/schema";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const nameColumn: ColumnSchema = {
  id: "name",
  name: "Name",
  renderCell: ({ value }) => String(value ?? ""),
};

const schema: GridSchema = {
  rootLevel: "journals",
  levels: {
    journals: {
      name: "journals",
      rowHeaderColumn: "none",
      columns: [nameColumn],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [nameColumn],
      options: {},
      childLevels: [],
    },
  },
};

// A journal whose `lineCount` column says whether its source has lines.
const journal = (key: string, lineCount: number): TreeNode => ({
  rowKey: key,
  levelName: "journals",
  columns: { name: key, lineCount },
});

// A root source whose rows the test replaces, and child sources that each
// hold one line. The source lets a row expand while its `lineCount` is
// positive.
function journalsDataSource(initial: readonly TreeNode[]) {
  let current: LevelSourceState = {
    status: "ready",
    snapshot: { nodes: initial },
  };
  const subscribers = new Set<() => void>();
  const root: LevelDataSource = {
    state: () => current,
    subscribe: (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    dispose: () => subscribers.clear(),
  };
  const dataSource: GridDataSource = {
    rootSource: () => root,
    resolveChild: (_parentPath, parentRowKey) =>
      inMemoryLevelSource({
        columns: [nameColumn],
        initialNodes: [
          {
            rowKey: `${parentRowKey}-1`,
            levelName: "lines",
            columns: { name: `${parentRowKey} line` },
          },
        ],
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      }),
    canHaveChildRows: (_path, node) => (node.columns.lineCount as number) > 0,
    dispose: () => {},
  };
  return {
    dataSource,
    publish(nodes: readonly TreeNode[]) {
      current = { status: "ready", snapshot: { nodes } };
      for (const fn of subscribers) fn();
    },
  };
}

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

describe("GridLevel child levels", () => {
  it("shows and hides a row's child levels when its source changes whether it can expand", async () => {
    const source = journalsDataSource([journal("J1", 1), journal("J2", 1)]);
    const runtime = createGridRuntime({
      schema,
      dataSource: source.dataSource,
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { container, root };
    await act(async () =>
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: rootPath("journals"),
            presentation: "tabular",
          }),
        }),
      ),
    );
    expect(container.textContent).toContain("J1 line");

    await act(async () => source.publish([journal("J1", 0), journal("J2", 1)]));
    expect(container.textContent).not.toContain("J1 line");
    expect(container.textContent).toContain("J2 line");

    await act(async () => source.publish([journal("J1", 2), journal("J2", 1)]));
    expect(container.textContent).toContain("J1 line");
  });
});
