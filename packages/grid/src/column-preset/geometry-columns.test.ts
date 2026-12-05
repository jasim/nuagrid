import { describe, expect, it } from "vitest";
import { createGridGeometry } from "../core/geometry";
import { makeRowId, rootPath } from "../core/types/identity";
import { identifier, number, select, text, column, timestamp } from "./columns";
import { geometryColumnsFor } from "./geometry-columns";

const root = rootPath("rows");

describe("preset widths as geometry widths", () => {
  const status = select({
    id: "status",
    name: "Status",
    options: [
      { value: 1, label: "Open" },
      { value: 2, label: "Awaiting approval" },
    ],
  });
  const schema = [
    identifier({ id: "code", name: "Code" }),
    text({ id: "memo", name: "Memo" }),
    number({ id: "amount", name: "Amount" }),
    timestamp({ id: "at", name: "At" }),
    status,
    column({ id: "custom", name: "Custom", width: { track: "calc(10ch + 1rem)" } }),
    column({ id: "bounded", name: "Bounded", width: { min: 60, max: 90 } }),
  ];

  it("maps each named width to how the model decides it", () => {
    const input = geometryColumnsFor(schema, {
      rowHeaderGutter: { colId: "#", widthPx: 36 },
    });
    expect(input.frozenCount).toBe(1);
    const kinds = Object.fromEntries(
      input.columns.map((c) => [c.colId, c.width.kind === "px" ? c.width.px : c.width.kind]),
    );
    expect(kinds).toEqual({
      "#": 36,
      code: "content",
      memo: "fill",
      amount: 112,
      at: 160,
      status: "content",
      custom: 160,
      bounded: 90,
    });
  });

  it("keeps a resized column's pixel width", () => {
    const input = geometryColumnsFor(schema, { overrides: { code: 250, memo: 10 } });
    expect(input.columns[0].width).toEqual({ kind: "px", px: 250 });
    // The resize floor still applies.
    expect(input.columns[1].width).toEqual({ kind: "px", px: 48 });
  });

  it("sizes an enum column from its labels, not its stored values", () => {
    const geometry = createGridGeometry({
      rootPath: root,
      rowHeight: 32,
      textMeasurer: { measure: (t) => t.length * 7 },
    });
    geometry.batch(() => {
      geometry.setLevelRows(root, {
        rows: [1, 2, 1].map((value, i) => ({
          id: makeRowId(root, `r${i}`),
          kind: "data",
          columns: { status: value },
        })),
      });
      geometry.setLevelColumns(root, geometryColumnsFor([status]));
    });
    // "Awaiting approval" is 17 characters; enum's floor is 96.
    expect(geometry.levelColumns(root)!.placement("status")!.width).toBe(17 * 7 + 20);
  });
});
