import { describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "../runtime/runtime";
import { inMemoryLevelSource } from "../data-sources/memory/in-memory-level-source";
import type { GridDataSource } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  childPath,
  decomposePath,
  makeRowId,
  rootPath,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema, LevelSchema } from "../types/schema";
import { bindGridGeometry, type LevelChromeContext } from "./runtime-geometry";
import type { GeometryChange, LevelChrome } from "./types";

const nameColumn = {
  id: "name",
  name: "Name",
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
};

function ordersSchema(overrides: Partial<LevelSchema> = {}): GridSchema {
  const orders: LevelSchema = {
    name: "orders",
    rowHeaderColumn: "none",
    columns: [nameColumn],
    options: {},
    childLevels: ["lines"],
    ...overrides,
  };
  const lines: LevelSchema = {
    name: "lines",
    rowHeaderColumn: "none",
    columns: [nameColumn],
    options: {},
    childLevels: [],
  };
  return { rootLevel: "orders", levels: { orders, lines } };
}

const order = (key: string, name = key): TreeNode => ({
  rowKey: key,
  levelName: "orders",
  columns: { name },
});

// A root level the test republishes, as a sort, a filter, an insert, a
// removal or a refetch would: the adapter says the rows changed, and the
// grid fetches them again. Each order has two lines.
function ordersRig(initial: readonly TreeNode[]) {
  let current = initial;
  let rowsChanged: ((path: GridPath) => void) | undefined;
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: root,
    level: (path) => {
      if (path === root) {
        return { fetch: () => ({ request: {}, answer: { nodes: current } }) };
      }
      const parentRowKey = decomposePath(path).edges.at(-1)!.rowKey;
      const lines = ["1", "2"].map((n) => ({
        rowKey: `${parentRowKey}-${n}`,
        levelName: "lines",
        columns: { name: `${parentRowKey} line ${n}` },
      }));
      return { fetch: () => ({ request: {}, answer: { nodes: lines } }) };
    },
    canHaveChildRows: () => true,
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
      rowsChanged?.(root);
    },
  };
}

const root = rootPath("orders");
const linesOf = (key: string) => childPath(root, key, "lines");
const oid = (key: string) => makeRowId(root, key);

// Chrome: 0 for the root, a 20px header for a nested level.
const chrome = ({ isRoot }: LevelChromeContext): LevelChrome => ({
  beforeRows: isRoot ? 0 : 20,
  afterRows: 0,
});

function setup(
  nodes: readonly TreeNode[] = [order("o1"), order("o2"), order("o3")],
  schema = ordersSchema(),
) {
  const rig = ordersRig(nodes);
  const runtime = createGridRuntime({ schema, dataSource: rig.dataSource });
  const bound = bindGridGeometry(runtime, {
    rowHeight: 30,
    textMeasurer: { measure: (text) => text.length * 6 },
    levelChrome: chrome,
    levelColumns: ({ schema: level }) => ({
      columns: level.columns.map((column) => ({
        colId: column.id,
        width: {
          kind: "content" as const,
          rule: {
            format: (value: unknown) => String(value ?? ""),
            paddingPx: 0,
            minPx: 0,
            maxPx: Infinity,
          },
        },
      })),
      frozenCount: 0,
    }),
  });
  const changes: GeometryChange[] = [];
  bound.geometry.subscribe((change) => changes.push(change));
  const keys = (path: GridPath = root) =>
    bound.geometry
      .levelRows(path)!
      .rows()
      .map((row) => row.id);
  return { rig, runtime, bound, geometry: bound.geometry, changes, keys };
}

