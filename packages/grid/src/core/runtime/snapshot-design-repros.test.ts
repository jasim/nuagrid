// Repros written for the build of the sync design (core/sync/DESIGN.md).
// Each failed on a4b79cdc. R3 and R4 and a commit
// that fails after the server applied it are in sync/driver.test.ts.

import { afterEach, describe, expect, it } from "vitest";
import type { CommitOp, CommitResult } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeRowId, rootPath, type GridPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { setDefaultRowKeyFactory } from "./row-keys";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

const TestEditor = () => null;
const col = (id: string) => ({
  id,
  name: id,
  renderCell: () => null,
  edit: { editor: TestEditor, startsOn: ["enter" as const, "doubleClick" as const, "type" as const] },
});
const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [col("name")],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};
const root = rootPath("orders");
const node = (rowKey: string, name = rowKey): TreeNode => ({ rowKey, levelName: "orders", columns: { name } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A server whose rows the test changes, telling the grid as another client
// or a host query outside `level.data.query` would.
function serverRuntime() {
  let rows: TreeNode[] = ["a", "b", "c"].map((k) => node(k));
  const commits: (readonly CommitOp[])[] = [];
  let notify: ((path: GridPath) => void) | null = null;
  const dataSource = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({ request: {}, answer: { nodes: rows } }),
      commit: (ops): readonly CommitResult[] => {
        commits.push(ops);
        return ops.map(() => ({ status: "fulfilled", value: {} }));
      },
      canAppendRow: () => true,
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
    onRowsChanged: (fn) => {
      notify = fn;
      return () => {
        notify = null;
      };
    },
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    phantomRows: {},
    dataSource,
  });
  return {
    runtime,
    internals: runtimeInternalsFor(runtime),
    commits,
    changeRows(next: TreeNode[]) {
      rows = next;
      notify?.(root);
    },
  };
}

afterEach(() => {
  setDefaultRowKeyFactory(null);
});

describe("an edit on a row that leaves the view is saved", () => {
  it("when a change outside the grid's own query drops the row", async () => {
    const { runtime, internals, commits, changeRows } = serverRuntime();
    await settle();
    const controller = internals.controllerFor(root);
    const cell = { rowId: makeRowId(root, "b"), colId: "name" };
    internals.cursorManager.moveCellCursorTo({ path: root, ...cell }, "take");
    controller.startEdit(cell, "type", "x");
    controller.setEditValue("bee");
    // The host's own query, or another client, takes b away.
    changeRows([node("a"), node("c")]);
    await settle();
    expect(controller.getState().editing).toBeNull();
    expect(commits.flat()).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "b", colId: "name", value: "bee" }),
    ]);
    expect(runtime.root.data.state().snapshot.nodes.map((n) => n.rowKey)).toEqual(["a", "c"]);
  });

  it("but not when the grid's own remove took the row", async () => {
    const { runtime, internals, commits } = serverRuntime();
    await settle();
    const controller = internals.controllerFor(root);
    const cell = { rowId: makeRowId(root, "b"), colId: "name" };
    internals.cursorManager.moveCellCursorTo({ path: root, ...cell }, "take");
    controller.startEdit(cell, "type", "x");
    controller.setEditValue("bee");
    await runtime.root.removeRow("b");
    expect(controller.getState().editing).toBeNull();
    expect(commits.flat()).toEqual([{ kind: "remove", rowKey: "b" }]);
  });
});

describe("the default draft key", () => {
  it("is unique across clients: two grids' first drafts get different keys", async () => {
    setDefaultRowKeyFactory(null);
    const keys: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { runtime, internals } = serverRuntime();
      await settle();
      const target = internals.phantomBoundaryCellTarget(root, "name");
      expect(target).not.toBeNull();
      keys.push(runtime.root.drafts!.get().at(-1)!.rowKey);
    }
    expect(keys[0]).not.toBe(keys[1]);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
