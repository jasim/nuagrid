// A filter, refresh or refetch that removes the cursor's row moves the cursor
// to the nearest row that survives: the next row in the old order, else the
// previous one, in the same column. In a child level with no row it can land
// on, it moves onto the parent row (bug 43); it is cleared only when the root
// level has none. Bug row 03 of the property-testing plan (git history).

import { describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import type { InMemoryLevelSource } from "../data-sources/memory/in-memory-level-source";
import { restGridDataSource } from "../data-sources/rest/rest-grid-source";
import { sourceOwnedRowQuery } from "../data-sources/rest/rest-level-source";
import type { FetchPageRequest } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_MULTISELECT_LIST,
  ROW_PRIMARY_MASTER_DETAIL,
  type GridInteractionConfig,
} from "../types/interaction";
import {
  childPath,
  makeLevelRowId,
  makeRowId,
  rootPath,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema, LevelSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

const TestEditor = () => null;
const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: TestEditor, startsOn: ["enter" as const] },
});

function level(
  name: string,
  childLevels: string[] = [],
  options: LevelSchema["options"] = {},
): LevelSchema {
  return {
    name,
    rowHeaderColumn: "none",
    columns: [textColumn("name"), textColumn("note")],
    options,
    childLevels,
  };
}

const orders: GridSchema = {
  rootLevel: "orders",
  levels: { orders: level("orders") },
};
const root = rootPath("orders");
const id = (key: string) => makeRowId(root, key);
const order = (key: string): TreeNode => ({
  rowKey: key,
  levelName: "orders",
  columns: { name: key, note: `note ${key}` },
});
const keys = (...rowKeys: string[]) => rowKeys.map(order);

// Hides the rows whose key is in the filter, a comma-separated list.
const hideKeys = (hide: string | undefined) => {
  if (!hide) return undefined;
  const hidden = new Set(hide.split(","));
  return (columns: Readonly<Record<string, unknown>>) =>
    !hidden.has(String(columns.name));
};

function memoryRuntime(
  interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  schema: GridSchema = orders,
) {
  const runtime = createGridRuntime({
    schema,
    interaction,
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: keys("o1", "o2", "o3", "o4"),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: hideKeys,
        },
      },
    }),
  });
  return { runtime, internals: runtimeInternalsFor(runtime) };
}

// A root level whose rows the test replaces, as a refetch would: `publish`
// serves the rows and refetches, and the fetch lands at once.
function pushRuntime(
  initial: readonly TreeNode[],
  interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
) {
  let current: readonly TreeNode[] = initial;
  const runtime = createGridRuntime({
    schema: orders,
    interaction,
    dataSource: syncGridDataSource({
      rootPath: root,
      level: () => ({
        fetch: () => ({ request: {}, answer: { nodes: current } }),
      }),
      canHaveChildRows: () => false,
      refreshDelay: 0,
    }),
  });
  const publish = (nodes: readonly TreeNode[]) => {
    current = nodes;
    void runtime.root.data.query!.refetch!();
  };
  return { runtime, internals: runtimeInternalsFor(runtime), publish };
}

const cellAt = (path: GridPath, rowKey: string, colId = "note") => ({
  path,
  rowId: makeRowId(path, rowKey),
  colId,
});

describe("cell cursor on a row a filter removes", () => {
  it("moves to the next row in the old order, in the same column", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    await runtime.root.data.query!.filter!.set("o2");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
    // The level's live cursor follows, so arrows move from the new row.
    expect(internals.controllerFor(root).getState().liveCellFocus).toEqual({
      rowId: id("o3"),
      colId: "note",
    });
  });

  it("skips rows the same filter removes", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    await runtime.root.data.query!.filter!.set("o2,o3");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o4"),
    );
  });

  it("moves to the previous row when no later row survives", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(
      cellAt(root, "o4", "name"),
      "take",
    );
    await runtime.root.data.query!.filter!.set("o3,o4");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o2", "name"),
    );
  });

  it("is cleared when the filter leaves the level empty", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    await runtime.root.data.query!.filter!.set("o1,o2,o3,o4");
    expect(internals.cursorManager.currentCellCursor()).toBeNull();
    expect(internals.controllerFor(root).getState().liveCellFocus).toBeNull();
  });

  it("stays put when the filter keeps its row", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    await runtime.root.data.query!.filter!.set("o1,o3");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o2"),
    );
  });

  it("does not take DOM focus", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    internals.controllerFor(root).flushEffects();
    await runtime.root.data.query!.filter!.set("o2");
    // The cursor moved off the removed row.
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
    expect(
      internals
        .controllerFor(root)
        .effects.getState()
        .map((effect) => effect.type),
    ).not.toContain("focusContainer");
  });

  it("drops a cell range with an end on a removed row", async () => {
    const { runtime, internals } = memoryRuntime();
    internals.cursorManager.setCellRange(
      root,
      { rowId: id("o1"), colId: "name" },
      { rowId: id("o2"), colId: "note" }, "take",
    );
    await runtime.root.data.query!.filter!.set("o1");
    expect(internals.controllerFor(root).getState().cellSelection).toBeNull();
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o2"),
    );
  });

  it("keeps a cell range whose ends both survive", async () => {
    const { runtime, internals } = memoryRuntime();
    const range = {
      anchor: { rowId: id("o1"), colId: "name" },
      head: { rowId: id("o3"), colId: "note" },
    };
    internals.cursorManager.setCellRange(
      root, range.anchor, range.head,
      "take",
    );
    await runtime.root.data.query!.filter!.set("o2");
    expect(internals.controllerFor(root).getState().cellSelection).toEqual(
      range,
    );
  });
});

