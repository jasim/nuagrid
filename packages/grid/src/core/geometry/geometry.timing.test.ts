// Timings at 100,000 rows. Budgets are generous (about 10x what a busy
// laptop measures) so the suite does not flake; the measured numbers are
// written as JSON to the file named by `GEOMETRY_TIMINGS_OUT` and recorded
// in the lane report.
//
// Each figure is the median of several runs, in milliseconds.

import { writeFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
  type RowId,
} from "../types/identity";
import { createGridGeometry, type GridGeometry } from "./grid-geometry";
import { createSizeIndex } from "./size-index";
import { bindGridGeometry } from "./runtime-geometry";
import { createGridRuntime } from "../runtime/runtime";
import { syncGridDataSource } from "../sync/level";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import type { ContentWidthRule, GeometryRow } from "./types";

const ROWS = 100_000;
const root = rootPath("rows");
const timings: Record<string, number> = {};

afterAll(() => {
  const out = process.env.GEOMETRY_TIMINGS_OUT;
  if (out) writeFileSync(out, `${JSON.stringify(timings, null, 2)}\n`);
});

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Median time of `run` over `times` runs, each after a fresh `prepare`. */
function time<T>(name: string, times: number, prepare: () => T, run: (input: T) => void): number {
  const samples: number[] = [];
  for (let i = 0; i < times; i++) {
    const input = prepare();
    const start = performance.now();
    run(input);
    samples.push(performance.now() - start);
  }
  const result = median(samples);
  timings[name] = Math.round(result * 1000) / 1000;
  return result;
}

const rule: ContentWidthRule = {
  format: (value) => (value == null ? "" : String(value)),
  paddingPx: 16,
  minPx: 48,
  maxPx: Infinity,
};
const measurer = { measure: (text: string) => text.length * 7 };

function makeRows(count: number, prefix = "r"): GeometryRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: makeRowId(root, `${prefix}${i}`),
    kind: "data",
    columns: { name: `Customer ${i % 997} ${i % 13 === 0 ? "Holdings Ltd" : ""}` },
  }));
}

function loaded(rows: Input = baseInput, withColumns = false): GridGeometry {
  const geometry = createGridGeometry({ rootPath: root, rowHeight: 32, textMeasurer: measurer });
  geometry.batch(() => {
    geometry.setLevelRows(root, rows);
    if (withColumns) {
      geometry.setLevelColumns(root, {
        columns: [{ colId: "name", width: { kind: "content", rule } }],
        frozenCount: 0,
      });
    }
  });
  return geometry;
}

// The runtime hands the model its `rowIndexById`, built by the displayed-row
// derivation. The timings pass a prebuilt map the same way, so they measure
// the model's own work.
type Input = { rows: GeometryRow[]; indexById: Map<RowId, number> };
function input(rows: GeometryRow[]): Input {
  return { rows, indexById: new Map(rows.map((row, i) => [row.id, i])) };
}

const base = makeRows(ROWS);
const baseInput = input(base);

