// Kind of module: reader helpers (pure functions, no page access). Used by
// the reader spec/extract/re-anchoring.ts: the re-anchoring rules'
// independent oracle. They work on what a level's rows look like on screen
// (the DOM rows a reader copies: id, kind, `aria-level`, `aria-expanded`,
// `aria-rowindex`), never on the grid's model. No imports, so the same
// functions run in the page (the reader) and in node (the hand cases in
// scripts/re-anchoring-spec-check.mts).
//
// What the screen shows of a level is a window: the grid virtualizes, so
// only some rows are mounted. The cursor cell, the editing cell and the
// range ends are pinned (mounted wherever the view is scrolled), and so is
// the row a mounted child level hangs from; a row's tree ancestors in its
// own level are not (packages/grid/src/core/react/virtualization/
// row-virtualizer.ts `pinnedRowIds`). A pinned row may stand apart from the
// run. A row's `aria-rowindex` is its place in the whole level (header rows
// first), so a hole in the numbers is a stretch of rows the screen does not
// show. Every walk over the rows goes through `runFrom`, which stops at a
// hole instead of guessing and says so: the rule then leaves the step
// unjudged.
//
// The landing walk itself is the documented rule (packages/grid/src/core/
// runtime/README.md, "Displayed rows": the cursor moves to the next row in
// the old order that is still displayed, else the previous one;
// `survivorNear`). Its inputs are the screen's, and the list of kinds a
// cursor can land on is the spec's own table (below).

/** A row as the screen shows it. */
export type DomRow = {
  id: string;
  /** `data-row-kind`. */
  kind: string;
  /** `aria-level` (tree depth + 1, also on a grouped level's rows), 0 without it. */
  level: number;
  /** `aria-rowindex`: the row's place in the whole level, header rows first. */
  at: number;
  /** `aria-expanded`: true open, false collapsed, null for a row with no children. */
  open: boolean | null;
};

/** A level's mounted rows, in the level's order. */
export type DomLevel = {
  path: string;
  rows: DomRow[];
  /** `aria-rowindex` of the level's first row, and of its last (`aria-rowcount`). */
  first: number;
  last: number;
  /** The row whose child level this is: its level's path and its row id (null for the root). */
  parentPath: string | null;
  parentRowId: string | null;
};

/**
 * The row kinds a cursor can land on, by hand from the docs, not from the
 * grid's code. Cell cursor (guides/advanced-rows/summary-rows-and-footers):
 * data and new-entry rows; rollup, opening, closing, subtotal and group rows
 * hold it too; footer rows never. Row cursor of a row list: the
 * row-selectable kinds, data, rollup and draft
 * (reference/interactions/active-row-and-activation), and group rows, which
 * it visits to expand and collapse them.
 */
export const CELL_CURSOR_KINDS: readonly string[] = ["data", "rollup", "opening", "closing", "subtotal", "phantom", "group"];
export const ROW_CURSOR_KINDS: readonly string[] = ["data", "rollup", "phantom", "group"];

export function canHoldCursor(kind: string, cellMode: boolean): boolean {
  return (cellMode ? CELL_CURSOR_KINDS : ROW_CURSOR_KINDS).indexOf(kind) >= 0;
}

export function rowOf(level: DomLevel | undefined, id: string): DomRow | null {
  if (!level) return null;
  for (const r of level.rows) if (r.id === id) return r;
  return null;
}

/**
 * The rows the screen shows without a hole after `aria-rowindex` `at`
 * (`dir` +1) or before it (-1), nearest first, and whether that run reaches
 * the level's end in that direction (`toEnd`). `at` may be one past the
 * level's first or last row, to start at an edge. The one home of the window
 * rule: a hole in the numbers, or the mounted rows stopping short of the
 * level's end, means the screen does not say what lies beyond.
 */
export function runFrom(level: DomLevel, at: number, dir: 1 | -1): { rows: DomRow[]; toEnd: boolean } {
  const rows: DomRow[] = [];
  const ordered = dir > 0 ? level.rows : level.rows.slice().reverse();
  let last = at;
  for (const r of ordered) {
    if (dir > 0 ? r.at <= at : r.at >= at) continue;
    if (r.at !== last + dir) return { rows, toEnd: false };
    rows.push(r);
    last = r.at;
  }
  return { rows, toEnd: last === (dir > 0 ? level.last : level.first) };
}

/**
 * The row's ancestors in its level, nearest first: each is the nearest
 * earlier row with a smaller `aria-level`. `complete` is false when the run
 * before the row (`runFrom`) stopped before a top-level ancestor: the
 * farther ancestors are then unknown (a row's tree ancestors are not
 * pinned). The ones listed are always the nearest, since the rows between a
 * row and its ancestor are that ancestor's descendants.
 */