describe("cell cursor on a row a refresh removes", () => {
  it("moves to the next surviving row", () => {
    const { internals, publish } = pushRuntime(keys("o1", "o2", "o3", "o4"));
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    publish(keys("o1", "o3", "o4"));
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
  });

  it("follows the old order, not the new one", () => {
    const { internals, publish } = pushRuntime(keys("o1", "o2", "o3", "o4"));
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    publish(keys("o4", "o3", "o1"));
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
  });

  it("lands on the row now at its position when no old row survives", () => {
    const { internals, publish } = pushRuntime(keys("o1", "o2", "o3"));
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    publish(keys("n1", "n2", "n3"));
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "n2"),
    );
    publish(keys("m1"));
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "m1"),
    );
  });

  it("is cleared when the refresh empties the level", () => {
    const { internals, publish } = pushRuntime(keys("o1", "o2"));
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o2"), "take");
    publish([]);
    expect(internals.cursorManager.currentCellCursor()).toBeNull();
  });
});

describe("cell cursor under a server filter and a refetch", () => {
  function restRuntime() {
    const all = keys("o1", "o2", "o3", "o4");
    const fetchPage = async (req: FetchPageRequest<string>) => {
      const keep = hideKeys(req.filter);
      return {
        nodes: keep ? all.filter((node) => keep(node.columns)) : all,
      };
    };
    let fetched: readonly TreeNode[] = all;
    const runtime = createGridRuntime({
      schema: orders,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: restGridDataSource<string>({
        schema: orders,
        endpoints: {
          orders: () => ({
            fetchPage: async (req) =>
              req.filter === undefined && fetched !== all
                ? { nodes: fetched }
                : fetchPage(req),
            rowQuery: sourceOwnedRowQuery<string>({ page: 0, pageSize: 50 }),
          }),
        },
      }),
    });
    return {
      runtime,
      internals: runtimeInternalsFor(runtime),
      serve: (nodes: readonly TreeNode[]) => {
        fetched = nodes;
      },
    };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("moves off a row the server filter drops", async () => {
    const { runtime, internals } = restRuntime();
    await settle();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o3"), "take");
    await runtime.root.data.query!.filter!.set("o3");
    await settle();
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o4"),
    );
  });

  it("moves off a row a refetch drops", async () => {
    const { runtime, internals, serve } = restRuntime();
    await settle();
    internals.cursorManager.moveCellCursorTo(cellAt(root, "o4"), "take");
    serve(keys("o1", "o2"));
    await runtime.root.data.query!.refetch!();
    await settle();
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o2"),
    );
  });
});

describe("row cursor on a row a filter or refresh removes", () => {
  it.each([
    ["ROW_MULTISELECT_LIST", ROW_MULTISELECT_LIST],
    ["ROW_PRIMARY_MASTER_DETAIL", ROW_PRIMARY_MASTER_DETAIL],
  ])("moves to the next row under %s", async (_name, interaction) => {
    const { runtime, internals } = memoryRuntime(interaction);
    internals.cursorManager.moveRowCursorTo(
      { path: root, rowId: id("o2") },
      "take",
    );
    await runtime.root.data.query!.filter!.set("o2");
    expect(internals.cursorManager.currentRowCursor()).toEqual({
      path: root,
      rowId: id("o3"),
    });
  });

  it("moves to the previous row, and is cleared on an empty level", () => {
    const { internals, publish } = pushRuntime(
      keys("o1", "o2", "o3"),
      ROW_MULTISELECT_LIST,
    );
    internals.cursorManager.moveRowCursorTo(
      { path: root, rowId: id("o3") },
      "take",
    );
    publish(keys("o1", "o2"));
    expect(internals.cursorManager.currentRowCursor()).toEqual({
      path: root,
      rowId: id("o2"),
    });
    publish([]);
    expect(internals.cursorManager.currentRowCursor()).toBeNull();
  });
});

