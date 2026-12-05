import { describe, expect, it, vi } from "vitest";
import { createGridController } from "./controller";
import { capabilitiesFor } from "../types/capabilities";
import {
  CELL_EDITING_GRID,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
} from "../types/interaction";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type {
  CellNavigationIntent,
  RowNavigationIntent,
} from "../types/action";
import type { Coord, GridPath } from "../types/identity";
import type { ColumnSchema } from "../types/schema";
import type { DisplayedRows, LevelRow } from "../types/level-row";
import { buildDisplayed } from "../pipeline/stages/build-displayed";

const path = rootPath("rows");
const TestEditor = () => null;
const cols: ColumnSchema[] = [
  {
    id: "a",
    name: "A",
    renderCell: ({ value }) => String(value ?? ""),
    edit: {
      editor: TestEditor,
      startsOn: ["enter", "type", "doubleClick"],
    },
  },
  {
    id: "b",
    name: "B",
    renderCell: ({ value }) => String(value ?? ""),
    edit: {
      editor: TestEditor,
      startsOn: ["enter", "type", "doubleClick"],
    },
  },
];

// A stand-in for the runtime's `isCellEditable`, not a copy of it: the
// controller only asks the predicate. Which rows the runtime refuses is
// tested through `createGridRuntime` (runtime/structural-rows.test.ts,
// rollup-rows.test.ts, saving-draft.test.ts).
const cellEditable = (_row: LevelRow, column: ColumnSchema): boolean =>
  column.edit !== undefined;

function makeRows(
  specs: Array<{ key: string; kind: LevelRow["kind"] }>,
): DisplayedRows {
  const rows: LevelRow[] = specs.map((s): LevelRow => {
    const id = makeLevelRowId(path, s.kind, s.key);
    const rowSelectable = capabilitiesFor(s.kind).rowSelectable;
    if (s.kind === "data") {
      return {
        kind: "data",
        id,
        rowSelectable,
        columns: {},
        source: { rowKey: s.key, levelName: "rows", columns: {} },
      };
    }
    if (s.kind === "footer") {
      return {
        kind: "footer",
        id,
        rowSelectable,
        columns: {},
        source: { rowKey: s.key, columns: {} },
      };
    }
    if (s.kind === "group") {
      return {
        kind: "group",
        id,
        rowSelectable,
        columns: {},
        group: { colId: "c", key: s.key, label: s.key, count: 0 },
        tree: {
          depth: 0,
          parentId: null,
          childCount: 0,
          expanded: false,
          positionInSet: 1,
          setSize: 1,
          context: false,
        },
      };
    }
    if (s.kind === "phantom") {
      return {
        kind: "phantom",
        id,
        rowSelectable,
        columns: {},
        source: { rowKey: s.key, columns: {}, state: { kind: "editing" } },
      };
    }
    return {
      kind: s.kind,
      id,
      rowSelectable,
      columns: {},
      source: { rowKey: s.key, levelName: "rows", columns: {} },
    };
  });
  return buildDisplayed(rows);
}

const displayed = makeRows([
  { key: "r0", kind: "data" },
  { key: "r1", kind: "data" },
]);

function makeController(
  opts: {
    onNavigate?: (intent: CellNavigationIntent) => void;
    clearCellRange?: (path: GridPath) => void;
    writeValue?: (
      coord: Coord,
      newValue: unknown,
      editedCellUnchanged: boolean,
    ) => void;
  } = {},
) {
  return createGridController({
    path,
    interaction: CELL_EDITING_GRID,
    getDisplayed: () => displayed,
    getSchema: () => cols,
    isCellEditable: cellEditable,
    onNavigateCell: opts.onNavigate,
    clearCellRange: opts.clearCellRange,
    writeValue: opts.writeValue,
  });
}

