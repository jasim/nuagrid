// `childLevels.shown()` reads which rows a level displays and in what order,
// never their contents. A cell write keeps both, so it must neither wake a
// `subscribeShown` listener nor recompute the map. The recompute is counted
// through the schema topology, which the map's computation asks for each
// candidate row's child levels.

import { afterEach, describe, expect, it, vi } from "vitest";

const topologyReads = vi.hoisted(() => ({ childLevelsOf: 0 }));

vi.mock("../schema/schema-topology", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../schema/schema-topology")>();
  return {
    ...actual,
    buildSchemaTopology: (
      ...args: Parameters<typeof actual.buildSchemaTopology>
    ) => {
      const topology = actual.buildSchemaTopology(...args);
      return {
        ...topology,
        childLevelsOf: (name: string) => {
          topologyReads.childLevelsOf += 1;
          return topology.childLevelsOf(name);
        },
      };
    },
  };
});

import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { makeRowId, rootPath } from "../types/identity";
import { createGridRuntime } from "./runtime";

const text = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
});

// Every row starts expanded, so `shown()` considers every displayed row.
const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [text("n")],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [text("n")],
      options: {},
      childLevels: [],
    },
  },
};

const ROWS = 200;
const tree: TreeNode[] = Array.from({ length: ROWS }, (_, i) => ({
  rowKey: `o${i}`,
  levelName: "orders",
  columns: { n: i },
}));

afterEach(() => {
  topologyReads.childLevelsOf = 0;
});

function setup() {
  const dataSource = inMemoryGridDataSource({
    schema,
    tree,
    levels: {
      orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
    },
  });
  // No order has lines, so no row registers child levels: the topology is
  // asked only by the map's computation.
  return createGridRuntime({
    schema,
    dataSource: { ...dataSource, canHaveChildRows: () => false },
  });
}

describe("childLevels.shown after a cell write", () => {
  it("keeps its identity without recomputing or waking subscribeShown", () => {
    const runtime = setup();
    const childLevels = runtime.root.childLevels!;
    const shown = childLevels.shown();
    let woken = 0;
    childLevels.subscribeShown(() => {
      woken += 1;
    });
    const rows = runtime.root.displayedRows();

    topologyReads.childLevelsOf = 0;
    runtime.root.writeCell({ rowId: makeRowId(rootPath("orders"), "o7"), colId: "n" }, 70);

    expect(runtime.root.displayedRows()).not.toBe(rows);
    expect(childLevels.shown()).toBe(shown);
    expect(woken).toBe(0);
    expect(topologyReads.childLevelsOf).toBe(0);
  });

  it("recomputes when the rows change", async () => {
    const runtime = setup();
    const childLevels = runtime.root.childLevels!;
    childLevels.shown();
    topologyReads.childLevelsOf = 0;
    await runtime.root.removeRow("o3");
    childLevels.shown();
    expect(topologyReads.childLevelsOf).toBe(ROWS - 1);
  });
});
