import { describe, expect, it, vi } from "vitest";
import { number, text } from "../../column-preset/columns";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

// Opening, closing and subtotal rows are rows the source supplies with
// nowhere to write. The runtime's `isCellEditable` says no to them, so the
// keyboard opens no editor on them, while a data cell in the same column
// still opens one.

const path = rootPath("entries");
const schema: GridSchema = {
  rootLevel: "entries",
  levels: {
    entries: {
      name: "entries",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "memo", name: "Memo" }),
        number({ id: "amount", name: "Amount" }),
      ],
    },
  },
};

function setup(gridSchema: GridSchema = schema) {
  const runtime = createGridRuntime({
    schema: gridSchema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema: gridSchema,
      tree: [
        {
          rowKey: "open",
          levelName: "entries",
          kind: "opening",
          columns: { memo: "Brought forward", amount: 10 },
        },
        {
          rowKey: "1",
          levelName: "entries",
          columns: { memo: "Rent", amount: 4 },
        },
        {
          rowKey: "sub",
          levelName: "entries",
          kind: "subtotal",
          columns: { memo: "Subtotal", amount: 14 },
        },
        {
          rowKey: "close",
          levelName: "entries",
          kind: "closing",
          columns: { memo: "Carried forward", amount: 14 },
        },
      ],
      levels: {
        entries: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
  });
  const internals = runtimeInternalsFor(runtime);
  return {
    runtime,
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

const opening = makeLevelRowId(path, "opening", "open");
const subtotal = makeLevelRowId(path, "subtotal", "sub");
const closing = makeLevelRowId(path, "closing", "close");
const rent = makeRowId(path, "1");

describe("structural rows are not editable through the runtime", () => {
  it("displays the bracket rows around the data row", () => {
    const { runtime } = setup();
    expect(
      runtime
        .level(path)
        .displayedRows()
        .rows.map((r) => [r.id, r.kind]),
    ).toEqual([
      [opening, "opening"],
      [rent, "data"],
      [subtotal, "subtotal"],
      [closing, "closing"],
    ]);
  });

  it.each([
    ["opening", opening],
    ["subtotal", subtotal],
    ["closing", closing],
  ])(
    "opens no editor on Enter, typing or startEdit on a %s row",
    (_kind, rowId) => {
      const { cursorManager, controller } = setup();
      const coord = { rowId, colId: "memo" };
      cursorManager.moveCellCursorTo({ path, ...coord }, "take");

      controller.handleKey(key("Enter"), "tabular");
      expect(controller.getState().editing).toBeNull();
      expect(controller.handleKey(key("x"), "tabular")).toBe(false);
      expect(controller.getState().editing).toBeNull();
      controller.startEdit(coord, "enter");
      expect(controller.getState().editing).toBeNull();
    },
  );

  it("opens the editor on Enter on a data cell of the same column", () => {
    const { cursorManager, controller } = setup();
    cursorManager.moveCellCursorTo(
      { path, rowId: rent, colId: "memo" },
      "take",
    );

    expect(controller.handleKey(key("Enter"), "tabular")).toBe(true);
    expect(controller.getState().editing).toMatchObject({
      coord: { rowId: rent, colId: "memo" },
    });
  });
});

describe("subtotal cells are summaries", () => {
  it("runs no column action on a subtotal cell, but does on a data cell", () => {
    const run = vi.fn();
    const level = schema.levels.entries;
    const { runtime, controller } = setup({
      ...schema,
      levels: {
        entries: {
          ...level,
          columns: [
            level.columns[0],
            number({
              id: "amount",
              name: "Amount",
              activation: {
                startsOn: ["enter"],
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
    });
    const trigger = { kind: "pointer", gesture: "click" } as const;

    expect(
      runtime.level(path).cellActivation({ rowId: subtotal, colId: "amount" }),
    ).toBeNull();
    controller.activateCell({ rowId: subtotal, colId: "amount" }, trigger);
    expect(run).not.toHaveBeenCalled();

    expect(
      runtime.level(path).cellActivation({ rowId: rent, colId: "amount" }),
    ).not.toBeNull();
    controller.activateCell({ rowId: rent, colId: "amount" }, trigger);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
