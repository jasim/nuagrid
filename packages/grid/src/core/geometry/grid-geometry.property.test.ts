// Random operation sequences against a brute-force recomputation.
//
// Each run builds a nested grid (root rows, two child levels under each
// root row, one grandchild level under each child row), applies a seeded
// random sequence of the model's updates, sometimes several in one batch,
// and after each step compares every answer the model gives with a layout
// recomputed from scratch by walking the levels. A failure prints its seed
// and step; rerun one seed by putting it first in `SEEDS`.

import { describe, expect, it } from "vitest";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
  type RowId,
} from "../types/identity";
import {
  contentWidth,
  sampleColumn,
} from "./content-width";
import { createGridGeometry, type GridGeometry } from "./grid-geometry";
import type {
  ColumnInput,
  ContentWidthRule,
  GeometryChange,
  GeometryRow,
  LevelChrome,
  RowAnchor,
} from "./types";

const ESTIMATE = 30;
const SEEDS = Array.from({ length: 60 }, (_, i) => 1000 + i * 7919);
const STEPS = 150;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// The reference: plain data and a recursive walk.
// ---------------------------------------------------------------------------

type RefLevel = {
  rows: GeometryRow[];
  chrome: LevelChrome;
};

type RefWorld = {
  levels: Map<GridPath, RefLevel>;
  measured: Map<RowId, number>;
  childLevels: Map<GridPath, Map<RowId, GridPath[]>>;
};

type RefItem =
  | { kind: "row"; path: GridPath; rowId: RowId; top: number; height: number }
  | { kind: "chrome"; path: GridPath; part: "beforeRows" | "afterRows"; top: number; height: number };

type RefLayout = {
  items: RefItem[];
  rowTops: Map<RowId, number>;
  levelTops: Map<GridPath, number>;
  levelHeights: Map<GridPath, number>;
  total: number;
};

function levelHeight(world: RefWorld, path: GridPath): number {
  const level = world.levels.get(path);
  if (!level) return 0;
  let height = level.chrome.beforeRows + level.chrome.afterRows;
  for (const row of level.rows) {
    height += world.measured.get(row.id) ?? ESTIMATE;
    for (const child of world.childLevels.get(path)?.get(row.id) ?? []) {
      height += levelHeight(world, child);
    }
  }
  return height;
}

function layoutOf(world: RefWorld, root: GridPath): RefLayout {
  const layout: RefLayout = {
    items: [],
    rowTops: new Map(),
    levelTops: new Map(),
    levelHeights: new Map(),
    total: 0,
  };
  function walk(path: GridPath, top: number): number {
    const level = world.levels.get(path);
    if (!level) return top;
    layout.levelTops.set(path, top);
    let y = top;
    const push = (item: RefItem) => {
      if (item.height > 0) layout.items.push(item);
    };
    push({ kind: "chrome", path, part: "beforeRows", top: y, height: level.chrome.beforeRows });
    y += level.chrome.beforeRows;
    for (const row of level.rows) {
      const height = world.measured.get(row.id) ?? ESTIMATE;
      layout.rowTops.set(row.id, y);
      push({ kind: "row", path, rowId: row.id, top: y, height });
      y += height;
      for (const child of world.childLevels.get(path)?.get(row.id) ?? []) {
        y = walk(child, y);
      }
    }
    push({ kind: "chrome", path, part: "afterRows", top: y, height: level.chrome.afterRows });
    y += level.chrome.afterRows;
    layout.levelHeights.set(path, y - top);
    return y;
  }
  layout.total = world.levels.has(root) ? walk(root, 0) : 0;
  return layout;
}

// ---------------------------------------------------------------------------
// Random operations, applied to both.
// ---------------------------------------------------------------------------

