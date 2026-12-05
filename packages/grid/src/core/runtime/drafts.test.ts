// Draft commands and the draft lifecycle around refreshes and refusals
// (bugs 20, 23, 24, 25, 26, 33, 39 and 40 of
// the property-testing plan (git history)).

import { describe, expect, it } from "vitest";
import type {
  AdapterFetch,
  CommitOp,
  CommitResult,
  FetchAnswer,
} from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import {
  childPath,
  makeLevelRowId,
  makeRowId,
  rootPath,
  type GridPath,
} from "../types/identity";
import type {
  PhantomRowsConfig,
  TreeNode,
} from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

const TestEditor = () => null;
const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: {
    editor: TestEditor,
    startsOn: ["enter" as const, "type" as const],
  },
});

const schema = (allowPhantoms: boolean): GridSchema => ({
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [textColumn("name"), textColumn("note")],
      options: allowPhantoms ? { allowPhantoms: true } : {},
      childLevels: [],
    },
  },
});
const items = rootPath("items");
const draftRowId = (rowKey: string) => makeLevelRowId(items, "phantom", rowKey);
const key = (name: string) =>
  ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }) as KeyboardEvent;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Status = "ready" | "refreshing" | "refreshError";
type PhantomRowsMakeRowKey = NonNullable<
  Exclude<PhantomRowsConfig, false>["makeRowKey"]
>;

// A writable level whose load phase the test sets: `setStatus` refetches,
// and the fetch answers at once ("ready"), waits until the test sets
// "ready" again ("refreshing"), or fails ("refreshError"), as a REST
// source's refetch does. Its commits are answered, or refused, at once.
function draftsRuntime(
  options: {
    rows?: number;
    insertsFail?: boolean;
    allowPhantoms?: boolean;
    makeRowKey?: PhantomRowsMakeRowKey;
    // The source saves an insert under the key it was sent with; by default
    // it answers `srv-<key>`.
    keepInsertKeys?: boolean;
  } = {},
) {
  let nodes: readonly TreeNode[] = Array.from(
    { length: options.rows ?? 2 },
    (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { name: `r${i}`, note: "" },
    }),
  );
  let status: Status = "ready";
  let heldFetches: (() => void)[] = [];
  let rowsChanged: ((path: GridPath) => void) | null = null;
  const inserts: TreeNode[] = [];
  const applied: { rowKey: string; colId: string; value: unknown }[] = [];
  const save = (op: CommitOp): CommitResult => {
    switch (op.kind) {
      case "set":
        applied.push({ rowKey: op.rowKey, colId: op.colId, value: op.value });
        nodes = nodes.map((node) =>
          node.rowKey === op.rowKey
            ? { ...node, columns: { ...node.columns, [op.colId]: op.value } }
            : node,
        );
        return { status: "fulfilled", value: {} };
      case "insert": {
        inserts.push(op.node);
        if (options.insertsFail) {
          return { status: "rejected", reason: "insert failed" };
        }
        const saved = options.keepInsertKeys
          ? op.node
          : { ...op.node, rowKey: `srv-${op.node.rowKey}` };
        nodes = [...nodes, saved];
        return { status: "fulfilled", value: saved };
      }
      case "remove":
        nodes = nodes.filter((node) => node.rowKey !== op.rowKey);
        return { status: "fulfilled", value: {} };
    }
  };
  const fetch = (): AdapterFetch => {
    switch (status) {
      case "ready":
        return { request: {}, answer: { nodes } };
      case "refreshing":
        return {
          request: {},
          answer: new Promise<FetchAnswer>((resolve) => {
            heldFetches.push(() => resolve({ nodes }));
          }),
        };
      case "refreshError":
        return { request: {}, answer: Promise.reject(new Error("x")) };
    }
  };
  const dataSource = syncGridDataSource({
    rootPath: items,
    level: () => ({
      fetch,
      commit: (ops) => ops.map(save),
      canAppendRow: () => true,
    }),
    canHaveChildRows: () => false,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = null;
      };
    },
    refreshDelay: 0,
  });
  const runtime = createGridRuntime({
    schema: schema(options.allowPhantoms ?? true),
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    phantomRows: options.makeRowKey ? { makeRowKey: options.makeRowKey } : {},
    dataSource,
  });
  const internals = runtimeInternalsFor(runtime);
  const moved: string[] = [];
  runtime.on("phantomRowKeyMoved", ({ from, to }) =>
    moved.push(`${from}>${to}`),
  );
  return {
    level: runtime.root,
    internals,
    moved,
    controller: internals.controllerFor(items),
    cursor: internals.cursorManager,
    inserts,
    applied,
    draftKeys: () => runtime.root.drafts.get().map((row) => row.rowKey),
    shown: () => runtime.root.displayedRows().rows.map((row) => row.id),
    // Adds `rows` after the loaded rows and tells the grid its rows
    // changed, so a fetch brings them.
    bringRows(rows: readonly TreeNode[]) {
      nodes = [...nodes, ...rows];
      rowsChanged?.(items);
    },
    setStatus(next: Status) {
      status = next;
      if (next === "ready" && heldFetches.length > 0) {
        const held = heldFetches;
        heldFetches = [];
        for (const answer of held) answer();
        return;
      }
      void runtime.root.data.query!.refetch!();
    },
  };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => "saved",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

