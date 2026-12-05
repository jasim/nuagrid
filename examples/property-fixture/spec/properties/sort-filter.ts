// Rules (properties/) for sorting and filtering, judged on the `sortFilter`
// reader (extract/sort-filter.ts). Every rule passes without the debug
// bridge.
//
// - sortedWithinSiblings: number columns run in the sort direction within each
//   parent.
// - sortDirectionReverses: asc then desc on one column reverses rows with
//   different values.
// - sortIsPermutation / identityKeptUnderSort: a header click keeps the same
//   rows, and the cursor, selected rows and range stay on the same rows.
// - sortCycleRestoresBaseOrder: with no sort and no filter, rows return to the
//   original order.
// - headerAgreesWithSort: aria-sort and rank numbers show the grid's sort.
// - filterIsSound / filterIsSubset / filterRoundTrip / filterEmptyResult:
//   shown rows match (tree: plus context rows), no new rows appear, clearing
//   restores, "empty" shows iff no rows.
// - cursorKeptUnderFilter / cursorOffFilteredRow: the cursor stays on a
//   surviving row, or moves to a remaining row in its column.
// - sortFilterExtractorOk: the reader reported no error.
//
// Where the rows come from: the order and set rules read the grid's model
// (`__nuagridDebug.levels()`), not the DOM. The oracles are independent of the
// grid (finite-number order, the spec-local `matcherFor` match, the earlier
// order); whether the DOM draws what the model reports is the job of the
// bridge-agreement rules (structure.ts, virtualization.ts), so a sort that
// the model got right and the screen got wrong is caught there, not here.
// `headerAgreesWithSort` is a consistency check: it compares the header with
// the bridge's own sort, because no independent record of the sort the user
// asked for exists in the reader (it cannot see which header was clicked).
// Proofs that each rule can fail: spec/scratch/08-sort-filter.ts `break=`
// modes (they fake the model the rules read) and 08-filter-mutant.mjs (a grid
// side mutant for filterIsSound).
//
// - Sorted rows are in order, and sorting the other way reverses them.
// - A sort never loses or adds rows, and the cursor, row selection and cell
//   range stay with the same rows.
// - With no sort and no filter, rows are back in their original order.
// - The column header shows the sort the grid reports (arrow and rank).
// - A filter shows only rows that match (in a tree, plus the "context" rows
//   needed to reach a match), shows no row that was not there before, and
//   shows the empty message exactly when nothing is left.
// - Clearing the filter brings back what was there; the cursor stays put if
//   its row is still shown.
//
// Every rule passes without the peek-inside window: the `sortFilter` reader
// is then `null`. Checks that look at every row run in the page
// (extract/sort-filter.ts) and come back as short lists of offending rows;
// rules that compare two states do it here.
//
// With the fake server (`source=rest`), order and filter matches are checked
// only in settled states: status `ready`, the fake server's latest answer for
// the level (`appliedQuery` on the bridge) was shaped by the level's current
// sort and filter, no write to the level overlapped or followed that fetch,
// and nothing is pending on screen. The reader counts how often each check
// ran (`checks` in the `sortFilter` snapshot, with `settledStates` and
// `unsettledStates`); `node scripts/sort-filter-checks.mjs traces/NAME.bin`
// prints them for a run, to see that the checks fired.

import { always, next, now, type Formula } from "@antithesishq/bombadil";
import { editor, epoch } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { sortFilter, type SortFilterDigest, type SortFilterLevel } from "../extract/sort-filter.ts";
import { currentAction, rowIdsOf, same, type NormalAction } from "../lib/formulas.ts";

function digest(): SortFilterDigest | null {
  return sortFilter.current as unknown as SortFilterDigest | null;
}

/** Holds when the bridge is absent or `check` holds for every level. */
function everyLevel(check: (level: SortFilterLevel, path: string) => boolean): () => boolean {
  return () => {
    const d = digest();
    if (d === null) return true;
    for (const path of Object.keys(d.levels)) if (!check(d.levels[path], path)) return false;
    return true;
  };
}

