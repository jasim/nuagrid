import { describe, expect, it, vi } from "vitest";
import {
  keyEventToCellIntent as parseCellIntent,
  keyEventToRowIntent as parseRowIntent,
  rowSelectionGestureFromModifiers,
} from "./key-handling";
import { capabilitiesFor } from "../types/capabilities";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_ACTIVE_ROW,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_MULTISELECT_LIST,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
} from "../types/interaction";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { ControllerState } from "../types/controller-state";
import type { ColumnSchema } from "../types/schema";
import type { DisplayedRows, LevelRow } from "../types/level-row";
import { buildDisplayed } from "../pipeline/stages/build-displayed";

const path = rootPath("rows");
const TestEditor = () => null;
const testColumn = (id: string, name: string): ColumnSchema => ({
  id,
  name,
  renderCell: ({ value }) => String(value ?? ""),
  edit: {
    editor: TestEditor,
    startsOn: ["enter", "type", "doubleClick"],
  },
});
const cols: ColumnSchema[] = [
  testColumn("a", "A"),
  testColumn("b", "B"),
  testColumn("c", "C"),
];
// A stand-in for the runtime's `isCellEditable`: here every focused cell
// whose column has an editor is editable. `keyEventToCellIntent` only asks the
// predicate; which rows the runtime says no to (opening/closing/rollup rows,
// readonly sources, a draft that takes no edits) is tested through
// `createGridRuntime` in runtime/structural-rows.test.ts and its neighbours.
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

const baseState: ControllerState = {
  liveCellFocus: null,
  cellSelection: null,
  editing: null,
  liveRowFocus: null,
  rowSelection: null,
};

function focusAt(rowKey: string, colId: string): ControllerState {
  const c = { rowId: makeRowId(path, rowKey), colId };
  return {
    liveCellFocus: c,
    cellSelection: { anchor: c, head: c },
    editing: null,
    liveRowFocus: null,
    rowSelection: null,
  };
}

function keyEventToCellIntent(
  e: KeyboardEvent,
  state: ControllerState,
  displayed: DisplayedRows,
  schema: ColumnSchema[],
  isCellEditable: (row: LevelRow, column: ColumnSchema) => boolean,
) {
  return parseCellIntent(
    e,
    CELL_EDITING_GRID,
    state,
    displayed,
    schema,
    isCellEditable,
    "tabular",
  );
}

function keyEventToRowIntent(e: KeyboardEvent, state: ControllerState) {
  return parseRowIntent(e, ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION, state);
}

function ev(key: string, mods: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  } as unknown as KeyboardEvent;
}

describe("rowSelectionGestureFromModifiers", () => {
  it("maps plain, Shift, and platform-toggle gestures", () => {
    expect(
      rowSelectionGestureFromModifiers({
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      }),
    ).toBe("replace");
    expect(
      rowSelectionGestureFromModifiers({
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
      }),
    ).toBe("extend");
    expect(
      rowSelectionGestureFromModifiers({
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
      }),
    ).toBe("toggle");
    expect(
      rowSelectionGestureFromModifiers({
        ctrlKey: false,
        metaKey: true,
        shiftKey: false,
      }),
    ).toBe("toggle");
  });
});