describe("a refused commit is never shared with a later one (bug 25)", () => {
  it("a draft refused as blank saves once it holds a value", async () => {
    const { level, inserts } = draftsRuntime();
    level.drafts.add("d1");
    expect(await outcome(level.drafts.commit("d1"))).toMatch(/is blank/);
    level.drafts.setCell("d1", "name", "x");
    expect(await outcome(level.drafts.commit("d1"))).toBe("saved");
    expect(inserts.map((node) => node.columns.name)).toEqual(["x"]);
  });

  it("is judged afresh within the same turn", async () => {
    const { level, inserts } = draftsRuntime();
    level.drafts.add("d1");
    const refused = outcome(level.drafts.commit("d1"));
    level.drafts.setCell("d1", "name", "x");
    const saved = outcome(level.drafts.commit("d1"));
    expect(await refused).toMatch(/is blank/);
    expect(await saved).toBe("saved");
    expect(inserts).toHaveLength(1);
  });

  // No write waits for a read: a draft is saved while its level refreshes.
  it("a draft saved while the level refreshes is saved at once", async () => {
    const { level, cursor, inserts, setStatus, shown } = draftsRuntime();
    level.drafts.add("d1", { name: "x" });
    cursor.moveCellCursorTo(
      { path: items, rowId: draftRowId("d1"), colId: "name" },
      "take",
    );
    setStatus("refreshing");
    expect(await outcome(level.drafts.commit("d1"))).toBe("saved");
    expect(inserts.map((node) => node.columns.name)).toEqual(["x"]);
    setStatus("ready");
    await settle();
    expect(shown()).toContain(makeRowId(items, "srv-d1"));
    expect(level.drafts.get().map((row) => row.rowKey)).not.toContain("d1");
  });
});

describe("the host's drafts.setCell writes as typing does (bug 23)", () => {
  it.each<Status>(["refreshing", "refreshError"])(
    "writes a draft while the level is %s",
    async (status) => {
      const { level, setStatus } = draftsRuntime();
      level.drafts.add("d1", { name: "filled" });
      setStatus(status);
      await settle();
      expect(level.drafts.setCell("d1", "note", "from host")).toBe(true);
      expect(level.drafts.get()[0].columns.note).toBe("from host");
    },
  );

  it("still throws for a key no draft has", () => {
    const { level, setStatus } = draftsRuntime();
    setStatus("refreshing");
    expect(() => level.drafts.setCell("nope", "name", "x")).toThrow(
      /no draft with rowKey "nope"/,
    );
  });
});

