// An editor open on a draft is committed before the draft's save starts, and
// a draft that is saving takes edits, as sets queued behind its insert. Bug row 04 of
// the property-testing plan (git history): a click away from a draft with
// its editor open started the save first, so the editor's blur commit wrote
// into a saving draft and threw, and the typed value was not in the insert.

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
  edit: {
    editor: TestEditor,
    startsOn: ["enter" as const, "doubleClick" as const, "type" as const],
  },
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
const root = rootPath("orders");
const dataCell = (key: string, colId = "note") => ({
  rowId: makeRowId(root, key),
  colId,
});
const draftCell = (key: string, colId = "note") => ({
  rowId: makeLevelRowId(root, "phantom", key),
  colId,
});
const key = (name: string) =>
  ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }) as KeyboardEvent;

// A writable source whose inserts wait until the test answers them. The
// server saves an inserted row under a key of its own (`srv-` and the
// draft's key), and answers sets at once; `sets` lists every set it got.
function savingRuntime() {
  let nodes: readonly TreeNode[] = ["o1", "o2", "o3"].map((rowKey) => ({
    rowKey,
    levelName: "orders",
    columns: { name: rowKey, note: `note ${rowKey}` },
  }));
  const inserts: {
    node: TreeNode;
    resolve: () => void;
    reject: (reason: string) => void;
  }[] = [];
  const sets: Extract<CommitOp, { kind: "set" }>[] = [];
  const save = (op: CommitOp): CommitResult => {
    switch (op.kind) {
      case "set":
        sets.push(op);
        nodes = nodes.map((node) =>
          node.rowKey === op.rowKey
            ? { ...node, columns: { ...node.columns, [op.colId]: op.value } }
            : node,
        );
        return { status: "fulfilled", value: {} };
      case "insert": {
        const saved = { ...op.node, rowKey: `srv-${op.node.rowKey}` };
        nodes = [...nodes, saved];
        return { status: "fulfilled", value: saved };
      }
      case "remove":
        nodes = nodes.filter((node) => node.rowKey !== op.rowKey);
        return { status: "fulfilled", value: {} };
    }
  };
  const dataSource = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({ request: {}, answer: { nodes } }),
      commit: (ops) => {
        const insert = ops.find((op) => op.kind === "insert");
        if (!insert) return ops.map(save);
        return new Promise<readonly CommitResult[]>((resolve) => {
          inserts.push({
            node: insert.node,
            resolve: () => resolve(ops.map(save)),
            reject: (reason) =>
              resolve(ops.map(() => ({ status: "rejected", reason }))),
          });
        });
      },
      canAppendRow: () => true,
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    phantomRows: {},
    dataSource,
  });
  const internals = runtimeInternalsFor(runtime);
  const controller = internals.controllerFor(root);
  const draft = (rowKey: string) =>
    runtime.root.drafts!.get().find((row) => row.rowKey === rowKey);
  return { runtime, internals, controller, inserts, sets, draft };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an editor open on a draft when its save starts", () => {
  it("is committed, so a click away saves the value being typed", () => {
    const { runtime, internals, controller, inserts, draft } = savingRuntime();
    runtime.root.drafts!.add("d1", { name: "Cy" });
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...draftCell("d1") },
      "take",
    );
    controller.startEdit(draftCell("d1"), "doubleClick");
    controller.setEditValue("typed");

    // A click on another row moves the cursor before the editor blurs.
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...dataCell("o1") },
      "take",
    );

    expect(controller.getState().editing).toBeNull();
    expect(inserts).toHaveLength(1);
    expect(inserts[0].node.columns).toEqual({ name: "Cy", note: "typed" });
    expect(draft("d1")?.state.kind).toBe("saving");
    // The editor's blur commit that follows finds no open edit.
    expect(() =>
      controller.commitEdit("typed", "stay", "tabular"),
    ).not.toThrow();
  });

  it("is committed when the draft held nothing else, and the draft is saved", () => {
    const { runtime, internals, controller, inserts } = savingRuntime();
    runtime.root.drafts!.add("d1");
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...draftCell("d1") },
      "take",
    );
    controller.startEdit(draftCell("d1"), "type", "x");
    controller.setEditValue("x");

    internals.cursorManager.moveCellCursorTo(
      { path: root, ...dataCell("o1") },
      "take",
    );

    expect(inserts).toHaveLength(1);
    expect(inserts[0].node.columns).toEqual({ note: "x" });
  });

  it("is committed when the host saves the draft itself", () => {
    const { runtime, internals, controller, inserts } = savingRuntime();
    runtime.root.drafts!.add("d1", { name: "Cy" });
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...draftCell("d1") },
      "take",
    );
    controller.startEdit(draftCell("d1"), "doubleClick");
    controller.setEditValue("typed");

    void runtime.root.drafts!.commit("d1").catch(() => {});

    expect(controller.getState().editing).toBeNull();
    expect(inserts[0].node.columns).toEqual({ name: "Cy", note: "typed" });
  });
});

