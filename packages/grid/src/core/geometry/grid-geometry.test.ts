import { describe, expect, it, vi } from "vitest";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
  type RowId,
} from "../types/identity";
import { createGridGeometry } from "./grid-geometry";
import type {
  ColumnInput,
  ContentWidthRule,
  GeometryChange,
  GeometryRow,
} from "./types";

const root = rootPath("orders");
const linesOf = (key: string) => childPath(root, key, "lines");
const notesOf = (key: string) => childPath(root, key, "notes");
const rid = (path: GridPath, key: string): RowId => makeRowId(path, key);
const rowsAt = (path: GridPath, ...keys: string[]): GeometryRow[] =>
  keys.map((key) => ({ id: rid(path, key), kind: "data" }));

const measurer = { measure: (text: string) => text.length * 6 };

function geometryWith(viewportWidth = 0) {
  const geometry = createGridGeometry({
    rootPath: root,
    rowHeight: 30,
    textMeasurer: measurer,
    viewportWidth,
  });
  const changes: GeometryChange[] = [];
  geometry.subscribe((change) => changes.push(change));
  return { geometry, changes };
}

// orders: o1, o2, o3 under a 40px header. o1 is expanded into `lines`
// (header 20, rows l1 l2) and `notes` (header 20, row n1).
function nested() {
  const setup = geometryWith();
  const { geometry } = setup;
  geometry.batch(() => {
    geometry.setLevelChrome(root, { beforeRows: 40, afterRows: 0 });
    geometry.setLevelRows(root, { rows: rowsAt(root, "o1", "o2", "o3") });
    geometry.setLevelChrome(linesOf("o1"), { beforeRows: 20, afterRows: 0 });
    geometry.setLevelRows(linesOf("o1"), { rows: rowsAt(linesOf("o1"), "l1", "l2") });
    geometry.setLevelChrome(notesOf("o1"), { beforeRows: 20, afterRows: 0 });
    geometry.setLevelRows(notesOf("o1"), { rows: rowsAt(notesOf("o1"), "n1") });
    geometry.setChildLevels(root, rid(root, "o1"), [linesOf("o1"), notesOf("o1")]);
  });
  setup.changes.length = 0;
  return setup;
}