describe("keyEventToCellIntent", () => {
  const displayed = makeRows([
    { key: "r0", kind: "data" },
    { key: "r1", kind: "data" },
    { key: "r2", kind: "footer" },
  ]);

  it("returns null in edit mode for every key but Tab", () => {
    const editing: ControllerState = {
      liveCellFocus: { rowId: makeRowId(path, "r0"), colId: "a" },
      cellSelection: {
        anchor: { rowId: makeRowId(path, "r0"), colId: "a" },
        head: { rowId: makeRowId(path, "r0"), colId: "a" },
      },
      editing: {
        id: 0,
        coord: { rowId: makeRowId(path, "r0"), colId: "a" },
        editStart: { trigger: "doubleClick" },
        startValue: undefined,
      },
      liveRowFocus: null,
      rowSelection: null,
    };
    expect(
      keyEventToCellIntent(
        ev("ArrowDown"),
        editing,
        displayed,
        cols,
        cellEditable,
      ),
    ).toBe(null);
    expect(
      keyEventToCellIntent(
        ev("Escape"),
        editing,
        displayed,
        cols,
        cellEditable,
      ),
    ).toBe(null);
    // Tab never leaves a cell grid: the grid closes the edit and moves on.
    expect(
      keyEventToCellIntent(ev("Tab"), editing, displayed, cols, cellEditable),
    ).toEqual({ type: "closeEditAndMove", target: "next" });
    expect(
      keyEventToCellIntent(
        ev("Tab", { shiftKey: true }),
        editing,
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({ type: "closeEditAndMove", target: "prev" });
  });

  it("leaves Tab and Shift+Tab to an editor that handles Tab", () => {
    const TabEditor = () => null;
    TabEditor.handlesTab = true;
    const tabColumns: ColumnSchema[] = [
      testColumn("a", "A"),
      {
        ...testColumn("b", "B"),
        edit: { editor: TabEditor, startsOn: ["enter"] },
      },
    ];
    const editingAt = (colId: string): ControllerState => {
      const coord = { rowId: makeRowId(path, "r0"), colId };
      return {
        liveCellFocus: coord,
        cellSelection: { anchor: coord, head: coord },
        editing: {
          id: 0,
          coord,
          editStart: { trigger: "enter" },
          startValue: undefined,
        },
        liveRowFocus: null,
        rowSelection: null,
      };
    };

    for (const shiftKey of [false, true]) {
      expect(
        keyEventToCellIntent(
          ev("Tab", { shiftKey }),
          editingAt("b"),
          displayed,
          tabColumns,
          cellEditable,
        ),
      ).toBe(null);
    }
    // Only the edited column's editor decides; column a's editor does not.
    expect(
      keyEventToCellIntent(
        ev("Tab"),
        editingAt("a"),
        displayed,
        tabColumns,
        cellEditable,
      ),
    ).toEqual({ type: "closeEditAndMove", target: "next" });
    expect(
      keyEventToCellIntent(
        ev("Tab", { shiftKey: true }),
        editingAt("a"),
        displayed,
        tabColumns,
        cellEditable,
      ),
    ).toEqual({ type: "closeEditAndMove", target: "prev" });
  });

  it("emits focusFirstCell when there is no live focus and an arrow is pressed", () => {
    const r = keyEventToCellIntent(
      ev("ArrowDown"),
      baseState,
      displayed,
      cols,
      cellEditable,
    );
    expect(r).toEqual({ type: "focusFirstCell" });
  });

  it("ignores edit-trigger keys when there is no live focus", () => {
    expect(
      keyEventToCellIntent(
        ev("Enter"),
        baseState,
        displayed,
        cols,
        cellEditable,
      ),
    ).toBe(null);
    expect(
      keyEventToCellIntent(ev("a"), baseState, displayed, cols, cellEditable),
    ).toBe(null);
  });

  it("Escape clears selection when one exists", () => {
    expect(
      keyEventToCellIntent(
        ev("Escape"),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({ type: "clearCellSelection" });
  });

  it("Escape clears row selection when no cell range exists", () => {
    const state = {
      ...focusAt("r0", "a"),
      cellSelection: null,
      rowSelection: new Set([makeRowId(path, "r0")]),
    };

    expect(
      keyEventToCellIntent(ev("Escape"), state, displayed, cols, cellEditable),
    ).toEqual({ type: "clearRowSelection" });
  });

  it("reserves Shift+Space for independent row selection", () => {
    expect(
      parseCellIntent(
        ev(" ", { shiftKey: true }),
        CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
        "tabular",
      ),
    ).toEqual({ type: "toggleActiveRowSelection" });
    expect(
      parseCellIntent(
        ev(" "),
        CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
        "tabular",
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: "type",
      initial: " ",
    });
    expect(
      parseCellIntent(
        ev(" ", { shiftKey: true }),
        CELL_EDITING_GRID,
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
        "tabular",
      ),
    ).toBe(null);
  });

  it("ArrowDown emits a moveRow intent", () => {
    const r = keyEventToCellIntent(
      ev("ArrowDown"),
      focusAt("r0", "a"),
      displayed,
      cols,
      cellEditable,
    );
    expect(r).toEqual({
      type: "moveRow",
      direction: "down",
      colPolicy: "preserve",
      extend: false,
    });
  });

  it("uses the configured cards arrow policy for visual field order", () => {
    expect(
      parseCellIntent(
        ev("ArrowDown"),
        CELL_EDITING_GRID,
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
        "cards",
      ),
    ).toEqual({ type: "commitMove", target: "next" });
    expect(
      parseCellIntent(
        ev("ArrowUp"),
        CELL_EDITING_GRID,
        focusAt("r0", "b"),
        displayed,
        cols,
        cellEditable,
        "cards",
      ),
    ).toEqual({ type: "commitMove", target: "prev" });
  });

  it("uses the configured cards arrow policy for left and right fields", () => {
    expect(
      parseCellIntent(
        ev("ArrowRight"),
        CELL_EDITING_GRID,
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
        "cards",
      ),
    ).toEqual({ type: "commitMove", target: "next" });
    expect(
      parseCellIntent(
        ev("ArrowLeft"),
        CELL_EDITING_GRID,
        focusAt("r0", "b"),
        displayed,
        cols,
        cellEditable,
        "cards",
      ),
    ).toEqual({ type: "commitMove", target: "prev" });
  });

  it("Shift+ArrowDown sets extend on moveRow", () => {
    const r = keyEventToCellIntent(
      ev("ArrowDown", { shiftKey: true }),
      focusAt("r0", "a"),
      displayed,
      cols,
      cellEditable,
    );
    expect(r).toEqual({
      type: "moveRow",
      direction: "down",
      colPolicy: "preserve",
      extend: true,
    });
  });

  it("Tab emits target movement for coordinator resolution", () => {
    expect(
      keyEventToCellIntent(
        ev("Tab"),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({ type: "commitMove", target: "next" });
    expect(
      keyEventToCellIntent(
        ev("Tab", { shiftKey: true }),
        focusAt("r0", "b"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({ type: "commitMove", target: "prev" });
  });

  it("Enter opens an edit", () => {
    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: "enter",
    });
  });

  it("falls back to configured cell-grid row activation on Enter", () => {
    const rowId = makeRowId(path, "r0");
    expect(
      parseCellIntent(
        ev("Enter"),
        {
          ...CELL_GRID_WITH_ACTIVE_ROW,
          activeRow: {
            kind: "from-active-cell",
            activation: { startsOn: ["enter"] },
          },
        },
        focusAt("r0", "a"),
        displayed,
        [{ ...cols[0], edit: undefined }, cols[1]],
        cellEditable,
        "tabular",
      ),
    ).toEqual({
      type: "activateRow",
      rowId,
      coord: { rowId, colId: "a" },
      trigger: { kind: "keyboard", gesture: "enter" },
    });
  });

  it("passes over a column's activation on summary cells to row activation", () => {
    const summaryRows = makeRows([
      { key: "r0", kind: "data" },
      { key: "r0", kind: "rollup" },
      { key: "s", kind: "subtotal" },
    ]);
    const activationColumns = [
      {
        ...testColumn("a", "A"),
        activation: {
          startsOn: ["enter", "space"] as const,
          describe: "Open",
          run: () => {},
        },
      },
    ];
    const config = {
      ...CELL_GRID_WITH_ACTIVE_ROW,
      activeRow: {
        kind: "from-active-cell",
        activation: { startsOn: ["enter"] },
      },
    } as const;
    const at = (rowId: ReturnType<typeof makeRowId>): ControllerState => {
      const c = { rowId, colId: "a" };
      return { ...baseState, liveCellFocus: c, cellSelection: { anchor: c, head: c } };
    };
    const parse = (key: string, rowId: ReturnType<typeof makeRowId>) =>
      parseCellIntent(
        ev(key),
        config,
        at(rowId),
        summaryRows,
        activationColumns,
        () => false,
        "tabular",
      );

    const data = makeRowId(path, "r0");
    expect(parse("Enter", data)).toMatchObject({ type: "activateCell" });
    for (const rowId of [
      makeLevelRowId(path, "rollup", "r0"),
      makeLevelRowId(path, "subtotal", "s"),
    ]) {
      expect(parse("Enter", rowId)).toEqual({
        type: "activateRow",
        rowId,
        coord: { rowId, colId: "a" },
        trigger: { kind: "keyboard", gesture: "enter" },
      });
      expect(parse(" ", rowId)).toBeNull();
    }
  });

  it("Enter and Space activate cells that own those gestures", () => {
    const expansionColumns = [
      {
        ...testColumn("a", "A"),
        edit: {
          editor: TestEditor,
          startsOn: ["type", "doubleClick"] as const,
        },
        activation: {
          startsOn: ["enter", "space"] as const,
          describe: "Expand row",
          run: () => {},
        },
      },
      testColumn("b", "B"),
    ];

    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "a"),
        displayed,
        expansionColumns,
        cellEditable,
      ),
    ).toEqual({
      type: "activateCell",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: { kind: "keyboard", gesture: "enter" },
    });
    expect(
      keyEventToCellIntent(
        ev(" "),
        focusAt("r0", "a"),
        displayed,
        expansionColumns,
        cellEditable,
      ),
    ).toEqual({
      type: "activateCell",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: { kind: "keyboard", gesture: "space" },
    });
  });

  it("routes overlapping Enter and Space by runtime editability", () => {
    const expansionColumns = [
      {
        ...testColumn("a", "A"),
        activation: {
          startsOn: ["enter", "space"] as const,
          describe: "Expand row",
          run: () => {},
        },
      },
    ];
    const state = focusAt("r0", "a");

    expect(
      parseCellIntent(
        ev("Enter"),
        CELL_EDITING_GRID,
        state,
        displayed,
        expansionColumns,
        () => true,
        "tabular",
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: "enter",
    });
    expect(
      parseCellIntent(
        ev("Enter"),
        CELL_EDITING_GRID,
        state,
        displayed,
        expansionColumns,
        () => false,
        "tabular",
      ),
    ).toEqual({
      type: "activateCell",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: { kind: "keyboard", gesture: "enter" },
    });
    expect(
      parseCellIntent(
        ev(" "),
        CELL_EDITING_GRID,
        state,
        displayed,
        expansionColumns,
        () => true,
        "tabular",
      ),
    ).toEqual({
      type: "activateCell",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: { kind: "keyboard", gesture: "space" },
    });
  });

  it("keeps Enter as edit on ordinary cells", () => {
    const expansionColumns = [
      {
        ...testColumn("a", "A"),
        activation: {
          startsOn: ["space"] as const,
          describe: "Expand row",
          run: () => {},
        },
      },
      testColumn("b", "B"),
    ];

    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "b"),
        displayed,
        expansionColumns,
        cellEditable,
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "b" },
      trigger: "enter",
    });
  });

  it("printable key opens a 'type' edit and forwards the keystroke", () => {
    expect(
      keyEventToCellIntent(
        ev("z"),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: "type",
      initial: "z",
    });
  });

  describe("Delete and Backspace", () => {
    const disabledCols = [
      { ...cols[0], disableBackspaceCellClear: true as const },
      ...cols.slice(1),
    ];

    it("clear the focused cell of an editable column", () => {
      for (const key of ["Delete", "Backspace"]) {
        expect(
          keyEventToCellIntent(
            ev(key),
            focusAt("r0", "a"),
            displayed,
            cols,
            cellEditable,
          ),
        ).toEqual({
          type: "clearCell",
          coord: { rowId: makeRowId(path, "r0"), colId: "a" },
        });
      }
    });

    it("do nothing on a column that disables clearing", () => {
      for (const key of ["Delete", "Backspace"]) {
        expect(
          keyEventToCellIntent(
            ev(key),
            focusAt("r0", "a"),
            displayed,
            disabledCols,
            cellEditable,
          ),
        ).toBe(null);
      }
    });

    it("do nothing where the cell cannot be edited", () => {
      expect(
        keyEventToCellIntent(
          ev("Delete"),
          focusAt("r0", "a"),
          displayed,
          cols,
          () => false,
        ),
      ).toBe(null);
    });

    it("leave modified presses to the browser and the app", () => {
      for (const key of ["Delete", "Backspace"]) {
        for (const mods of [
          { metaKey: true },
          { ctrlKey: true },
          { altKey: true },
          { shiftKey: true },
        ]) {
          expect(
            keyEventToCellIntent(
              ev(key, mods),
              focusAt("r0", "a"),
              displayed,
              cols,
              cellEditable,
            ),
          ).toBe(null);
        }
      }
    });
  });

  it("does not open a 'type' edit on Ctrl+letter", () => {
    expect(
      keyEventToCellIntent(
        ev("z", { ctrlKey: true }),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toBe(null);
  });

  it("respects column.edit.startsOn — opt out of 'type'", () => {
    const restricted: ColumnSchema[] = [
      {
        ...testColumn("a", "A"),
        edit: { editor: TestEditor, startsOn: ["enter"] },
      },
      testColumn("b", "B"),
      testColumn("c", "C"),
    ];
    expect(
      keyEventToCellIntent(
        ev("z"),
        focusAt("r0", "a"),
        displayed,
        restricted,
        cellEditable,
      ),
    ).toBe(null);
    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "a"),
        displayed,
        restricted,
        cellEditable,
      ),
    ).toEqual({
      type: "startEdit",
      coord: { rowId: makeRowId(path, "r0"), colId: "a" },
      trigger: "enter",
    });
  });

  it("does not treat renderability as editability without edit behavior", () => {
    const noEditor: ColumnSchema[] = [
      {
        id: "a",
        name: "A",
        renderCell: ({ value }) => String(value ?? ""),
      },
    ];

    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "a"),
        displayed,
        noEditor,
        cellEditable,
      ),
    ).toBe(null);
  });

  it("asks isCellEditable about the focused cell and opens no edit on a no", () => {
    const notEditable = vi.fn(
      (_row: LevelRow, _column: ColumnSchema) => false,
    );
    const focused = displayed.rows.find((r) => r.id === makeRowId(path, "r0"));
    expect(
      keyEventToCellIntent(
        ev("Enter"),
        focusAt("r0", "a"),
        displayed,
        cols,
        notEditable,
      ),
    ).toBe(null);
    expect(
      keyEventToCellIntent(
        ev("z"),
        focusAt("r0", "a"),
        displayed,
        cols,
        notEditable,
      ),
    ).toBe(null);
    expect(notEditable).toHaveBeenCalledTimes(2);
    expect(notEditable).toHaveBeenNthCalledWith(1, focused, cols[0]);
    expect(notEditable).toHaveBeenNthCalledWith(2, focused, cols[0]);
  });

  it("Ctrl+Home is moveGridEdge 'first'", () => {
    const r = keyEventToCellIntent(
      ev("Home", { ctrlKey: true }),
      focusAt("r1", "c"),
      displayed,
      cols,
      cellEditable,
    );
    expect(r).toEqual({
      type: "moveGridEdge",
      edge: "first",
      colPolicy: "preserve",
      extend: false,
    });
  });

  it("Ctrl+End is moveGridEdge 'last'", () => {
    const r = keyEventToCellIntent(
      ev("End", { ctrlKey: true }),
      focusAt("r0", "a"),
      displayed,
      cols,
      cellEditable,
    );
    expect(r).toEqual({
      type: "moveGridEdge",
      edge: "last",
      colPolicy: "preserve",
      extend: false,
    });
  });

  it("PageDown is moveRowDelta with positive delta", () => {
    expect(
      keyEventToCellIntent(
        ev("PageDown"),
        focusAt("r0", "a"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({
      type: "moveRowDelta",
      delta: 10,
      colPolicy: "preserve",
      extend: false,
    });
  });

  it("PageUp is moveRowDelta with negative delta", () => {
    expect(
      keyEventToCellIntent(
        ev("PageUp"),
        focusAt("r1", "b"),
        displayed,
        cols,
        cellEditable,
      ),
    ).toEqual({
      type: "moveRowDelta",
      delta: -10,
      colPolicy: "preserve",
      extend: false,
    });
  });
});

describe("keyEventToRowIntent", () => {
  const rowFocused: ControllerState = {
    liveCellFocus: null,
    cellSelection: null,
    editing: null,
    liveRowFocus: makeRowId(path, "r0"),
    rowSelection: null,
  };

  it("maps right and left arrows to active-row expansion intents", () => {
    expect(keyEventToRowIntent(ev("ArrowRight"), rowFocused)).toEqual({
      type: "expandActiveRow",
    });
    expect(keyEventToRowIntent(ev("ArrowLeft"), rowFocused)).toEqual({
      type: "collapseActiveRow",
    });
  });

  it("uses Space for expansion and Shift+Space for row selection", () => {
    const config = {
      ...ROW_MULTISELECT_LIST,
      activeRow: {
        ...ROW_MULTISELECT_LIST.activeRow,
        keyboard: {
          ...ROW_MULTISELECT_LIST.activeRow.keyboard,
          expansion: "enabled" as const,
        },
      },
    };

    expect(parseRowIntent(ev(" "), config, rowFocused)).toEqual({
      type: "toggleActiveRowExpansion",
    });
    expect(
      parseRowIntent(ev(" ", { shiftKey: true }), config, rowFocused),
    ).toEqual({ type: "toggleActiveRowSelection" });
  });

  it("maps configured Enter activation to a semantic row command", () => {
    expect(keyEventToRowIntent(ev("Enter"), rowFocused)).toEqual({
      type: "activateRow",
      rowId: makeRowId(path, "r0"),
      trigger: { kind: "keyboard", gesture: "enter" },
    });
    expect(
      keyEventToRowIntent(ev("Enter", { ctrlKey: true }), rowFocused),
    ).toBe(null);
  });

  it("ignores expansion keys when row expansion is not configured", () => {
    expect(
      parseRowIntent(ev("ArrowRight"), ROW_MULTISELECT_LIST, rowFocused),
    ).toBe(null);
    expect(parseRowIntent(ev("Enter"), ROW_MULTISELECT_LIST, rowFocused)).toBe(
      null,
    );
    expect(parseRowIntent(ev(" "), ROW_MULTISELECT_LIST, rowFocused)).toBe(
      null,
    );
  });
});
