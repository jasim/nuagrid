// Content widths from a sample of rows (FC-1, lane f3a): above
// EXACT_WIDTH_ROWS rows a width reads the rows whose id hashes into a fixed
// fraction, plus every row written since load. The rules that must still
// hold: a sort never changes a width, an edited or inserted value never
// clips, and short levels read every row.

import { describe, expect, it } from "vitest";
import { makeRowId, rootPath } from "../types/identity";
import {
  EXACT_WIDTH_ROWS,
  SAMPLED_WIDTH_ROWS,
  widthSampleRows,
  widthSampleShift,
} from "./content-width";
import { createGridGeometry, type GridGeometry } from "./grid-geometry";
import type { ContentWidthRule, GeometryRow } from "./types";

const root = rootPath("rows");
const format = (value: unknown) => (value == null ? "" : String(value));
const measurer = { measure: (text: string) => text.length * 7 };
const rule: ContentWidthRule = { format, paddingPx: 16, minPx: 0, maxPx: Infinity };

function rows(count: number, value: (i: number) => string = (i) => `v${i % 50}`): GeometryRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: makeRowId(root, `r${i}`),
    kind: "data",
    columns: { name: value(i) },
  }));
}

function model(initial: GeometryRow[]): GridGeometry {
  const geometry = createGridGeometry({ rootPath: root, rowHeight: 30, textMeasurer: measurer });
  geometry.batch(() => {
    geometry.setLevelColumns(root, {
      columns: [{ colId: "name", width: { kind: "content", rule } }],
      frozenCount: 0,
    });
    geometry.setLevelRows(root, { rows: initial });
  });
  return geometry;
}

const widthOf = (geometry: GridGeometry) => geometry.levelColumns(root)!.placement("name")!.width;
// The measurer above: 7 px a character, plus the rule's 16 px of padding.
const widthFor = (text: string) => text.length * 7 + 16;
const BOTTOM = "WIDE VALUE AT THE BOTTOM";
const EDITED = "An edited value far wider than the rest";
const INSERTED = "An inserted value far wider than the rest";

