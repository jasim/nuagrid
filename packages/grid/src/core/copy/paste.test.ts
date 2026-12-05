// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { number, text } from "../../column-preset/columns";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeRowId, rootPath } from "../types/identity";
import type { GridSchema } from "../types/schema";
import type { CellEdit } from "../data-sources/types";
import { GridLevel } from "../react/GridLevel";
import { GridRuntimeProvider } from "../react/GridRuntimeProvider";
import { parseClipboardTable, tsvRow } from "./tsv";
import { serializeGridCopyTargetToTsv } from "./csv";
import { resolveGridCopyTargetFromActiveCell } from "./target";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("budget");
const keys = ["rent", "food", "fuel"];
const rowId = (key: string) => makeRowId(path, key);

function createRuntime(
  options: {
    readonly?: boolean;
    // Called with the edits of each `edit` call the runtime makes.
    onEdit?: (edits: readonly CellEdit[]) => void;
  } = {},
) {
  const schema: GridSchema = {
    rootLevel: "budget",
    levels: {
      budget: {
        name: "budget",
        rowHeaderColumn: "none",
        childLevels: [],
        options: {},
        columns: [
          text({ id: "item", name: "Item", edit: "none" }),
          number({ id: "jan", name: "Jan" }),
          number({ id: "feb", name: "Feb" }),
          text({ id: "note", name: "Note" }),
        ],
      },
    },
  };
  const dataSource = inMemoryGridDataSource({
    schema,
    tree: keys.map((rowKey) => ({
      rowKey,
      levelName: "budget",
      columns: { item: rowKey, jan: 0, feb: 0, note: "" },
    })),
    levels: {
      budget: {
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      },
    },
  });
  return createGridRuntime({
    schema,
    dataSource: options.readonly
      ? {
          ...dataSource,
          // The same rows with no write capability.
          rootSource(...args) {
            const writable = dataSource.rootSource(...args);
            return {
              state: writable.state,
              subscribe: writable.subscribe,
              query: writable.query,
              dispose: writable.dispose,
            };
          },
        }
      : options.onEdit
        ? {
            ...dataSource,
            // The same rows, counting each edit the runtime makes.
            rootSource(...args) {
              const writable = dataSource.rootSource(...args);
              const write = writable.write!;
              return {
                ...writable,
                write: {
                  ...write,
                  edit(edits) {
                    options.onEdit!(edits);
                    write.edit(edits);
                  },
                },
              };
            },
          }
        : dataSource,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  });
}

function valuesOf(runtime: ReturnType<typeof createRuntime>) {
  return runtime
    .level(path)
    .displayedRows()
    .rows.map((row) => [row.columns.jan, row.columns.feb, row.columns.note]);
}

describe("level.pasteCells", () => {
  it("parses each value with the column parser from the active cell", () => {
    const runtime = createRuntime();
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("rent"),
      colId: "jan",
    }, "take");

    runtime.level(path).pasteCells([
      ["1,200", "1,250"],
      ["300", "320", "weekly shop"],
    ], "tabular");

    expect(valuesOf(runtime)).toEqual([
      [1200, 1250, ""],
      [300, 320, "weekly shop"],
      [0, 0, ""],
    ]);
  });

  it("skips read-only columns without shifting the block", () => {
    const runtime = createRuntime();
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("food"),
      colId: "item",
    }, "take");

    runtime.level(path).pasteCells([["Groceries", "5", "6"]], "tabular");

    expect(valuesOf(runtime)[1]).toEqual([5, 6, ""]);
    expect(runtime.level(path).displayedRows().rows[1].columns.item).toBe(
      "food",
    );
  });

  it("writes nothing, and does not throw, on a readonly source", () => {
    const runtime = createRuntime({ readonly: true });
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("rent"),
      colId: "jan",
    }, "take");

    expect(() => runtime.level(path).pasteCells([["5", "6"]], "tabular")).not.toThrow();

    expect(valuesOf(runtime)[0]).toEqual([0, 0, ""]);
  });

  it("starts at the top-left of the range and fills it with one value", () => {
    const runtime = createRuntime();
    runtimeInternalsFor(runtime).cursorManager.setCellRange(
      path,
      { rowId: rowId("fuel"), colId: "feb" },
      { rowId: rowId("rent"), colId: "jan" }, "take",
    );

    runtime.level(path).pasteCells([["7"]], "tabular");

    expect(valuesOf(runtime)).toEqual([
      [7, 7, ""],
      [7, 7, ""],
      [7, 7, ""],
    ]);
  });

  it("sends all changes as one batch", () => {
    const batches: number[] = [];
    const runtime = createRuntime({
      onEdit: (edits) => batches.push(edits.length),
    });
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("rent"),
      colId: "jan",
    }, "take");

    runtime.level(path).pasteCells([
      ["1", "2"],
      ["3", "4"],
    ], "tabular");

    expect(batches).toEqual([4]);
  });
});