describe("one blank entry row per level (bug 24)", () => {
  // The keys of the browser repro: ArrowDown off the last row, type, Enter
  // (the insert fails), ArrowUp, Delete, ArrowDown.
  it("leaving a refused draft emptied by Delete keeps it, and lands on the one entry row", async () => {
    const { controller, cursor, draftKeys, level, inserts } = draftsRuntime({
      insertsFail: true,
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [failed] = draftKeys();
    controller.startEdit({ rowId: draftRowId(failed), colId: "name" }, "type", "x");
    controller.setEditValue("x");
    controller.commitEdit("x", "down", "tabular");
    await settle();
    const [, blank] = draftKeys();
    expect(blank).toBeDefined();

    controller.handleKey(key("ArrowUp"), "tabular");
    controller.handleKey(key("Delete"), "tabular");
    expect(draftKeys()).toEqual([failed, blank]);
    controller.handleKey(key("ArrowDown"), "tabular");

    // The refused draft was saved once, so emptying it doesn't discard it:
    // it stays, refused, and sends nothing; the cursor is on the one entry
    // row.
    expect(draftKeys()).toEqual([failed, blank]);
    expect(level.drafts.get()[0].state.kind).toBe("failed");
    expect(inserts).toHaveLength(1);
    expect(cursor.currentCellCursor()?.rowId).toBe(draftRowId(blank));
    // The user discards it.
    level.drafts.remove(failed);
    expect(draftKeys()).toEqual([blank]);
  });

  it("a host write that empties a draft the cursor is not on removes it at once", () => {
    const { level, controller, cursor, draftKeys } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [blank] = draftKeys();
    controller.handleKey(key("ArrowUp"), "tabular");
    level.drafts.add("d1", { name: "x" });
    expect(draftKeys()).toEqual(["d1", blank]);

    level.drafts.setCell("d1", "name", "");

    expect(draftKeys()).toEqual([blank]);
  });

  it("a host write that empties the draft under the cursor waits for the cursor to leave", () => {
    const { level, controller, cursor, draftKeys } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [blank] = draftKeys();
    controller.handleKey(key("ArrowUp"), "tabular");
    level.drafts.add("d1", { name: "x" });
    expect(draftKeys()).toEqual(["d1", blank]);
    cursor.moveCellCursorTo(
      { path: items, rowId: draftRowId("d1"), colId: "name" },
      "take",
    );

    level.drafts.setCell("d1", "name", "");
    expect(draftKeys()).toEqual(["d1", blank]);

    controller.handleKey(key("ArrowDown"), "tabular");
    expect(draftKeys()).toEqual([blank]);
  });

  it("the only blank draft stays when the cursor leaves it", () => {
    const { controller, cursor, draftKeys } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [blank] = draftKeys();
    controller.handleKey(key("ArrowUp"), "tabular");
    expect(draftKeys()).toEqual([blank]);
  });
});

describe("the blank entry row is the level's last append draft (bug 24, ruling 29)", () => {
  it("a discarded draft above a filled one leaves the filled one, and one entry row below it", async () => {
    const { controller, cursor, draftKeys, level } = draftsRuntime({
      insertsFail: true,
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [a] = draftKeys();
    controller.startEdit({ rowId: draftRowId(a), colId: "name" }, "type", "x");
    controller.setEditValue("x");
    controller.commitEdit("x", "down", "tabular");
    await settle();
    const [, b] = draftKeys();
    controller.startEdit({ rowId: draftRowId(b), colId: "name" }, "type", "y");
    controller.setEditValue("y");
    controller.commitEdit("y", "up", "tabular");
    await settle();
    expect(level.drafts.get().map((row) => row.state.kind)).toEqual([
      "failed",
      "failed",
    ]);

    controller.handleKey(key("Delete"), "tabular");
    controller.handleKey(key("ArrowDown"), "tabular");
    // A refused draft was saved once, so emptying it doesn't discard it; the
    // user discards it.
    expect(draftKeys()).toEqual([a, b]);
    level.drafts.remove(a);
    expect(draftKeys()).toEqual([b]);

    controller.handleKey(key("ArrowDown"), "tabular");
    const [, entry] = draftKeys();
    expect(draftKeys()).toEqual([b, entry]);
    controller.handleKey(key("ArrowUp"), "tabular");
    expect(draftKeys()).toEqual([b, entry]);
  });

  it("leaving the entry row keeps it, and a blank draft the host added above it stays", () => {
    const { level, controller, cursor, draftKeys } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [entry] = draftKeys();
    level.drafts.add("h1");
    expect(draftKeys()).toEqual(["h1", entry]);

    controller.handleKey(key("ArrowUp"), "tabular");

    expect(draftKeys()).toEqual(["h1", entry]);
  });

  it("a paste that empties a draft and writes another of its cells writes every cell", () => {
    const { level, controller, cursor, draftKeys, applied } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [entry] = draftKeys();
    controller.handleKey(key("ArrowUp"), "tabular");
    level.drafts.add("d1", { name: "a" });

    level.pasteCells([
      ["r1new", ""],
      ["", "z"],
    ], "tabular");

    expect(draftKeys()).toEqual(["d1", entry]);
    expect(level.drafts.get()[0].columns).toEqual({ name: "", note: "z" });
    expect(applied).toEqual([
      { rowKey: "r1", colId: "name", value: "r1new" },
      { rowKey: "r1", colId: "note", value: "" },
    ]);
  });

  it("a host write that empties a draft keeps it while an editor on it holds text", () => {
    const { level, controller, cursor, draftKeys, internals } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [entry] = draftKeys();
    controller.handleKey(key("ArrowUp"), "tabular");
    level.drafts.add("d1", { name: "a" });
    const editor = internals.controllerFor(items);
    editor.startEdit({ rowId: draftRowId("d1"), colId: "note" }, "type", "q");
    editor.setEditValue("q");

    level.drafts.setCell("d1", "name", "");

    expect(draftKeys()).toEqual(["d1", entry]);
    expect(editor.getState().editing?.pending?.value).toBe("q");
  });
});

describe("a commit while the level refreshes", () => {
  it("saves the value an editor open on the draft holds", async () => {
    const { level, controller, cursor, draftKeys, setStatus, inserts } =
      draftsRuntime({ rows: 0 });
    const [draft] = draftKeys();
    const rowId = draftRowId(draft);
    cursor.moveCellCursorTo({ path: items, rowId, colId: "name" }, "take");
    controller.startEdit({ rowId, colId: "name" }, "type", "typed");
    controller.setEditValue("typed");
    setStatus("refreshing");
    await settle();

    expect(await outcome(level.drafts.commit(draft))).toBe("saved");
    expect(controller.getState().editing).toBeNull();
    expect(inserts.map((node) => node.columns.name)).toEqual(["typed"]);
  });
});

describe("drafts.add needs a level that displays drafts (bug 26)", () => {
  it("throws on a level without allowPhantoms", () => {
    const { level } = draftsRuntime({ allowPhantoms: false });
    expect(() => level.drafts.add("h1", { name: "host-new" })).toThrow(
      /does not set allowPhantoms/,
    );
    expect(level.drafts.get()).toHaveLength(0);
  });
});

describe("a draft never takes a loaded row's key (bug 39)", () => {
  it("drafts.add refuses a loaded row's key and adds nothing", () => {
    const { level, inserts } = draftsRuntime();
    expect(() => level.drafts.add("r1", { name: "copy" })).toThrow(
      /draft rowKey "r1" at path "items" is taken/,
    );
    expect(level.drafts.get()).toHaveLength(0);
    expect(level.displayedRows().rows.map((row) => row.id)).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "r1"),
    ]);
    expect(inserts).toHaveLength(0);
  });

  it("an entry row whose host makeRowKey returns a loaded row's key is refused", () => {
    const { level, controller, cursor } = draftsRuntime({
      makeRowKey: () => "r0",
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    expect(() => controller.handleKey(key("ArrowDown"), "tabular")).toThrow(
      /draft rowKey "r0" at path "items" is taken/,
    );
    expect(level.drafts.get()).toHaveLength(0);
    expect(cursor.currentCellCursor()?.rowId).toBe(makeRowId(items, "r1"));
  });

  it("an entry row whose host makeRowKey returns a key no loaded row holds is made", () => {
    const { level, controller, cursor } = draftsRuntime({
      makeRowKey: () => "new-1",
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(level.drafts.get().map((row) => row.rowKey)).toEqual(["new-1"]);
  });

  it("a host makeRowKey is told which keys are taken", () => {
    const { level, controller, cursor, bringRows } = draftsRuntime({
      makeRowKey: ({ isTaken }) => {
        let index = 0;
        while (isTaken(`r${index}`)) index++;
        return `r${index}`;
      },
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(level.drafts.get().map((row) => row.rowKey)).toEqual(["r2"]);

    // A fetch that brings `r2` moves the entry row to a fresh key, asked
    // for while the draft still holds `r2`.
    bringRows([
      { rowKey: "r2", levelName: "items", columns: { name: "r2", note: "" } },
    ]);
    expect(level.drafts.get().map((row) => row.rowKey)).toEqual(["r3"]);
  });
});

describe("a data row never takes a draft's key (bug 40)", () => {
  const row = (rowKey: string): TreeNode => ({
    rowKey,
    levelName: "items",
    columns: { name: "theirs", note: "" },
  });

  it("createRow refuses a draft's key and sends no insert; the draft's own save still goes through", async () => {
    const { level, inserts, shown } = draftsRuntime({ keepInsertKeys: true });
    level.drafts.add("x", { name: "mine" });
    expect(await outcome(level.createRow(row("x")))).toBe(
      'GridRuntime.createRow: rowKey "x" at path "items" is a draft\'s key.',
    );
    expect(inserts).toHaveLength(0);
    expect(shown()).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "r1"),
      draftRowId("x"),
    ]);

    expect(await outcome(level.drafts.commit("x"))).toBe("saved");
    expect(inserts.map((node) => node.rowKey)).toEqual(["x"]);
    expect(level.drafts.get()).toEqual([]);
    expect(shown()).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "r1"),
      makeRowId(items, "x"),
    ]);
  });

  // A key collision: a draft the grid has not sent, or a blank row, whose
  // key a loaded row holds moves to a fresh key. A sent draft's key in a
  // fetch may be its own save, which the data source judges.
  it("a fetch that brings an unsent draft's key moves it to a fresh key, with its values and the cursor", () => {
    const { level, cursor, shown, bringRows, moved, inserts } =
      draftsRuntime();
    level.drafts.add("x", { name: "mine" });
    cursor.moveCellCursorTo(
      { path: items, rowId: draftRowId("x"), colId: "note" },
      "take",
    );

    bringRows([row("x")]);

    expect(moved).toHaveLength(1);
    const to = moved[0]!.split(">")[1]!;
    expect(moved).toEqual([`x>${to}`]);
    expect(level.drafts.get()).toContainEqual({
      rowKey: to,
      columns: { name: "mine" },
      state: { kind: "editing" },
    });
    expect(level.drafts.get().map((draft) => draft.rowKey)).not.toContain("x");
    // The loaded row the draft hid shows, and the cursor stays on the draft.
    expect(shown()).toContain(makeRowId(items, "x"));
    expect(shown()).toContain(draftRowId(to));
    expect(cursor.currentCellCursor()).toEqual({
      path: items,
      rowId: draftRowId(to),
      colId: "note",
    });
    // The move sent nothing.
    expect(inserts).toEqual([]);
  });

  it("a fetch that brings a blank row's key moves it to a fresh key, with its place and the cursor", () => {
    const { level, controller, cursor, shown, bringRows, moved, inserts } =
      draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "note" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    const [entry] = level.drafts.get().map((draft) => draft.rowKey);
    expect(entry).toBe("draft-1");
    level.drafts.add("y", { name: "other" });
    expect(cursor.currentCellCursor()?.rowId).toBe(draftRowId("draft-1"));

    bringRows([row("draft-1")]);

    expect(level.drafts.get()).toEqual([
      { rowKey: "y", columns: { name: "other" }, state: { kind: "editing" } },
      { rowKey: "draft-2", columns: {}, state: { kind: "editing" } },
    ]);
    expect(shown()).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "r1"),
      makeRowId(items, "draft-1"),
      draftRowId("y"),
      draftRowId("draft-2"),
    ]);
    expect(cursor.currentCellCursor()).toEqual({
      path: items,
      rowId: draftRowId("draft-2"),
      colId: "note",
    });
    // The move sent nothing: leaving the old key saved no draft.
    expect(inserts).toEqual([]);
    expect(moved).toEqual(["draft-1>draft-2"]);
  });

  it("the host follows a moved blank row by its event; its old key is no draft's", () => {
    const { level, controller, cursor, bringRows, moved } = draftsRuntime();
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r1"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    bringRows([row("draft-1")]);

    expect(() => level.drafts.remove("draft-1")).toThrow(
      /no draft with rowKey "draft-1" at path "items"/,
    );
    expect(level.drafts.get().map((draft) => draft.rowKey)).toEqual([
      "draft-2",
    ]);
    const to = moved[0]!.split(">")[1]!;
    expect(to).toBe("draft-2");
    level.drafts.remove(to);
    expect(level.drafts.get().map((draft) => draft.rowKey)).not.toContain(
      "draft-2",
    );
  });

  // A refused insert whose key a fetch shows was made by an attempt after
  // all (`retire.refused-insert`): it leaves as saved, and the row shows.
  it("a refused draft whose key a fetch brings is retired as saved", async () => {
    const { level, bringRows, shown } = draftsRuntime({ insertsFail: true });
    level.drafts.add("x", { name: "mine" });
    expect(await outcome(level.drafts.commit("x"))).toBe("insert failed");
    expect(level.drafts.get()).toEqual([
      {
        rowKey: "x",
        columns: { name: "mine" },
        state: { kind: "failed", reason: "insert failed" },
      },
    ]);
    bringRows([row("x")]);

    expect(level.drafts.get()).toEqual([]);
    expect(shown()).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "r1"),
      makeRowId(items, "x"),
    ]);
  });

  it("a blank entry row whose key a fetch brings stays the entry row under a fresh key", () => {
    const { level, controller, cursor, shown, bringRows } = draftsRuntime({
      rows: 1,
    });
    cursor.moveCellCursorTo(
      { path: items, rowId: makeRowId(items, "r0"), colId: "name" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(level.drafts.get().map((draft) => draft.rowKey)).toEqual([
      "draft-1",
    ]);

    bringRows([row("draft-1")]);

    expect(level.drafts.get()).toEqual([
      { rowKey: "draft-2", columns: {}, state: { kind: "editing" } },
    ]);
    expect(shown()).toEqual([
      makeRowId(items, "r0"),
      makeRowId(items, "draft-1"),
      draftRowId("draft-2"),
    ]);
    expect(cursor.currentCellCursor()?.rowId).toBe(draftRowId("draft-2"));
  });
});