describe("cursor in a child level", () => {
  const nested: GridSchema = {
    rootLevel: "orders",
    levels: { orders: level("orders", ["lines"]), lines: level("lines") },
  };
  const line = (key: string): TreeNode => ({
    rowKey: key,
    levelName: "lines",
    columns: { name: key, note: `note ${key}` },
  });
  const withLines = (key: string, ...lines: string[]): TreeNode => ({
    ...order(key),
    children: { lines: lines.map(line) },
  });
  const linesOf = (key: string) => childPath(root, key, "lines");

  const tree = [
    withLines("o1", "l1"),
    withLines("o2", "l2a", "l2b", "l2c"),
    withLines("o3", "l3"),
  ];

  // `rootSource` is the root level's in-memory source, for its
  // `replaceNodes`.
  function nestedRuntime(
    interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ) {
    const dataSource = inMemoryGridDataSource<string>({
      schema: nested,
      tree,
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: hideKeys,
        },
        lines: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: hideKeys,
        },
      },
    });
    const runtime = createGridRuntime({
      schema: nested,
      interaction,
      dataSource,
    });
    runtime.root.childLevels!.expand(id("o2"));
    const rootSource = dataSource.rootSource() as InMemoryLevelSource;
    return { runtime, internals: runtimeInternalsFor(runtime), rootSource };
  }

  it("moves within the child level when its filter removes the row", async () => {
    const { runtime, internals } = nestedRuntime();
    const lines = linesOf("o2");
    internals.cursorManager.moveCellCursorTo(cellAt(lines, "l2b"), "take");
    await runtime.level(lines).data.query!.filter!.set("l2b");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(lines, "l2c"),
    );
  });

  it("moves onto the parent row when the child level's filter empties it", async () => {
    const { runtime, internals } = nestedRuntime();
    const lines = linesOf("o2");
    internals.cursorManager.moveCellCursorTo(cellAt(lines, "l2b"), "take");
    await runtime.level(lines).data.query!.filter!.set("l2a,l2b,l2c");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o2"),
    );
  });

  it("moves to the next parent row when a filter removes its parent row", async () => {
    const { runtime, internals } = nestedRuntime();
    internals.cursorManager.moveCellCursorTo(
      cellAt(linesOf("o2"), "l2b"),
      "take",
    );
    await runtime.root.data.query!.filter!.set("o2");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
  });

  // The in-memory source tells the emptied child level before the root.
  it("moves to the next parent row when a replacement drops its parent row", () => {
    const { internals, rootSource } = nestedRuntime();
    internals.cursorManager.moveCellCursorTo(
      cellAt(linesOf("o2"), "l2b"),
      "take",
    );
    rootSource.replaceNodes([tree[0], tree[2]]);
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "o3"),
    );
  });

  it("moves a row cursor to the next parent row when a replacement drops its parent row", () => {
    const { internals, rootSource } = nestedRuntime(ROW_PRIMARY_MASTER_DETAIL);
    internals.cursorManager.moveRowCursorTo(
      { path: linesOf("o2"), rowId: makeRowId(linesOf("o2"), "l2b") },
      "take",
    );
    rootSource.replaceNodes([tree[0], tree[2]]);
    expect(internals.cursorManager.currentRowCursor()).toEqual({
      path: root,
      rowId: id("o3"),
    });
  });
});