// A draft that is saving takes edits: each is a set queued behind the
// draft's insert, sent once the insert is answered, to the saved row.
describe("a draft that is saving", () => {
  function savingDraft() {
    const setup = savingRuntime();
    setup.runtime.root.drafts!.add("d1", { name: "Cy", note: "n" });
    void setup.runtime.root.drafts!.commit("d1").catch(() => {});
    expect(setup.draft("d1")?.state.kind).toBe("saving");
    setup.internals.cursorManager.moveCellCursorTo({
      path: root,
      ...draftCell("d1"),
    }, "take");
    return setup;
  }

  it("opens an editor, by Enter, typing, a double click or startEdit", () => {
    const { controller } = savingDraft();
    expect(controller.handleKey(key("Enter"), "tabular")).toBe(true);
    expect(controller.getState().editing?.coord).toEqual(draftCell("d1"));
    controller.cancelEdit();
    expect(controller.handleKey(key("x"), "tabular")).toBe(true);
    expect(controller.getState().editing?.coord).toEqual(draftCell("d1"));
    controller.cancelEdit();
    controller.startEdit(draftCell("d1"), "doubleClick");
    expect(controller.getState().editing?.coord).toEqual(draftCell("d1"));
  });

  it("is cleared by Delete, and the clear is sent to the saved row after the insert", async () => {
    const { controller, draft, inserts, sets } = savingDraft();
    expect(controller.handleKey(key("Delete"), "tabular")).toBe(true);
    expect(draft("d1")?.columns.note).toBeNull();
    expect(draft("d1")?.state.kind).toBe("saving");
    expect(sets).toEqual([]);

    inserts[0].resolve();
    await settle();
    expect(sets).toMatchObject([
      { kind: "set", rowKey: "srv-d1", colId: "note", value: null },
    ]);
  });

  it("takes a paste with every other cell", async () => {
    const { runtime, internals, draft, inserts, sets } = savingDraft();
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...dataCell("o3") },
      "take",
    );

    expect(() => runtime.root.pasteCells([["a"], ["b"]], "tabular")).not.toThrow();

    expect(draft("d1")?.columns.note).toBe("b");
    expect(runtime.root.displayedRow(dataCell("o3").rowId)?.columns.note).toBe(
      "a",
    );
    // Writes go out in the order they were made: none before the insert.
    expect(sets).toEqual([]);
    inserts[0].resolve();
    await settle();
    expect(
      sets.map(({ rowKey, colId, value }) => ({ rowKey, colId, value })),
    ).toEqual(
      expect.arrayContaining([
        { rowKey: "o3", colId: "note", value: "a" },
        { rowKey: "srv-d1", colId: "note", value: "b" },
      ]),
    );
    expect(sets).toHaveLength(2);
  });

  it("takes an edit that fills a column range", () => {
    const { runtime, internals, controller, draft } = savingDraft();
    internals.cursorManager.moveCellCursorTo(
      { path: root, ...dataCell("o3") },
      "take",
    );
    internals.cursorManager.setCellRange(
      root, dataCell("o3"), draftCell("d1"),
      "take",
    );
    controller.startEdit(dataCell("o3"), "doubleClick");

    expect(() =>
      controller.commitEdit("filled", "stay", "tabular"),
    ).not.toThrow();

    expect(runtime.root.displayedRow(dataCell("o3").rowId)?.columns.note).toBe(
      "filled",
    );
    expect(draft("d1")?.columns.note).toBe("filled");
  });

  it("is editable once its save fails", async () => {
    const { controller, inserts, draft } = savingDraft();
    inserts[0].reject("offline");
    await settle();
    expect(draft("d1")?.state.kind).toBe("failed");

    controller.startEdit(draftCell("d1"), "doubleClick");
    expect(controller.getState().editing?.coord).toEqual(draftCell("d1"));
  });

  it("leaves the saved row editable once its save lands", async () => {
    const { runtime, internals, controller, inserts } = savingDraft();
    inserts[0].resolve();
    await settle();
    expect(runtime.root.drafts!.get().some((row) => row.rowKey === "d1")).toBe(
      false,
    );
    const saved = dataCell("srv-d1");
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: root,
      ...saved,
    });
    controller.startEdit(saved, "doubleClick");
    expect(controller.getState().editing?.coord).toEqual(saved);
  });

  it("takes a host write, and sends it to the saved row after the insert", async () => {
    const { runtime, inserts, sets, draft } = savingDraft();
    expect(runtime.root.writeCell(draftCell("d1"), "Changed")).toBe(true);
    expect(runtime.root.drafts!.setCell("d1", "name", "Renamed")).toBe(true);
    expect(draft("d1")?.columns).toEqual({ name: "Renamed", note: "Changed" });
    expect(draft("d1")?.state.kind).toBe("saving");
    // The insert that is out carries the values it was sent with.
    expect(inserts[0].node.columns).toEqual({ name: "Cy", note: "n" });

    inserts[0].resolve();
    await settle();
    expect(
      sets.map(({ rowKey, colId, value }) => ({ rowKey, colId, value })),
    ).toEqual([
      { rowKey: "srv-d1", colId: "note", value: "Changed" },
      { rowKey: "srv-d1", colId: "name", value: "Renamed" },
    ]);
    expect(runtime.root.displayedRow(dataCell("srv-d1").rowId)?.columns).toEqual(
      { name: "Renamed", note: "Changed" },
    );
  });
});