describe("a refresh keeps a blank draft that is being typed into (bug 20)", () => {
  it("keeps the draft, the open editor with its text, and the cursor", async () => {
    const { level, controller, cursor, draftKeys, setStatus } = draftsRuntime({
      rows: 0,
    });
    const [draft] = draftKeys();
    const rowId = draftRowId(draft);
    cursor.moveCellCursorTo({ path: items, rowId, colId: "name" }, "take");
    controller.startEdit({ rowId, colId: "name" }, "type", "typed");
    controller.setEditValue("typed");

    setStatus("refreshing");
    await settle();
    expect(draftKeys()).toEqual([draft]);
    setStatus("ready");
    await settle();

    expect(draftKeys()).toEqual([draft]);
    expect(controller.getState().editing?.pending?.value).toBe("typed");
    expect(cursor.currentCellCursor()?.rowId).toBe(rowId);
    expect(level.displayedRows().rows.map((row) => row.id)).toEqual([rowId]);
  });

  it("a blank draft with no typed text still leaves during the refresh", async () => {
    const { controller, cursor, draftKeys, setStatus } = draftsRuntime({
      rows: 0,
    });
    const [draft] = draftKeys();
    const rowId = draftRowId(draft);
    cursor.moveCellCursorTo({ path: items, rowId, colId: "name" }, "take");
    controller.startEdit({ rowId, colId: "name" }, "enter");

    setStatus("refreshing");
    await settle();

    expect(draftKeys()).toEqual([]);
    expect(controller.getState().editing).toBeNull();
  });
});