describe("cursor on a draft that is saved", () => {
  const withDrafts: GridSchema = {
    rootLevel: "orders",
    levels: { orders: level("orders", [], { allowPhantoms: true }) },
  };
  const draftCell = (key: string) => ({
    path: root,
    rowId: makeLevelRowId(root, "phantom", key),
    colId: "note",
  });

  // A writable root level that saves a draft under the key `keyFor`
  // returns, at `atIndex` of its rows. The insert is answered at once, and
  // the refresh after it (`refreshDelay: 0`) lands at once.
  function savingRuntime(keyFor: (draftKey: string) => string, atIndex?: number) {
    let nodes: readonly TreeNode[] = keys("o1", "o2", "o3");
    const runtime = createGridRuntime({
      schema: withDrafts,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: syncGridDataSource({
        rootPath: root,
        level: () => ({
          fetch: () => ({ request: {}, answer: { nodes } }),
          commit: (ops) =>
            ops.map((op) => {
              if (op.kind !== "insert") return { status: "fulfilled" as const };
              const saved = { ...op.node, rowKey: keyFor(op.node.rowKey) };
              const index = atIndex ?? nodes.length;
              nodes = [...nodes.slice(0, index), saved, ...nodes.slice(index)];
              return { status: "fulfilled" as const, value: saved };
            }),
        }),
        canHaveChildRows: () => false,
        refreshDelay: 0,
      }),
    });
    return { runtime, internals: runtimeInternalsFor(runtime) };
  }

  it("follows the draft to a saved row inserted away from it", async () => {
    const { runtime, internals } = savingRuntime((key) => key, 0);
    runtime.root.drafts!.add("d1", { name: "draft" });
    internals.cursorManager.moveCellCursorTo(draftCell("d1"), "take");
    await runtime.root.drafts!.commit("d1");
    expect(runtime.root.data.state().snapshot.nodes.map((n) => n.rowKey)).toEqual(
      ["d1", "o1", "o2", "o3"],
    );
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "d1"),
    );
  });

  it("follows the draft to the key the source returned", async () => {
    const { runtime, internals } = savingRuntime((key) => `srv-${key}`, 1);
    runtime.root.drafts!.add("d1", { name: "draft" });
    internals.cursorManager.moveCellCursorTo(draftCell("d1"), "take");
    await runtime.root.drafts!.commit("d1");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "srv-d1"),
    );
  });
});

describe("cursor on a tree row a refresh hides", () => {
  const tree: GridSchema = {
    rootLevel: "orders",
    levels: {
      orders: {
        ...level("orders"),
        columns: [textColumn("name"), textColumn("parent")],
        tree: { parentKeyField: "parent" },
      },
    },
  };
  const node = (key: string, parent: string | null): TreeNode => ({
    rowKey: key,
    levelName: "orders",
    columns: { name: key, parent },
  });

  it("moves to the collapsed row the refresh put it under", () => {
    let nodes: readonly TreeNode[] = [
      node("p", null),
      node("c", "p"),
      node("a", null),
    ];
    const runtime = createGridRuntime({
      schema: tree,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: syncGridDataSource({
        rootPath: root,
        level: () => ({
          fetch: () => ({ request: {}, answer: { nodes } }),
          parentKeyField: "parent",
        }),
        canHaveChildRows: () => false,
        refreshDelay: 0,
      }),
    });
    const internals = runtimeInternalsFor(runtime);
    runtime.root.tree!.collapse(id("p"));
    expect(runtime.root.displayedRows().rows.map((row) => row.id)).toEqual([
      id("p"),
      id("a"),
    ]);
    internals.cursorManager.moveCellCursorTo(cellAt(root, "a", "name"), "take");
    internals.controllerFor(root).flushEffects();
    nodes = [node("p", null), node("c", "p"), node("a", "p")];
    void runtime.root.data.query!.refetch!();
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "p", "name"),
    );
    expect(
      internals
        .controllerFor(root)
        .effects.getState()
        .map((effect) => effect.type),
    ).not.toContain("focusContainer");
  });
});

describe("cursor rules that stay as they were", () => {
  it("a draft saved under its own key keeps the cursor on the saved row", async () => {
    const schema: GridSchema = {
      rootLevel: "orders",
      levels: { orders: level("orders", [], { allowPhantoms: true }) },
    };
    const { runtime, internals } = memoryRuntime(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      schema,
    );
    runtime.root.drafts!.add("d1", { name: "draft" });
    const draftId = makeLevelRowId(root, "phantom", "d1");
    internals.cursorManager.moveCellCursorTo(
      {
        path: root,
        rowId: draftId,
        colId: "note",
      },
      "take",
    );
    await runtime.root.drafts!.commit("d1");
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "d1"),
    );
  });

  it("a tree collapse still moves the cursor to the nearest displayed ancestor", () => {
    const tree: GridSchema = {
      rootLevel: "orders",
      levels: {
        orders: {
          ...level("orders"),
          columns: [textColumn("name"), textColumn("parent")],
          tree: { parentKeyField: "parent" },
        },
      },
    };
    const node = (key: string, parent: string | null): TreeNode => ({
      rowKey: key,
      levelName: "orders",
      columns: { name: key, parent },
    });
    const runtime = createGridRuntime({
      schema: tree,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema: tree,
        tree: [node("a", null), node("b", "a"), node("c", null)],
        levels: {
          orders: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
    });
    const internals = runtimeInternalsFor(runtime);
    runtime.root.tree!.expand(id("a"));
    internals.cursorManager.moveCellCursorTo(cellAt(root, "b", "name"), "take");
    runtime.root.tree!.collapse(id("a"));
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      cellAt(root, "a", "name"),
    );
  });
});