// A row the hash sample leaves out at this row count.
function unsampledIndex(all: readonly GeometryRow[]): number {
  const sampled = new Set(widthSampleRows(all, widthSampleShift(all.length), new Set()).map((r) => r.id));
  const index = all.findIndex((row) => !sampled.has(row.id));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

describe("content widths from a sample of rows", () => {
  it("reads every row up to EXACT_WIDTH_ROWS rows", () => {
    expect(widthSampleShift(EXACT_WIDTH_ROWS)).toBe(0);
    const all = rows(EXACT_WIDTH_ROWS);
    all[EXACT_WIDTH_ROWS - 1] = { ...all[EXACT_WIDTH_ROWS - 1], columns: { name: BOTTOM } };
    expect(widthOf(model(all))).toBe(widthFor(BOTTOM));
  });

  it("samples between SAMPLED_WIDTH_ROWS and twice that many rows above it", () => {
    for (const count of [EXACT_WIDTH_ROWS + 1, 5_000, 10_000, 100_000]) {
      const sampled = widthSampleRows(rows(count), widthSampleShift(count), new Set()).length;
      // The hash spreads ids evenly; allow 15% either way.
      expect(sampled, `${count} rows`).toBeGreaterThan(SAMPLED_WIDTH_ROWS * 0.85);
      expect(sampled, `${count} rows`).toBeLessThan(SAMPLED_WIDTH_ROWS * 2 * 1.15);
    }
  });

  it("keeps the width through a sort", () => {
    const all = rows(10_000, (i) => `value ${"x".repeat(i % 37)}`);
    const geometry = model(all);
    const before = widthOf(geometry);
    const shuffled = all.slice().sort((a, b) => (a.id.length * 31 + a.id.charCodeAt(a.id.length - 1)) - (b.id.length * 31 + b.id.charCodeAt(b.id.length - 1)));
    geometry.setLevelRows(root, { rows: shuffled, queryChanged: true });
    expect(widthOf(geometry)).toBe(before);
    geometry.setLevelRows(root, { rows: all.slice().reverse(), queryChanged: true });
    expect(widthOf(geometry)).toBe(before);
  });

  it("widens for an edited value in a row the sample left out", () => {
    const all = rows(10_000);
    const geometry = model(all);
    const at = unsampledIndex(all);
    const edited = all.slice();
    edited[at] = { ...edited[at], columns: { name: EDITED } };
    geometry.setLevelRows(root, { rows: edited });
    expect(widthOf(geometry)).toBe(widthFor(EDITED));
    // Still there after a later write elsewhere recomputes the column.
    const later = edited.slice();
    later[at + 1] = { ...later[at + 1], columns: { name: "A second wide value, a little shorter" } };
    geometry.setLevelRows(root, { rows: later });
    expect(widthOf(geometry)).toBe(widthFor(EDITED));
  });

  it("keeps an edited row in the sample after a filter hides it and shows it again", () => {
    const all = rows(10_000);
    const geometry = model(all);
    const at = unsampledIndex(all);
    const edited = all.slice();
    edited[at] = { ...edited[at], columns: { name: EDITED } };
    geometry.setLevelRows(root, { rows: edited });
    expect(widthOf(geometry)).toBe(widthFor(EDITED));
    // A filter hides a block of 1,000 rows around the edited one, then
    // shows them again: they come back in one batch, more than a write.
    const from = Math.max(0, at - 500);
    const hidden = [...edited.slice(0, from), ...edited.slice(from + 1_000)];
    geometry.setLevelRows(root, { rows: hidden, queryChanged: true });
    geometry.setLevelRows(root, { rows: edited, queryChanged: true });
    expect(widthOf(geometry)).toBe(widthFor(EDITED));
  });

  it("remembers a row edited before the level's columns registered", () => {
    const all = rows(10_000);
    const geometry = createGridGeometry({ rootPath: root, rowHeight: 30, textMeasurer: measurer });
    geometry.setLevelRows(root, { rows: all });
    const at = unsampledIndex(all);
    const edited = all.slice();
    edited[at] = { ...edited[at], columns: { name: EDITED } };
    geometry.setLevelRows(root, { rows: edited });
    geometry.setLevelColumns(root, {
      columns: [{ colId: "name", width: { kind: "content", rule } }],
      frozenCount: 0,
    });
    expect(widthOf(geometry)).toBe(widthFor(EDITED));
  });

  it("widens for a row inserted with a wide value", () => {
    const all = rows(10_000);
    const geometry = model(all);
    // An id the hash sample leaves out.
    const candidates = rows(10_200).slice(10_000);
    const outside = candidates.find(
      (row) => widthSampleRows([row], widthSampleShift(10_001), new Set()).length === 0,
    )!;
    const inserted = { ...outside, columns: { name: INSERTED } };
    const next = [...all.slice(0, 500), inserted, ...all.slice(500)];
    geometry.setLevelRows(root, { rows: next });
    expect(widthOf(geometry)).toBe(widthFor(INSERTED));
  });

  it("recomputes when the row count crosses into another sampling fraction", () => {
    // The hash keeps row r1237 at 3,999 rows and drops it from 4,000 on.
    const all = rows(3_999, (i) => (i === 1237 ? "a value only the denser sample reads" : `v${i % 50}`));
    const geometry = model(all);
    expect(widthOf(geometry)).toBe(widthFor("a value only the denser sample reads"));
    // 4,000 rows: one more bit of the hash. A whole load, not a write.
    const more = [...all, ...rows(4_000).slice(3_999).map((r) => ({ ...r, id: makeRowId(root, "extra") }))];
    geometry.setLevelRows(root, { rows: more });
    expect(widthSampleShift(more.length)).not.toBe(widthSampleShift(all.length));
    // The sparser sample leaves row 1237 out: the widest text left is "v49".
    expect(widthOf(geometry)).toBe(widthFor("v49"));
  });
});