describe("geometry bound to a runtime", () => {
  it("holds the root level's rows", () => {
    const { geometry, keys } = setup();
    expect(keys()).toEqual([oid("o1"), oid("o2"), oid("o3")]);
    expect(geometry.totalHeight()).toBe(90);
  });

  it("follows a sort, keeping measured heights by row", () => {
    const { rig, geometry, keys } = setup();
    geometry.setRowHeight(root, oid("o1"), 50);
    rig.publish([order("o3"), order("o2"), order("o1")]);
    expect(keys()).toEqual([oid("o3"), oid("o2"), oid("o1")]);
    expect(geometry.rowPlacement(root, oid("o1"))).toMatchObject({ top: 60, height: 50 });
  });

  it("follows a filter, an insert and a removal", () => {
    const { rig, geometry, keys } = setup();
    rig.publish([order("o1"), order("o3")]);
    expect(keys()).toEqual([oid("o1"), oid("o3")]);
    rig.publish([order("o0"), order("o1"), order("o3")]);
    expect(geometry.rowPlacement(root, oid("o3"))!.top).toBe(60);
    rig.publish([order("o3")]);
    expect(geometry.totalHeight()).toBe(30);
  });

  it("adds an expanded row's child levels to its slot", () => {
    const { runtime, geometry } = setup();
    runtime.root.childLevels!.expand(oid("o1"));
    expect(geometry.childLevelsOf(root, oid("o1"))).toEqual([linesOf("o1")]);
    // lines: 20 header + 2 rows.
    expect(geometry.rowPlacement(root, oid("o1"))!.childLevelsHeight).toBe(80);
    expect(geometry.rowTop({ path: root, rowId: oid("o2") })).toBe(110);
    expect(
      geometry.rowTop({ path: linesOf("o1"), rowId: makeRowId(linesOf("o1"), "o1-2") }),
    ).toBe(80);
    runtime.root.childLevels!.collapse(oid("o1"));
    expect(geometry.totalHeight()).toBe(90);
    // Collapse keeps the child registration; expanding again reuses it.
    runtime.root.childLevels!.expand(oid("o1"));
    expect(geometry.totalHeight()).toBe(170);
  });

  it("expands every row when the level starts expanded", () => {
    const { geometry } = setup(undefined, ordersSchema({ defaultExpanded: true }));
    expect(geometry.totalHeight()).toBe(3 * (30 + 80));
  });

  it("expands every row at once, each block complete (registry syncs parents only)", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => order(`o${i}`));
    const { runtime, geometry } = setup(nodes);
    runtime.root.childLevels!.expandAll();
    expect(geometry.totalHeight()).toBe(300 * (30 + 80));
    runtime.root.childLevels!.collapse(oid("o7"));
    expect(geometry.totalHeight()).toBe(300 * (30 + 80) - 80);
  });

  it("releases the child levels of a row that leaves", () => {
    const { rig, runtime, geometry } = setup();
    runtime.root.childLevels!.expand(oid("o1"));
    rig.publish([order("o2"), order("o3")]);
    expect(geometry.hasLevel(linesOf("o1"))).toBe(false);
    expect(geometry.totalHeight()).toBe(60);
  });

  it("keeps the view steady when a row above the anchor expands", () => {
    const { runtime, geometry, changes } = setup();
    geometry.setScrollAnchor({ path: root, rowId: oid("o3") });
    runtime.root.childLevels!.expand(oid("o1"));
    const shifts = changes.map((change) => change.anchorShift?.delta ?? 0);
    expect(shifts.reduce((a, b) => a + b, 0)).toBe(80);
  });

  it("recomputes a content width after a write to that column", () => {
    const { rig, geometry, changes } = setup();
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(12);
    rig.publish([order("o1"), order("o2", "a much longer name"), order("o3")]);
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(18 * 6);
    expect(changes.at(-1)!.columnsChangedAt.has(root)).toBe(true);
  });

  it("holds measured chrome until the level's chrome changes kind", () => {
    const { rig, bound, geometry } = setup();
    bound.measureLevelChrome(root, { beforeRows: 44, afterRows: 0 });
    rig.publish([order("o1")]);
    expect(geometry.levelChrome(root).beforeRows).toBe(44);
    rig.publish([]);
    // Empty now: back to the estimate until the renderer measures again.
    expect(geometry.levelChrome(root).beforeRows).toBe(0);
  });

  it("treats a tree level's rows as one list", () => {
    const accounts: LevelSchema = {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [nameColumn, { ...nameColumn, id: "parent_id" }],
      options: {},
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
    };
    const node = (key: string, parent: string | null): TreeNode => ({
      rowKey: key,
      levelName: "orders",
      columns: { name: key, parent_id: parent },
    });
    const { runtime, geometry, keys } = setup(
      [node("a", null), node("a1", "a"), node("a2", "a"), node("b", null)],
      { rootLevel: "orders", levels: { orders: accounts } },
    );
    expect(keys()).toEqual(["a", "a1", "a2", "b"].map(oid));
    geometry.setScrollAnchor({ path: root, rowId: oid("b") });
    runtimeInternalsFor(runtime).displayedTreeExpansion.collapse(root, oid("a"));
    expect(keys()).toEqual([oid("a"), oid("b")]);
    expect(geometry.rowTop({ path: root, rowId: oid("b") })).toBe(30);
  });

  it("stops following the runtime once disposed", () => {
    const { rig, bound, geometry } = setup();
    bound.dispose();
    rig.publish([order("o1")]);
    expect(geometry.totalHeight()).toBe(90);
  });
});

