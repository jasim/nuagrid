// The in-memory grid source keeps a child level's writes for its lifetime,
// whatever filters do (owner ruling; bug-table row "New (found fixing 02)" of
// the property-testing plan (git history)). A client filter that hides a
// parent row makes the runtime drop that row's child levels; clearing the
// filter resolves them again. They used to be built from the parent's seed
// `children` again, so writes, inserts and deletes made there were lost.

import { describe, expect, it } from "vitest";
import type { InMemoryLevelSource } from "./in-memory-level-source";
import type { GridDataSource } from "../types";
import { inMemoryGridDataSource } from "./in-memory-grid-source";
import {
  createGridRuntime,
  runtimeInternalsFor,
  type GridRuntime,
} from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
} from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema, LevelSchema } from "../../types/schema";

const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: () => null, startsOn: ["enter" as const] },
});

function level(name: string, childLevels: string[] = []): LevelSchema {
  return {
    name,
    rowHeaderColumn: "none",
    columns: [textColumn("name")],
    options: {},
    childLevels,
  };
}

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: level("orders", ["lines"]),
    lines: level("lines", ["notes"]),
    notes: level("notes"),
  },
};

const orders = rootPath("orders");
const linesOf = (order: string) => childPath(orders, order, "lines");
const notesOf = (order: string, line: string) =>
  childPath(linesOf(order), line, "notes");

const note = (key: string): TreeNode => ({
  rowKey: key,
  levelName: "notes",
  columns: { name: key },
});
const line = (key: string): TreeNode => ({
  rowKey: key,
  levelName: "lines",
  columns: { name: key },
  children: { notes: [note(`${key}-n`)] },
});
const order = (key: string): TreeNode => ({
  rowKey: key,
  levelName: "orders",
  columns: { name: key },
  children: { lines: [line(`${key}-1`), line(`${key}-2`)] },
});

// The filter is an order key to hide.
const hideOrder = (hidden: string | undefined) =>
  hidden === undefined
    ? undefined
    : (columns: Readonly<Record<string, unknown>>) => columns.name !== hidden;

type RuntimeListeners = Parameters<typeof createGridRuntime>[0]["on"];

function ordersRuntime(
  on?: RuntimeListeners,
  dataSource: GridDataSource = ordersSource(),
): GridRuntime {
  return createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    ...(on ? { on } : {}),
    dataSource,
  });
}

function ordersSource(
  onObserverError?: (error: unknown) => void,
): GridDataSource {
  const none = {
    sortMode: "none",
    filterMode: "none",
    paginationMode: "none",
    ...(onObserverError ? { onObserverError } : {}),
  } as const;
  return inMemoryGridDataSource<string>({
    schema,
    tree: ["o1", "o2", "o3"].map(order),
    levels: {
      orders: {
        sortMode: "none",
        filterMode: "client",
        paginationMode: "none",
        compileFilter: hideOrder,
      },
      lines: none,
      notes: none,
    },
  });
}

function expand(runtime: GridRuntime, path: GridPath, rowKey: string) {
  runtime.level(path).childLevels!.expand(makeRowId(path, rowKey));
}

function names(runtime: GridRuntime, path: GridPath) {
  return runtime
    .level(path)
    .displayedRows()
    .rows.filter((row) => row.kind === "data")
    .map((row) => row.columns.name);
}

async function hideAndShow(runtime: GridRuntime, key: string) {
  await runtime.root.data.query!.filter!.set(key);
  expect(names(runtime, orders)).not.toContain(key);
  await runtime.root.data.query!.filter!.set(undefined);
  expect(names(runtime, orders)).toContain(key);
}

