// The blank entry row is always the last row of its level (owner ruling 29,
// open question H6 of the property-testing plan (git history)). A draft the
// host adds goes just above it, so ArrowDown or Tab off the last filled draft
// moves down to the blank row instead of jumping up to it.

import { describe, expect, it } from "vitest";
import type { CommitOp, CommitResult } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

const TestEditor = () => null;
const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: TestEditor, startsOn: ["enter" as const] },
});

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [textColumn("name"), textColumn("note")],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};
// The same level as a tree whose rows name their parent in `parent`.
const treeSchema: GridSchema = {
  ...schema,
  levels: {
    orders: {
      ...schema.levels.orders,
      columns: [...schema.levels.orders.columns, textColumn("parent")],
      tree: { parentKeyField: "parent" },
    },
  },
};
const root = rootPath("orders");
const draftRowId = (key: string) => makeLevelRowId(root, "phantom", key);
const key = (name: string) =>
  ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }) as KeyboardEvent;

// A writable source whose commits wait until the test answers them, like a
// REST source with latency. The server saves an inserted row under a key of
// its own (`srv-` and the draft's key), and a fetch shows the saved rows.
function draftsRuntime(levelSchema: GridSchema = schema) {
  let nodes: readonly TreeNode[] = ["o1", "o2"].map((rowKey) => ({
    rowKey,
    levelName: "orders",
    columns: { name: rowKey, note: "" },
  }));
  const inserts: { node: TreeNode; resolve: () => void }[] = [];
  const save = (op: CommitOp): CommitResult => {
    if (op.kind !== "insert") return { status: "fulfilled", value: {} };
    const saved = { ...op.node, rowKey: `srv-${op.node.rowKey}` };
    nodes = [...nodes, saved];
    return { status: "fulfilled", value: saved };
  };
  const dataSource = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({ request: {}, answer: { nodes } }),
      commit: (ops) =>
        new Promise<readonly CommitResult[]>((resolve) => {
          const answer = () => resolve(ops.map(save));
          for (const op of ops) {
            if (op.kind === "insert") inserts.push({ node: op.node, resolve: answer });
          }
          if (!ops.some((op) => op.kind === "insert")) answer();
        }),
      canAppendRow: () => true,
      ...(levelSchema.levels.orders.tree ? { parentKeyField: "parent" } : {}),
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
  });
  const runtime = createGridRuntime({
    schema: levelSchema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    phantomRows: {},
    dataSource,
  });
  const internals = runtimeInternalsFor(runtime);
  const controller = internals.controllerFor(root);
  const draftKeys = () => runtime.root.drafts!.get().map((row) => row.rowKey);
  const rowOrder = () =>
    internals.displayedRowsFor(root).rows.map((row) => row.id);
  const cursorRow = () => internals.cursorManager.currentCellCursor()?.rowId;
  // The grid's own blank entry row, made by moving down off the last data row.
  function openBlankEntryRow(): string {
    internals.cursorManager.moveCellCursorTo(
      { path: root, rowId: makeRowId(root, "o2"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [blank] = draftKeys();
    expect(cursorRow()).toBe(draftRowId(blank));
    return blank;
  }
  return {
    runtime,
    internals,
    controller,
    inserts,
    draftKeys,
    rowOrder,
    cursorRow,
    openBlankEntryRow,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the blank entry row stays the last row of its level", () => {
  it("a filled draft the host adds goes just above the blank entry row", () => {
    const { runtime, draftKeys, rowOrder, openBlankEntryRow } = draftsRuntime();
    const blank = openBlankEntryRow();
    runtime.root.drafts!.add("h1", { name: "Host" });
    runtime.root.drafts!.add("h2", { name: "Host 2" });
    expect(draftKeys()).toEqual(["h1", "h2", blank]);
    expect(rowOrder().slice(-3)).toEqual([
      draftRowId("h1"),
      draftRowId("h2"),
      draftRowId(blank),
    ]);
  });

  it("ArrowDown from the filled draft moves down to the blank row and saves it", async () => {
    const {
      runtime,
      internals,
      controller,
      inserts,
      cursorRow,
      rowOrder,
      openBlankEntryRow,
    } = draftsRuntime();
    const blank = openBlankEntryRow();
    runtime.root.drafts!.add("h1", { name: "Host" });
    internals.cursorManager.moveCellCursorTo(
      { path: root, rowId: draftRowId("h1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(cursorRow()).toBe(draftRowId(blank));
    const order = rowOrder();
    expect(order.indexOf(draftRowId(blank))).toBeGreaterThan(
      order.indexOf(draftRowId("h1")),
    );
    // Leaving the filled draft saved it; the saved row joins the data rows
    // and the cursor stays on the blank row, still the last row.
    expect(inserts).toHaveLength(1);
    inserts[0].resolve();
    await settle();
    expect(cursorRow()).toBe(draftRowId(blank));
    expect(rowOrder().at(-1)).toBe(draftRowId(blank));
  });

  it("Tab from the last cell of the filled draft moves down to the blank row", () => {
    const {
      runtime,
      internals,
      controller,
      cursorRow,
      rowOrder,
      openBlankEntryRow,
    } = draftsRuntime();
    const blank = openBlankEntryRow();
    runtime.root.drafts!.add("h1", { name: "Host" });
    internals.cursorManager.moveCellCursorTo(
      { path: root, rowId: draftRowId("h1"), colId: "note" },
      "take",
    );
    const before = rowOrder();
    controller.handleKey(key("Tab"), "tabular");
    // Down, in the order the rows had before the key.
    expect(before.indexOf(draftRowId(blank))).toBe(
      before.indexOf(draftRowId("h1")) + 1,
    );
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: root,
      rowId: draftRowId(blank),
      colId: "name",
    });
    expect(cursorRow()).toBe(draftRowId(blank));
  });

  it("a blank draft the host adds also goes above the blank entry row, which is still reused", () => {
    const {
      runtime,
      internals,
      controller,
      draftKeys,
      cursorRow,
      openBlankEntryRow,
    } = draftsRuntime();
    const blank = openBlankEntryRow();
    runtime.root.drafts!.add("h1", {});
    expect(draftKeys()).toEqual(["h1", blank]);
    // Moving past the end from the blank entry row neither moves up to the
    // host's blank draft nor makes another one.
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(cursorRow()).toBe(draftRowId(blank));
    expect(draftKeys()).toEqual(["h1", blank]);
  });

  it("a blank draft above the last row is not reused when moving past the end", () => {
    const { runtime, controller, draftKeys, cursorRow, openBlankEntryRow } =
      draftsRuntime();
    const entry = openBlankEntryRow();
    // A blank draft the host adds goes above the entry row and stays there.
    runtime.root.drafts!.add("h1");
    expect(draftKeys()).toEqual(["h1", entry]);
    // Filling the entry row leaves the blank host draft above the last row.
    runtime.root.drafts!.setCell(entry, "name", "Typed");
    controller.handleKey(key("ArrowDown"), "tabular");
    const keys = draftKeys();
    expect(keys.slice(0, 2)).toEqual(["h1", entry]);
    expect(keys).toHaveLength(3);
    expect(cursorRow()).toBe(draftRowId(keys[2]));
  });

  it("a host write that empties a draft above the last row, with the cursor elsewhere, removes it", () => {
    const { runtime, draftKeys } = draftsRuntime();
    // No blank entry row yet: the host's filled drafts are appended in order.
    runtime.root.drafts!.add("h1", { name: "Host" });
    runtime.root.drafts!.add("h2", { name: "Host 2" });
    // The entry row is the level's last draft; an emptied draft above it goes.
    runtime.root.drafts!.setCell("h1", "name", "");
    expect(draftKeys()).toEqual(["h2"]);
  });

  // A draft under a row that is gone isn't shown (snapshot causal design,
  // "In a tree level a row shows only under rows that show"): its insert
  // stays in the log.
  it("a child draft goes under its parent, and one whose parent is not shown is not shown", () => {
    const { runtime, draftKeys, rowOrder, openBlankEntryRow } =
      draftsRuntime(treeSchema);
    const blank = openBlankEntryRow();
    runtime.root.drafts!.add("kid", { name: "Kid", parent: "o1" });
    runtime.root.drafts!.add("orphan", { name: "Orphan", parent: "gone" });
    expect(draftKeys()).toEqual(["kid", blank]);
    expect(rowOrder()).toEqual([
      makeRowId(root, "o1"),
      draftRowId("kid"),
      makeRowId(root, "o2"),
      draftRowId(blank),
    ]);
  });
});