/** A plain header click (`header:<colId>`) or a Shift-click on a header. */
export function isSortAction(a: NormalAction): boolean {
  return (a.kind === "Click" && (a.testId ?? "").indexOf("header:") === 0) ||
    (a.kind === "Custom" && a.name === "click:shift-header");
}

export function isFilterAction(a: NormalAction): boolean {
  return a.kind === "Custom" && a.name === "filter";
}

/**
 * Compares the state before an action with the state after it, when the
 * action matches and nothing wrote rows in between (any write, any level)
 * and the document is the same.
 */
function across(
  matches: (a: NormalAction) => boolean,
  check: (before: SortFilterDigest, after: SortFilterDigest, dBefore: Record<string, any>, dAfter: Record<string, any>, editorBefore: Record<string, any> | null) => boolean,
): Formula {
  return always(() => {
    const before = digest();
    const dBefore = debug.current as Record<string, any> | null;
    const editorBefore = editor.current as Record<string, any> | null;
    const epochBefore = epoch.current;
    return next(() => {
      const after = digest();
      const dAfter = debug.current as Record<string, any> | null;
      if (!before || !after || !dBefore || !dAfter) return true;
      if (epoch.current !== epochBefore || !matches(currentAction())) return true;
      if (before.writes !== after.writes) return true;
      return check(before, after, dBefore, dAfter, editorBefore);
    });
  });
}

// ---------------------------------------------------------------------------
// Sort

/**
 * @rule Under a sort, the number values of the sorted column run in order
 *   within each parent.
 * @why A sort that does not sort is the most visible kind of bug.
 *
 * Within one parent, the finite values of a number,
 * currency or percentage sort column run in the sort direction (within runs
 * equal on earlier sort columns). No copy of the grid's comparators: other
 * column kinds are covered by `sortDirectionReverses` and by Vitest.
 */
export const sortedWithinSiblings = always(everyLevel((l) => l.unsorted.length === 0));

/**
 * @rule Sorting a column ascending and then descending reverses the order of
 *   rows with different values.
 * @why Reversing the direction must reverse the order, for every kind of
 *   column.
 *
 * Round trip: sorting by one column ascending and then descending (no
 * write in between, same rows) reverses the order of rows with different
 * values in that column, within each parent. Any column kind.
 */
export const sortDirectionReverses = always(everyLevel((l) => l.reversal === null));

/**
 * @rule A sort never adds or drops a row.
 * @why A sort reorders data; it must never change which data is shown.
 *
 * A sort action leaves each level's set of data rows unchanged. Skipped
 * on a paginated level and for a level that was not `ready` before (a fetch
 * started earlier may land in between).
 */
export const sortIsPermutation = across(isSortAction, (before, after) => {
  if (after.paged) return true;
  for (const path of Object.keys(before.levels)) {
    const b = before.levels[path];
    const a = after.levels[path];
    if (!a || b.status !== "ready" || b.filter !== a.filter) continue;
    if (a.n !== b.n || a.setHash !== b.setHash) return false;
  }
  return true;
});

/**
 * @rule Turning the sort off restores the original order.
 * @why Users cycle through sort states expecting to get back where they
 *   started.
 *
 * With no sort and no filter, data rows keep the relative order of the
 * last state that also had none.
 */
export const sortCycleRestoresBaseOrder = always(everyLevel((l) => l.cycle === null));

function sortedOrNull(ids: unknown): string[] | null {
  return Array.isArray(ids) ? (ids as string[]).slice().sort() : null;
}

