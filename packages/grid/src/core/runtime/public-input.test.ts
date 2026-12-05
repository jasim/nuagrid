// @vitest-environment happy-dom
//
// The grid's own cells, rows and row selectors drive the runtime through the
// public controller and cursor commands. These tests make the same calls from
// outside, as a toolbar, a test or an agent would, and check that they act as
// the key presses and clicks the grid turns into them.
import { describe, expect, it } from "vitest";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_MULTISELECT_LIST,
  childPath,
  controllerFor,
  createGridRuntime,
  cursorManagerFor,
  inMemoryGridDataSource,
  makeRowId,
  rootPath,
  type GridInteractionConfig,
  type GridPointerInput,
  type GridSchema,
  syncGridDataSource,
  trailingEdge,
  type RowHeaderColumn,
  type TreeNode,
} from "../index";

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: () => null, startsOn: ["enter", "doubleClick"] as const },
});

// A row-header column must be readonly.
const label = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
});

function reportSchema(rowHeaderColumn: RowHeaderColumn): GridSchema {
  return {
    rootLevel: "cat",
    levels: {
      cat: {
        name: "cat",
        rowHeaderColumn,
        columns: [label("name"), column("qty")],
        options: {},
        childLevels: ["items"],
      },
      items: {
        name: "items",
        rowHeaderColumn,
        columns: [label("name"), column("qty")],
        options: {},
        childLevels: [],
      },
    },
  };
}

const root = rootPath("cat");
const fruitItems = childPath(root, "Fruit", "items");
const fruit = makeRowId(root, "Fruit");
const veg = makeRowId(root, "Veg");
const apple = makeRowId(fruitItems, "Apple");
const banana = makeRowId(fruitItems, "Banana");

const tree: TreeNode[] = [
  {
    rowKey: "Fruit",
    levelName: "cat",
    columns: { name: "Fruit", qty: 2 },
    children: {
      items: [
        { rowKey: "Apple", levelName: "items", columns: { name: "Apple" } },
        { rowKey: "Banana", levelName: "items", columns: { name: "Banana" } },
      ],
    },
  },
  { rowKey: "Veg", levelName: "cat", columns: { name: "Veg", qty: 1 } },
];