type Harness = {
  geometry: GridGeometry;
  world: RefWorld;
  root: GridPath;
  random: () => number;
  nextKey: () => string;
  // Mirrors the model's anchor rules, for the expected shift.
  expected: {
    anchor: RowAnchor | null;
    start: number | null;
    replaced: RowAnchor | null;
    ancestors: { anchor: RowAnchor; top: number | null }[];
  } | null;
  parentOf: Map<GridPath, RowAnchor>;
  // A rows update in this batch changed the order of the rows that stay
  // (a sort): the model then reports no anchor shift.
  keepOffset: boolean;
};

const pick = <T,>(random: () => number, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)];

function shownLevels(h: Harness): GridPath[] {
  return [...layoutOf(h.world, h.root).levelTops.keys()];
}

// The child levels a row of `path` may have: two under a root row, one
// under a child row, none deeper.
function possibleChildren(h: Harness, path: GridPath, rowKey: string): GridPath[] {
  if (path === h.root) return [childPath(path, rowKey, "a"), childPath(path, rowKey, "b")];
  if (h.parentOf.get(path)?.path === h.root) return [childPath(path, rowKey, "c")];
  return [];
}

function rowKeyOf(row: GeometryRow): string {
  return (row as GeometryRow & { key: string }).key;
}

function makeRows(h: Harness, path: GridPath, count: number): GeometryRow[] {
  return Array.from({ length: count }, () => {
    const key = h.nextKey();
    return { id: makeRowId(path, key), kind: "data", key } as GeometryRow;
  });
}

function absTop(h: Harness, anchor: RowAnchor): number | null {
  return layoutOf(h.world, h.root).rowTops.get(anchor.rowId) ?? null;
}

function setLevelRows(h: Harness, path: GridPath, rows: GeometryRow[]): void {
  const level = h.world.levels.get(path) ?? { rows: [], chrome: { beforeRows: 0, afterRows: 0 } };
  const exp = h.expected;
  const nextIndex = new Map(rows.map((row, i) => [row.id, i]));
  let last = -1;
  let reordered = false;
  for (const row of level.rows) {
    const at = nextIndex.get(row.id);
    if (at === undefined) continue;
    if (at < last) reordered = true;
    last = at;
  }
  if (reordered) h.keepOffset = true;
  if (!reordered && exp?.anchor && exp.anchor.path === path) {
    const next = new Set(rows.map((row) => row.id));
    const from = level.rows.findIndex((row) => row.id === exp.anchor!.rowId);
    if (from >= 0 && !next.has(exp.anchor.rowId)) {
      let to = -1;
      for (let i = from + 1; i < level.rows.length && to < 0; i++) if (next.has(level.rows[i].id)) to = i;
      for (let i = from - 1; i >= 0 && to < 0; i--) if (next.has(level.rows[i].id)) to = i;
      if (to >= 0) {
        const localTop = (index: number) => {
          let y = 0;
          for (let i = 0; i < index; i++) {
            y += h.world.measured.get(level.rows[i].id) ?? ESTIMATE;
            for (const child of h.world.childLevels.get(path)?.get(level.rows[i].id) ?? []) {
              y += levelHeight(h.world, child);
            }
          }
          return y;
        };
        const shift = localTop(to) - localTop(from);
        exp.start = exp.start === null ? null : exp.start + shift;
        exp.replaced ??= exp.anchor;
        exp.anchor = { path, rowId: level.rows[to].id };
      }
    }
  }
  const kept = new Set(rows.map((row) => row.id));
  const blocks = h.world.childLevels.get(path);
  for (const row of level.rows) if (!kept.has(row.id)) blocks?.delete(row.id);
  level.rows = rows;
  h.world.levels.set(path, level);
  h.geometry.setLevelRows(path, { rows });
}

