// The grid's default draft keys (no `phantomRows.makeRowKey`) are unique for
// the level for the runtime's lifetime: never a loaded row's key nor an
// earlier draft's (bug 30 of the property-testing plan (git history)).

import { describe, expect, it } from "vitest";
import type { CommitOp, CommitResult } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeLevelRowId, rootPath, type GridPath } from "../types/identity";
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
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [textColumn("name")],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};
const items = rootPath("items");
const key = (name: string) =>
  ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }) as KeyboardEvent;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A writable level that saves an inserted row under the key it was sent
// with, as an in-memory source does. With `deliverLater`, an insert is
// answered before its row joins the level's rows, as a later refetch would
// bring it; `deliver` adds the held rows and tells the grid its rows changed.
function draftsRuntime(
  rowKeys: readonly string[],
  { deliverLater = false }: { deliverLater?: boolean } = {},
) {
  let nodes: readonly TreeNode[] = rowKeys.map((rowKey) => ({
    rowKey,
    levelName: "items",
    columns: { name: rowKey },
  }));
  const inserts: string[] = [];
  let held: TreeNode[] = [];
  let rowsChanged: ((path: GridPath) => void) | null = null;
  const deliver = () => {
    nodes = [...nodes, ...held];
    held = [];
    rowsChanged?.(items);
  };
  const save = (op: CommitOp): CommitResult => {
    if (op.kind !== "insert") return { status: "fulfilled", value: {} };
    inserts.push(op.node.rowKey);
    if (deliverLater) held = [...held, op.node];
    else nodes = [...nodes, op.node];
    return { status: "fulfilled", value: op.node };
  };
  const dataSource = syncGridDataSource({
    rootPath: items,
    level: () => ({
      fetch: () => ({ request: {}, answer: { nodes } }),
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
    // Held rows stay out until `deliver`; the answered insert shows on top
    // in the meantime.
    refreshDelay: deliverLater ? 60_000 : 0,
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    phantomRows: {},
    dataSource,
  });
  const internals = runtimeInternalsFor(runtime);
  const drafts = runtime.root.drafts!;
  // The grid's own blank entry row, made by moving down off the last data row.
  function openBlankEntryRow(): string {
    // The last data row the level shows, a saved row not loaded yet too.
    const last = runtime.root
      .displayedRows()
      .rows.filter((row) => row.kind === "data")
      .at(-1)!.id;
    internals.cursorManager.moveCellCursorTo(
      { path: items, rowId: last, colId: "name" },
      "take",
    );
    internals.controllerFor(items).handleKey(key("ArrowDown"), "tabular");
    const [blank] = drafts.get().map((row) => row.rowKey);
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(
      makeLevelRowId(items, "phantom", blank),
    );
    return blank;
  }
  return { drafts, inserts, deliver, openBlankEntryRow };
}

describe("default draft keys", () => {
  it("a new draft after a saved one gets a fresh key, and its save reaches the source", async () => {
    const { drafts, inserts, openBlankEntryRow } = draftsRuntime(["r1"]);
    const first = openBlankEntryRow();
    drafts.setCell(first, "name", "one");
    await drafts.commit(first);
    expect(inserts).toEqual([first]);
    expect(drafts.get()).toEqual([]);

    const second = openBlankEntryRow();
    expect(second).not.toBe(first);
    drafts.setCell(second, "name", "two");
    await drafts.commit(second);
    await settle();
    expect(inserts).toEqual([first, second]);
    expect(drafts.get()).toEqual([]);
  });

  it("a new draft gets a fresh key while the saved row is not loaded yet", async () => {
    const { drafts, inserts, deliver, openBlankEntryRow } = draftsRuntime(
      ["r1"],
      { deliverLater: true },
    );
    const first = openBlankEntryRow();
    drafts.setCell(first, "name", "one");
    await drafts.commit(first);
    expect(drafts.get()).toEqual([]);

    const second = openBlankEntryRow();
    expect(second).not.toBe(first);
    deliver();
    drafts.setCell(second, "name", "two");
    await drafts.commit(second);
    expect(inserts).toEqual([first, second]);
  });

  it("a level whose data already holds a draft-1 row gives the draft another key", async () => {
    const { drafts, inserts, openBlankEntryRow } = draftsRuntime(["draft-1"]);
    const blank = openBlankEntryRow();
    expect(blank).not.toBe("draft-1");
    drafts.setCell(blank, "name", "new");
    await drafts.commit(blank);
    expect(inserts).toEqual([blank]);
  });
});