describe("grid geometry: rows across levels", () => {
  it("places child levels under their expanded row", () => {
    const { geometry } = nested();
    // o1 at 40..70, lines 70..150 (20 + 60), notes 150..200, o2 at 200.
    expect(geometry.levelHeight(linesOf("o1"))).toBe(80);
    expect(geometry.levelTop(linesOf("o1"))).toBe(70);
    expect(geometry.levelTop(notesOf("o1"))).toBe(150);
    expect(geometry.rowTop({ path: linesOf("o1"), rowId: rid(linesOf("o1"), "l2") })).toBe(120);
    expect(geometry.rowTop({ path: root, rowId: rid(root, "o2") })).toBe(200);
    expect(geometry.rowPlacement(root, rid(root, "o1"))!.childLevelsHeight).toBe(130);
    expect(geometry.totalHeight()).toBe(40 + 90 + 130);
  });

  it("finds rows and chrome at grid offsets", () => {
    const { geometry } = nested();
    expect(geometry.hitAt(10)).toMatchObject({ kind: "chrome", path: root, part: "beforeRows" });
    expect(geometry.hitAt(45)).toMatchObject({ kind: "row", path: root, rowId: rid(root, "o1"), top: 40 });
    expect(geometry.hitAt(75)).toMatchObject({ kind: "chrome", path: linesOf("o1"), top: 70 });
    expect(geometry.hitAt(125)).toMatchObject({ kind: "row", rowId: rid(linesOf("o1"), "l2"), top: 120 });
    expect(geometry.hitAt(185)).toMatchObject({ kind: "row", rowId: rid(notesOf("o1"), "n1"), top: 170 });
    expect(geometry.hitAt(259)).toMatchObject({ kind: "row", rowId: rid(root, "o3") });
    expect(geometry.hitAt(10_000)).toMatchObject({ kind: "row", rowId: rid(root, "o3") });
  });

  it("lists what overlaps a range, in display order", () => {
    const { geometry } = nested();
    const items = geometry.itemsInRange(60, 175).map((item) =>
      item.kind === "row" ? item.rowId : `${item.path}:${item.part}`,
    );
    expect(items).toEqual([
      rid(root, "o1"),
      `${linesOf("o1")}:beforeRows`,
      rid(linesOf("o1"), "l1"),
      rid(linesOf("o1"), "l2"),
      `${notesOf("o1")}:beforeRows`,
      rid(notesOf("o1"), "n1"),
    ]);
  });

  it("carries a measurement three levels down up to the root", () => {
    const { geometry } = nested();
    const details = childPath(linesOf("o1"), "l1", "details");
    geometry.batch(() => {
      geometry.setLevelRows(details, { rows: rowsAt(details, "d1") });
      geometry.setChildLevels(linesOf("o1"), rid(linesOf("o1"), "l1"), [details]);
    });
    expect(geometry.totalHeight()).toBe(260 + 30);
    geometry.setRowHeight(details, rid(details, "d1"), 100);
    expect(geometry.totalHeight()).toBe(260 + 100);
    expect(geometry.rowTop({ path: root, rowId: rid(root, "o2") })).toBe(200 + 100);
    expect(geometry.rowTop({ path: details, rowId: rid(details, "d1") })).toBe(120);
  });

  it("collapses and re-expands a row as one size change", () => {
    const { geometry } = nested();
    geometry.setChildLevels(root, rid(root, "o1"), []);
    expect(geometry.levelTop(linesOf("o1"))).toBeNull();
    expect(geometry.rowTop({ path: linesOf("o1"), rowId: rid(linesOf("o1"), "l1") })).toBeNull();
    expect(geometry.totalHeight()).toBe(130);
    geometry.setChildLevels(root, rid(root, "o1"), [linesOf("o1"), notesOf("o1")]);
    expect(geometry.totalHeight()).toBe(260);
  });

  it("keeps a block a row named before it was displayed", () => {
    const { geometry } = geometryWith();
    geometry.setLevelRows(linesOf("o9"), { rows: rowsAt(linesOf("o9"), "l1") });
    geometry.setChildLevels(root, rid(root, "o9"), [linesOf("o9")]);
    geometry.setLevelRows(root, { rows: rowsAt(root, "o9") });
    expect(geometry.totalHeight()).toBe(60);
  });

  it("drops a removed level from its parent's block", () => {
    const { geometry } = nested();
    geometry.removeLevel(notesOf("o1"));
    expect(geometry.childLevelsOf(root, rid(root, "o1"))).toEqual([linesOf("o1")]);
    expect(geometry.totalHeight()).toBe(260 - 50);
  });

  it("drops the blocks of rows that leave their level", () => {
    const { geometry } = nested();
    geometry.setLevelRows(root, { rows: rowsAt(root, "o2", "o3") });
    expect(geometry.childLevelsOf(root, rid(root, "o1"))).toEqual([]);
    expect(geometry.totalHeight()).toBe(40 + 60);
  });
});