// A level whose title field comes second in the schema: tabular draws
// qty, name, note; cards draw the title first, name, qty, note.
const cardsPath = rootPath("stock");
const stockRowId = (key: string) => makeRowId(cardsPath, key);

function createCardsRuntime() {
  const schema: GridSchema = {
    rootLevel: "stock",
    levels: {
      stock: {
        name: "stock",
        rowHeaderColumn: "none",
        childLevels: [],
        options: {},
        columns: [
          number({ id: "qty", name: "Qty" }),
          text({ id: "name", name: "Name", meta: { cardRole: "title" } }),
          text({ id: "note", name: "Note" }),
        ],
      },
    },
  };
  return createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: ["a", "b", "c"].map((rowKey) => ({
        rowKey,
        levelName: "stock",
        columns: { qty: 0, name: rowKey, note: "" },
      })),
      levels: {
        stock: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  });
}

function stockOf(runtime: ReturnType<typeof createCardsRuntime>) {
  return runtime
    .level(cardsPath)
    .displayedRows()
    .rows.map((row) => [row.columns.qty, row.columns.name, row.columns.note]);
}

function cursorOn(
  runtime: ReturnType<typeof createCardsRuntime>,
  key: string,
  colId: string,
) {
  runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
    { path: cardsPath, rowId: stockRowId(key), colId },
    "take",
  );
}

describe("level.pasteCells column order", () => {
  it("in cards, goes from the title to the field drawn after it", () => {
    const runtime = createCardsRuntime();
    cursorOn(runtime, "a", "name");

    runtime.level(cardsPath).pasteCells([["Ann", "5"]], "cards");

    expect(stockOf(runtime)).toEqual([
      [5, "Ann", ""],
      [0, "b", ""],
      [0, "c", ""],
    ]);
  });

  it("in cards, goes from the field after the title on to the next drawn one", () => {
    const runtime = createCardsRuntime();
    cursorOn(runtime, "b", "qty");

    runtime.level(cardsPath).pasteCells([["7", "boxed"]], "cards");

    expect(stockOf(runtime)).toEqual([
      [0, "a", ""],
      [7, "b", "boxed"],
      [0, "c", ""],
    ]);
  });

  it("in cards, covers the block's height in rows from the cursor's row", () => {
    const runtime = createCardsRuntime();
    cursorOn(runtime, "b", "name");

    runtime.level(cardsPath).pasteCells(
      [
        ["Bo", "2"],
        ["Cy", "3"],
      ],
      "cards",
    );

    expect(stockOf(runtime)).toEqual([
      [0, "a", ""],
      [2, "Bo", ""],
      [3, "Cy", ""],
    ]);
  });

  it("in tabular, goes across the columns in schema order", () => {
    const runtime = createCardsRuntime();
    cursorOn(runtime, "a", "name");

    runtime.level(cardsPath).pasteCells([["Ann", "first"]], "tabular");

    cursorOn(runtime, "b", "qty");
    runtime.level(cardsPath).pasteCells([["7", "Bo"]], "tabular");

    expect(stockOf(runtime)).toEqual([
      [0, "Ann", "first"],
      [7, "Bo", ""],
      [0, "c", ""],
    ]);
  });
});