// A sort or a filter keeps the scroll offset, as a grid without
// virtualization does; only changes in place (expand, insert, remove, load,
// measurement) move the anchor (r3-review finding 2, orchestrator ruling).
describe("anchoring across a sort or a filter", () => {
  function sortable() {
    const column = {
      ...nameColumn,
      compare: (a: unknown, b: unknown) => String(a).localeCompare(String(b)),
    };
    const schema: GridSchema = {
      rootLevel: "orders",
      levels: {
        orders: {
          name: "orders",
          rowHeaderColumn: "none",
          columns: [column],
          options: {},
          childLevels: [],
        },
      },
    };
    const source = inMemoryLevelSource<string>({
      columns: [column],
      initialNodes: ["a", "b", "c", "d", "e"].map((k) => order(k)),
      sortMode: "client",
      filterMode: "client",
      compileFilter: (filter) =>
        filter === undefined ? undefined : (columns) => String(columns.name).includes(filter),
      paginationMode: "none",
    });
    const dataSource: GridDataSource = {
      rootSource: () => source,
      resolveChild: () => {
        throw new Error("no child levels");
      },
      canHaveChildRows: () => false,
      dispose: () => {},
    };
    const runtime = createGridRuntime({ schema, dataSource });
    const bound = bindGridGeometry(runtime, {
      rowHeight: 30,
      textMeasurer: { measure: (text) => text.length * 6 },
    });
    const changes: GeometryChange[] = [];
    bound.geometry.subscribe((change) => changes.push(change));
    return { runtime, geometry: bound.geometry, changes };
  }

  it("reports no anchor shift for a sort", async () => {
    const { runtime, geometry, changes } = sortable();
    geometry.setScrollAnchor({ path: root, rowId: oid("a") });
    await runtime.root.data.query!.sort!.set([{ colId: "name", direction: "desc" }]);
    expect(geometry.rowPlacement(root, oid("a"))!.top).toBe(120);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((c) => c.anchorShift === null)).toBe(true);
  });

  it("reports no anchor shift for a filter", async () => {
    const { runtime, geometry, changes } = sortable();
    geometry.setScrollAnchor({ path: root, rowId: oid("d") });
    await runtime.root.data.query!.filter!.set("d");
    expect(geometry.levelRows(root)!.rowCount()).toBe(1);
    expect(changes.every((c) => c.anchorShift === null)).toBe(true);
  });

  it("still reports a shift for an expand above the anchor", () => {
    const { runtime, geometry, changes } = setup();
    geometry.setScrollAnchor({ path: root, rowId: oid("o3") });
    runtime.root.childLevels!.expand(oid("o1"));
    expect(changes.some((c) => (c.anchorShift?.delta ?? 0) > 0)).toBe(true);
  });
});