describe(`geometry timings at ${ROWS.toLocaleString("en")} rows`, () => {
  it("loads a level", () => {
    expect(time("load 100k rows", 5, () => null, () => loaded())).toBeLessThan(300);
  });

  it("follows a sort, with measured heights carried by id", () => {
    const reversed = base.slice().reverse();
    const reversedInput = input(reversed);
    const ms = time(
      "sort (reverse) 100k rows",
      5,
      () => {
        const geometry = loaded();
        for (let i = 0; i < 2000; i++) geometry.setRowHeight(root, base[i * 50].id, 50);
        return geometry;
      },
      (geometry) => geometry.setLevelRows(root, reversedInput),
    );
    expect(ms).toBeLessThan(300);
  });

  it("follows a filter that keeps half the rows", () => {
    const halfInput = input(base.filter((_, i) => i % 2 === 0));
    expect(
      time("filter to 50k rows", 5, () => loaded(), (g) => g.setLevelRows(root, halfInput)),
    ).toBeLessThan(300);
  });

  it("follows a cell write without a lookup per row", () => {
    const written = base.slice();
    written[50_000] = { ...written[50_000], columns: { name: "edited" } };
    const writtenInput = input(written);
    expect(
      time("cell write (one row object replaced)", 7, () => loaded(), (g) =>
        g.setLevelRows(root, writtenInput),
      ),
    ).toBeLessThan(30);
  });

  it("follows an insert and a tree collapse in the middle", () => {
    const inserted = base.slice();
    inserted.splice(50_000, 0, { id: makeRowId(root, "new"), kind: "data" });
    const insertedInput = input(inserted);
    expect(
      time("insert one row in the middle", 7, () => loaded(), (g) => g.setLevelRows(root, insertedInput)),
    ).toBeLessThan(30);
    const collapsed = base.slice();
    collapsed.splice(50_000, 1000);
    const collapsedInput = input(collapsed);
    expect(
      time("tree collapse hiding 1,000 rows", 7, () => loaded(), (g) => g.setLevelRows(root, collapsedInput)),
    ).toBeLessThan(30);
  });

  it("takes measurements as rows are drawn", () => {
    // 25 frames of 40 rows each, spread over the level.
    const ids: RowId[] = Array.from({ length: 1000 }, (_, i) => base[(i * 97) % ROWS].id);
    const perFrame = time("measure 40 rows (one frame, batched)", 7, () => loaded(), (g) => {
      g.batch(() => {
        for (let i = 0; i < 40; i++) g.setRowHeight(root, ids[i], 40 + (i % 5));
      });
    });
    expect(perFrame).toBeLessThan(5);
    const each = time("1,000 unbatched measurements", 5, () => loaded(), (g) => {
      for (let i = 0; i < ids.length; i++) g.setRowHeight(root, ids[i], 41 + (i % 5));
    });
    timings["one unbatched measurement (avg)"] = Math.round((each / ids.length) * 10_000) / 10_000;
    expect(each).toBeLessThan(100);
  });

  it("expands and collapses a row with a child level", () => {
    const geometry = loaded();
    const child = childPath(root, "r50000", "lines");
    geometry.setLevelRows(child, input(makeRows(500, "c")));
    const parent = base[50_000].id;
    expect(
      time("expand a row (500-row child level)", 9, () => geometry, (g) => {
        g.setChildLevels(root, parent, [child]);
        g.setChildLevels(root, parent, []);
      }),
    ).toBeLessThan(5);
  });

  it("answers offset queries", () => {
    const geometry = loaded();
    const total = geometry.totalHeight();
    expect(
      time("100k hitAt queries", 5, () => null, () => {
        for (let i = 0; i < 100_000; i++) geometry.hitAt((i * 7919) % total);
      }),
    ).toBeLessThan(300);
    expect(
      time("100k rowTop queries", 5, () => null, () => {
        for (let i = 0; i < 100_000; i++) geometry.rowTop({ path: root, rowId: base[(i * 7919) % ROWS].id });
      }),
    ).toBeLessThan(300);
    expect(
      time("itemsInRange for a 1,000px viewport", 9, () => null, () => {
        geometry.itemsInRange(total / 2, total / 2 + 1000);
      }),
    ).toBeLessThan(5);
  });

  it("computes a content width from 100k values, and keeps it through small writes", () => {
    expect(time("content width, first compute", 5, () => null, () => loaded(baseInput, true))).toBeLessThan(500);
    const narrowWrite = base.slice();
    narrowWrite[777] = { ...narrowWrite[777], columns: { name: "x" } };
    const narrowWriteInput = input(narrowWrite);
    expect(
      time("write below the sample floor", 7, () => loaded(baseInput, true), (g) =>
        g.setLevelRows(root, narrowWriteInput),
      ),
    ).toBeLessThan(30);
    const wideWrite = base.slice();
    wideWrite[777] = { ...wideWrite[777], columns: { name: "A much wider customer name than any other" } };
    const wideWriteInput = input(wideWrite);
    expect(
      time("write that can change the width (recompute)", 7, () => loaded(baseInput, true), (g) =>
        g.setLevelRows(root, wideWriteInput),
      ),
    ).toBeLessThan(300);
  });

  it("resizes one of 1,000 columns", () => {
    const geometry = createGridGeometry({ rootPath: root, rowHeight: 32, textMeasurer: measurer });
    geometry.setLevelColumns(root, {
      columns: Array.from({ length: 1000 }, (_, i) => ({ colId: `c${i}`, width: { kind: "px", px: 100 } })),
      frozenCount: 2,
    });
    expect(
      time("resize one of 1,000 columns", 9, () => null, () => geometry.setColumnWidth(root, "c500", 150 + Math.random())),
    ).toBeLessThan(10);
  });

  it("makes a point update far cheaper than a rebuild", () => {
    // The alternative to a Fenwick tree: a plain prefix array, recomputed
    // from the first changed slot once per frame.
    const sizes = new Float64Array(ROWS).fill(32);
    const rebuild = time("rebuild the size index", 7, () => null, () => createSizeIndex(sizes.slice()));
    const index = createSizeIndex(sizes.slice());
    const point = time("40 Fenwick point updates", 9, () => null, () => {
      for (let i = 0; i < 40; i++) index.setSize((i * 2477) % ROWS, 30 + Math.random());
    });
    const prefix = new Float64Array(ROWS + 1);
    const plain = sizes.slice();
    const lazyPrefix = time("40 updates + prefix-array pass from the first", 9, () => null, () => {
      let first = ROWS;
      for (let i = 0; i < 40; i++) {
        const at = (i * 2477) % ROWS;
        plain[at] = 30 + Math.random();
        first = Math.min(first, at);
      }
      for (let i = first; i < ROWS; i++) prefix[i + 1] = prefix[i] + plain[i];
    });
    void lazyPrefix;
    expect(point).toBeLessThan(rebuild);
  });

  it("adds little to a runtime update at 100k rows", () => {
    const schema: GridSchema = {
      rootLevel: "rows",
      levels: {
        rows: {
          name: "rows",
          rowHeaderColumn: "none",
          columns: [{ id: "name", name: "Name", renderCell: () => null }],
          options: {},
          childLevels: [],
        },
      },
    };
    const nodes: TreeNode[] = Array.from({ length: ROWS }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "rows",
      columns: { name: `Customer ${i % 997}` },
    }));
    function runtimeWith(bound: boolean) {
      // The adapter says the rows changed, and the grid fetches them again.
      let current = nodes;
      let rowsChanged: ((path: GridPath) => void) | undefined;
      const runtime = createGridRuntime({
        schema,
        dataSource: syncGridDataSource({
          rootPath: root,
          level: () => ({ fetch: () => ({ request: {}, answer: { nodes: current } }) }),
          canHaveChildRows: () => false,
          onRowsChanged: (notify) => {
            rowsChanged = notify;
            return () => {
              rowsChanged = undefined;
            };
          },
        }),
      });
      const binding = bound
        ? bindGridGeometry(runtime, {
            rowHeight: 32,
            textMeasurer: measurer,
            levelColumns: () => ({
              columns: [{ colId: "name", width: { kind: "content", rule } }],
              frozenCount: 0,
            }),
          })
        : null;
      const publish = (next: TreeNode[]) => {
        current = next;
        rowsChanged?.(root);
      };
      return { runtime, binding, publish };
    }
    const written = nodes.slice();
    written[50_000] = { ...written[50_000], columns: { name: "edited" } };
    const sorted = nodes.slice().reverse();

    time("runtime: create, 100k rows, unbound", 3, () => null, () => runtimeWith(false));
    time("runtime: create and bind, 100k rows", 3, () => null, () => runtimeWith(true));
    // The bound runtime is compared with an unbound one measured in the same
    // pair, in alternating order, so a load change during the test (other
    // processes, GC) hits both sides of a pair alike. The runtime's own
    // update is about 150 ms here, so a fixed margin in ms (the old test:
    // 50 ms over 3 + 3 runs measured one after the other) failed under load
    // (60.8 ms at load 5). The median ratio of 9 pairs is stable; on a busy
    // laptop it is about 1.0.
    const unbound: number[] = [];
    const bound: number[] = [];
    const ratios: number[] = [];
    for (let i = 0; i < 9; i++) {
      for (const withBinding of i % 2 === 0 ? [false, true] : [true, false]) {
        const r = runtimeWith(withBinding);
        const start = performance.now();
        r.publish(written);
        (withBinding ? bound : unbound).push(performance.now() - start);
      }
      ratios.push(bound[i] / unbound[i]);
    }
    timings["runtime: one-row change, unbound"] = Math.round(median(unbound) * 1000) / 1000;
    timings["runtime: one-row change, bound"] = Math.round(median(bound) * 1000) / 1000;
    timings["runtime: one-row change, bound / unbound (median of pairs)"] =
      Math.round(median(ratios) * 1000) / 1000;
    time("runtime: sort, unbound", 3, () => runtimeWith(false), (r) => r.publish(sorted));
    time("runtime: sort, bound", 3, () => runtimeWith(true), (r) => r.publish(sorted));
    // The binding may add at most half the runtime's own update.
    expect(median(ratios)).toBeLessThan(1.5);
  }, 120_000);
});
