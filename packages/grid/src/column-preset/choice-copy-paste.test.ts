// Select, lookup and foreign-key columns copy one field, the label shown, and
// paste matches the label, then the value (owner question 14f; bug row 12 of
// the property-testing plan (git history)). They used to copy the value and
// the label as two fields, so copy then paste shifted every later column, and
// a paste into a lookup column stored text that named no entry.

import { describe, expect, it } from "vitest";
import { columnPreset } from "./columns";
import { StaticSearchLookup, StaticValueLookup } from "../lookup";
import { inMemoryGridDataSource } from "../core/data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../core/types/interaction";
import { makeRowId, rootPath } from "../core/types/identity";
import type { GridSchema } from "../core/types/schema";
import {
  parseClipboardTable,
  serializeGridCopyTargetToCsv,
  serializeGridCopyTargetToTsv,
} from "../core/copy";
import type { GridCopyTarget } from "../core/copy";

const meals = [
  { value: "m1", label: "Breakfast" },
  { value: "m2", label: "Lunch" },
  { value: "m3", label: "Dinner" },
];
const accounts = [
  { value: 7, label: "Cash" },
  { value: 8, label: "Bank" },
];

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        columnPreset.text({ id: "customer", name: "Customer" }),
        columnPreset.select({
          id: "status",
          name: "Status",
          options: ["Draft", "Paid", "Shipped"],
        }),
        columnPreset.lookupValue({
          id: "meal",
          name: "Meal",
          valueLookup: new StaticValueLookup(meals),
          searchLookup: new StaticSearchLookup(meals),
        }),
        columnPreset.foreignKey({
          id: "account",
          name: "Account",
          valueLookup: new StaticValueLookup(accounts),
          searchLookup: new StaticSearchLookup(accounts),
        }),
        columnPreset.text({ id: "note", name: "Note" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");
const cols = ["customer", "status", "meal", "account", "note"];

function ordersRuntime() {
  return createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        {
          rowKey: "1",
          levelName: "orders",
          columns: { customer: "Ann", status: "Paid", meal: "m2", account: 8, note: "first" },
        },
        {
          rowKey: "2",
          levelName: "orders",
          columns: { customer: "Bob", status: "Draft", meal: "m1", account: 7, note: "second" },
        },
      ],
      levels: {
        orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
}

function rowValues(runtime: ReturnType<typeof ordersRuntime>, rowKey: string) {
  const row = runtime
    .level(path)
    .displayedRows()
    .rows.find((r) => r.id === makeRowId(path, rowKey));
  return cols.map((c) => row?.columns[c]);
}

function rowOneTarget(): GridCopyTarget {
  return {
    path,
    presentation: "tabular",
    selection: {
      anchor: { rowId: makeRowId(path, "1"), colId: "customer" },
      head: { rowId: makeRowId(path, "1"), colId: "note" },
    },
  };
}

function putCursorOn(runtime: ReturnType<typeof ordersRuntime>, rowKey: string) {
  runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
    path,
    rowId: makeRowId(path, rowKey),
    colId: "customer",
  }, "take");
}

describe("copy then paste over choice columns", () => {
  it("copies one field per column, the label, and pastes back the same row", async () => {
    const runtime = ordersRuntime();
    const text = await serializeGridCopyTargetToTsv(runtime, rowOneTarget(), {
      includeHeaders: false,
    });
    expect(text?.replace(/\n$/, "")).toBe("Ann\tPaid\tLunch\tBank\tfirst");

    putCursorOn(runtime, "2");
    runtime.level(path).pasteCells(parseClipboardTable(text ?? ""), "tabular");

    expect(rowValues(runtime, "2")).toEqual(rowValues(runtime, "1"));
  });

  it("the menu's plain Copy writes one field; Copy with headers keeps value and label", async () => {
    const runtime = ordersRuntime();
    const plain = await serializeGridCopyTargetToCsv(runtime, rowOneTarget(), {
      includeHeaders: false,
    });
    const withHeaders = await serializeGridCopyTargetToCsv(
      runtime,
      rowOneTarget(),
      { includeHeaders: true },
    );

    expect(plain?.replace(/\n$/, "")).toBe("Ann,Paid,Lunch,Bank,first");
    expect(withHeaders?.split("\n").filter(Boolean)).toEqual([
      "customer,status,status_label,meal,meal_label,account,account_label,note",
      "Ann,Paid,Paid,m2,Lunch,8,Bank,first",
    ]);
  });

  it("pastes stored values as well as labels", () => {
    const runtime = ordersRuntime();
    putCursorOn(runtime, "2");
    runtime.level(path).pasteCells([["Cy", "Shipped", "m3", "7", "third"]], "tabular");

    expect(rowValues(runtime, "2")).toEqual(["Cy", "Shipped", "m3", 7, "third"]);
  });

  it("leaves a choice cell unchanged when the text names no choice, and writes the rest", () => {
    const runtime = ordersRuntime();
    putCursorOn(runtime, "2");
    runtime.level(path).pasteCells([["Cy", "Lost", "Brunch", "Vault", "third"]], "tabular");

    expect(rowValues(runtime, "2")).toEqual(["Cy", "Draft", "m1", 7, "third"]);
  });
});