function setup(
  interaction: GridInteractionConfig,
  rowHeaderColumn: RowHeaderColumn = "none",
) {
  const schema = reportSchema(rowHeaderColumn);
  const runtime = createGridRuntime({
    schema,
    interaction,
    dataSource: inMemoryGridDataSource({
      schema,
      tree,
      levels: {
        cat: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
  runtime.root.childLevels?.expand(fruit);
  return runtime;
}

function pointer(
  gesture: GridPointerInput["gesture"],
  modifiers: Partial<Omit<GridPointerInput, "gesture">> = {},
): GridPointerInput {
  return {
    gesture,
    button: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

const key = (k: string, init: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key: k, ...init });

describe("handleKey", () => {
  it("pages by the page size it is given, and by 10 without one", () => {
    const schema: GridSchema = {
      rootLevel: "rows",
      levels: {
        rows: {
          name: "rows",
          rowHeaderColumn: "none",
          columns: [column("name")],
          options: {},
          childLevels: [],
        },
      },
    };
    const rows = rootPath("rows");
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_EDITING_GRID,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: Array.from({ length: 30 }, (_, i) => ({
          rowKey: `r${i}`,
          levelName: "rows",
          columns: { name: `Row ${i}` },
        })),
        levels: {
          rows: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
    const cursor = cursorManagerFor(runtime);
    const controller = controllerFor(runtime, rows);
    cursor.moveCellCursorTo({
      path: rows,
      rowId: makeRowId(rows, "r0"),
      colId: "name",
    });

    expect(controller.handleKey(key("PageDown"), "tabular", 3)).toBe(true);
    expect(cursor.currentCellCursor()?.rowId).toBe(makeRowId(rows, "r3"));

    controller.handleKey(key("PageDown"), "tabular");
    expect(cursor.currentCellCursor()?.rowId).toBe(makeRowId(rows, "r13"));
  });
});

describe("CursorManager.subscribe", () => {
  it("wakes when a cursor moves, and not for expansion or a move to where it is", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const cursor = cursorManagerFor(runtime);
    let calls = 0;
    const off = cursor.subscribe(() => {
      calls += 1;
    });

    cursor.moveCellCursorTo({ path: root, rowId: veg, colId: "name" });
    expect(calls).toBe(1);
    cursor.moveCellCursorTo({ path: root, rowId: veg, colId: "name" });
    expect(calls).toBe(1);
    runtime.root.childLevels?.collapse(fruit);
    expect(calls).toBe(1);
    // A key press moves it through the same cursor.
    controllerFor(runtime, root).handleKey(key("ArrowRight"), "tabular");
    expect(calls).toBe(2);

    off();
    cursor.clearCellCursor();
    expect(calls).toBe(2);
  });

  it("wakes for the row cursor of a row list", () => {
    const runtime = setup(ROW_MULTISELECT_LIST);
    const cursor = cursorManagerFor(runtime);
    let calls = 0;
    cursor.subscribe(() => {
      calls += 1;
    });
    cursor.moveRowCursorTo({ path: root, rowId: veg });
    expect(calls).toBe(1);
    expect(cursor.currentRowCursor()).toEqual({ path: root, rowId: veg });
  });

  it("stops notifying once the runtime is disposed", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const cursor = cursorManagerFor(runtime);
    let calls = 0;
    cursor.subscribe(() => {
      calls += 1;
    });
    runtime.dispose();
    expect(() => cursor.subscribe(() => {})).toThrow(/disposed/);
    expect(() =>
      cursor.moveCellCursorTo({ path: root, rowId: veg, colId: "name" }),
    ).toThrow(/disposed/);
    expect(calls).toBe(0);
  });
});

// The level the grid treats as active, which the grid's own roots and
// virtualizer read.
describe("CursorManager.currentCursorPath", () => {
  it("is the cell cursor's level in a cell grid", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const cursor = cursorManagerFor(runtime);
    expect(cursor.currentCursorPath()).toBeNull();
    cursor.moveCellCursorTo({ path: fruitItems, rowId: apple, colId: "name" });
    expect(cursor.currentCursorPath()).toBe(fruitItems);
    cursor.clearCellCursor();
    expect(cursor.currentCursorPath()).toBeNull();
  });

  it("is the row cursor's level in a row list", () => {
    const runtime = setup(ROW_MULTISELECT_LIST);
    const cursor = cursorManagerFor(runtime);
    cursor.moveRowCursorTo({ path: fruitItems, rowId: apple });
    expect(cursor.currentCursorPath()).toBe(fruitItems);
  });
});

// What a renderer's late observers check before they read.
describe("runtime.isDisposed", () => {
  it("turns true on dispose and never throws, while the other reads do", () => {
    const runtime = setup(CELL_EDITING_GRID);
    expect(runtime.isDisposed()).toBe(false);
    runtime.dispose();
    expect(runtime.isDisposed()).toBe(true);
    expect(() => runtime.registeredLevels()).toThrow(/disposed/);
    expect(() => cursorManagerFor(runtime).currentCursorPath()).toThrow(
      /disposed/,
    );
  });
});

describe("cursor commands and focus", () => {
  const hasFocusEffect = (runtime: ReturnType<typeof setup>, path = root) =>
    controllerFor(runtime, path)
      .effects.getState()
      .some((effect) => effect.type === "focusContainer");

  it("take DOM focus for the grid, as a key press or a click does", () => {
    const runtime = setup(CELL_EDITING_GRID);
    cursorManagerFor(runtime).setCellRange(
      fruitItems,
      { rowId: apple, colId: "name" },
      { rowId: banana, colId: "qty" },
    );
    expect(hasFocusEffect(runtime, fruitItems)).toBe(true);
    expect(runtime.root.focusRow("Veg")).toBe(true);
    expect(hasFocusEffect(runtime)).toBe(true);
  });

  it("take it for the row cursor of a row list", () => {
    const runtime = setup(ROW_MULTISELECT_LIST);
    cursorManagerFor(runtime).moveRowCursorTo({ path: root, rowId: veg });
    expect(hasFocusEffect(runtime)).toBe(true);
  });
});

describe("handleCellPointer press", () => {
  it("clears row selection everywhere and places the cursor; Shift extends", () => {
    const runtime = setup(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    runtime.root.selectRow(veg);
    const items = controllerFor(runtime, fruitItems);

    expect(
      items.handleCellPointer(
        { rowId: apple, colId: "name" },
        pointer("press"),
        "tabular",
      ),
    ).toBe(true);
    expect(runtime.root.selectedRowIds()).toEqual([]);
    expect(cursorManagerFor(runtime).currentCellCursor()).toEqual({
      path: fruitItems,
      rowId: apple,
      colId: "name",
    });
    expect(
      items.effects.getState().some((e) => e.type === "focusContainer"),
    ).toBe(true);

    items.handleCellPointer(
      { rowId: banana, colId: "qty" },
      pointer("press", { shiftKey: true }),
      "tabular",
    );
    expect(items.getState().cellSelection).toEqual({
      anchor: { rowId: apple, colId: "name" },
      head: { rowId: banana, colId: "qty" },
    });
  });

  it("selects rows on the row-header cell, whose click does nothing more", () => {
    const runtime = setup(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION, {
      column: "name",
    });
    const cursor = cursorManagerFor(runtime);
    cursor.setCellRange(
      fruitItems,
      { rowId: apple, colId: "name" },
      { rowId: banana, colId: "qty" },
    );
    const cats = controllerFor(runtime, root);

    expect(
      cats.handleCellPointer(
        { rowId: veg, colId: "name" },
        pointer("press"),
        "tabular",
      ),
    ).toBe(true);
    expect(controllerFor(runtime, fruitItems).getState().cellSelection).toBe(
      null,
    );
    expect(cursor.currentCellCursor()).toEqual({
      path: root,
      rowId: veg,
      colId: "name",
    });
    expect(runtime.root.selectedRowIds()).toEqual([veg]);

    cats.handleCellPointer(
      { rowId: fruit, colId: "name" },
      pointer("press", { metaKey: true }),
      "tabular",
    );
    expect(runtime.root.selectedRowIds()).toEqual([fruit, veg]);

    expect(
      cats.handleCellPointer(
        { rowId: veg, colId: "name" },
        pointer("click"),
        "tabular",
      ),
    ).toBe(false);
  });

  it("presses a cell, not a row, where cards demote the row header", () => {
    const runtime = setup(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION, {
      column: "name",
    });
    runtime.root.selectRow(fruit);
    controllerFor(runtime, root).handleCellPointer(
      { rowId: veg, colId: "name" },
      pointer("press"),
      "cards",
    );
    expect(runtime.root.selectedRowIds()).toEqual([]);
  });

  it("ignores a button other than the primary one", () => {
    const runtime = setup(CELL_EDITING_GRID);
    expect(
      controllerFor(runtime, root).handleCellPointer(
        { rowId: veg, colId: "name" },
        pointer("press", { button: 2 }),
        "tabular",
      ),
    ).toBe(false);
    expect(cursorManagerFor(runtime).currentCellCursor()).toBe(null);
  });

  it("ignores a double-click with a button other than the primary one", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const cats = controllerFor(runtime, root);
    const qty = { rowId: veg, colId: "qty" };
    expect(
      cats.handleCellPointer(qty, pointer("doubleClick", { button: 2 }), "tabular"),
    ).toBe(false);
    expect(cats.getState().editing).toBe(null);

    expect(
      cats.handleCellPointer(qty, pointer("doubleClick"), "tabular"),
    ).toBe(true);
    expect(cats.getState().editing?.coord).toEqual(qty);
  });
});

describe("handleRowPointer press", () => {
  it("moves a row list's cursor; Cmd toggles, Shift extends", () => {
    const runtime = setup(ROW_MULTISELECT_LIST);
    const cats = controllerFor(runtime, root);
    const cursor = cursorManagerFor(runtime);

    expect(cats.handleRowPointer(fruit, pointer("press"))).toBe(true);
    expect(cursor.currentRowCursor()).toEqual({ path: root, rowId: fruit });
    expect(runtime.root.selectedRowIds()).toEqual([]);

    cats.handleRowPointer(veg, pointer("press", { metaKey: true }));
    expect(cursor.currentRowCursor()).toEqual({ path: root, rowId: veg });
    expect(runtime.root.selectedRowIds()).toEqual([veg]);

    cats.handleRowPointer(fruit, pointer("press", { shiftKey: true }));
    expect(runtime.root.selectedRowIds()).toEqual([fruit, veg]);
  });

  it("does nothing in a cell grid, whose cells take the presses", () => {
    const runtime = setup(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    const cursor = cursorManagerFor(runtime);
    cursor.moveCellCursorTo({ path: root, rowId: fruit, colId: "qty" });
    expect(
      controllerFor(runtime, root).handleRowPointer(veg, pointer("press")),
    ).toBe(false);
    expect(cursor.currentCellCursor()?.rowId).toBe(fruit);
    expect(runtime.root.selectedRowIds()).toEqual([]);
  });
});

describe("handleRowSelectorPointer", () => {
  const noModifiers = { ctrlKey: false, metaKey: false, shiftKey: false };

  it("clears the cell cursor and selects the row; Cmd toggles", () => {
    const runtime = setup(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    const cursor = cursorManagerFor(runtime);
    cursor.moveCellCursorTo({ path: fruitItems, rowId: apple, colId: "qty" });
    const cats = controllerFor(runtime, root);

    expect(cats.handleRowSelectorPointer(veg, noModifiers)).toBe(true);
    expect(cursor.currentCellCursor()).toBe(null);
    expect(runtime.root.selectedRowIds()).toEqual([veg]);

    expect(
      cats.handleRowSelectorPointer(fruit, { ...noModifiers, metaKey: true }),
    ).toBe(true);
    expect([...runtime.root.selectedRowIds()].sort()).toEqual(
      [fruit, veg].sort(),
    );
  });

  it("does nothing on a level without a row selector", () => {
    const runtime = setup(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    expect(
      controllerFor(runtime, root).handleRowSelectorPointer(veg, noModifiers),
    ).toBe(false);
    expect(runtime.root.selectedRowIds()).toEqual([]);
  });
});

describe("handleRowSelectorKey", () => {
  it("toggles with Shift+Space and clears every level's selection with Escape", () => {
    const runtime = setup(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    const cats = controllerFor(runtime, root);
    runtime.level(fruitItems).selectRow(apple);

    expect(cats.handleRowSelectorKey(veg, key(" ", { shiftKey: true }))).toBe(true);
    expect(runtime.root.selectedRowIds()).toEqual([veg]);
    expect(runtime.level(fruitItems).selectedRowIds()).toEqual([apple]);

    expect(cats.handleRowSelectorKey(veg, key("Escape"))).toBe(true);
    expect(runtime.root.selectedRowIds()).toEqual([]);
    expect(runtime.level(fruitItems).selectedRowIds()).toEqual([]);

    expect(cats.handleRowSelectorKey(veg, key("a"))).toBe(false);
  });

  it("consumes Space without Shift and selects nothing with it", () => {
    const runtime = setup(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    const cats = controllerFor(runtime, root);
    expect(cats.handleRowSelectorKey(veg, key(" "))).toBe(true);
    expect(
      cats.handleRowSelectorKey(veg, key(" ", { shiftKey: true, ctrlKey: true })),
    ).toBe(true);
    expect(runtime.root.selectedRowIds()).toEqual([]);
  });

  it("returns false in a row list", () => {
    const runtime = setup(ROW_MULTISELECT_LIST);
    const cats = controllerFor(runtime, root);
    expect(cats.handleRowSelectorKey(veg, key("Escape"))).toBe(false);
    expect(cats.handleRowSelectorKey(veg, key(" "))).toBe(false);
  });
});

// What the grid's bodies and geometry draw under each row. A renderer of its
// own reads the same map.
describe("childLevels.shown", () => {
  it("maps each expanded row to its registered child levels", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const childLevels = runtime.root.childLevels!;
    const shown = childLevels.shown();
    expect([...shown.keys()]).toEqual([fruit]);
    expect(shown.get(fruit)).toEqual([runtime.level(fruitItems)]);
    expect(shown.get(veg)).toBeUndefined();
    expect(childLevels.shown()).toBe(shown);
  });

  it("keeps its identity across a cell write and follows collapse and expand", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const childLevels = runtime.root.childLevels!;
    const shown = childLevels.shown();
    const rowsBefore = runtime.root.displayedRows();
    runtime.root.writeCell({ rowId: veg, colId: "qty" }, 5);
    expect(runtime.root.displayedRows()).not.toBe(rowsBefore);
    expect(childLevels.shown()).toBe(shown);

    let calls = 0;
    childLevels.subscribeShown(() => {
      calls += 1;
    });
    runtime.root.writeCell({ rowId: veg, colId: "qty" }, 6);
    expect(calls).toBe(0);
    childLevels.collapse(fruit);
    expect(calls).toBe(1);
    expect(childLevels.shown().size).toBe(0);
    // Collapsing keeps the registration; expanding shows the same level.
    expect(runtime.registeredLevels()).toContain(runtime.level(fruitItems));
    childLevels.expand(fruit);
    expect(calls).toBe(2);
    expect(childLevels.shown().get(fruit)).toEqual([
      runtime.level(fruitItems),
    ]);
  });

  it("announces child levels released and registered again under a row that stays expanded", async () => {
    // A root level whose rows the test replaces, fetched again on refetch.
    // A row can expand while its `lineCount` is positive; its child level
    // holds one line.
    const journal = (key: string, lineCount: number): TreeNode => ({
      rowKey: key,
      levelName: "journals",
      columns: { name: key, lineCount },
    });
    let journalNodes: readonly TreeNode[] = [journal("J1", 1), journal("J2", 1)];
    const journalsSchema: GridSchema = {
      rootLevel: "journals",
      levels: {
        journals: {
          name: "journals",
          rowHeaderColumn: "none",
          columns: [label("name")],
          options: {},
          childLevels: ["lines"],
          defaultExpanded: true,
        },
        lines: {
          name: "lines",
          rowHeaderColumn: "none",
          columns: [label("name")],
          options: {},
          childLevels: [],
        },
      },
    };
    const journalsRoot = rootPath("journals");
    const dataSource = syncGridDataSource({
      rootPath: journalsRoot,
      level: (path) => ({
        fetch: () => {
          if (path === journalsRoot)
            return { request: {}, answer: { nodes: journalNodes } };
          const parentRowKey = trailingEdge(path)!.parentRowKey;
          return {
            request: {},
            answer: {
              nodes: [
                {
                  rowKey: `${parentRowKey}-1`,
                  levelName: "lines",
                  columns: { name: `${parentRowKey} line` },
                },
              ],
            },
          };
        },
      }),
      canHaveChildRows: (_path, node) =>
        (node.columns.lineCount as number) > 0,
      refreshDelay: 0,
    });
    const runtime = createGridRuntime({
      schema: journalsSchema,
      dataSource,
    });
    const journals = runtime.root;
    const childLevels = journals.childLevels!;
    const j1 = makeRowId(journals.path, "J1");
    const j2 = makeRowId(journals.path, "J2");
    expect([...childLevels.shown().keys()]).toEqual([j1, j2]);
    let shownCalls = 0;
    let expansionCalls = 0;
    childLevels.subscribeShown(() => {
      shownCalls += 1;
    });
    childLevels.subscribe(() => {
      expansionCalls += 1;
    });

    // J1's source no longer lets it expand: its child level is released, and
    // its expansion stays as it was.
    journalNodes = [journal("J1", 0), journal("J2", 1)];
    await journals.data.query!.refetch!();
    expect([...childLevels.shown().keys()]).toEqual([j2]);
    expect(shownCalls).toBeGreaterThan(0);
    expect(expansionCalls).toBe(0);

    shownCalls = 0;
    journalNodes = [journal("J1", 2), journal("J2", 1)];
    await journals.data.query!.refetch!();
    expect([...childLevels.shown().keys()]).toEqual([j1, j2]);
    expect(shownCalls).toBeGreaterThan(0);
    expect(expansionCalls).toBe(0);
  });

  it("drops a row whose child levels unregister, and throws once disposed", async () => {
    const runtime = setup(CELL_EDITING_GRID);
    const childLevels = runtime.root.childLevels!;
    await runtime.root.removeRow("Fruit");
    expect(childLevels.shown().size).toBe(0);
    runtime.dispose();
    expect(() => childLevels.shown()).toThrow(/disposed/);
  });
});

// The `activation` prop `column.renderCell` receives.
describe("level.cellActivation", () => {
  function setupWithActivation() {
    const runs: unknown[] = [];
    const base = reportSchema("none");
    const schema: GridSchema = {
      ...base,
      levels: {
        ...base.levels,
        cat: {
          ...base.levels.cat,
          columns: [
            {
              ...label("name"),
              activation: {
                startsOn: ["click"],
                describe: ({ row }) => ({
                  label: `Open ${String(row.columns.name)}`,
                  availability:
                    row.columns.name === "Veg"
                      ? { kind: "disabled", reason: "empty" }
                      : { kind: "enabled" },
                }),
                run: ({ trigger, coord }) => {
                  runs.push({ trigger, coord });
                },
              },
            },
            column("qty"),
          ],
        },
      },
    };
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_EDITING_GRID,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: {
          cat: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          items: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
    });
    return { runtime, runs };
  }

  it("describes the cell and runs its activation as a click does", () => {
    const { runtime, runs } = setupWithActivation();
    const coord = { rowId: fruit, colId: "name" };
    const activation = runtime.root.cellActivation(coord);
    expect(activation?.label).toBe("Open Fruit");
    expect(activation?.availability).toEqual({ kind: "enabled" });
    activation!.run();
    expect(runs).toEqual([
      { trigger: { kind: "pointer", gesture: "click" }, coord },
    ]);

    const disabled = runtime.root.cellActivation({ rowId: veg, colId: "name" });
    expect(disabled?.availability).toEqual({
      kind: "disabled",
      reason: "empty",
    });
    disabled!.run();
    expect(runs).toHaveLength(1);
  });

  // core/types/selection.ts: a Shift+click extends a stored cell range,
  // whatever the clicked column's activation (bug 42).
  it("lets a Shift+click on a column with a click activation extend the range", () => {
    const { runtime, runs } = setupWithActivation();
    const cats = controllerFor(runtime, root);
    cats.handleCellPointer({ rowId: veg, colId: "qty" }, pointer("press"), "tabular");
    cats.handleCellPointer(
      { rowId: fruit, colId: "name" },
      pointer("press", { shiftKey: true }),
      "tabular",
    );
    cats.handleCellPointer(
      { rowId: fruit, colId: "name" },
      pointer("click", { shiftKey: true }),
      "tabular",
    );

    expect(cats.getState().cellSelection).toEqual({
      anchor: { rowId: veg, colId: "qty" },
      head: { rowId: fruit, colId: "name" },
    });
    expect(cursorManagerFor(runtime).currentCellCursor()).toEqual({
      path: root,
      rowId: fruit,
      colId: "name",
    });
    expect(runs).toHaveLength(1);
  });

  it("is null for a column without activation or a row the level does not display", () => {
    const { runtime } = setupWithActivation();
    expect(
      runtime.root.cellActivation({ rowId: fruit, colId: "qty" }),
    ).toBeNull();
    expect(
      runtime.root.cellActivation({
        rowId: makeRowId(root, "Missing"),
        colId: "name",
      }),
    ).toBeNull();
  });

  it("throws for a row of another level", () => {
    const { runtime } = setupWithActivation();
    expect(() =>
      runtime.root.cellActivation({ rowId: apple, colId: "name" }),
    ).toThrow(/does not belong/);
  });
});

describe("effects channel of a held controller", () => {
  it("keeps working after the level unregisters, while commands throw", async () => {
    const runtime = setup(CELL_EDITING_GRID);
    const items = controllerFor(runtime, fruitItems);
    items.revealRow(apple);
    await runtime.root.removeRow("Fruit");

    expect(() => items.getState()).toThrow("Grid level is no longer registered.");
    expect(() => items.focus()).toThrow("Grid level is no longer registered.");
    expect(items.effects.getState()).toEqual([
      { type: "scrollRowIntoView", rowId: apple },
    ]);
    items.flushEffects();
    expect(items.effects.getState()).toEqual([]);
  });
});

describe("input ports of a held controller on a dead runtime", () => {
  // A runtime whose `canHaveChildRows` starts throwing once a row is
  // expanded. The next snapshot runs the runtime's snapshot handling, which
  // asks it again for the expanded row and throws: the runtime faults
  // (runtime README). (An insert answered with an empty row key no longer
  // faults it: the data source takes it as an answer that isn't a row.)
  function faultable() {
    const schema: GridSchema = {
      rootLevel: "rows",
      levels: {
        rows: {
          name: "rows",
          rowHeaderColumn: "none",
          columns: [column("name")],
          options: {},
          childLevels: ["lines"],
        },
        lines: {
          name: "lines",
          rowHeaderColumn: "none",
          columns: [column("name")],
          options: {},
          childLevels: [],
        },
      },
    };
    let broken = false;
    let nodes: TreeNode[] = [
      { rowKey: "a", levelName: "rows", columns: { name: "Alpha" } },
    ];
    const rows = rootPath("rows");
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_EDITING_GRID,
      dataSource: syncGridDataSource({
        rootPath: rows,
        level: (path) => ({
          fetch: () => ({
            request: {},
            answer: { nodes: path === rows ? nodes : [] },
          }),
        }),
        canHaveChildRows: () => {
          if (broken) throw new Error("canHaveChildRows broke");
          return true;
        },
        refreshDelay: 0,
      }),
      onObserverError: () => {},
    });
    const cell = { rowId: makeRowId(rows, "a"), colId: "name" };
    runtime.root.childLevels!.expand(cell.rowId);
    const fault = async () => {
      broken = true;
      nodes = [{ rowKey: "a", levelName: "rows", columns: { name: "Alpha 2" } }];
      await runtime.root.data.query!.refetch!();
    };
    return { runtime, rows, cell, fault };
  }

  it("handle nothing once the runtime faulted, while commands throw its fault", async () => {
    const { runtime, rows, cell, fault } = faultable();
    const controller = controllerFor(runtime, rows);
    await fault();
    expect(() => runtime.root.data.state()).toThrow("GridRuntime has faulted");

    expect(controller.handleKey(key("ArrowDown"), "tabular")).toBe(false);
    expect(controller.handleCellPointer(cell, pointer("press"), "tabular")).toBe(false);
    expect(controller.handleRowPointer(cell.rowId, pointer("press"))).toBe(false);
    expect(() => controller.getState()).toThrow("GridRuntime has faulted");
  });

  it("handle nothing once the runtime is disposed, while commands throw", () => {
    const { runtime, rows, cell } = faultable();
    const controller = controllerFor(runtime, rows);
    runtime.dispose();

    expect(controller.handleKey(key("ArrowDown"), "tabular")).toBe(false);
    expect(controller.handleCellPointer(cell, pointer("press"), "tabular")).toBe(false);
    expect(() => controller.getState()).toThrow("GridRuntime has been disposed.");
  });
});

describe("editorCallbacks", () => {
  it("act on their own edit only", () => {
    const runtime = setup(CELL_EDITING_GRID);
    const cats = controllerFor(runtime, root);
    cursorManagerFor(runtime).moveCellCursorTo({
      path: root,
      rowId: veg,
      colId: "name",
    });
    cats.startEdit({ rowId: veg, colId: "qty" }, "enter");
    const first = cats.editorCallbacks(cats.getState().editing!.id, "tabular");
    cats.cancelEdit();
    cats.startEdit({ rowId: veg, colId: "qty" }, "enter");
    const second = cats.editorCallbacks(
      cats.getState().editing!.id,
      "tabular",
    );

    first.setValue("stale");
    expect(cats.getState().editing?.pending).toBeUndefined();
    second.setValue(3);
    expect(cats.getState().editing?.pending).toEqual({ value: 3 });
  });
});