/**
 * Draft rows a sort's REST refresh removed as owner question 3 intends:
 * in the before digest the draft (`detail`, the cursor row and its
 * neighbours) has every raw value empty (null, or `""` as a host write of
 * an empty text leaves it; the grid's default `isBlank` reads both as
 * empty) and no open editor with typed text, and it is not displayed after.
 * The editor text is read from the `editor` cell; an editor on the draft
 * whose text is unknown counts as typed. A select or lookup editor (a
 * combobox) holds typed text only when an option is highlighted
 * (`aria-activedescendant`, the pending choice it reports to the grid): its
 * search text alone is not a value, so a draft holding only that is blank.
 * A draft outside `detail` is never counted, so it stays strict; so does a
 * draft with a value or typed text (bug 20: a sort keeps it, its text and
 * the cursor).
 */
function blankDraftsLeft(dBefore: Record<string, any>, dAfter: Record<string, any>, editorBefore: Record<string, any> | null): Set<string> {
  const left = new Set<string>();
  for (const level of (dBefore.levels ?? []) as Array<Record<string, any>>) {
    const path = level.path as string;
    const editing = dBefore.interaction?.perLevel?.[path]?.editing ?? null;
    const after = displayedIds(dAfter, path);
    for (const row of (level.detail ?? []) as Array<Record<string, any>>) {
      if (row.kind !== "phantom" || typeof row.id !== "string") continue;
      const raw = (row.raw ?? {}) as Record<string, unknown>;
      if (!Object.keys(raw).every((k) => raw[k] === null || raw[k] === undefined || raw[k] === "")) continue;
      if (editing && editing.rowId === row.id) {
        const typed = !editorBefore || editorBefore.path !== path ||
          (editorBefore.kind === "combobox" ? editorBefore.choice !== false : editorBefore.value !== "");
        if (typed) continue;
      }
      if (after && after.indexOf(row.id) >= 0) continue;
      left.add(row.id);
    }
  }
  return left;
}

/**
 * @rule A sort keeps the cursor, the selected rows and the selected range on
 *   the same rows.
 * @why After a sort the user's selection should still mean the same records,
 *   wherever they moved.
 *
 * A sort action keeps the cell cursor, row cursor, selected rows and the
 * cell range's anchor and head. One exception: the sort's REST refresh may
 * drop a blank, untouched draft (owner question 3; `blankDraftsLeft`). Its
 * id is then dropped from the selected rows and the range ends before
 * comparing (a range end on it lets the range go, or keep its other end),
 * and a cursor that was on it may land on any row displayed after, or be
 * cleared.
 */
export const identityKeptUnderSort = across(isSortAction, (before, after, dBefore, dAfter, editorBefore) => {
  if (after.paged) return true;
  // A click aimed at a header while a level loads can land on a cell once
  // the rows arrive and the layout shifts: only judge clicks made on a
  // settled page.
  for (const path of Object.keys(before.levels)) if (before.levels[path].status !== "ready") return true;
  const ib =dBefore.interaction as Record<string, any> | null;
  const ia = dAfter.interaction as Record<string, any> | null;
  if (!ib || !ia) return true;
  const left = blankDraftsLeft(dBefore, dAfter, editorBefore);
  const landed = (c: { path: string; rowId: string } | null) => {
    if (!c) return true;
    const ids = displayedIds(dAfter, c.path);
    return !!ids && ids.indexOf(c.rowId) >= 0;
  };
  if (ib.cellCursor && left.has(ib.cellCursor.rowId)) {
    if (!landed(ia.cellCursor ?? null)) return false;
  } else if (!same(ib.cellCursor ?? null, ia.cellCursor ?? null)) return false;
  if (ib.rowCursor && left.has(ib.rowCursor.rowId)) {
    if (!landed(ia.rowCursor ?? null)) return false;
  } else if (!same(ib.rowCursor?.rowId ?? null, ia.rowCursor?.rowId ?? null)) return false;
  const paths = Object.keys(ib.perLevel ?? {});
  for (const p of paths) {
    const lb = ib.perLevel[p] ?? {};
    const la = (ia.perLevel ?? {})[p];
    if (!la) continue;
    // A set: a sort may change the order the ids are listed in.
    const kept = Array.isArray(lb.selectedRowIds) ? (lb.selectedRowIds as string[]).filter((id) => !left.has(id)) : lb.selectedRowIds;
    if (!same(sortedOrNull(kept), sortedOrNull(la.selectedRowIds))) return false;
    const sb = lb.cellSelection ?? null;
    const sa = la.cellSelection ?? null;
    if (sb && (left.has(sb.anchor?.rowId) || left.has(sb.head?.rowId))) {
      if (!sa) continue;
      if (!left.has(sb.anchor?.rowId) && !same(sb.anchor, sa.anchor)) return false;
      if (!left.has(sb.head?.rowId) && !same(sb.head, sa.head)) return false;
      continue;
    }
    if (!same(sb && { anchor: sb.anchor, head: sb.head }, sa && { anchor: sa.anchor, head: sa.head })) return false;
  }
  return true;
});

