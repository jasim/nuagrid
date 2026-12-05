import { describe, expect, it } from "vitest";
import { buildDisplayed } from "../pipeline/stages/build-displayed";
import { makeRowId, rootPath, rowKeyOfRowId, type RowId } from "./identity";
import type { RowSelectionMode } from "./interaction";
import type { DisplayedRows, LevelRow } from "./level-row";
import {
  makeRowSelection,
  normalizeRowSelection,
  rowIdsInRowSelection,
  rowSelectionExtendedTo,
  startRowSelectionExtension,
  toggledRowSelection,
  type RowSelectionExtension,
} from "./row-selection";

const path = rootPath("rows");
const r = (n: number) => makeRowId(path, `r${n}`);

function row(id: RowId, rowSelectable = true): LevelRow {
  return {
    kind: "data",
    id,
    rowSelectable,
    columns: {},
    source: { rowKey: rowKeyOfRowId(id), levelName: "rows", columns: {} },
  };
}

function displayedInOrder(order: readonly number[]): DisplayedRows {
  return buildDisplayed(order.map((n) => row(r(n))));
}

const span = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("row selection helpers", () => {
  it("projects sets in displayed order and filters non-selectable rows", () => {
    const displayed = buildDisplayed([row(r(0)), row(r(1), false), row(r(2))]);
    const selection = makeRowSelection([r(2), r(1), r(0)]);

    expect(rowIdsInRowSelection(selection, displayed)).toEqual([r(0), r(2)]);
  });

  it("does not store empty row sets", () => {
    const displayed = buildDisplayed([row(r(0)), row(r(1), false)]);
    expect(makeRowSelection([])).toBe(null);
    expect(
      normalizeRowSelection(makeRowSelection([r(1)]), displayed, "multi"),
    ).toBe(null);
  });

  it("normalizing keeps the same set when every row is still valid", () => {
    const selection = makeRowSelection([r(2), r(0)]);
    expect(
      normalizeRowSelection(selection, displayedInOrder([0, 1, 2]), "multi"),
    ).toBe(selection);
  });

  it("the extension snapshot never contains the anchor", () => {
    const extension = startRowSelectionExtension(
      r(3),
      makeRowSelection([r(1), r(3)]),
      "multi",
      displayedInOrder([1, 3]),
    );
    expect([...(extension?.alreadySelectedRowIds ?? [])]).toEqual([r(1)]);
  });

  it("a row that is hidden or not selectable cannot anchor an extension", () => {
    expect(
      startRowSelectionExtension(
        r(9),
        null,
        "multi",
        displayedInOrder([0, 1]),
      ),
    ).toBe(null);
    expect(
      startRowSelectionExtension(
        r(1),
        null,
        "multi",
        buildDisplayed([row(r(0)), row(r(1), false)]),
      ),
    ).toBe(null);
  });

  it("a toggle keeps other rows only in multi mode", () => {
    const current = makeRowSelection([r(1), r(2)]);
    expect(toggledRowSelection(current, r(3), "multi")).toEqual(
      new Set([r(1), r(2), r(3)]),
    );
    expect(toggledRowSelection(current, r(2), "multi")).toEqual(
      new Set([r(1)]),
    );
    expect(toggledRowSelection(current, r(3), "range")).toEqual(
      new Set([r(3)]),
    );
    expect(toggledRowSelection(current, r(2), "single")).toBe(null);
  });
});

// The Shift-gesture orchestration (what anchors the next gesture, when an
// extension ends, pruning after a sort or filter) lives in the cursor manager
// and is tested through the runtime in runtime.test.ts, "Shift gestures on
// row selection". These are the pure helpers it calls.
describe("rowSelectionExtendedTo", () => {
  const fifteen = displayedInOrder(span(0, 14));
  const extension = (
    anchor: number,
    kept: readonly number[] = [],
  ): RowSelectionExtension => ({
    anchorRowId: r(anchor),
    alreadySelectedRowIds: new Set(kept.map(r)),
  });
  const ids = (...ns: number[]) => new Set(ns.map(r));

  it("selects the rows from the anchor to the head, either direction", () => {
    expect(
      rowSelectionExtendedTo(extension(10), r(12), fifteen, "multi"),
    ).toEqual(ids(10, 11, 12));
    expect(
      rowSelectionExtendedTo(extension(10), r(8), fifteen, "multi"),
    ).toEqual(ids(8, 9, 10));
  });

  it("adds the range to the rows the extension kept", () => {
    expect(
      rowSelectionExtendedTo(extension(7, [3]), r(10), fifteen, "range"),
    ).toEqual(ids(3, 7, 8, 9, 10));
  });

  it("computes the range in the order it is given, not the order it started in", () => {
    const sorted = displayedInOrder([3, 0, 4, 6, 1, 5, 2]);
    expect(
      rowSelectionExtendedTo(extension(1), r(5), sorted, "multi"),
    ).toEqual(ids(1, 5));
  });

  it("selects nothing between the ends when the head is not displayed", () => {
    expect(
      rowSelectionExtendedTo(extension(1, [4]), r(99), fifteen, "multi"),
    ).toEqual(ids(4));
  });

  it("in single mode selects only the head", () => {
    expect(
      rowSelectionExtendedTo(extension(3, [1]), r(7), fifteen, "single"),
    ).toEqual(ids(7));
  });
});

describe("startRowSelectionExtension", () => {
  const fifteen = displayedInOrder(span(0, 14));
  const kept = (mode: RowSelectionMode) => [
    ...(startRowSelectionExtension(
      r(7),
      makeRowSelection([r(3), r(7), r(9)]),
      mode,
      fifteen,
    )?.alreadySelectedRowIds ?? []),
  ];

  it("keeps the other selected rows only in multi mode", () => {
    expect(kept("multi")).toEqual([r(3), r(9)]);
    expect(kept("range")).toEqual([]);
    expect(kept("single")).toEqual([]);
  });
});