describe("a draft saved after its level left (bug 33)", () => {
  // Journals with lines under each. The test sets the root's rows, as a
  // filter would; the lines live in one store that outlives the level, as a
  // server's rows do, and an insert into them waits until the test answers.
  function nestedRuntime() {
    const nestedSchema: GridSchema = {
      rootLevel: "journals",
      levels: {
        journals: {
          name: "journals",
          rowHeaderColumn: "none",
          columns: [textColumn("name")],
          options: {},
          childLevels: ["lines"],
          defaultExpanded: true,
        },
        lines: {
          name: "lines",
          rowHeaderColumn: "none",
          columns: [textColumn("name"), textColumn("note")],
          options: { allowPhantoms: true },
          childLevels: [],
        },
      },
    };
    const journals = rootPath("journals");
    const journal = (rowKey: string): TreeNode => ({
      rowKey,
      levelName: "journals",
      columns: { name: rowKey },
    });
    let journalRows: readonly TreeNode[] = [journal("J1")];
    let rowsChanged: ((path: GridPath) => void) | null = null;
    const stored: TreeNode[] = [];
    // Each insert waits here until the test answers it, with the row the
    // source returns (the row sent, unless the test passes another).
    const pending: {
      readonly node: TreeNode;
      readonly answer: (returned?: TreeNode) => void;
      readonly refuse: () => void;
    }[] = [];
    const commitLines = (ops: readonly CommitOp[]) =>
      new Promise<readonly CommitResult[]>((resolve) => {
        const insert = ops.find((op) => op.kind === "insert");
        if (!insert) {
          resolve(ops.map(() => ({ status: "fulfilled", value: {} })));
          return;
        }
        pending.push({
          node: insert.node,
          answer: (returned = insert.node) => {
            stored.push(returned);
            resolve(ops.map(() => ({ status: "fulfilled", value: returned })));
          },
          refuse: () =>
            resolve(ops.map(() => ({ status: "rejected", reason: "refused" }))),
        });
      });
    const observerErrors: unknown[] = [];
    const dataSource = syncGridDataSource({
      rootPath: journals,
      level: (path) =>
        path === journals
          ? { fetch: () => ({ request: {}, answer: { nodes: journalRows } }) }
          : {
              fetch: () => ({ request: {}, answer: { nodes: stored.slice() } }),
              commit: commitLines,
              canAppendRow: () => true,
            },
      canHaveChildRows: () => true,
      onRowsChanged: (notify) => {
        rowsChanged = notify;
        return () => {
          rowsChanged = null;
        };
      },
      refreshDelay: 0,
    }, { onObserverError: (error) => observerErrors.push(error) });
    const runtime = createGridRuntime({
      schema: nestedSchema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      phantomRows: {},
      dataSource,
      onObserverError: (error) => observerErrors.push(error),
    });
    const events: string[] = [];
    runtime.on("saved", (e) =>
      events.push(`saved ${e.path} ${e.op.kind} ${e.draftKey ?? ""}`),
    );
    runtime.on("failed", (e) =>
      events.push(`failed ${e.path} ${e.op.kind} ${e.mark}: ${e.reason}`),
    );
    return {
      runtime,
      lines: childPath(journals, "J1", "lines"),
      events,
      setJournals(keys: readonly string[]) {
        journalRows = keys.map(journal);
        rowsChanged?.(journals);
      },
      observerErrors,
      sent: () => pending.map((insert) => insert.node),
      answerInsert: (returned?: TreeNode) => pending.shift()!.answer(returned),
      refuseInsert: () => pending.shift()!.refuse(),
    };
  }

  it("settles as saved, reports nothing failed, and shows the row when the level returns", async () => {
    const { runtime, lines, events, setJournals, answerInsert } =
      nestedRuntime();
    const level = runtime.level(lines);
    level.drafts.add("d1", {});
    expect(level.drafts.setCell("d1", "name", "saved line")).toBe(true);
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
      {
        path: lines,
        rowId: makeLevelRowId(lines, "phantom", "d1"),
        colId: "name",
      },
      "take",
    );
    const committed = outcome(level.drafts.commit("d1"));

    setJournals([]);
    expect(runtime.registeredLevels().map((l) => l.path)).not.toContain(lines);
    answerInsert();

    expect(await committed).toBe("saved");
    expect(events).toEqual([`saved ${lines} insert d1`]);

    setJournals(["J1"]);
    const returned = runtime.level(lines);
    expect(returned.displayedRows().rows.map((row) => row.id)).toContain(
      makeRowId(lines, "d1"),
    );
  });

  // The log outlives the level: a draft whose save is out when its level
  // leaves shows, still saving, in the level built again at its path, and
  // its save lands there.
  it("shows a draft whose save is out in the level that came back, and its saved row once answered", async () => {
    const { runtime, lines, events, setJournals, sent, answerInsert } =
      nestedRuntime();
    const before = runtime.level(lines);
    before.drafts.add("d1", {});
    before.drafts.setCell("d1", "name", "first line");
    const first = outcome(before.drafts.commit("d1"));

    setJournals([]);
    setJournals(["J1"]);
    const returned = runtime.level(lines);
    // The level also holds its blank entry row.
    const d1 = () => returned.drafts.get().filter((row) => row.rowKey === "d1");
    expect(d1()).toEqual([
      expect.objectContaining({
        rowKey: "d1",
        columns: { name: "first line" },
        state: { kind: "saving" },
      }),
    ]);
    // The key is the draft's: the host can't add another under it.
    expect(() => returned.drafts.add("d1", {})).toThrow(/taken/);
    expect(sent().map((node) => node.columns.name)).toEqual(["first line"]);

    answerInsert({
      rowKey: "d2",
      levelName: "lines",
      columns: { name: "first line" },
    });
    expect(await first).toBe("saved");
    expect(d1()).toEqual([]);
    expect(returned.displayedRows().rows.map((row) => row.id)).toContain(
      makeRowId(lines, "d2"),
    );
    expect(events).toEqual([`saved ${lines} insert d1`]);
  });

  it("shows a draft whose save is refused after its level left as refused in the level that came back", async () => {
    const { runtime, lines, events, setJournals, refuseInsert } =
      nestedRuntime();
    const before = runtime.level(lines);
    before.drafts.add("d1", {});
    before.drafts.setCell("d1", "name", "first line");
    const first = outcome(before.drafts.commit("d1"));

    setJournals([]);
    setJournals(["J1"]);
    const returned = runtime.level(lines);

    refuseInsert();
    expect(await first).toBe("refused");
    expect(events).toEqual([`failed ${lines} insert rejected: refused`]);
    expect(
      returned.drafts.get().filter((row) => row.rowKey === "d1"),
    ).toEqual([
      expect.objectContaining({
        columns: { name: "first line" },
        state: { kind: "failed", reason: "refused" },
      }),
    ]);
  });

  // The source answers with a row of another level, which breaks the
  // adapter's contract: it is reported, and the draft's save settles as
  // saved, since the server answered.
  it("settles as saved, and reports it, when the source answers with a row of another level", async () => {
    const { runtime, lines, events, observerErrors, answerInsert } =
      nestedRuntime();
    const level = runtime.level(lines);
    level.drafts.add("d1", {});
    level.drafts.setCell("d1", "name", "line");
    const committed = outcome(level.drafts.commit("d1"));

    answerInsert({ rowKey: "d1", levelName: "journals", columns: {} });

    expect(await committed).toBe("saved");
    expect(observerErrors).toHaveLength(1);
    expect(events).toEqual([`saved ${lines} insert d1`]);
  });
});
