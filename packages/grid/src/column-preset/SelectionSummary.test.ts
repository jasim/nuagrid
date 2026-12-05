import { describe, expect, it, vi } from "vitest";
import { makeRowId, rootPath } from "../core/types/identity";
import type { LevelRow } from "../core/types/level-row";
import { columnPreset } from "./columns";
import { selectionSumForColumn } from "./SelectionSummary";

const path = rootPath("rows");
const rows = [row("one", 1), row("two", null), row("three", 2.5)];

describe("ColumnPreset selection summary", () => {
  it("sums number, currency, and percentage columns with their formatters", () => {
    const cases = [
      {
        column: columnPreset.number({ id: "number", name: "Number" }),
        // The default locale picks the decimal mark, as in format.test.ts.
        expected: /^3[.,]5$/,
      },
      {
        column: columnPreset.currency({ id: "currency", name: "Currency" }),
        expected: /^3[.,]50$/,
      },
      {
        column: columnPreset.percentage({
          id: "percentage",
          name: "Percentage",
        }),
        expected: /^350\s?%$/,
      },
    ];

    for (const current of cases) {
      expect(selectionSumForColumn(current.column, rows)).toMatch(
        current.expected,
      );
    }
  });

  it("uses the column's resolved custom formatter", () => {
    const format = vi.fn((value: unknown) => `total:${String(value)}`);
    const column = columnPreset.number({
      id: "amount",
      name: "Amount",
      format,
    });

    expect(selectionSumForColumn(column, rows)).toBe("total:3.5");
    expect(format).toHaveBeenCalledWith(3.5);
  });

  it("does not add a group row's aggregate to the rows it summarizes", () => {
    const format = (value: unknown) => `total:${String(value)}`;
    const column = columnPreset.number({ id: "amount", name: "Amount", format });
    const groupRow: LevelRow = {
      kind: "group",
      id: makeRowId(path, "g"),
      rowSelectable: false,
      columns: { amount: 3.5 },
      group: { colId: "kind", key: "a", label: "a", count: 3 },
      tree: {
        depth: 0,
        parentId: null,
        childCount: 3,
        expanded: true,
        positionInSet: 1,
        setSize: 1,
        context: false,
      },
    };
    expect(selectionSumForColumn(column, [groupRow, ...rows])).toBe(
      "total:3.5",
    );
  });

  it("does not add a subtotal's or a rollup's totals to the rows they summarize", () => {
    const column = columnPreset.number({ id: "amount", name: "Amount" });
    const source = { rowKey: "s", levelName: "rows", columns: { amount: 3.5 } };
    const subtotal: LevelRow = {
      kind: "subtotal",
      id: makeRowId(path, "sub"),
      rowSelectable: false,
      columns: { amount: 3.5 },
      source: { ...source, kind: "subtotal" },
    };
    const rollup: LevelRow = {
      kind: "rollup",
      id: makeRowId(path, "roll"),
      rowSelectable: true,
      columns: { amount: 3.5 },
      source,
    };
    expect(selectionSumForColumn(column, [...rows, subtotal, rollup])).toMatch(
      /^3[.,]5$/,
    );
    expect(selectionSumForColumn(column, [subtotal, rollup])).toBeNull();
  });

  it("does not summarize non-numeric preset kinds", () => {
    expect(
      selectionSumForColumn(
        columnPreset.text({ id: "amount", name: "Amount" }),
        rows,
      ),
    ).toBeNull();
  });

  it("uses the same finite numeric values as preset rendering", () => {
    const column = columnPreset.number({ id: "amount", name: "Amount" });

    expect(
      selectionSumForColumn(column, [
        row("null", null),
        row("text", "2"),
        row("nan", Number.NaN),
      ]),
    ).toBe("2");
  });
});

function row(rowKey: string, amount: unknown): LevelRow {
  const columns = {
    amount,
    number: amount,
    currency: amount,
    percentage: amount,
  };
  return {
    kind: "data",
    id: makeRowId(path, rowKey),
    rowSelectable: true,
    columns,
    source: { rowKey, levelName: "rows", columns },
  };
}
