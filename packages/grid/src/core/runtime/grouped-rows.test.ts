import { describe, expect, it, vi } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import type { InMemoryLevelOpts } from "../data-sources/memory/in-memory-grid-source";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { LevelRow, TreeNode } from "../types/level-row";
import type { ColumnSchema, GridSchema, LevelSchema } from "../types/schema";
import { groupRowKey } from "../types/group";
import type { RowPredicate } from "../pipeline/types";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  ROW_PRIMARY_MASTER_DETAIL,
  type GridInteractionConfig,
} from "../types/interaction";

const TestEditor = () => null;
const path = rootPath("issues");
const id = (key: string) => makeRowId(path, key);
const group = (...keys: unknown[]) =>
  makeLevelRowId(path, "group", groupRowKey(keys));

function issue(
  rowKey: string,
  title: string,
  status: string | null,
  owner: string,
  hours: number,
): TreeNode {
  return {
    rowKey,
    levelName: "issues",
    columns: { title, status, owner, hours },
  };
}

const issues: TreeNode[] = [
  issue("1", "Login", "open", "ann", 3),
  issue("2", "Logout", "done", "bob", 1),
  issue("3", "Search", "open", "bob", 5),
  issue("4", "Export", null, "ann", 2),
  issue("5", "Import", "done", "ann", 4),
];

const text = (id: string, name: string): ColumnSchema => ({
  id,
  name,
  renderCell: ({ value }) => String(value ?? ""),
  compare: (a, b) => String(a).localeCompare(String(b)),
  edit: { editor: TestEditor, startsOn: ["enter", "type"] },
});

function issuesLevel(overrides: Partial<LevelSchema> = {}): LevelSchema {
  return {
    name: "issues",
    rowHeaderColumn: "none",
    columns: [
      text("title", "Title"),
      text("status", "Status"),
      text("owner", "Owner"),
      {
        ...text("hours", "Hours"),
        compare: (a, b) => Number(a) - Number(b),
        aggregate: "sum",
        groupable: false,
      },
    ],
    options: { allowPhantoms: true },
    childLevels: [],
    ...overrides,
  };
}

const titleFilter = (filter: string | undefined): RowPredicate | undefined =>
  filter === undefined
    ? undefined
    : (columns) => String(columns.title).toLowerCase().includes(filter);

function createGroupedRuntime(
  options: {
    level?: LevelSchema;
    nodes?: readonly TreeNode[];
    interaction?: GridInteractionConfig;
    levelOpts?: Partial<InMemoryLevelOpts<string>>;
  } = {},
) {
  const schema: GridSchema = {
    rootLevel: "issues",
    levels: { issues: options.level ?? issuesLevel() },
  };
  return createGridRuntime({
    schema,
    interaction: options.interaction ?? CELL_EDITING_GRID,
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: options.nodes ?? issues,
      levels: {
        issues: {
          sortMode: "client",
          filterMode: "client",
          compileFilter: titleFilter,
          paginationMode: "none",
          groupMode: "client",
          initialGroupBy: ["status"],
          ...options.levelOpts,
        },
      },
    }),
  });
}

function shown(rows: readonly LevelRow[]): string[] {
  return rows.map((row) =>
    row.kind === "group"
      ? `${"  ".repeat(row.tree.depth)}[${row.group.label} ${row.group.count}]`
      : row.kind === "data"
        ? `${"  ".repeat(row.tree?.depth ?? 0)}${row.source.rowKey}`
        : `${row.kind}:${row.id}`,
  );
}

function groupsOf(rt: ReturnType<typeof createGroupedRuntime>) {
  const groups = rt.root.groups;
  if (!groups) throw new Error("expected a level that can group");
  return groups;
}

function key(name: string) {
  return {
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  } as KeyboardEvent;
}