function randomOp(h: Harness): void {
  const { random, world, geometry } = h;
  const levels = shownLevels(h);
  const path = pick(random, levels);
  const level = world.levels.get(path)!;
  const roll = random();
  if (roll < 0.25) {
    // Reshape the level's rows: sort, filter, insert, remove.
    const rows = level.rows.slice();
    const shape = random();
    if (shape < 0.25) rows.sort(() => random() - 0.5);
    else if (shape < 0.5) {
      const keep = rows.filter(() => random() < 0.7);
      setLevelRows(h, path, keep);
      return;
    } else if (shape < 0.8 || rows.length === 0) {
      const at = Math.floor(random() * (rows.length + 1));
      rows.splice(at, 0, ...makeRows(h, path, 1 + Math.floor(random() * 3)));
    } else rows.splice(Math.floor(random() * rows.length), 1);
    setLevelRows(h, path, rows);
  } else if (roll < 0.55) {
    if (level.rows.length === 0) return;
    const row = pick(random, level.rows);
    const height = random() < 0.2 ? world.measured.get(row.id) ?? ESTIMATE : 5 + Math.floor(random() * 80);
    world.measured.set(row.id, height);
    geometry.setRowHeight(path, row.id, height);
  } else if (roll < 0.8) {
    if (level.rows.length === 0) return;
    const row = pick(random, level.rows);
    const possible = possibleChildren(h, path, rowKeyOf(row));
    if (possible.length === 0) return;
    const shown = random() < 0.3 ? [] : possible.filter(() => random() < 0.7);
    for (const child of shown) {
      h.parentOf.set(child, { path, rowId: row.id });
      if (!world.levels.has(child) && random() < 0.8) {
        setLevelRows(h, child, makeRows(h, child, Math.floor(random() * 5)));
      }
    }
    let blocks = world.childLevels.get(path);
    if (!blocks) world.childLevels.set(path, (blocks = new Map()));
    if (shown.length === 0) blocks.delete(row.id);
    else blocks.set(row.id, shown);
    geometry.setChildLevels(path, row.id, shown);
  } else if (roll < 0.9) {
    const chrome = {
      beforeRows: Math.floor(random() * 3) * 20,
      afterRows: random() < 0.7 ? 0 : 25,
    };
    level.chrome = chrome;
    geometry.setLevelChrome(path, chrome);
  } else {
    const layout = layoutOf(world, h.root);
    const rows = layout.items.filter((item) => item.kind === "row");
    const target = rows.length > 0 && random() < 0.9 ? pick(random, rows) : null;
    const anchor = target && target.kind === "row" ? { path: target.path, rowId: target.rowId } : null;
    geometry.setScrollAnchor(anchor);
    // The model reads the anchor afresh when it is set inside a batch.
    startExpectation(h);
  }
}

function startExpectation(h: Harness): void {
  const anchor = h.geometry.scrollAnchor();
  if (!anchor) {
    h.expected = null;
    return;
  }
  const ancestors: { anchor: RowAnchor; top: number | null }[] = [];
  for (let parent = h.parentOf.get(anchor.path); parent; parent = h.parentOf.get(parent.path)) {
    ancestors.push({ anchor: parent, top: absTop(h, parent) });
  }
  h.expected = { anchor, start: absTop(h, anchor), replaced: null, ancestors };
}

function expectedShift(h: Harness) {
  const exp = h.expected!;
  const now = exp.anchor ? absTop(h, exp.anchor) : null;
  if (exp.anchor && now !== null) {
    return { anchor: exp.anchor, delta: exp.start === null ? 0 : now - exp.start, replaced: exp.replaced };
  }
  const replaced = exp.replaced ?? exp.anchor;
  for (const ancestor of exp.ancestors) {
    const top = absTop(h, ancestor.anchor);
    if (top === null) continue;
    return { anchor: ancestor.anchor, delta: ancestor.top === null ? 0 : top - ancestor.top, replaced };
  }
  return { anchor: null, delta: 0, replaced };
}