describe("child-level writes in the in-memory grid source", () => {
  it("keeps a cell written in a child level after a filter hides its parent and is cleared", async () => {
    const runtime = ordersRuntime();
    expand(runtime, orders, "o2");
    runtime
      .level(linesOf("o2"))
      .writeCell(
        { rowId: makeRowId(linesOf("o2"), "o2-1"), colId: "name" },
        "Z",
      );

    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["Z", "o2-2"]);
  });

  it("keeps rows inserted into and removed from a child level", async () => {
    const runtime = ordersRuntime();
    expand(runtime, orders, "o2");
    const lines = runtime.level(linesOf("o2"));
    await lines.createRow({
      rowKey: "o2-new",
      levelName: "lines",
      columns: { name: "new" },
    });
    await lines.removeRow("o2-1");
    expect(names(runtime, linesOf("o2"))).toEqual(["o2-2", "new"]);

    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["o2-2", "new"]);
  });

  it("keeps writes in a grandchild level", async () => {
    const runtime = ordersRuntime();
    expand(runtime, orders, "o2");
    expand(runtime, linesOf("o2"), "o2-1");
    runtime
      .level(notesOf("o2", "o2-1"))
      .writeCell(
        { rowId: makeRowId(notesOf("o2", "o2-1"), "o2-1-n"), colId: "name" },
        "deep",
      );

    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");
    expand(runtime, linesOf("o2"), "o2-1");

    expect(names(runtime, notesOf("o2", "o2-1"))).toEqual(["deep"]);
  });

  it("keeps the writes across more than one hide and show", async () => {
    const runtime = ordersRuntime();
    expand(runtime, orders, "o2");
    const at = (key: string) => ({
      rowId: makeRowId(linesOf("o2"), key),
      colId: "name",
    });
    runtime.level(linesOf("o2")).writeCell(at("o2-1"), "A");
    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");
    runtime.level(linesOf("o2")).writeCell(at("o2-2"), "B");
    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["A", "B"]);
  });

  it("starts a parent row inserted again under a deleted row's key from its own children", async () => {
    const runtime = ordersRuntime();
    expand(runtime, orders, "o2");
    runtime
      .level(linesOf("o2"))
      .writeCell(
        { rowId: makeRowId(linesOf("o2"), "o2-1"), colId: "name" },
        "Z",
      );

    await runtime.root.removeRow("o2");
    await runtime.root.createRow({
      rowKey: "o2",
      levelName: "orders",
      columns: { name: "o2" },
      children: { lines: [line("fresh")] },
    });
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["fresh"]);
  });

  it("brings a removed parent row's child writes back when the row is inserted again as it was shown", async () => {
    // The remove's `saved` event carries only the row key, so the host
    // keeps the row as the root level showed it before the remove.
    const removedKeys: string[] = [];
    const runtime = ordersRuntime({
      saved: ({ op }) => {
        if (op.kind === "remove") removedKeys.push(op.rowKey);
      },
    });
    expand(runtime, orders, "o2");
    runtime
      .level(linesOf("o2"))
      .writeCell(
        { rowId: makeRowId(linesOf("o2"), "o2-1"), colId: "name" },
        "Z",
      );
    const shown = runtime.root.data
      .state()
      .snapshot.nodes.find((node) => node.rowKey === "o2")!;

    await runtime.root.removeRow("o2");
    expect(removedKeys).toEqual(["o2"]);
    await runtime.root.createRow(shown);
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["Z", "o2-2"]);
  });

  it("resolves a grandchild under a child level that stays open across a bulk replacement of the root", async () => {
    const dataSource = ordersSource();
    const runtime = ordersRuntime(undefined, dataSource);
    expand(runtime, orders, "o2");
    (dataSource.rootSource() as InMemoryLevelSource).replaceNodes(
      ["o1", "o2", "o3"].map(order),
    );

    expand(runtime, linesOf("o2"), "o2-1");

    expect(names(runtime, notesOf("o2", "o2-1"))).toEqual(["o2-1-n"]);
  });
});

describe("child-level writes around a parent that changes under them", () => {
  it("shows an expanded child level the rows a bulk replacement of the root gave it, and keeps writes made after", async () => {
    const dataSource = ordersSource();
    const runtime = ordersRuntime(undefined, dataSource);
    expand(runtime, orders, "o2");
    (dataSource.rootSource() as InMemoryLevelSource).replaceNodes([
      order("o1"),
      {
        rowKey: "o2",
        levelName: "orders",
        columns: { name: "o2" },
        children: { lines: [line("X")] },
      },
      order("o3"),
    ]);
    expect(names(runtime, linesOf("o2"))).toEqual(["X"]);

    runtime
      .level(linesOf("o2"))
      .writeCell({ rowId: makeRowId(linesOf("o2"), "X"), colId: "name" }, "W");
    await hideAndShow(runtime, "o2");
    expand(runtime, orders, "o2");

    expect(names(runtime, linesOf("o2"))).toEqual(["W"]);
  });

  it("cancels a child edit when its parent row is removed: nothing is written and nothing is reported", async () => {
    const events: string[] = [];
    const observerErrors: unknown[] = [];
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: ordersSource((error) => observerErrors.push(error)),
      on: {
        saved: ({ op, path }) => events.push(`saved:${op.kind}:${path}`),
        failed: ({ op, path }) => events.push(`failed:${op.kind}:${path}`),
      },
      onObserverError: (error) => observerErrors.push(error),
    });
    expand(runtime, orders, "o2");
    const internals = runtimeInternalsFor(runtime);
    const coord = { rowId: makeRowId(linesOf("o2"), "o2-1"), colId: "name" };
    internals.cursorManager.moveCellCursorTo(
      { path: linesOf("o2"), ...coord },
      "take",
    );
    const lines = internals.controllerFor(linesOf("o2"));
    lines.startEdit(coord, "enter");
    lines.setEditValue("doomed");
    expect(lines.getState().editing?.pending).toEqual({ value: "doomed" });

    await runtime.root.removeRow("o2");

    expect(events).toEqual([`saved:remove:${orders}`]);
    expect(observerErrors).toEqual([]);
  });
});
