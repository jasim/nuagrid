// A commit whose value equals the value the edit started from writes nothing
// (owner ruling 28(c)). Every commit route ends in the controller's
// `closeEditAndWrite`; these tests drive each route through a real runtime
// with no React mounted. The editor is played by the test: it reports its
// starting value as the grid's editors do at mount (`setEditValue`) and
// commits through `editorCallbacks`, the props a mounted editor receives.

import { describe, expect, it, vi } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { restGridDataSource } from "../data-sources/rest/rest-grid-source";
import {
  commitEach,
  sourceOwnedRowQuery,
} from "../data-sources/rest/rest-level-source";
import type {
  CellEdit,
  CommitOp,
  GridDataSource,
  LevelDataSource,
  WriteAnswer,
} from "../data-sources/types";
import { parseNumericInput } from "../../column-preset/parse";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeRowId, rootPath } from "../types/identity";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import type { GridRuntime } from "./runtime";
import { displayedRowById } from "../types/level-row";

const orders = rootPath("orders");

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: {
    editor: () => null,
    startsOn: ["enter" as const, "type" as const, "doubleClick" as const],
  },
});

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [column("name"), column("qty"), column("note")],
      options: {},
      childLevels: [],
    },
  },
};

const KEYS = ["o1", "o2", "o3", "o4"];
const startColumns = (key: string) => ({
  name: key,
  qty: 1000,
  note: null,
});

function memorySource(): GridDataSource {
  return inMemoryGridDataSource<undefined>({
    schema,
    tree: KEYS.map((key) => ({
      rowKey: key,
      levelName: "orders",
      columns: startColumns(key),
    })),
    levels: {
      orders: {
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      },
    },
  });
}

// Records each write the grid makes: one call per `edit` of the level
// source, with its cell edits.
function recordingEdits(
  record: (edits: readonly CellEdit[]) => void,
  ds: GridDataSource,
): GridDataSource {
  const wrap = (source: LevelDataSource): LevelDataSource => {
    const write = source.write;
    if (!write) return source;
    return {
      ...source,
      write: {
        ...write,
        edit: (edits) => {
          record(edits);
          write.edit(edits);
        },
      },
    };
  };
  return {
    ...ds,
    rootSource: () => wrap(ds.rootSource()),
    resolveChild: (parentPath, parentRowKey, childLevelName) =>
      wrap(ds.resolveChild(parentPath, parentRowKey, childLevelName)),
  };
}

function gridRuntime(dataSource: GridDataSource = memorySource()) {
  const committed = vi.fn<(edits: readonly CellEdit[]) => void>();
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: recordingEdits(committed, dataSource),
  });
  return { runtime, committed };
}

const cell = (key: string, colId = "name") => ({
  rowId: makeRowId(orders, key),
  colId,
});

function valueOf(runtime: GridRuntime, key: string, colId = "name") {
  return displayedRowById(
    runtime.level(orders).displayedRows(),
    makeRowId(orders, key),
  )?.columns[colId];
}

// Puts the cursor on `key`/`colId` and opens an edit there the way the
// grid's text editors do: an Enter-opened editor reports the cell's value at
// mount; a type-opened editor reports its typed seed.
function openEditor(
  runtime: GridRuntime,
  key: string,
  colId = "name",
  typedSeed?: string,
) {
  const internals = runtimeInternalsFor(runtime);
  const cursor = internals.cursorManager.currentCellCursor();
  if (cursor?.rowId !== makeRowId(orders, key) || cursor.colId !== colId) {
    internals.cursorManager.moveCellCursorTo(
      { path: orders, ...cell(key, colId) },
      "take",
    );
  }
  const controller = internals.controllerFor(orders);
  if (typedSeed === undefined) {
    controller.startEdit(cell(key, colId), "enter");
    controller.setEditValue(valueOf(runtime, key, colId));
  } else {
    controller.startEdit(cell(key, colId), "type", typedSeed);
    controller.setEditValue(typedSeed);
  }
  const editing = controller.getState().editing!;
  const editor = controller.editorCallbacks(editing.id, "tabular");
  return { controller, editor };
}

