// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AdapterLevel,
  FetchAnswer,
  GridDataSource,
} from "../data-sources/types";
import { createGridRuntime } from "../runtime/runtime";
import { syncGridDataSource } from "../sync/level";
import {
  childPath,
  decomposePath,
  rootPath,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { ColumnSchema, GridSchema } from "../types/schema";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";
import { defaultGridLevelChrome } from "./default-grid-level-chrome";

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

// A root level whose rows the test replaces (the adapter says they changed,
// and the grid fetches them again), and child levels that each hold one
// line, unless the test gives its own (`child`). The data source lets a row
// expand while its `lineCount` is positive.
function journalsDataSource(
  initial: readonly TreeNode[],
  child?: (path: GridPath) => AdapterLevel,
) {
  let current = initial;
  let rowsChanged: ((path: GridPath) => void) | undefined;
  const journals = rootPath("journals");
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: journals,
    level: (path) => {
      if (path === journals) {
        return { fetch: () => ({ request: {}, answer: { nodes: current } }) };
      }
      if (child) return child(path);
      const parentRowKey = decomposePath(path).edges.at(-1)!.rowKey;
      const lines: TreeNode[] = [
        {
          rowKey: `${parentRowKey}-1`,
          levelName: "lines",
          columns: { name: `${parentRowKey} line` },
        },
      ];
      return { fetch: () => ({ request: {}, answer: { nodes: lines } }) };
    },
    canHaveChildRows: (_path, node) => (node.columns.lineCount as number) > 0,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = undefined;
      };
    },
  });
  return {
    dataSource,
    publish(nodes: readonly TreeNode[]) {
      current = nodes;
      rowsChanged?.(journals);
    },
  };
}

// A level whose fetches the test answers, one at a time, in the order they
// were sent.
function answeredByTest() {
  const pending: {
    resolve: (answer: FetchAnswer) => void;
    reject: (error: Error) => void;
  }[] = [];
  let fetches = 0;
  return {
    level: (): AdapterLevel => ({
      fetch: () => {
        fetches += 1;
        return {
          request: {},
          answer: new Promise<FetchAnswer>((resolve, reject) =>
            pending.push({ resolve, reject }),
          ),
        };
      },
    }),
    answer(nodes: readonly TreeNode[]) {
      pending.shift()!.resolve({ nodes });
    },
    fail(error: Error) {
      pending.shift()!.reject(error);
    },
    fetches: () => fetches,
  };
}

const linesOf = (key: string) => childPath(rootPath("journals"), key, "lines");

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
            virtualization: false,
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

  it("keeps a child grid mounted through a refresh and shows a refresh error band with Retry", async () => {
    const line: TreeNode = {
      rowKey: "J1-1",
      levelName: "lines",
      columns: { name: "J1 line" },
    };
    const child = answeredByTest();
    const root = journalsDataSource([journal("J1", 1)], child.level);
    const runtime = createGridRuntime({
      schema,
      dataSource: root.dataSource,
    });
    const refetch = () => {
      void runtime.level(linesOf("J1")).data.query!.refetch!();
    };
    const container = document.createElement("div");
    document.body.append(container);
    const reactRoot = createRoot(container);
    mounted = { container, root: reactRoot };
    await act(async () =>
      reactRoot.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            virtualization: false,
            path: rootPath("journals"),
            presentation: "tabular",
            chrome: defaultGridLevelChrome,
          }),
        }),
      ),
    );

    const childLevel = () =>
      container.querySelector('[data-grid-part="child-level"]');
    const childGrid = () => childLevel()?.querySelector('[role="grid"]');
    const childBand = () =>
      childLevel()?.querySelector('[data-grid-part="level-status"]');

    // Before the first load there are no rows: only the status band mounts.
    expect(childGrid()).toBeFalsy();
    expect(childBand()?.getAttribute("data-grid-status")).toBe("loading");

    await act(async () => child.answer([line]));
    const grid = childGrid();
    expect(grid).toBeTruthy();
    expect(grid?.getAttribute("aria-busy")).toBeNull();
    expect(childBand()).toBeFalsy();

    // A refresh keeps the same grid element and its stale rows, marked busy.
    await act(async () => refetch());
    expect(childGrid()).toBe(grid);
    expect(grid?.textContent).toContain("J1 line");
    expect(grid?.getAttribute("aria-busy")).toBe("true");
    expect(grid?.getAttribute("data-grid-status")).toBe("refreshing");
    expect(childBand()).toBeFalsy();

    // A failed refresh keeps the rows and shows an error band with Retry.
    await act(async () => child.fail(new Error("connection refused")));
    expect(childGrid()).toBe(grid);
    expect(grid?.textContent).toContain("J1 line");
    expect(grid?.getAttribute("aria-busy")).toBeNull();
    expect(childBand()?.getAttribute("data-grid-status")).toBe("error");
    expect(childBand()?.textContent).toContain(
      "Couldn't refresh lines: connection refused",
    );
    const retry = childBand()?.querySelector<HTMLButtonElement>(
      '[data-grid-part="level-status-retry"]',
    );
    const fetchesBeforeRetry = child.fetches();
    await act(async () => retry?.click());
    expect(child.fetches()).toBe(fetchesBeforeRetry + 1);

    await act(async () => child.answer([line]));
    expect(childGrid()).toBe(grid);
    expect(childBand()).toBeFalsy();
  });

  it("keeps an empty child mounted with its empty band through a refresh and an identity error", async () => {
    const child = answeredByTest();
    const root = journalsDataSource([journal("J1", 1)], child.level);
    const runtime = createGridRuntime({
      schema,
      dataSource: root.dataSource,
    });
    const container = document.createElement("div");
    document.body.append(container);
    const reactRoot = createRoot(container);
    mounted = { container, root: reactRoot };
    await act(async () =>
      reactRoot.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            virtualization: false,
            path: rootPath("journals"),
            presentation: "tabular",
            chrome: defaultGridLevelChrome,
          }),
        }),
      ),
    );

    const childLevel = () =>
      container.querySelector('[data-grid-part="child-level"]');
    const childGrid = () => childLevel()?.querySelector('[role="grid"]');
    const childEmpty = () =>
      childLevel()?.querySelector('[data-grid-part="level-empty"]');
    const childBand = () =>
      childLevel()?.querySelector('[data-grid-part="level-status"]');

    await act(async () => child.answer([]));
    const grid = childGrid();
    expect(grid).toBeTruthy();
    expect(childEmpty()).toBeTruthy();

    await act(async () => {
      void runtime.level(linesOf("J1")).data.query!.refetch!();
    });
    expect(runtime.level(linesOf("J1")).data.state().status).toBe("refreshing");
    expect(childGrid()).toBe(grid);
    expect(childEmpty()).toBeTruthy();

    const line: TreeNode = {
      rowKey: "dup",
      levelName: "lines",
      columns: { name: "dup" },
    };
    await act(async () => child.answer([line, line]));
    expect(childGrid()).toBe(grid);
    expect(childBand()?.textContent).toContain("Couldn't refresh lines:");
  });
});