describe("grid geometry: notifications", () => {
  it("notifies once per batch with the paths that changed", () => {
    const { geometry, changes } = nested();
    geometry.batch(() => {
      geometry.setRowHeight(linesOf("o1"), rid(linesOf("o1"), "l1"), 50);
      geometry.setRowHeight(root, rid(root, "o3"), 40);
    });
    expect(changes).toHaveLength(1);
    expect([...changes[0].rowsChangedAt].sort()).toEqual([root, linesOf("o1")].sort());
    expect(geometry.version()).toBe(2);
  });

  it("does not notify for an update that changes nothing", () => {
    const { geometry, changes } = nested();
    geometry.setRowHeight(root, rid(root, "o1"), 30);
    geometry.setLevelChrome(root, { beforeRows: 40, afterRows: 0 });
    geometry.setChildLevels(root, rid(root, "o1"), [linesOf("o1"), notesOf("o1")]);
    geometry.setLevelRows(root, { rows: geometry.levelRows(root)!.rows() });
    expect(changes).toEqual([]);
  });

  it("takes rows with the index it holds without looking each row up", () => {
    const { geometry } = geometryWith();
    const rows = rowsAt(root, ...Array.from({ length: 1000 }, (_, i) => `r${i}`));
    let lookups = 0;
    // The displayed rows' index; a cell write hands it on unchanged.
    const indexById = new (class extends Map<RowId, number> {
      override get(key: RowId) {
        lookups += 1;
        return super.get(key);
      }
    })(rows.map((row, i) => [row.id, i]));
    geometry.setLevelRows(root, { rows, indexById });
    geometry.setScrollAnchor({ path: root, rowId: rows[500].id });

    // Row 10 is written: a new object in the same place.
    const written = rows.slice();
    written[10] = { ...rows[10] };
    lookups = 0;
    geometry.setLevelRows(root, { rows: written, indexById });
    expect(geometry.levelRows(root)!.rows()).toBe(written);
    expect(lookups).toBeLessThan(10);
  });

  it("never changes on reads: scrolling alone leaves the model as it was", () => {
    const { geometry, changes } = nested();
    const version = geometry.version();
    for (let offset = 0; offset < 400; offset += 7) {
      geometry.hitAt(offset);
      geometry.itemsInRange(offset, offset + 100);
    }
    expect(geometry.version()).toBe(version);
    expect(changes).toEqual([]);
  });

  it("reports an observer error without stopping other observers", () => {
    const onObserverError = vi.fn();
    const geometry = createGridGeometry({
      rootPath: root,
      rowHeight: 30,
      textMeasurer: measurer,
      onObserverError,
    });
    const after = vi.fn();
    geometry.subscribe(() => {
      throw new Error("boom");
    });
    geometry.subscribe(after);
    geometry.setLevelRows(root, { rows: rowsAt(root, "a") });
    expect(onObserverError).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("grid geometry: scroll anchoring", () => {
  const o3 = { path: root, rowId: rid(root, "o3") };

  it("reports how far the anchor moved when rows above it are measured", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor(o3);
    geometry.batch(() => {
      geometry.setRowHeight(root, rid(root, "o1"), 45);
      geometry.setRowHeight(linesOf("o1"), rid(linesOf("o1"), "l2"), 10);
    });
    expect(changes.at(-1)!.anchorShift).toEqual({ anchor: o3, delta: 15 - 20, replaced: null });
  });

  it("reports no movement for changes below the anchor", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor({ path: root, rowId: rid(root, "o2") });
    geometry.setRowHeight(root, rid(root, "o3"), 90);
    expect(changes.at(-1)!.anchorShift!.delta).toBe(0);
  });

  it("follows a collapse and an insert above", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor(o3);
    geometry.setChildLevels(root, rid(root, "o1"), []);
    expect(changes.at(-1)!.anchorShift!.delta).toBe(-130);
    geometry.setLevelRows(root, { rows: rowsAt(root, "new", "o1", "o2", "o3") });
    expect(changes.at(-1)!.anchorShift!.delta).toBe(30);
  });

  it("re-anchors to the next surviving row when the anchor leaves", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor({ path: root, rowId: rid(root, "o2") });
    // o2 is filtered out and o1 collapses in the same change.
    geometry.batch(() => {
      geometry.setChildLevels(root, rid(root, "o1"), []);
      geometry.setLevelRows(root, { rows: rowsAt(root, "o1", "o3") });
    });
    // o3 was at 230 and is now at 70.
    expect(changes.at(-1)!.anchorShift).toEqual({
      anchor: o3,
      delta: 70 - 230,
      replaced: { path: root, rowId: rid(root, "o2") },
    });
    expect(geometry.scrollAnchor()).toEqual(o3);
  });

  it("re-anchors to the previous row when no later row survives", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor(o3);
    geometry.setLevelRows(root, { rows: rowsAt(root, "o1", "o2") });
    expect(changes.at(-1)!.anchorShift).toMatchObject({
      anchor: { path: root, rowId: rid(root, "o2") },
      delta: 0,
    });
  });

  it("re-anchors to the parent row when the anchor's level is hidden", () => {
    const { geometry, changes } = nested();
    const n1 = { path: notesOf("o1"), rowId: rid(notesOf("o1"), "n1") };
    geometry.setScrollAnchor(n1);
    geometry.batch(() => {
      geometry.setRowHeight(root, rid(root, "o1"), 50);
      geometry.setChildLevels(root, rid(root, "o1"), []);
    });
    expect(changes.at(-1)!.anchorShift).toEqual({
      anchor: { path: root, rowId: rid(root, "o1") },
      delta: 0,
      replaced: n1,
    });
  });

  it("reports a lost anchor when nothing is left", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor(o3);
    geometry.setLevelRows(root, { rows: [] });
    expect(changes.at(-1)!.anchorShift).toEqual({ anchor: null, delta: 0, replaced: o3 });
    expect(geometry.scrollAnchor()).toBeNull();
  });

  it("is not reported for a change to columns only", () => {
    const { geometry, changes } = nested();
    geometry.setScrollAnchor(o3);
    geometry.setLevelColumns(root, { columns: [{ colId: "a", width: { kind: "px", px: 10 } }], frozenCount: 0 });
    expect(changes.at(-1)!.anchorShift).toBeNull();
  });
});