const tabKey = {
  key: "Tab",
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
} as KeyboardEvent;

type Route = [
  string,
  (
    runtime: GridRuntime,
    opened: ReturnType<typeof openEditor>,
    value: unknown,
  ) => void,
];

// Each way an open edit commits: the editor's own Enter and blur, and the
// grid's Tab and cursor move off the edit (ruling 27). The last is the grid's
// own close (`commitPendingEdit`), as are a filter change and a row leaving
// the display.
const ROUTES: Route[] = [
  ["Enter", (_r, { editor }, value) => editor.commit(value, "down")],
  ["blur", (_r, { editor }, value) => editor.commit(value)],
  [
    "Tab",
    (_r, { controller }, value) => {
      controller.setEditValue(value);
      controller.handleKey(tabKey, "tabular");
    },
  ],
  [
    "a cursor move",
    (runtime, { controller }, value) => {
      controller.setEditValue(value);
      runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
        { path: orders, ...cell("o4") },
        "take",
      );
    },
  ],
];

describe("a commit of the value the edit started from writes nothing", () => {
  it.each(ROUTES)("an untouched editor committed by %s", (_name, commit) => {
    const { runtime, committed } = gridRuntime();
    const opened = openEditor(runtime, "o2");

    commit(runtime, opened, "o2");

    expect(opened.controller.getState().editing).toBe(null);
    expect(committed).not.toHaveBeenCalled();
    expect(valueOf(runtime, "o2")).toBe("o2");
  });

  it.each(ROUTES)("a changed value committed by %s writes", (_name, commit) => {
    const { runtime, committed } = gridRuntime();
    const opened = openEditor(runtime, "o2");

    commit(runtime, opened, "changed");

    expect(committed).toHaveBeenCalledTimes(1);
    expect(committed.mock.calls[0][0]).toEqual([
      { rowKey: "o2", colId: "name", value: "changed" },
    ]);
    expect(valueOf(runtime, "o2")).toBe("changed");
  });

  it("text typed back as it was is unchanged", () => {
    const { runtime, committed } = gridRuntime();
    const { controller, editor } = openEditor(runtime, "o2");
    controller.setEditValue("o");
    controller.setEditValue("o2x");
    controller.setEditValue("o2");

    editor.commit("o2", "down");

    expect(committed).not.toHaveBeenCalled();
  });

  it("a type-opened edit whose text equals the cell's value is unchanged", () => {
    const { runtime, committed } = gridRuntime();
    const { editor } = openEditor(runtime, "o2", "name", "o2");

    editor.commit("o2", "down");

    expect(committed).not.toHaveBeenCalled();
  });

  it("a number typed in another format is compared as the number it parses to", () => {
    const { runtime, committed } = gridRuntime();
    const { editor } = openEditor(runtime, "o2", "qty", "1,000");
    const parsed = parseNumericInput("1,000");
    if (!parsed.ok) throw new Error("expected 1,000 to parse");

    editor.commit(parsed.value, "down");
    expect(committed).not.toHaveBeenCalled();

    const again = openEditor(runtime, "o2", "qty", "1,001");
    again.editor.commit(1001, "down");
    expect(committed).toHaveBeenCalledTimes(1);
    expect(valueOf(runtime, "o2", "qty")).toBe(1001);
  });

  it('an empty cell committed empty is unchanged; null, undefined and "" are all empty', () => {
    const { runtime, committed } = gridRuntime();
    const { editor } = openEditor(runtime, "o2", "note");
    editor.commit(undefined, "down");
    expect(committed).not.toHaveBeenCalled();

    // A text editor shows an empty cell as "" and commits that untouched.
    const again = openEditor(runtime, "o2", "note");
    again.editor.commit("", "down");
    expect(committed).not.toHaveBeenCalled();
    expect(valueOf(runtime, "o2", "note")).toBe(null);
  });
});

