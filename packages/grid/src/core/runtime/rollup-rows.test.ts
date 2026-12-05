import { describe, expect, it, vi } from "vitest";
import { number, text } from "../../column-preset/columns";
import type {
  CellEdit,
  GridDataSource,
  LevelDataSource,
} from "../data-sources/types";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  type GridInteractionConfig,
} from "../types/interaction";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

// Rollup rows are summaries the source computes, so they are never edited:
// no editor opens on them, and Delete and paste pass over them.

const path = rootPath("orders");
const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "customer", name: "Customer" }),
        number({ id: "quantity", name: "Quantity" }),
      ],
    },
  },
};

const ann = makeRowId(path, "1");
const annRollup = makeLevelRowId(path, "rollup", "1");
const bob = makeRowId(path, "2");

// The data source, with each `edit` the grid makes reported to `onEdit`.
function countingWrites(
  onEdit: (edits: readonly CellEdit[]) => void,
  dataSource: GridDataSource,
): GridDataSource {
  const wrap = (source: LevelDataSource): LevelDataSource => {
    const write = source.write;
    if (!write) return source;
    return {
      ...source,
      write: {
        ...write,
        edit: (edits) => {
          onEdit(edits);
          write.edit(edits);
        },
      },
    };
  };
  return {
    ...dataSource,
    rootSource: () => wrap(dataSource.rootSource()),
    resolveChild: (...args) => wrap(dataSource.resolveChild(...args)),
  };
}

function setup(
  gridSchema: GridSchema = schema,
  interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
) {
  // Counts the grid's writes: one call per batch it sends to the source.
  const edits = vi.fn();
  const runtime = createGridRuntime({
    schema: gridSchema,
    interaction,
    dataSource: countingWrites(edits, inMemoryGridDataSource({
      schema: gridSchema,
      tree: [
        {
          rowKey: "1",
          levelName: "orders",
          columns: { customer: "Ann", quantity: 3 },
          rollup: { customer: "Total", quantity: 3 },
        },
        {
          rowKey: "2",
          levelName: "orders",
          columns: { customer: "Bob", quantity: 4 },
        },
      ],
      levels: {
        orders: {
          sortMode: "client",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    })),
  });
  const internals = runtimeInternalsFor(runtime);
  return {
    runtime,
    edits,
    cursorManager: internals.cursorManager,
    controller: internals.controllerFor(path),
  };
}

const key = (name: string) =>
  ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }) as KeyboardEvent;

function cellsOf(runtime: ReturnType<typeof setup>["runtime"]) {
  return runtime
    .level(path)
    .displayedRows()
    .rows.map((row) => [row.kind, row.columns.customer, row.columns.quantity]);
}

const initialCells = [
  ["data", "Ann", 3],
  ["rollup", "Total", 3],
  ["data", "Bob", 4],
];

describe("rollup rows are not editable", () => {
  it("displays the rollup row between its data row and the next", () => {
    const { runtime } = setup();
    expect(runtime.level(path).displayedRows().rows.map((r) => r.id)).toEqual(
      [ann, annRollup, bob],
    );
    expect(cellsOf(runtime)).toEqual(initialCells);
  });

  it("opens no editor when typing, Enter or startEdit target a rollup cell", () => {
    const { cursorManager, controller } = setup();
    const coord = { rowId: annRollup, colId: "customer" };
    cursorManager.moveCellCursorTo({ path, ...coord }, "take");

    expect(controller.handleKey(key("x"), "tabular")).toBe(false);
    expect(controller.getState().editing).toBeNull();
    controller.handleKey(key("Enter"), "tabular");
    expect(controller.getState().editing).toBeNull();
    controller.startEdit(coord, "enter");
    expect(controller.getState().editing).toBeNull();
    controller.startEdit(coord, "doubleClick");
    expect(controller.getState().editing).toBeNull();
  });

  it("leaves the rollup cell unchanged on Delete and Backspace, without throwing", () => {
    const { runtime, edits, cursorManager, controller } = setup();
    cursorManager.moveCellCursorTo({
      path,
      rowId: annRollup,
      colId: "quantity",
    }, "take");

    expect(controller.handleKey(key("Delete"), "tabular")).toBe(false);
    expect(controller.handleKey(key("Backspace"), "tabular")).toBe(false);

    expect(cellsOf(runtime)).toEqual(initialCells);
    expect(edits).not.toHaveBeenCalled();
  });

  it("clears the data cells of a one-column range and skips the rollup cell", () => {
    const { runtime, edits, cursorManager, controller } = setup();
    cursorManager.setCellRange(
      path,
      { rowId: ann, colId: "quantity" },
      { rowId: bob, colId: "quantity" }, "take",
    );

    expect(controller.handleKey(key("Delete"), "tabular")).toBe(true);

    expect(cellsOf(runtime)).toEqual([
      ["data", "Ann", null],
      ["rollup", "Total", 3],
      ["data", "Bob", null],
    ]);
    expect(edits).toHaveBeenCalledTimes(1);
  });

  it("clears nothing when a range's cursor cell is on the rollup row", () => {
    const { runtime, edits, cursorManager, controller } = setup();
    cursorManager.setCellRange(
      path,
      { rowId: bob, colId: "quantity" },
      { rowId: annRollup, colId: "quantity" }, "take",
    );

    expect(controller.handleKey(key("Delete"), "tabular")).toBe(false);

    expect(cellsOf(runtime)).toEqual(initialCells);
    expect(edits).not.toHaveBeenCalled();
  });

  it("skips the rollup row in a paste without shifting the block", () => {
    const { runtime, cursorManager } = setup();
    cursorManager.moveCellCursorTo(
      { path, rowId: ann, colId: "customer" },
      "take",
    );

    runtime.level(path).pasteCells([
      ["Ada", "5"],
      ["Sum", "6"],
      ["Ben", "7"],
    ], "tabular");

    expect(cellsOf(runtime)).toEqual([
      ["data", "Ada", 5],
      ["rollup", "Total", 3],
      ["data", "Ben", 7],
    ]);
  });

  it("pastes nothing when the paste starts on the rollup row", () => {
    const { runtime, edits, cursorManager } = setup();
    cursorManager.moveCellCursorTo({
      path,
      rowId: annRollup,
      colId: "customer",
    }, "take");

    runtime.level(path).pasteCells([["Sum", "9"]], "tabular");

    expect(cellsOf(runtime)).toEqual(initialCells);
    expect(edits).not.toHaveBeenCalled();
  });

  it("still rejects a direct writeCell to a rollup row", () => {
    const { runtime } = setup();
    expect(() =>
      runtime.level(path).writeCell({ rowId: annRollup, colId: "quantity" }, 1),
    ).toThrow(/rollup, not editable data/);
  });
});