describe("grouped levels", () => {
  it("shows each group above its rows, with counts and aggregates", () => {
    const rt = createGroupedRuntime();
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 2]",
      "  2",
      "  5",
      "[open 2]",
      "  1",
      "  3",
      "[(Blank) 1]",
      "  4",
    ]);
    const done = rt.root.displayedRow(group("done"));
    expect(done?.kind === "group" && done.columns).toEqual({ hours: 5 });
    expect(done?.kind === "group" && done.tree.expanded).toBe(true);
  });

  it("gives a level whose source cannot group no group API", () => {
    const rt = createGroupedRuntime({ levelOpts: { groupMode: "none" } });
    expect(rt.root.groups).toBeNull();
    expect(rt.root.data.query?.group).toBeUndefined();
  });

  it("groups by two columns and ungroups with an empty grouping", async () => {
    const rt = createGroupedRuntime();
    await rt.root.data.query!.group!.set(["status", "owner"]);
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 2]",
      "  [ann 1]",
      "    5",
      "  [bob 1]",
      "    2",
      "[open 2]",
      "  [ann 1]",
      "    1",
      "  [bob 1]",
      "    3",
      "[(Blank) 1]",
      "  [ann 1]",
      "    4",
    ]);
    expect(groupsOf(rt).groupOf(id("5"))).toBe(group("done", "ann"));
    expect(groupsOf(rt).groupOf(group("done", "ann"))).toBe(group("done"));
    expect(groupsOf(rt).rowsOf(group("open"))).toEqual([id("1"), id("3")]);
    await rt.root.data.query!.group!.set([]);
    expect(rt.root.data.query!.group!.current()).toBeUndefined();
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
  });

  it("rejects a column the level lacks or one that is not groupable", async () => {
    const rt = createGroupedRuntime();
    await expect(rt.root.data.query!.group!.set(["nope"])).rejects.toThrow(
      /not a column of the level/,
    );
    await expect(rt.root.data.query!.group!.set(["hours"])).rejects.toThrow(
      /not groupable/,
    );
    expect(rt.root.data.query!.group!.current()).toEqual(["status"]);
  });

  it("orders groups descending when the sort holds the column descending, blank last", async () => {
    const rt = createGroupedRuntime();
    await rt.root.data.query!.sort!.set([
      { colId: "status", direction: "desc" },
    ]);
    expect(
      rt.root
        .displayedRows()
        .rows.filter((row) => row.kind === "group")
        .map((row) => row.kind === "group" && row.group.label),
    ).toEqual(["open", "done", "(Blank)"]);
  });

  it("sorts rows within each group by another column", async () => {
    const rt = createGroupedRuntime();
    await rt.root.data.query!.sort!.set([
      { colId: "hours", direction: "desc" },
    ]);
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 2]",
      "  5",
      "  2",
      "[open 2]",
      "  3",
      "  1",
      "[(Blank) 1]",
      "  4",
    ]);
  });

  it("counts and sums only the rows a filter keeps, and drops empty groups", async () => {
    const rt = createGroupedRuntime();
    await rt.root.data.query!.filter!.set("log");
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 1]",
      "  2",
      "[open 1]",
      "  1",
    ]);
    const open = rt.root.displayedRow(group("open"));
    expect(open?.columns).toEqual({ hours: 3 });
  });

  it("keeps expansion by group id across sorts, filters and a group that comes back", async () => {
    const rt = createGroupedRuntime();
    groupsOf(rt).collapse(group("open"));
    await rt.root.data.query!.sort!.set([{ colId: "title", direction: "asc" }]);
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    await rt.root.data.query!.filter!.set("export");
    expect(rt.root.displayedRow(group("open"))).toBeUndefined();
    await rt.root.data.query!.filter!.set(undefined);
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    expect(rt.root.displayedRow(id("1"))).toBeUndefined();
  });

  it("starts collapsed when the level asks, and expandAll covers later groups", async () => {
    const rt = createGroupedRuntime({
      level: issuesLevel({ grouping: { defaultExpanded: false } }),
    });
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 2]",
      "[open 2]",
      "[(Blank) 1]",
    ]);
    groupsOf(rt).expandAll();
    await rt.root.data.query!.group!.set(["owner"]);
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[ann 3]",
      "  1",
      "  4",
      "  5",
      "[bob 2]",
      "  2",
      "  3",
    ]);
    groupsOf(rt).collapseAll();
    expect(rt.root.displayedRows().rows).toHaveLength(2);
  });

  it("applies expandAll and collapseAll to a group a new row brings", async () => {
    const rt = createGroupedRuntime();
    groupsOf(rt).collapseAll();
    await rt.root.createRow(issue("6", "Audit", "review", "bob", 1));
    expect(groupsOf(rt).isExpanded(group("review"))).toBe(false);
    expect(shown(rt.root.displayedRows().rows)).toEqual([
      "[done 2]",
      "[open 2]",
      "[review 1]",
      "[(Blank) 1]",
    ]);
    groupsOf(rt).expandAll();
    await rt.root.createRow(issue("7", "Audit log", "blocked", "ann", 2));
    expect(groupsOf(rt).isExpanded(group("blocked"))).toBe(true);
    expect(shown(rt.root.displayedRows().rows).slice(0, 2)).toEqual([
      "[blocked 1]",
      "  7",
    ]);
  });

  it("announces group expansion changes to subscribers and host events", () => {
    const rt = createGroupedRuntime();
    const listener = vi.fn();
    const events = vi.fn();
    const treeEvents = vi.fn();
    groupsOf(rt).subscribe(listener);
    rt.on("groupExpansionChanged", events);
    rt.on("treeExpansionChanged", treeEvents);
    groupsOf(rt).collapse(group("open"));
    groupsOf(rt).collapse(group("open"));
    groupsOf(rt).collapseAll();
    groupsOf(rt).reveal(id("2"));
    expect(listener).toHaveBeenCalledTimes(3);
    expect(events.mock.calls.map(([event]) => event)).toEqual([
      { path, rowId: group("open"), expanded: false },
      { path, rowId: null, expanded: false },
      { path, rowId: group("done"), expanded: true },
    ]);
    expect(treeEvents).not.toHaveBeenCalled();
  });

  it("announces the groups it opens around the cursor's row once they show", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).collapse(group("done"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("1"), colId: "status" },
      "take",
    );
    const events: unknown[] = [];
    const rowShownToHost: boolean[] = [];
    rt.on("groupExpansionChanged", (event) => {
      rowShownToHost.push(rt.root.displayedRows().rowIndexById.has(id("1")));
      events.push(event);
    });
    rt.root.writeCell({ rowId: id("1"), colId: "status" }, "done");
    expect(events).toEqual([{ path, rowId: group("done"), expanded: true }]);
    // The rows the host read already show the opened group.
    expect(rowShownToHost).toEqual([true]);
  });

  it("announces the groups it opens for a vanished group's cursor once the cursor moved", async () => {
    const rt = createGroupedRuntime({
      level: issuesLevel({ grouping: { defaultExpanded: false } }),
    });
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: group("done"), colId: "hours" },
      "take",
    );
    const events: unknown[] = [];
    const cursorSeenByHost: unknown[] = [];
    rt.on("groupExpansionChanged", (event) => {
      cursorSeenByHost.push(internals.cursorManager.currentCellCursor()?.rowId);
      events.push(event);
    });
    await rt.root.data.query!.group!.set(["owner"]);
    expect(events).toEqual([{ path, rowId: group("bob"), expanded: true }]);
    // The cursor had left the group row that no longer exists.
    expect(cursorSeenByHost).toEqual([id("2")]);
  });

  it("announces the group a draft's grouped value opens once, within the write", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    rt.root.drafts.add("d1", { title: "New" });
    const draftId = makeLevelRowId(path, "phantom", "d1");
    groupsOf(rt).collapse(group("open"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: draftId, colId: "status" },
      "take",
    );
    const events: unknown[] = [];
    rt.on("groupExpansionChanged", (event) => events.push(event));
    rt.root.writeCell({ rowId: draftId, colId: "status" }, "open");
    expect(events).toEqual([{ path, rowId: group("open"), expanded: true }]);
  });

  it("keeps a group row's id stable and its object when an unrelated row changes", () => {
    const rt = createGroupedRuntime();
    const before = rt.root.displayedRow(group("open"));
    rt.root.writeCell({ rowId: id("2"), colId: "title" }, "Sign out");
    expect(rt.root.displayedRow(group("open"))).toBe(before);
  });

  it("moves a cell cursor out of a collapsed group to the group row", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("3"), colId: "owner" },
      "take",
    );
    groupsOf(rt).collapse(group("open"));
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: group("open"),
      colId: "owner",
    });
  });

  it("keeps a collapse that commits an open edit on a row of the group, and moves the cursor to the group row", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    const expansions: string[] = [];
    groupsOf(rt).subscribe(() =>
      expansions.push(String(groupsOf(rt).isExpanded(group("open")))),
    );
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("3"), colId: "title" },
      "take",
    );
    const controller = internals.controllerFor(path);
    controller.startEdit({ rowId: id("3"), colId: "title" }, "enter");
    controller.setEditValue("Find");
    groupsOf(rt).collapse(group("open"));
    expect(controller.getState().editing).toBeNull();
    const state = rt.root.data.state();
    const saved =
      state.status === "ready"
        ? state.snapshot.nodes.find((node) => node.rowKey === "3")
        : undefined;
    expect(saved?.columns.title).toBe("Find");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    expect(expansions).toEqual(["false"]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: group("open"),
      colId: "title",
    });
  });

  // Run to completion: the collapse's pass lands the cursor on the group row
  // before the closed edit's save is handled, so the save moves a row the
  // cursor is no longer on, and the group it enters stays as the user left
  // it.
  it("keeps a collapse whose closed edit moves the row to a collapsed group, with the cursor on the collapsed group row", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).collapse(group("done"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("3"), colId: "status" },
      "take",
    );
    const controller = internals.controllerFor(path);
    controller.startEdit({ rowId: id("3"), colId: "status" }, "enter");
    controller.setEditValue("done");
    groupsOf(rt).collapse(group("open"));
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    expect(groupsOf(rt).isExpanded(group("done"))).toBe(false);
    expect(groupsOf(rt).groupOf(id("3"))).toBe(group("done"));
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: group("open"),
      colId: "status",
    });
  });

  it("keeps a collapse of an outer group whose closed edit moves the row between its inner groups", () => {
    const rt = createGroupedRuntime({
      levelOpts: { initialGroupBy: ["status", "owner"] },
    });
    const internals = runtimeInternalsFor(rt);
    const expansions: string[] = [];
    groupsOf(rt).subscribe(() =>
      expansions.push(String(groupsOf(rt).isExpanded(group("open")))),
    );
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("3"), colId: "owner" },
      "take",
    );
    const controller = internals.controllerFor(path);
    controller.startEdit({ rowId: id("3"), colId: "owner" }, "enter");
    controller.setEditValue("ann");
    groupsOf(rt).collapse(group("open"));
    expect(groupsOf(rt).groupOf(id("3"))).toBe(group("open", "ann"));
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    expect(expansions).toEqual(["false"]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: group("open"),
      colId: "owner",
    });
  });

  it("moves a row to its new group on an edit, and opens the group if it was collapsed", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).collapse(group("done"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("1"), colId: "status" },
      "take",
    );
    rt.root.writeCell({ rowId: id("1"), colId: "status" }, "done");
    expect(groupsOf(rt).isExpanded(group("done"))).toBe(true);
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(id("1"));
    expect(groupsOf(rt).groupOf(id("1"))).toBe(group("done"));
    expect(rt.root.displayedRows().rowIndexById.has(id("1"))).toBe(true);
  });

  it("opens the group an edit moved the cursor row into with one round of notifications", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).collapse(group("done"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("1"), colId: "status" },
      "take",
    );
    const sequence: number[] = [];
    // What each group listener call read. Recorded: a listener's throw is
    // swallowed, so an expect inside it cannot fail the test.
    const rowsReadByListener: [boolean, number][] = [];
    internals.subscribeDisplayedRowSequence(path, () =>
      sequence.push(rt.root.displayedRows().rows.length),
    );
    groupsOf(rt).subscribe(() => {
      const rows = rt.root.displayedRows();
      rowsReadByListener.push([rows.rowIndexById.has(id("1")), rows.rows.length]);
    });
    rt.root.writeCell({ rowId: id("1"), colId: "status" }, "done");
    expect(sequence).toEqual([8]);
    // One call, and the rows it read already show the opened group.
    expect(rowsReadByListener).toEqual([[true, 8]]);
  });

  it("opens the group a draft's grouped value moves it into, keeping the cursor on it", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    rt.root.drafts.add("d1", { title: "New" });
    const draftId = makeLevelRowId(path, "phantom", "d1");
    groupsOf(rt).collapse(group("open"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: draftId, colId: "status" },
      "take",
    );
    rt.root.writeCell({ rowId: draftId, colId: "status" }, "open");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(true);
    expect(groupsOf(rt).groupOf(draftId)).toBe(group("open"));
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(draftId);
  });

  it("keeps the cursor on its data row when the grouping changes, and reveals it", async () => {
    const rt = createGroupedRuntime({
      level: issuesLevel({ grouping: { defaultExpanded: false } }),
    });
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).expand(group("open"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("3"), colId: "title" },
      "take",
    );
    await rt.root.data.query!.group!.set(["owner"]);
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(id("3"));
    expect(groupsOf(rt).isExpanded(group("bob"))).toBe(true);
  });

  it("moves a cursor on a group row that no longer exists to that group's first row", async () => {
    const rt = createGroupedRuntime({
      level: issuesLevel({ grouping: { defaultExpanded: false } }),
    });
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: group("done"), colId: "hours" },
      "take",
    );
    await rt.root.data.query!.group!.set(["owner"]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: id("2"),
      colId: "hours",
    });
    expect(groupsOf(rt).isExpanded(group("bob"))).toBe(true);
  });

  it("moves a cursor on a collapsed group row to that group's first row when the level is ungrouped", async () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    groupsOf(rt).collapse(group("done"));
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: group("done"), colId: "hours" },
      "take",
    );
    await rt.root.data.query!.group!.set([]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path,
      rowId: id("2"),
      colId: "hours",
    });
  });

  it("toggles a group row with Space and Enter on any of its cells", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    const controller = internals.controllerFor(path);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: group("open"), colId: "hours" },
      "take",
    );
    controller.handleKey(key(" "), "tabular");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    controller.handleKey(key("Enter"), "tabular");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(true);
    expect(controller.getState().editing).toBeNull();
    // Delete leaves the group row alone.
    controller.handleKey(key("Delete"), "tabular");
    expect(rt.root.displayedRow(group("open"))?.columns).toEqual({ hours: 8 });
  });

  it("moves through group rows with the arrow keys", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    const controller = internals.controllerFor(path);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("5"), colId: "title" },
      "take",
    );
    controller.handleKey(key("ArrowDown"), "tabular");
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(
      group("open"),
    );
  });

  it("follows the tree keys in a row list", () => {
    const rt = createGroupedRuntime({ interaction: ROW_PRIMARY_MASTER_DETAIL });
    const internals = runtimeInternalsFor(rt);
    const controller = internals.controllerFor(path);
    const cursor = () => internals.cursorManager.currentRowCursor()?.rowId;
    const press = (name: string) => controller.handleKey(key(name), "tabular");
    internals.cursorManager.moveRowCursorTo(
      { path, rowId: group("open") },
      "take",
    );
    press("ArrowLeft");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    press("ArrowRight");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(true);
    press("ArrowRight");
    expect(cursor()).toBe(id("1"));
    press("ArrowLeft");
    expect(cursor()).toBe(group("open"));
    press(" ");
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(false);
    press("ArrowUp");
    expect(cursor()).toBe(id("5"));
    // A group row cannot join a row selection.
    expect(rt.root.selectedRowIds()).toEqual([id("5")]);
  });

  it("puts a row list's cursor on a pressed group row without selecting it", () => {
    const rt = createGroupedRuntime({ interaction: ROW_PRIMARY_MASTER_DETAIL });
    const internals = runtimeInternalsFor(rt);
    internals.controllerFor(path).handleRowPointer(group("open"), {
      gesture: "press",
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(internals.cursorManager.currentRowCursor()?.rowId).toBe(
      group("open"),
    );
    expect(rt.root.selectedRowIds()).toEqual([]);
  });

  it("runs no column action on a group row's cells", () => {
    const level = issuesLevel();
    const rt = createGroupedRuntime({
      level: {
        ...level,
        columns: level.columns.map((column) =>
          column.id === "hours"
            ? {
                ...column,
                activation: {
                  startsOn: ["enter"],
                  describe: () => ({
                    label: "Log",
                    availability: { kind: "enabled" },
                  }),
                  run: () => {},
                },
              }
            : column,
        ),
      },
    });
    expect(
      rt.root.cellActivation({ rowId: id("1"), colId: "hours" }),
    ).not.toBeNull();
    expect(
      rt.root.cellActivation({ rowId: group("open"), colId: "hours" }),
    ).toBeNull();
  });

  it("moves the cursor onto a clicked group row without activating it, under the click preset", () => {
    const run = vi.fn();
    const level = issuesLevel();
    const rt = createGroupedRuntime({
      interaction: CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
      level: {
        ...level,
        columns: level.columns.map((column) =>
          column.id === "hours"
            ? {
                ...column,
                activation: {
                  startsOn: ["click"],
                  describe: () => ({
                    label: "Log",
                    availability: { kind: "enabled" },
                  }),
                  run,
                },
              }
            : column,
        ),
      },
    });
    const activated = vi.fn();
    rt.on("rowActivated", activated);
    const controller = runtimeInternalsFor(rt).controllerFor(path);
    const click = {
      gesture: "click",
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    } as const;

    controller.handleCellPointer(
      { rowId: group("open"), colId: "hours" },
      click,
      "tabular",
    );
    // A group row is no record: the click moves the cursor and activates
    // nothing, as in a row list.
    expect(run).not.toHaveBeenCalled();
    expect(activated).not.toHaveBeenCalled();
    expect(rt.activeRow()?.row.id).toBe(group("open"));

    controller.handleCellPointer({ rowId: id("1"), colId: "hours" }, click, "tabular");
    expect(run).toHaveBeenCalledTimes(1);
    expect(activated).not.toHaveBeenCalled();

    controller.handleCellPointer({ rowId: id("1"), colId: "title" }, click, "tabular");
    expect(activated).toHaveBeenCalledTimes(1);
    expect(activated.mock.calls[0]![0].activeRow.row.id).toBe(id("1"));
  });

  it("reveals a row's groups on focusRow", () => {
    const rt = createGroupedRuntime({
      level: issuesLevel({ grouping: { defaultExpanded: false } }),
    });
    expect(rt.root.focusRow("3")).toBe(true);
    expect(groupsOf(rt).isExpanded(group("open"))).toBe(true);
    expect(runtimeInternalsFor(rt).cursorManager.currentCellCursor()?.rowId).toBe(
      id("3"),
    );
  });

  it("passes over group rows when pasting a block, without shifting it", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("5"), colId: "title" },
      "take",
    );
    rt.root.pasteCells([["A"], ["B"], ["C"]], "tabular");
    const titles = rt.root
      .displayedRows()
      .rows.filter((row) => row.kind === "data")
      .map((row) => row.columns.title);
    // Row 5 takes A; the open group row passes over B; row 1 takes C.
    expect(titles).toEqual(["Logout", "A", "C", "Search", "Export"]);
  });

  it("clears a column range with Delete, passing over the group rows in it", () => {
    const rt = createGroupedRuntime();
    const internals = runtimeInternalsFor(rt);
    const controller = internals.controllerFor(path);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: id("5"), colId: "owner" },
      "take",
    );
    internals.cursorManager.extendCellSelectionTo(
      { path, rowId: id("1"), colId: "owner" },
      "take",
    );
    controller.handleKey(key("Delete"), "tabular");
    const owners = rt.root
      .displayedRows()
      .rows.filter((row) => row.kind === "data")
      .map((row) => row.columns.owner);
    expect(owners).toEqual(["bob", null, null, "bob", "ann"]);
    expect(rt.root.displayedRow(group("open"))?.columns).toEqual({ hours: 8 });
  });

  it("drops the rows a collapse hides from the row selection", () => {
    const rt = createGroupedRuntime({
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    rt.root.setRowSelection(new Set([id("1"), id("2")]));
    groupsOf(rt).collapse(group("open"));
    expect(rt.root.selectedRowIds()).toEqual([id("2")]);
    // A group row cannot join the selection.
    rt.root.toggleRowSelection(group("open"));
    expect(rt.root.selectedRowIds()).toEqual([id("2")]);
  });

  it("places a draft with a grouped value in its group, and the blank draft after all groups", () => {
    const rt = createGroupedRuntime();
    rt.root.drafts.add("d1", { title: "New", status: "open" });
    rt.root.drafts.add("d2", { title: "Loose" });
    const rows = rt.root.displayedRows().rows;
    const draftIndex = rows.findIndex(
      (row) => row.id === makeLevelRowId(path, "phantom", "d1"),
    );
    expect(rows[draftIndex - 1].id).toBe(id("3"));
    expect(groupsOf(rt).groupOf(rows[draftIndex].id)).toBe(group("open"));
    expect(rows[rows.length - 1].id).toBe(makeLevelRowId(path, "phantom", "d2"));
  });

  it("throws at construction for client pagination or a tree level", () => {
    expect(() =>
      createGroupedRuntime({ levelOpts: { paginationMode: "client" } }),
    ).toThrow(/paginationMode 'client'/);
    expect(() =>
      createGroupedRuntime({
        level: issuesLevel({ tree: { parentKeyField: "owner" } }),
      }),
    ).toThrow(/either a tree or grouped/);
  });
});
