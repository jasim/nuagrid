// The idle exact width pass (exact-width-pass.ts): above EXACT_WIDTH_ROWS a
// content width is sampled; while the browser is idle the pass reads every
// value and widens a column the sample left too narrow, once, never
// narrower, never from rows a sort replaced, and not after dispose.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRowId, rootPath } from "../types/identity";
import {
  contentWidth,
  sampleColumn,
  widthSampleRows,
  widthSampleShift,
} from "./content-width";
import {
  browserIdleScheduler,
  startExactWidthPass,
  type IdleDeadlineLike,
  type IdleScheduler,
} from "./exact-width-pass";
import { createGridGeometry, type GridGeometry } from "./grid-geometry";
import type { ContentWidthRule, GeometryRow } from "./types";

const root = rootPath("rows");
const format = (value: unknown) => (value == null ? "" : String(value));
const measurer = { measure: (text: string) => text.length * 7 };
const rule: ContentWidthRule = { format, paddingPx: 16, minPx: 0, maxPx: Infinity };
const WIDE = "A value far wider than any other in this column";

function rows(count: number): GeometryRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: makeRowId(root, `r${i}`),
    kind: "data",
    columns: { name: `v${i % 50}` },
  }));
}

// 10,000 rows with one wide value in a row the hash sample leaves out.
function withUnsampledWide(): GeometryRow[] {
  const all = rows(10_000);
  const sampled = new Set(
    widthSampleRows(all, widthSampleShift(all.length), new Set()).map((r) => r.id),
  );
  const at = all.findIndex((row) => !sampled.has(row.id));
  all[at] = { ...all[at], columns: { name: WIDE } };
  return all;
}

function model(initial: GeometryRow[], idle: IdleScheduler): GridGeometry {
  const geometry = createGridGeometry({
    rootPath: root,
    rowHeight: 30,
    textMeasurer: measurer,
    idle,
  });
  geometry.batch(() => {
    geometry.setLevelColumns(root, {
      columns: [{ colId: "name", width: { kind: "content", rule } }],
      frozenCount: 0,
    });
    geometry.setLevelRows(root, { rows: initial });
  });
  return geometry;
}

const widthOf = (geometry: GridGeometry) =>
  geometry.levelColumns(root)!.placement("name")!.width;
const exactWidth = (all: readonly GeometryRow[]) =>
  contentWidth(sampleColumn(all, "name", format), rule, measurer);

// An idle scheduler the test steps by hand; each chunk gets no idle time,
// so it reads one step of values.
function manualIdle() {
  const queue: ((d: IdleDeadlineLike) => void)[] = [];
  let disposed = false;
  const idle: IdleScheduler = {
    request(work) {
      if (disposed) return () => {};
      queue.push(work);
      return () => {
        const i = queue.indexOf(work);
        if (i >= 0) queue.splice(i, 1);
      };
    },
    dispose() {
      disposed = true;
      queue.length = 0;
    },
  };
  return {
    idle,
    pending: () => queue.length,
    runOne: () => queue.shift()?.({ timeRemaining: () => 0 }),
    runAll: () => {
      let chunks = 0;
      while (queue.length > 0) {
        queue.shift()!({ timeRemaining: () => 0 });
        chunks++;
      }
      return chunks;
    },
  };
}

describe("the idle exact width pass, with fake timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("widens a column the sample left too narrow, once, when the timers run", () => {
    const all = withUnsampledWide();
    const geometry = model(all, browserIdleScheduler());
    const sampled = widthOf(geometry);
    expect(sampled).toBeLessThan(exactWidth(all));
    let changes = 0;
    geometry.subscribe((change) => {
      if (change.columnsChangedAt.has(root)) changes++;
    });
    vi.runAllTimers();
    expect(widthOf(geometry)).toBe(exactWidth(all));
    expect(changes).toBe(1);
    // Nothing left to do: the pass does not start again for the same rows.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does nothing after dispose", () => {
    const all = withUnsampledWide();
    const geometry = model(all, browserIdleScheduler());
    const sampled = widthOf(geometry);
    geometry.dispose();
    vi.runAllTimers();
    expect(widthOf(geometry)).toBe(sampled);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the idle exact width pass, step by step", () => {
  it("reads the rows in chunks", () => {
    const all = withUnsampledWide();
    const idle = manualIdle();
    const geometry = model(all, idle.idle);
    const sampled = widthOf(geometry);
    idle.runOne();
    expect(widthOf(geometry)).toBe(sampled);
    // 10,000 values at 2,048 a step.
    expect(idle.runAll()).toBe(4);
    expect(widthOf(geometry)).toBe(exactWidth(all));
  });

  it("starts again from the new rows after a sort, and the sort keeps the width", () => {
    const all = withUnsampledWide();
    const idle = manualIdle();
    const geometry = model(all, idle.idle);
    const sampled = widthOf(geometry);
    idle.runOne();
    idle.runOne();
    geometry.setLevelRows(root, { rows: all.slice().reverse(), queryChanged: true });
    expect(widthOf(geometry)).toBe(sampled);
    // The next chunk finds the rows replaced and starts over: one chunk
    // to notice, five to read.
    expect(idle.runAll()).toBe(6);
    expect(widthOf(geometry)).toBe(exactWidth(all));
  });

  it("never narrows a column, and leaves one the sample got right alone", () => {
    const all = rows(10_000);
    const idle = manualIdle();
    const geometry = model(all, idle.idle);
    const before = widthOf(geometry);
    let changes = 0;
    geometry.subscribe(() => changes++);
    idle.runAll();
    expect(widthOf(geometry)).toBe(before);
    expect(changes).toBe(0);
  });

  it("does not run for a level short enough to read every row", () => {
    const idle = manualIdle();
    model(rows(1_000), idle.idle);
    expect(idle.pending()).toBe(0);
  });

  it("gives the sample sampleColumn gives from all rows", () => {
    const all = withUnsampledWide();
    const idle = manualIdle();
    let result: unknown = null;
    startExactWidthPass({
      rows: all,
      columns: [{ colId: "name", format }],
      idle: idle.idle,
      current: () => true,
      done: (samples) => {
        result = samples.get("name");
      },
      stale: () => {},
    });
    idle.runAll();
    expect(result).toEqual(sampleColumn(all, "name", format));
  });
});
