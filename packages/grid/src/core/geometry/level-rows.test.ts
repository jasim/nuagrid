import { describe, expect, it } from "vitest";
import { makeRowId, rootPath, type RowId } from "../types/identity";
import { createLevelRowGeometry } from "./level-rows";
import type { GeometryRow } from "./types";

const path = rootPath("rows");
const id = (key: string): RowId => makeRowId(path, key);
const row = (key: string, columns?: Record<string, unknown>): GeometryRow => ({
  id: id(key),
  kind: "data",
  columns,
});
const rowsOf = (...keys: string[]) => keys.map((key) => row(key));
const tops = (geometry: ReturnType<typeof createLevelRowGeometry>) =>
  geometry.rows().map((r) => geometry.placement(r.id)!.top);

describe("level row geometry", () => {
  it("starts every row at the estimate", () => {
    const geometry = createLevelRowGeometry(30);
    geometry.setRows({ rows: rowsOf("a", "b", "c") });
    expect(tops(geometry)).toEqual([0, 30, 60]);
    expect(geometry.totalHeight()).toBe(90);
    expect(geometry.placement(id("b"))).toMatchObject({
      index: 1,
      height: 30,
      measured: false,
      childLevelsHeight: 0,
    });
  });

  it("takes an estimate per row kind", () => {
    const geometry = createLevelRowGeometry((r) => (r.kind === "footer" ? 20 : 30));
    geometry.setRows({
      rows: [row("a"), { id: id("f"), kind: "footer" }, row("b")],
    });
    expect(tops(geometry)).toEqual([0, 30, 50]);
  });

  it("moves later rows when a row is measured", () => {
    const geometry = createLevelRowGeometry(30);
    geometry.setRows({ rows: rowsOf("a", "b", "c") });
    expect(geometry.setRowHeight(id("a"), 50)).toBe(true);
    expect(geometry.setRowHeight(id("a"), 50)).toBe(false);
    expect(tops(geometry)).toEqual([0, 50, 80]);
    expect(geometry.placement(id("a"))!.measured).toBe(true);
  });

  it("ignores a measurement of a row that is not displayed", () => {
    const geometry = createLevelRowGeometry(30);
    geometry.setRows({ rows: rowsOf("a") });
    expect(geometry.setRowHeight(id("zz"), 50)).toBe(false);
    expect(geometry.totalHeight()).toBe(30);
  });

  it("keeps measured heights by row id through a sort", () => {
    const geometry = createLevelRowGeometry(30);
    const [a, b, c] = rowsOf("a", "b", "c");
    geometry.setRows({ rows: [a, b, c] });
    geometry.setRowHeight(id("a"), 50);
    const diff = geometry.setRows({ rows: [c, b, a] });
    expect(tops(geometry)).toEqual([0, 30, 60]);
    expect(geometry.placement(id("a"))).toMatchObject({ top: 60, height: 50 });
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([]);
    expect(diff.offsetsChanged).toBe(true);
  });

  it("keeps the height of a row that is filtered out and comes back", () => {
    const geometry = createLevelRowGeometry(30);
    const [a, b] = rowsOf("a", "b");
    geometry.setRows({ rows: [a, b] });
    geometry.setRowHeight(id("b"), 70);
    geometry.setRows({ rows: [a] });
    geometry.setRows({ rows: [a, b] });
    expect(geometry.placement(id("b"))!.height).toBe(70);
  });

  it("reports added, removed and changed rows", () => {
    const geometry = createLevelRowGeometry(30);
    const a = row("a", { n: 1 });
    const b = row("b", { n: 2 });
    const c = row("c", { n: 3 });
    geometry.setRows({ rows: [a, b, c] });
    const b2 = row("b", { n: 22 });
    const d = row("d");
    const diff = geometry.setRows({ rows: [a, b2, d] });
    expect(diff.unchangedPrefix).toBe(1);
    expect(diff.added).toEqual([d]);
    expect(diff.removed).toEqual([c]);
    expect(diff.changed).toEqual([{ before: b, after: b2 }]);
  });

  it("does not report offset changes for a cell write", () => {
    const geometry = createLevelRowGeometry(30);
    const a = row("a", { n: 1 });
    const b = row("b", { n: 2 });
    geometry.setRows({ rows: [a, b] });
    const diff = geometry.setRows({ rows: [a, row("b", { n: 3 })] });
    expect(diff.changed).toHaveLength(1);
    expect(diff.offsetsChanged).toBe(false);
  });

  it("returns an empty diff for the same rows array", () => {
    const geometry = createLevelRowGeometry(30);
    const rows = rowsOf("a");
    geometry.setRows({ rows });
    expect(geometry.setRows({ rows }).offsetsChanged).toBe(false);
  });

  it("folds a child-level block into its row's slot", () => {
    const geometry = createLevelRowGeometry(30);
    geometry.setRows({ rows: rowsOf("a", "b", "c") });
    expect(geometry.setChildLevelsHeight(id("a"), 100)).toBe(true);
    expect(tops(geometry)).toEqual([0, 130, 160]);
    expect(geometry.slotAt(29)).toMatchObject({ rowId: id("a"), part: "row" });
    expect(geometry.slotAt(30)).toMatchObject({
      rowId: id("a"),
      part: "childLevels",
      top: 30,
      height: 100,
    });
    expect(geometry.slotAt(130)).toMatchObject({ rowId: id("b"), part: "row" });
  });

  it("drops the block of a row that leaves", () => {
    const geometry = createLevelRowGeometry(30);
    const [a, b] = rowsOf("a", "b");
    geometry.setRows({ rows: [a, b] });
    geometry.setChildLevelsHeight(id("a"), 100);
    geometry.setRows({ rows: [b] });
    geometry.setRows({ rows: [a, b] });
    expect(geometry.childLevelsHeight(id("a"))).toBe(0);
    expect(geometry.totalHeight()).toBe(60);
  });

  it("treats tree rows as rows of one list", () => {
    // A tree collapse removes the descendants from the displayed rows.
    const geometry = createLevelRowGeometry(30);
    const [p, c1, c2, q] = rowsOf("p", "c1", "c2", "q");
    geometry.setRows({ rows: [p, c1, c2, q] });
    geometry.setRowHeight(id("c2"), 45);
    const diff = geometry.setRows({ rows: [p, q] });
    expect(diff.unchangedPrefix).toBe(1);
    expect(diff.unchangedSuffix).toBe(1);
    expect(diff.removed).toEqual([c1, c2]);
    expect(tops(geometry)).toEqual([0, 30]);
    geometry.setRows({ rows: [p, c1, c2, q] });
    expect(tops(geometry)).toEqual([0, 30, 60, 105]);
  });
});