describe("grid root clipboard events", () => {
  it("pastes clipboard text into the active cell", async () => {
    const runtime = createRuntime();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, { path, presentation: "tabular" }),
        }),
      );
    });
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("fuel"),
      colId: "feb",
    }, "take");
    const gridRoot = container.querySelector("[data-grid-path]");
    if (!(gridRoot instanceof HTMLElement)) throw new Error("expected root");

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "42\tfill up\n" },
    });
    await act(async () => {
      gridRoot.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(valuesOf(runtime)[2]).toEqual([0, 42, "fill up"]);

    await act(async () => root.unmount());
    container.remove();
  });

  it("pastes in the order the cards draw the fields", async () => {
    const runtime = createCardsRuntime();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: cardsPath,
            presentation: "cards",
          }),
        }),
      );
    });
    cursorOn(runtime, "a", "name");
    const gridRoot = container.querySelector("[data-grid-path]");
    if (!(gridRoot instanceof HTMLElement)) throw new Error("expected root");
    const drawn = [
      ...container.querySelectorAll(
        `[data-row-id="${stockRowId("a")}"] [data-grid-part="row-field"]`,
      ),
    ].map((field) => field.getAttribute("data-col-id"));
    expect(drawn).toEqual(["name", "qty", "note"]);

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "Ann\t5\n" },
    });
    await act(async () => {
      gridRoot.dispatchEvent(event);
    });

    expect(stockOf(runtime)[0]).toEqual([5, "Ann", ""]);

    await act(async () => root.unmount());
    container.remove();
  });

  it("in cards, draws, counts, copies and pastes a range over the same fields", async () => {
    // From `qty` to `note`: the fields drawn between them are qty and note;
    // in the schema the title `name` lies between them too.
    const runtime = createCardsRuntime();
    cursorOn(runtime, "a", "note");
    runtime.level(cardsPath).pasteCells([["x"]], "cards");
    const summaries: (readonly string[])[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: cardsPath,
            presentation: "cards",
            chrome: {
              renderSelectionSummary: ({ selection }) => {
                summaries.push(selection.columns.map((column) => column.id));
                return null;
              },
            },
          }),
        }),
      );
    });
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.setCellRange(
        cardsPath,
        { rowId: stockRowId("a"), colId: "qty" },
        { rowId: stockRowId("a"), colId: "note" },
        "take",
      );
    });

    const marked = [
      ...container.querySelectorAll(
        `[data-row-id="${stockRowId("a")}"] [data-grid-part="cell"]`,
      ),
    ]
      .filter((cell) => cell.getAttribute("data-cell-status") !== "none")
      .map((cell) => cell.getAttribute("data-col-id"));
    expect(marked).toEqual(["qty", "note"]);
    expect(summaries.at(-1)).toEqual(["qty", "note"]);

    const target = resolveGridCopyTargetFromActiveCell(runtime, "cards");
    if (!target) throw new Error("expected a copy target");
    const text = await serializeGridCopyTargetToTsv(runtime, target, {
      includeHeaders: false,
    });
    expect(text).toBe("0\tx\n");

    await act(async () => {
      runtime.level(cardsPath).pasteCells(parseClipboardTable(text!), "cards");
    });
    expect(stockOf(runtime)).toEqual([
      [0, "a", "x"],
      [0, "b", ""],
      [0, "c", ""],
    ]);

    await act(async () => root.unmount());
    container.remove();
  });
});

describe("tab-separated clipboard text", () => {
  it("reads rows and fields, ignoring one trailing line break", () => {
    expect(parseClipboardTable("a\tb\r\n1\t2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps empty fields", () => {
    expect(parseClipboardTable("\tx\t\n")).toEqual([["", "x", ""]]);
  });

  it("round-trips fields with tabs, line breaks and quotes", () => {
    const fields = ['say "hi"', "two\nlines", "a\tb", "plain"];
    expect(parseClipboardTable(tsvRow(fields))).toEqual([fields]);
  });

  it("reads a stray quote inside a field as text", () => {
    expect(parseClipboardTable('5" pipe\tok')).toEqual([['5" pipe', "ok"]]);
  });
});