function compare(h: Harness, label: string): void {
  const layout = layoutOf(h.world, h.root);
  const { geometry } = h;
  expect(geometry.totalHeight(), `${label}: total`).toBe(layout.total);
  for (const [path, top] of layout.levelTops) {
    expect(geometry.levelTop(path), `${label}: level top ${path}`).toBe(top);
    expect(geometry.levelHeight(path), `${label}: level height ${path}`).toBe(layout.levelHeights.get(path));
  }
  for (const [rowId, top] of layout.rowTops) {
    const path = layout.items.find((item) => item.kind === "row" && item.rowId === rowId)?.path;
    if (!path) continue;
    expect(geometry.rowTop({ path, rowId }), `${label}: row top ${rowId}`).toBe(top);
  }
  const simplify = (item: RefItem | ReturnType<GridGeometry["hitAt"]>) =>
    item === null
      ? null
      : item.kind === "row"
        ? { kind: "row", path: item.path, rowId: item.rowId, top: item.top, height: item.height }
        : { kind: "chrome", path: item.path, part: item.part, top: item.top, height: item.height };
  for (let i = 0; i < 12 && layout.total > 0; i++) {
    const offset = Math.floor(h.random() * layout.total);
    const expected = layout.items.find((item) => item.top <= offset && offset < item.top + item.height) ?? null;
    expect(simplify(geometry.hitAt(offset)), `${label}: hit at ${offset}`).toEqual(simplify(expected));
    const bottom = offset + 1 + Math.floor(h.random() * 200);
    const inRange = layout.items.filter((item) => item.top < bottom && item.top + item.height > offset);
    expect(geometry.itemsInRange(offset, bottom).map(simplify), `${label}: range ${offset}..${bottom}`).toEqual(
      inRange.map(simplify),
    );
  }
}

function runSeed(seed: number): void {
  const random = mulberry32(seed);
  let counter = 0;
  const root = rootPath("r");
  const geometry = createGridGeometry({
    rootPath: root,
    rowHeight: ESTIMATE,
    textMeasurer: { measure: (text) => text.length },
  });
  const h: Harness = {
    geometry,
    world: { levels: new Map(), measured: new Map(), childLevels: new Map() },
    root,
    random,
    nextKey: () => `k${counter++}`,
    expected: null,
    parentOf: new Map(),
    keepOffset: false,
  };
  const changes: GeometryChange[] = [];
  geometry.subscribe((change) => changes.push(change));
  setLevelRows(h, root, makeRows(h, root, 4 + Math.floor(random() * 8)));

  for (let step = 0; step < STEPS; step++) {
    const label = `seed ${seed} step ${step}`;
    const before = JSON.stringify(layoutOf(h.world, root).items);
    changes.length = 0;
    h.keepOffset = false;
    startExpectation(h);
    const opCount = random() < 0.3 ? 2 + Math.floor(random() * 3) : 1;
    geometry.batch(() => {
      for (let i = 0; i < opCount; i++) randomOp(h);
    });
    const after = JSON.stringify(layoutOf(h.world, root).items);
    expect(changes.length, `${label}: one notification per batch`).toBeLessThanOrEqual(1);
    if (after !== before) {
      expect(changes[0]?.rowsChangedAt.size ?? 0, `${label}: layout changed but no notification`).toBeGreaterThan(0);
    }
    const change = changes[0];
    if (change && change.rowsChangedAt.size > 0) {
      expect(change.anchorShift, `${label}: anchor shift`).toEqual(
        h.expected && !h.keepOffset ? expectedShift(h) : null,
      );
    }
    if (change?.anchorShift && after === before) {
      expect(change.anchorShift.delta, `${label}: shift without a layout change`).toBe(0);
    }
    compare(h, label);
  }
}

describe("grid geometry property: random updates match a recomputation", () => {
  it(`holds for ${SEEDS.length} seeds of ${STEPS} steps`, () => {
    for (const seed of SEEDS) runSeed(seed);
  }, 120_000);
});