describe("rollup cells are summaries", () => {
  // The quantity column runs `run` on Enter and on a click.
  function schemaWithAction(run: () => void): GridSchema {
    const level = schema.levels.orders;
    return {
      ...schema,
      levels: {
        orders: {
          ...level,
          columns: [
            level.columns[0],
            number({
              id: "quantity",
              name: "Quantity",
              activation: {
                startsOn: ["enter", "click"],
                describe: () => ({
                  label: "Open",
                  availability: { kind: "enabled" },
                }),
                run,
              },
            }),
          ],
        },
      },
    };
  }

  it("runs no column action on a rollup cell, but does on a data cell", () => {
    const run = vi.fn();
    const { runtime, controller } = setup(schemaWithAction(run));
    const trigger = { kind: "pointer", gesture: "click" } as const;

    expect(
      runtime.level(path).cellActivation({ rowId: annRollup, colId: "quantity" }),
    ).toBeNull();
    controller.activateCell({ rowId: annRollup, colId: "quantity" }, trigger);
    expect(run).not.toHaveBeenCalled();

    expect(
      runtime.level(path).cellActivation({ rowId: ann, colId: "quantity" }),
    ).not.toBeNull();
    controller.activateCell({ rowId: ann, colId: "quantity" }, trigger);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("passes a click on a rollup cell on to row activation", () => {
    const run = vi.fn();
    const { runtime, controller } = setup(
      schemaWithAction(run),
      CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
    );
    const activated = vi.fn();
    runtime.on("rowActivated", activated);
    const click = {
      gesture: "click",
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    } as const;

    controller.handleCellPointer(
      { rowId: annRollup, colId: "quantity" },
      click,
      "tabular",
    );
    expect(run).not.toHaveBeenCalled();
    expect(activated).toHaveBeenCalledTimes(1);
    expect(activated.mock.calls[0]![0].activeRow.row.id).toBe(annRollup);

    controller.handleCellPointer({ rowId: ann, colId: "quantity" }, click, "tabular");
    expect(run).toHaveBeenCalledTimes(1);
    expect(activated).toHaveBeenCalledTimes(1);
  });

  it("passes a double-click on a rollup cell on to row activation", () => {
    const run = vi.fn();
    const level = schema.levels.orders;
    const { runtime, controller } = setup(
      {
        ...schema,
        levels: {
          orders: {
            ...level,
            columns: [
              level.columns[0],
              {
                // A double-click either edits or activates; this one activates.
                ...number({
                  id: "quantity",
                  name: "Quantity",
                  activation: {
                    startsOn: ["doubleClick"],
                    describe: () => ({
                      label: "Open",
                      availability: { kind: "enabled" },
                    }),
                    run,
                  },
                }),
                edit: undefined,
              },
            ],
          },
        },
      },
      {
        ...CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        activeRow: {
          kind: "from-active-cell",
          activation: { startsOn: ["doubleClick"] },
        },
      },
    );
    const activated = vi.fn();
    runtime.on("rowActivated", activated);
    const doubleClick = {
      gesture: "doubleClick",
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    } as const;

    controller.handleCellPointer(
      { rowId: annRollup, colId: "quantity" },
      doubleClick,
      "tabular",
    );
    expect(run).not.toHaveBeenCalled();
    expect(activated).toHaveBeenCalledTimes(1);
    expect(activated.mock.calls[0]![0].activeRow.row.id).toBe(annRollup);

    controller.handleCellPointer(
      { rowId: ann, colId: "quantity" },
      doubleClick,
      "tabular",
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(activated).toHaveBeenCalledTimes(1);
  });
});