/**
 * @rule Each column header shows the sort of the rows on screen, including
 *   the rank number when several columns are sorted.
 * @why The arrow in the header is how the user knows what order they are
 *   looking at.
 *
 * Each level's header shows the sort of the request its rows came from:
 * `aria-sort` on exactly those sorted columns, with their direction, and
 * `data-sortable` always set. With two or more sort columns, each sorted
 * header shows a rank number and the numbers rise in that sort's order
 * (their exact values, and which columns may be sorted, are the header's
 * business). The rows' sort is the bridge's sort while the level is ready,
 * and the one at the last ready read while a load is out or failed
 * (extract/sort-filter.ts `shownSort`; a consistency check, from the
 * grid's own sort and status). One state of slack for React.
 *
 * Changed with the build (audit summary, cause 9; S3, ruling G): it
 * compared with the requested sort, which under the design only the
 * header's own control may show, as loading.
 */
const headerOk = everyLevel((l) => l.header === null);
export const headerAgreesWithSort = always(now(headerOk).or(next(headerOk)));

// ---------------------------------------------------------------------------
// Filter (root level)

/**
 * @rule Under a filter, every row shown matches it, or (in a tree) is there
 *   to show the path to a match.
 * @why A filter that lets non-matching rows through cannot be trusted.
 *
 * The match rule is the spec's own (a row matches when its `name` holds
 * the filter text, ignoring case), not the predicate the page hands the
 * grid. Flat: every data row of a filtered level matches. Tree, with the
 * bridge's per-row `context` flag: no context row matches; every other row
 * matches or has a matching ancestor; an expanded context row whose
 * displayed context descendants are all expanded has a displayed matching
 * non-context descendant. Rows and flags come from one bridge read, so the
 * rule is strict.
 */
export const filterIsSound = always(everyLevel((l) => l.unsound.length === 0));

/**
 * @rule A filter only ever shows rows that existed before it, or rows created
 *   during the session.
 * @why A filter narrows; it must not invent rows.
 *
 * A filtered level shows only rows seen unfiltered, or created in the run.
 */
export const filterIsSubset = always(everyLevel((l) => l.unknownIds.length === 0));

/**
 * @rule Clearing a filter restores the rows from before it was set, and in a
 *   tree keeps collapsed rows collapsed.
 * @why Filtering is exploratory; clearing it must put the grid back as it
 *   was.
 *
 * Flat: clearing the filter restores the data-row sequence
 * from before it was set. Tree: a row displayed and collapsed throughout
 * keeps its collapse. Both only when no write was made in between (a cell
 * change, row insert or remove the data source received: the test page's
 * recorder, `sourceWriteSeq`) and the sort is the same.
 */
export const filterRoundTrip = always(everyLevel((l) => l.roundTrip === null && l.collapseLost.length === 0));

/**
 * @rule With a filter set, the "empty" message shows exactly when no rows are
 *   left.
 * @why The user needs to know a filter matched nothing, and must not see the
 *   message beside results.
 *
 * With a filter set and the level ready, `level-empty` shows exactly when
 * the level has no rows of any kind (a draft or footer row hides it). One
 * state of slack: the blank draft row arrives after the rows change.
 */
