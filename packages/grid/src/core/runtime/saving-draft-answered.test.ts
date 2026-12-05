// An editor open on a draft whose save is out, when the insert is answered
// under the draft's own key: the draft is a data row now, and the editor
// goes with it to the saved row, as the cursor does (snapshot causal design,
// "The runtime follows the rename in the same step"). Closing it then is a
// set on that row, not a discarded draft's cancelled edit.
import { it, expect } from "vitest";
import type { CommitResult } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
const TestEditor = () => null;
const col = (id: string) => ({ id, name: id, renderCell: () => null, edit: { editor: TestEditor, startsOn: ["enter" as const, "doubleClick" as const, "type" as const] } });
it("editor on a saving draft when its insert is answered under the same key", async () => {
  const root = rootPath("orders");
  let nodes: TreeNode[] = [{ rowKey: "o1", levelName: "orders", columns: { name: "o1", note: "" } }];
  let release: (() => void) | null = null;
  const ds = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({ request: {}, answer: { nodes } }),
      commit: (ops) => new Promise<readonly CommitResult[]>((resolve) => {
        release = () => resolve(ops.map((op) => {
          if (op.kind === "insert") { nodes = [...nodes, op.node]; return { status: "fulfilled", value: op.node }; }
          if (op.kind === "set") { nodes = nodes.map((n) => n.rowKey === op.rowKey ? { ...n, columns: { ...n.columns, [op.colId]: op.value } } : n); }
          return { status: "fulfilled", value: {} };
        }));
      }),
      canAppendRow: () => true,
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
  });
  const runtime = createGridRuntime({ schema: { rootLevel: "orders", levels: { orders: { name: "orders", rowHeaderColumn: "none", columns: [col("name"), col("note")], options: { allowPhantoms: true }, childLevels: [] } } }, interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION, phantomRows: {}, dataSource: ds });
  const internals = runtimeInternalsFor(runtime);
  const controller = internals.controllerFor(root);
  runtime.root.drafts!.add("d1", { name: "Cy" });
  void runtime.root.drafts!.commit("d1");
  internals.cursorManager.moveCellCursorTo({ path: root, rowId: makeLevelRowId(root, "phantom", "d1"), colId: "note" }, "take");
  controller.startEdit({ rowId: makeLevelRowId(root, "phantom", "d1"), colId: "note" }, "type", "o");
  controller.setEditValue("otjt");
  release!();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(controller.getState().editing?.coord).toEqual({ rowId: makeRowId(root, "d1"), colId: "note" });
  expect(controller.getState().editing?.pending).toEqual({ value: "otjt" });
  expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(makeRowId(root, "d1"));
  controller.commitEdit("otjt", "stay", "tabular");
  // The set goes out after the insert's answer, and the server keeps it.
  release!();
  await new Promise((r) => setTimeout(r, 0));
  expect(runtime.root.data.state().snapshot.nodes.map((n) => [n.rowKey, n.columns.note])).toEqual([
    ["o1", ""],
    ["d1", "otjt"],
  ]);
  expect(nodes.find((n) => n.rowKey === "d1")?.columns.note).toBe("otjt");
});
