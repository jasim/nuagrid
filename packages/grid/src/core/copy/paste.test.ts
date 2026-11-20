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
import { GridLevel } from "../react/GridLevel";
import { GridRuntimeProvider } from "../react/GridRuntimeProvider";
import { parseClipboardTable, tsvRow } from "./tsv";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("budget");
const keys = ["rent", "food", "fuel"];
const rowId = (key: string) => makeRowId(path, key);

function createRuntime() {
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
  return createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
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
    }),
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
    });

    runtime.level(path).pasteCells([
      ["1,200", "1,250"],
      ["300", "320", "weekly shop"],
    ]);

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
    });

    runtime.level(path).pasteCells([["Groceries", "5", "6"]]);

    expect(valuesOf(runtime)[1]).toEqual([5, 6, ""]);
    expect(runtime.level(path).displayedRows().rows[1].columns.item).toBe(
      "food",
    );
  });

  it("starts at the top-left of the range and fills it with one value", () => {
    const runtime = createRuntime();
    runtimeInternalsFor(runtime).cursorManager.setCellRange(
      path,
      { rowId: rowId("fuel"), colId: "feb" },
      { rowId: rowId("rent"), colId: "jan" },
    );

    runtime.level(path).pasteCells([["7"]]);

    expect(valuesOf(runtime)).toEqual([
      [7, 7, ""],
      [7, 7, ""],
      [7, 7, ""],
    ]);
  });

  it("sends all changes as one batch", () => {
    const runtime = createRuntime();
    const batches: number[] = [];
    runtime.on("mutationCommitted", (event) => {
      if (event.kind === "cells") batches.push(event.edits.length);
    });
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: rowId("rent"),
      colId: "jan",
    });

    runtime.level(path).pasteCells([
      ["1", "2"],
      ["3", "4"],
    ]);

    expect(batches).toEqual([4]);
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
    });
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