const emptyOk = everyLevel((l) => l.empty === null);
export const filterEmptyResult = always(now(emptyOk).or(next(emptyOk)));

/** The level, row id and column of the cell cursor, or `null`. */
function cellCursorOf(d: Record<string, any>): { path: string; rowId: string; colId: string } | null {
  const c = d.interaction?.cellCursor;
  return c ? { path: c.path, rowId: c.rowId, colId: c.colId } : null;
}

function displayedIds(d: Record<string, any>, path: string): string[] | null {
  const level = (d.levels as Array<Record<string, any>>).find((l) => l.path === path);
  return level ? rowIdsOf(level as { idPrefix: string; ids: string }) : null;
}

/**
 * @rule If the cursor's row survives a filter, the cursor stays on the same
 *   row and column.
 * @why Refining a filter should not lose the user's place.
 *
 * If the cursor's row is still displayed
 * after a filter action, the cursor keeps its row and column.
 */
export const cursorKeptUnderFilter = across(isFilterAction, (_b, _a, dBefore, dAfter) => {
  const c = cellCursorOf(dBefore);
  if (!c) return true;
  const ids = displayedIds(dAfter, c.path);
  if (!ids || ids.indexOf(c.rowId) < 0) return true;
  return same(c, cellCursorOf(dAfter));
});

/** How many displayed rows of `path` the bridge reports as `rowSelectable`, or `null`. */
function selectableCount(d: Record<string, any>, path: string): number | null {
  const level = (d.levels as Array<Record<string, any>>).find((l) => l.path === path);
  return level && typeof level.selectable === "number" ? level.selectable : null;
}

/** The row kind in a row id `<path>#<kind>#<key>`. */
function kindOf(rowId: string): string {
  return rowId.split("#")[1] ?? "";
}

/**
 * @rule If a filter removes the cursor's row, the cursor moves to a remaining
 *   row in the same column, and is cleared only when no rows are left.
 * @why A cursor on a removed row makes the arrow keys do nothing.
 * @bug 03
 *
 * If a filter action removes a cursor's row, the cursor moves to a row of
 * the same level that is displayed, the cell cursor in the same column. It
 * is cleared only when no row it can land on is left (a cell cursor lands
 * on any row but a footer; a row cursor on a row the bridge reports as
 * `rowSelectable`, or a data row when the bridge does not report it). Index
 * row 03, owner question 3.
 */
export const cursorOffFilteredRow = across(isFilterAction, (_b, _a, dBefore, dAfter) => {
  const ib = dBefore.interaction || {};
  const ia = dAfter.interaction || {};
  const cursors: Array<[{ path: string; rowId: string; colId?: string } | null, any, boolean]> = [
    [ib.cellCursor, ia.cellCursor, false],
    [ib.rowCursor, ia.rowCursor, true],
  ];
  for (const [before, after, rowCursor] of cursors) {
    if (!before) continue;
    const ids = displayedIds(dAfter, before.path);
    if (!ids || ids.indexOf(before.rowId) >= 0) continue;
    if (!after) {
      const selectable = selectableCount(dAfter, before.path);
      const canLand = !rowCursor
        ? ids.some((id) => kindOf(id) !== "footer")
        : selectable !== null ? selectable > 0 : ids.some((id) => kindOf(id) === "data");
      if (canLand) return false;
      continue;
    }
    if (after.path !== before.path || ids.indexOf(after.rowId) < 0) return false;
    if (before.colId !== undefined && after.colId !== before.colId) return false;
  }
  return true;
});

/**
 * @rule The test's own reader for sort and filter state never fails.
 * @why A self-check: if the reader breaks, the other sort and filter rules
 *   would pass without checking anything.
 *
 * No extractor-side error in the sort and filter cell.
 */
export const sortFilterExtractorOk = always(() => {
  const d = digest();
  return d === null || d.errors.length === 0;
});