describe("column geometry property: offsets and content widths", () => {
  const rule: ContentWidthRule = {
    format: (value) => (value == null ? "" : String(value)),
    paddingPx: 8,
    minPx: 20,
    maxPx: 600,
  };
  const measurer = {
    measure: (text: string) => [...text].reduce((sum, ch) => sum + (/[A-Z]/.test(ch) ? 9 : ch === "i" ? 3 : 6), 0),
  };
  const words = ["i", "ii", "abc", "Hello", "WIDE", "mmmmm", "iiiiiiiii", "Mixed Case", "x", "", "Q"];

  it("matches a brute-force layout and a fresh width after random writes", () => {
    for (const seed of SEEDS) {
      const random = mulberry32(seed);
      // Half the seeds use single words only: fewer distinct texts than the
      // sample holds, so every new text can change the width.
      const vocab = random() < 0.5 ? words.slice(0, 3) : words;
      const text = () =>
        vocab === words
          ? pick(random, vocab) + pick(random, vocab)
          : pick(random, vocab);
      const root = rootPath("cols");
      const geometry = createGridGeometry({ rootPath: root, rowHeight: 30, textMeasurer: measurer, viewportWidth: 900 });
      let rows: GeometryRow[] = Array.from({ length: 40 + Math.floor(random() * 60) }, (_, i) => ({
        id: makeRowId(root, `r${i}`),
        kind: "data",
        columns: { t: text() },
      }));
      let columns: ColumnInput[] = [
        { colId: "t", width: { kind: "content", rule } },
        ...Array.from({ length: 6 }, (_, i): ColumnInput => ({
          colId: `p${i}`,
          width: { kind: "px", px: 20 + Math.floor(random() * 200) },
        })),
        { colId: "f", width: { kind: "fill", minPx: 50 } },
      ];
      let frozen = Math.floor(random() * 3);
      geometry.batch(() => {
        geometry.setLevelRows(root, { rows });
        geometry.setLevelColumns(root, { columns, frozenCount: frozen });
      });
      for (let step = 0; step < 60; step++) {
        const label = `seed ${seed} step ${step}`;
        const roll = random();
        if (roll < 0.5) {
          rows = rows.slice();
          const at = Math.floor(random() * rows.length);
          rows[at] = { ...rows[at], columns: { t: vocab === words ? text().repeat(1 + Math.floor(random() * 4)) : pick(random, words) } };
          if (random() < 0.2) rows.sort(() => random() - 0.5);
          if (random() < 0.1) rows.splice(Math.floor(random() * rows.length), 1);
          geometry.setLevelRows(root, { rows });
        } else if (roll < 0.65) {
          const colId = `p${Math.floor(random() * 6)}`;
          const width = 20 + Math.floor(random() * 200);
          columns = columns.map((c) => (c.colId === colId ? { colId, width: { kind: "px", px: width } } : c));
          geometry.setColumnWidth(root, colId, width);
        } else if (roll < 0.8) {
          columns = columns.slice().sort(() => random() - 0.5);
          frozen = Math.floor(random() * 4);
          geometry.setLevelColumns(root, { columns, frozenCount: frozen });
        } else {
          geometry.setViewportWidth(300 + Math.floor(random() * 1200));
        }

        // Brute force: resolve every width from scratch.
        const view = geometry.levelColumns(root)!;
        const fresh = contentWidth(sampleColumn(rows, "t", rule.format), rule, measurer);
        expect(view.placement("t")!.width, `${label}: content width`).toBe(fresh);
        let left = 0;
        const frozenCount = Math.min(frozen, columns.length);
        let frozenWidth = 0;
        for (let i = 0; i < columns.length; i++) {
          const placement = view.placementAt(i);
          expect(placement.colId, label).toBe(columns[i].colId);
          expect(placement.left, `${label}: left of ${placement.colId}`).toBe(left);
          if (i < frozenCount) frozenWidth += placement.width;
          left += placement.width;
        }
        expect(view.frozenWidth(), label).toBe(frozenWidth);
        expect(view.totalWidth(), label).toBe(left);
        for (let probe = 0; probe < 6; probe++) {
          const x = random() * view.scrollingWidth();
          const found = view.scrollingColumnAt(x);
          if (!found) {
            expect(frozenCount, label).toBe(columns.length);
            continue;
          }
          expect(found.frozen, label).toBe(false);
          const start = found.left - frozenWidth;
          expect(start <= x && x < start + Math.max(found.width, 1e-9), `${label}: column at ${x}`).toBe(true);
        }
      }
    }
  }, 120_000);
});