describe("a host write to the cell an editor is open on (owner ruling 28)", () => {
  it("an untouched text editor on an empty cell, committed after the host write, leaves the host's value", () => {
    const { runtime, committed } = gridRuntime();
    const { editor } = openEditor(runtime, "o2", "note");
    runtime.level(orders).writeCell(cell("o2", "note"), "host");
    committed.mockClear();

    // The text editor opened on the empty cell showing "".
    editor.commit("", "down");

    expect(committed).not.toHaveBeenCalled();
    expect(valueOf(runtime, "o2", "note")).toBe("host");
  });

  it("an untouched editor committed after the host write leaves the host's value", () => {
    const { runtime, committed } = gridRuntime();
    const { editor } = openEditor(runtime, "o2");
    runtime.level(orders).writeCell(cell("o2"), "host");
    committed.mockClear();

    // The editor still holds the text it opened with.
    editor.commit("o2", "down");

    expect(committed).not.toHaveBeenCalled();
    expect(valueOf(runtime, "o2")).toBe("host");
  });

  it("a typed value committed after the host write replaces it", () => {
    const { runtime } = gridRuntime();
    const { controller, editor } = openEditor(runtime, "o2");
    controller.setEditValue("typed");
    runtime.level(orders).writeCell(cell("o2"), "host");

    editor.commit("typed", "down");

    expect(valueOf(runtime, "o2")).toBe("typed");
  });

  it("Escape after the host write shows the host's value", () => {
    const { runtime } = gridRuntime();
    const { controller } = openEditor(runtime, "o2");
    controller.setEditValue("typed");
    runtime.level(orders).writeCell(cell("o2"), "host");

    controller.cancelEdit();

    expect(controller.getState().editing).toBe(null);
    expect(valueOf(runtime, "o2")).toBe("host");
  });
});

describe("an unchanged commit inside a single-column cell range", () => {
  it("still fills the range's other cells, and does not write the edited cell", () => {
    const { runtime, committed } = gridRuntime();
    // The range runs from o3 up to the cursor on o1; the edit opens there.
    runtimeInternalsFor(runtime).cursorManager.setCellRange(
      orders,
      cell("o3"),
      cell("o1"),
      "take",
    );
    const { editor } = openEditor(runtime, "o1");
    runtime.level(orders).writeCell(cell("o1"), "host");
    committed.mockClear();

    editor.commit("o1", "stay");

    expect(committed).toHaveBeenCalledTimes(1);
    expect(committed.mock.calls[0][0]).toMatchObject([
      { rowKey: "o2", colId: "name", value: "o1" },
      { rowKey: "o3", colId: "name", value: "o1" },
    ]);
    expect(valueOf(runtime, "o1")).toBe("host");
    expect(valueOf(runtime, "o2")).toBe("o1");
    expect(valueOf(runtime, "o3")).toBe("o1");
  });
});

describe("a REST source", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  function restRuntime() {
    const patchCell = vi.fn(
      async (_op: Extract<CommitOp, { kind: "set" }>): Promise<WriteAnswer> =>
        ({}),
    );
    const { runtime, committed } = gridRuntime(
      restGridDataSource<undefined>({
        schema,
        endpoints: {
          orders: () => ({
            fetchPage: async () => ({
              nodes: KEYS.map((key) => ({
                rowKey: key,
                levelName: "orders",
                columns: startColumns(key),
              })),
            }),
            rowQuery: sourceOwnedRowQuery<undefined>({
              page: 0,
              pageSize: 50,
            }),
            commit: commitEach({ patchCell }),
          }),
        },
      }),
    );
    return { runtime, committed, patchCell };
  }

  it("sends no PATCH for an unchanged commit", async () => {
    const { runtime, committed, patchCell } = restRuntime();
    await settle();
    const { editor } = openEditor(runtime, "o2");

    editor.commit("o2", "down");
    await settle();

    expect(patchCell).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
  });

  it("sends a PATCH for a changed commit", async () => {
    const { runtime, patchCell } = restRuntime();
    await settle();
    const { editor } = openEditor(runtime, "o2");

    editor.commit("changed", "down");
    await settle();

    expect(patchCell).toHaveBeenCalledTimes(1);
    expect(patchCell.mock.calls[0][0]).toMatchObject({ value: "changed" });
  });
});