describe("grid geometry: columns", () => {
  const rule: ContentWidthRule = {
    format: (value) => (value == null ? "" : String(value)),
    paddingPx: 10,
    minPx: 40,
    maxPx: 400,
  };
  const content = (colId: string): ColumnInput => ({ colId, width: { kind: "content", rule } });
  const px = (colId: string, width: number): ColumnInput => ({ colId, width: { kind: "px", px: width } });
  const row = (key: string, name: string): GeometryRow => ({
    id: rid(root, key),
    kind: "data",
    columns: { name },
  });

  function withColumns(viewportWidth = 0) {
    const setup = geometryWith(viewportWidth);
    setup.geometry.batch(() => {
      setup.geometry.setLevelRows(root, { rows: [row("a", "short"), row("b", "a longer name")] });
      setup.geometry.setLevelColumns(root, {
        columns: [px("#", 32), content("name"), { colId: "memo", width: { kind: "fill", minPx: 100 } }],
        frozenCount: 1,
      });
    });
    setup.changes.length = 0;
    return setup;
  }

  it("computes a content width from the column's values", () => {
    const { geometry } = withColumns();
    expect(geometry.levelColumns(root)!.placement("name")).toMatchObject({
      left: 32,
      width: 13 * 6 + 10,
      frozen: false,
      scrollingLeft: 0,
    });
    expect(geometry.levelColumns(root)!.frozenWidth()).toBe(32);
  });

  it("widens on a write that brings a wider value", () => {
    const { geometry, changes } = withColumns();
    const rows = geometry.levelRows(root)!.rows();
    geometry.setLevelRows(root, { rows: [rows[0], row("b", "a much much longer name")] });
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(23 * 6 + 10);
    expect([...changes.at(-1)!.columnsChangedAt]).toEqual([root]);
    expect(changes.at(-1)!.rowsChangedAt.size).toBe(0);
  });

  it("narrows when the widest value is removed", () => {
    const { geometry } = withColumns();
    geometry.setLevelRows(root, { rows: [row("a", "short")] });
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(40);
  });

  it("keeps widths through a sort", () => {
    const { geometry, changes } = withColumns();
    const rows = geometry.levelRows(root)!.rows();
    geometry.setLevelRows(root, { rows: rows.slice().reverse() });
    expect(changes.at(-1)!.columnsChangedAt.size).toBe(0);
  });

  it("sets a resized column to its pixel width", () => {
    const { geometry } = withColumns();
    geometry.setColumnWidth(root, "name", 250);
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(250);
    // A later write does not bring the content width back.
    geometry.setLevelRows(root, { rows: [row("a", "x".repeat(80))] });
    expect(geometry.levelColumns(root)!.placement("name")!.width).toBe(250);
  });

  it("follows a reorder and a hidden column", () => {
    const { geometry } = withColumns();
    geometry.setLevelColumns(root, { columns: [content("name"), px("#", 32)], frozenCount: 0 });
    const columns = geometry.levelColumns(root)!;
    expect(columns.columnIds()).toEqual(["name", "#"]);
    expect(columns.placement("#")!.left).toBe(88);
    expect(columns.placement("memo")).toBeNull();
  });

  it("shares the viewport width among fill columns", () => {
    const { geometry } = withColumns(500);
    expect(geometry.levelColumns(root)!.placement("memo")!.width).toBe(500 - 32 - 88);
    geometry.setViewportWidth(200);
    expect(geometry.levelColumns(root)!.placement("memo")!.width).toBe(100);
  });

  it("keeps columns per level", () => {
    const { geometry } = withColumns();
    geometry.setLevelColumns(linesOf("o1"), { columns: [px("qty", 70)], frozenCount: 0 });
    expect(geometry.levelColumns(linesOf("o1"))!.totalWidth()).toBe(70);
    expect(geometry.levelColumns(root)!.columnCount()).toBe(3);
    expect(geometry.levelColumns(notesOf("o1"))).toBeNull();
  });
});