export function ancestorsOf(level: DomLevel | undefined, id: string): { ids: string[]; complete: boolean } {
  const row = rowOf(level, id);
  if (!level || !row) return { ids: [], complete: false };
  const ids: string[] = [];
  let want = row.level;
  if (want <= 1) return { ids, complete: true };
  for (const r of runFrom(level, row.at, -1).rows) {
    if (r.level > 0 && r.level < want) {
      ids.push(r.id);
      want = r.level;
      if (want <= 1) return { ids, complete: true };
    }
  }
  return { ids, complete: false };
}

export type Walk = { to: string | null; open: boolean };

/**
 * The first row in direction `dir` (+1 after, -1 before) from `id` in the old
 * level that can hold the cursor and is on screen now (`now` lists the ids).
 *
 * `open` is true when the answer cannot be trusted from the screen: the run
 * stopped at a hole or short of the level's end (`runFrom`), or the walk
 * passed a row that can hold the cursor, is not on screen, yet is still
 * displayed (`displayedNow`: the grid's list, used only to withhold
 * judgement, never to name the landing).
 */
export function walkFrom(
  old: DomLevel,
  id: string,
  dir: 1 | -1,
  now: ReadonlySet<string> | null,
  cellMode: boolean,
  displayedNow: (id: string) => boolean,
): Walk {
  const row = rowOf(old, id);
  if (!row) return { to: null, open: true };
  const run = runFrom(old, row.at, dir);
  for (const r of run.rows) {
    if (!canHoldCursor(r.kind, cellMode)) continue;
    if (now && now.has(r.id)) return { to: r.id, open: false };
    if (displayedNow(r.id)) return { to: null, open: true };
  }
  return { to: null, open: !run.toEnd };
}

/**
 * Where a cursor goes when its row leaves its level, as the runtime README
 * documents it ("Displayed rows"): the first row after it in the old order
 * that is on screen now and can hold the cursor, else the last such row
 * before it; `to` null when there is none. `known` is false when the screen
 * cannot settle it (`walkFrom`'s `open`): a nearer row may lie in a hole.
 */
export function survivorNear(
  old: DomLevel | undefined,
  id: string,
  now: ReadonlySet<string> | null,
  cellMode: boolean,
  displayedNow: (id: string) => boolean,
): { to: string | null; known: boolean } {
  if (!old || !rowOf(old, id)) return { to: null, known: false };
  const after = walkFrom(old, id, 1, now, cellMode, displayedNow);
  if (after.to !== null) return { to: after.to, known: true };
  const before = walkFrom(old, id, -1, now, cellMode, displayedNow);
  return { to: before.to, known: !after.open && (before.to !== null || !before.open) };
}

/**
 * A group row's data rows in the old level, in order: the rows under it, up
 * to the next row that is not deeper. `complete` is false when the screen
 * cannot show all of them (the group was collapsed, or the run after it,
 * `runFrom`, stopped before the group's end).
 */
export function groupMembers(old: DomLevel | undefined, groupId: string): { ids: string[]; complete: boolean } {
  const g = rowOf(old, groupId);
  if (!old || !g || g.open === false) return { ids: [], complete: false };
  const ids: string[] = [];
  const run = runFrom(old, g.at, 1);
  for (const r of run.rows) {
    if (r.level <= g.level) return { ids, complete: true };
    if (r.kind === "data") ids.push(r.id);
  }
  return { ids, complete: run.toEnd };
}

/**
 * The first data row the group held that is on screen now. `open` as in
 * `walkFrom`: members the screen could not list, or a member that is not on
 * screen but is still displayed (`displayedNow`, used only to withhold
 * judgement).
 */
export function firstMember(
  old: DomLevel | undefined,
  groupId: string,
  now: ReadonlySet<string> | null,
  displayedNow: (id: string) => boolean,
): Walk {
  const m = groupMembers(old, groupId);
  for (const id of m.ids) {
    if (now && now.has(id)) return { to: id, open: false };
    if (displayedNow(id)) return { to: null, open: true };
  }
  return { to: null, open: !m.complete };
}

/**
 * The root's edge row a boundary landing goes to: the first row that can
 * hold the cursor for `after`, the last for `before`; `known` is false when
 * the run from that end of the level (`runFrom`) does not settle it.
 */
export function edgeOf(level: DomLevel | undefined, direction: string, cellMode: boolean): { row: string | null; known: boolean } {
  if (!level) return { row: null, known: false };
  const run = direction === "after" ? runFrom(level, level.first - 1, 1) : runFrom(level, level.last + 1, -1);
  for (const r of run.rows) if (canHoldCursor(r.kind, cellMode)) return { row: r.id, known: true };
  return { row: null, known: run.toEnd };
}