describe("GridController — verbs", () => {
  it("routes Enter and Space to activation when the source is readonly", () => {
    const activateCell = vi.fn();
    const controller = createGridController({
      path,
      interaction: CELL_EDITING_GRID,
      getDisplayed: () => displayed,
      getSchema: () => [
        {
          ...cols[0],
          activation: {
            startsOn: ["enter", "space"],
            describe: "Expand row",
            run: () => {},
          },
        },
      ],
      isCellEditable: () => false,
      activateCell,
    });
    const coord = { rowId: makeRowId(path, "r0"), colId: "a" };
    controller.setLiveCellFocus(coord);

    for (const [key, gesture] of [
      ["Enter", "enter"],
      [" ", "space"],
    ] as const) {
      expect(
        controller.handleKey(
          {
            key,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
          } as KeyboardEvent,
          "tabular",
        ),
      ).toBe(true);
      expect(activateCell).toHaveBeenLastCalledWith(coord, {
        kind: "keyboard",
        gesture,
      });
    }
    expect(controller.getState().editing).toBeNull();
  });

  it("uses Space for row expansion and leaves Enter unhandled", () => {
    const onNavigateRow = vi.fn<(intent: RowNavigationIntent) => void>();
    const controller = createGridController({
      path,
      interaction: ROW_PRIMARY_MASTER_DETAIL,
      getDisplayed: () => displayed,
      getSchema: () => cols,
      isCellEditable: cellEditable,
      onNavigateRow,
    });
    controller.setLiveRowFocus(makeRowId(path, "r0"));

    expect(
      controller.handleKey(
        {
          key: " ",
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        "tabular",
      ),
    ).toBe(true);
    expect(onNavigateRow).toHaveBeenLastCalledWith({
      type: "toggleActiveRowExpansion",
    });

    expect(
      controller.handleKey(
        {
          key: "Enter",
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        "tabular",
      ),
    ).toBe(false);
    expect(onNavigateRow).toHaveBeenCalledTimes(1);
  });

  it("routes configured Enter activation through the core row command", () => {
    const onNavigateRow = vi.fn<(intent: RowNavigationIntent) => void>();
    const activateRow = vi.fn(() => true);
    const controller = createGridController({
      path,
      interaction: ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
      getDisplayed: () => displayed,
      getSchema: () => cols,
      isCellEditable: cellEditable,
      onNavigateRow,
      activateRow,
    });
    const rowId = makeRowId(path, "r0");
    controller.setLiveRowFocus(rowId);

    expect(
      controller.handleKey(
        {
          key: "Enter",
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        "tabular",
      ),
    ).toBe(true);
    expect(activateRow).toHaveBeenCalledWith(rowId, {
      kind: "keyboard",
      gesture: "enter",
    });
    expect(onNavigateRow).not.toHaveBeenCalled();
  });

  it("startEdit / cancelEdit toggle the editor without writing selection", () => {
    const c = makeController();
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    expect(c.getState().editing).toEqual({
      id: expect.any(Number),
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      editStart: { trigger: "enter" },
    });
    expect(c.getState().cellSelection).toBe(null);
    c.cancelEdit();
    expect(c.getState().editing).toBe(null);
  });

  it("gives every edit a new id, also one that replaces an open edit on the same cell", () => {
    const c = makeController();
    const coord = { rowId: makeRowId(path, "r0"), colId: "a" };
    c.startEdit(coord, "enter");
    const first = c.getState().editing!.id;
    c.startEdit(coord, "doubleClick");
    expect(c.getState().editing!.id).not.toBe(first);
  });

  it("an edit's editor callbacks act on that edit and do nothing once it has ended", () => {
    const writeValue = vi.fn();
    const c = makeController({ writeValue });
    const r0 = { rowId: makeRowId(path, "r0"), colId: "a" };
    const r1 = { rowId: makeRowId(path, "r1"), colId: "a" };
    c.startEdit(r0, "enter");
    const first = c.editorCallbacks(c.getState().editing!.id, "tabular");
    first.setValue("x");
    expect(c.getState().editing?.pending).toEqual({ value: "x" });

    // Another edit replaces it: the first edit's callbacks do nothing.
    c.startEdit(r1, "enter");
    first.setValue("y");
    first.cancel();
    first.commit("late");
    expect(c.getState().editing?.coord).toEqual(r1);
    expect(c.getState().editing?.pending).toBeUndefined();
    expect(writeValue).not.toHaveBeenCalled();

    // The second edit's callbacks act until it closes, then do nothing.
    const second = c.editorCallbacks(c.getState().editing!.id, "tabular");
    second.commit("v");
    expect(writeValue).toHaveBeenCalledWith(r1, "v", false);
    c.startEdit(r0, "enter");
    second.cancel();
    expect(c.getState().editing?.coord).toEqual(r0);
  });

  it("cancelEdit reads no rows, so it closes an edit after the rows became unreadable", () => {
    let readable = true;
    const c = createGridController({
      path,
      interaction: CELL_EDITING_GRID,
      getDisplayed: () => {
        if (!readable) throw new Error("GridRuntime has been disposed.");
        return displayed;
      },
      getSchema: () => cols,
      isCellEditable: cellEditable,
    });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    readable = false;
    c.cancelEdit();
    expect(c.getState().editing).toBe(null);
  });

  it("commitEdit closes the editor and forwards the new value to writeValue", () => {
    const writeValue = vi.fn();
    const c = makeController({ writeValue });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.commitEdit("after", "stay", "tabular");
    expect(c.getState().editing).toBe(null);
    expect(writeValue).toHaveBeenCalledWith(
      { rowId: makeRowId(path, "r0"), colId: "a" },
      "after",
      false,
    );
  });

  it("commitEdit queues no focus effect: the editor overlay returns focus", () => {
    const c = makeController({ writeValue: vi.fn() });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.flushEffects();
    c.commitEdit("v", "stay", "tabular");
    expect(c.effects.getState()).toEqual([]);
  });

  it("commitEdit closes the editor before it writes", () => {
    let editingDuringWrite: unknown = "unset";
    const c = makeController({
      writeValue: () => {
        editingDuringWrite = c.getState().editing;
      },
    });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.commitEdit("v", "stay", "tabular");
    expect(editingDuringWrite).toBe(null);
  });

  it("commitPendingEdit writes the value the editor last reported", () => {
    const writeValue = vi.fn();
    const c = makeController({ writeValue });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.setEditValue("first");
    c.setEditValue("second");
    c.commitPendingEdit();
    expect(c.getState().editing).toBe(null);
    expect(writeValue).toHaveBeenCalledTimes(1);
    expect(writeValue).toHaveBeenCalledWith(
      { rowId: makeRowId(path, "r0"), colId: "a" },
      "second",
      false,
    );
  });

  it("commitPendingEdit cancels an edit whose editor never reported", () => {
    const writeValue = vi.fn();
    const c = makeController({ writeValue });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.commitPendingEdit();
    expect(c.getState().editing).toBe(null);
    expect(writeValue).not.toHaveBeenCalled();
  });

  describe("Tab in an open editor", () => {
    const tab = (shiftKey = false) =>
      ({
        key: "Tab",
        ctrlKey: false,
        metaKey: false,
        shiftKey,
        altKey: false,
      }) as KeyboardEvent;
    const coord = { rowId: makeRowId(path, "r0"), colId: "a" };

    it("commits the reported value and moves next", () => {
      const writeValue = vi.fn();
      const onNavigate = vi.fn();
      const c = makeController({ writeValue, onNavigate });
      c.startEdit(coord, "enter");
      c.setEditValue("typed");

      expect(c.handleKey(tab(), "tabular")).toBe(true);

      expect(c.getState().editing).toBe(null);
      expect(writeValue.mock.calls).toEqual([[coord, "typed", false]]);
      expect(onNavigate).toHaveBeenCalledWith(
        { type: "commitMove", target: "next" },
        "tabular",
      );
    });

    it("cancels without a write when nothing is reported, and moves prev", () => {
      const writeValue = vi.fn();
      const onNavigate = vi.fn();
      const c = makeController({ writeValue, onNavigate });
      c.startEdit(coord, "enter");
      c.setEditValue("withdrawn");
      c.clearEditValue();

      expect(c.handleKey(tab(true), "tabular")).toBe(true);

      expect(c.getState().editing).toBe(null);
      expect(writeValue).not.toHaveBeenCalled();
      expect(onNavigate).toHaveBeenCalledWith(
        { type: "commitMove", target: "prev" },
        "tabular",
      );
    });
  });

  it("focus queues only browser focus without changing grid state", () => {
    const c = makeController();
    c.setLiveCellFocus({ rowId: makeRowId(path, "r0"), colId: "a" });
    c.setCellSelection({
      anchor: { rowId: makeRowId(path, "r0"), colId: "a" },
      head: { rowId: makeRowId(path, "r1"), colId: "a" },
    });
    const before = c.getState();

    c.focus();

    expect(c.getState()).toBe(before);
    expect(c.effects.getState()).toEqual([{ type: "focusContainer" }]);
  });

  it("commitEdit with commit='next' emits a commit movement intent", () => {
    const onNavigate = vi.fn();
    const c = makeController({ onNavigate });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.commitEdit("x", "next", "cards");
    expect(onNavigate).toHaveBeenCalledWith(
      {
        type: "commitMove",
        target: "next",
      },
      "cards",
    );
  });

  it("commitEdit with commit='down' emits a commit movement intent", () => {
    const onNavigate = vi.fn();
    const c = makeController({ onNavigate });
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    c.commitEdit("x", "down", "tabular");
    expect(onNavigate).toHaveBeenCalledWith(
      {
        type: "commitMove",
        target: "down",
      },
      "tabular",
    );
  });

  it("flushEffects clears the queue", () => {
    const c = makeController();
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    expect(c.effects.getState().length).toBeGreaterThan(0);
    c.flushEffects();
    expect(c.effects.getState()).toEqual([]);
  });

  it("does not start editing when the target column has no editor", () => {
    const c = createGridController({
      path,
      interaction: CELL_EDITING_GRID,
      getDisplayed: () => displayed,
      getSchema: () => [
        {
          id: "a",
          name: "A",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      isCellEditable: cellEditable,
    });

    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");

    expect(c.getState().editing).toBe(null);
  });

  it("does not let direct startEdit bypass edit.startsOn", () => {
    const c = createGridController({
      path,
      interaction: CELL_EDITING_GRID,
      getDisplayed: () => displayed,
      getSchema: () => [
        {
          id: "a",
          name: "A",
          renderCell: ({ value }) => String(value ?? ""),
          edit: { editor: TestEditor, startsOn: ["enter"] },
        },
      ],
      isCellEditable: cellEditable,
    });

    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "doubleClick");
    expect(c.getState().editing).toBe(null);

    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    expect(c.getState().editing).toEqual({
      id: expect.any(Number),
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      editStart: { trigger: "enter" },
    });
  });
});

describe("GridController — effects channel identity", () => {
  it("preserves array reference across no-op transitions", () => {
    const c = makeController();
    c.startEdit({ rowId: makeRowId(path, "r0"), colId: "a" }, "enter");
    const before = c.effects.getState();
    c.flushEffects();
    const empty = c.effects.getState();
    c.cancelEdit();
    c.flushEffects();
    const empty2 = c.effects.getState();
    c.clearCellSelection();
    expect(c.effects.getState()).toBe(empty2);
    // Sanity: the *first* effect array is distinct from the post-flush one.
    expect(before).not.toBe(empty);
  });
});
