// Rules module (properties; no actions): property rules for the keyboard,
// selection, editing, saving and clipboard. Used by spec/navigate.ts,
// spec/edit.ts and other specs that mix in typing; the cards rule
// `cardsPasteFollowsScreen` is in properties/cards.ts. Readers: `ix`
// (extract/interaction.ts) and the `debug` bridge.
// - Cursor: cursorFollowsKeys, inverseKeysReturn, tabStaysInGrid,
//   rowListKeys, oneCursorCell, cursorNeverOnFooter, cursorRowDisplayed:
//   keys move the cursor the right way, at most one step; a key and its
//   opposite round-trip; Tab stays in a cell grid; the cursor is on a shown,
//   non-footer row.
// - Selection: rangeIsRectangle, noRangeFromKeys, noRangeWithoutCellSelection,
//   plainMoveClearsRange, escapeClears, rowSelectionMatchesBridge.
// - Editing: typingStartsEdit, escapeCancelsEdit, commitMoves,
//   tabFromEditorStaysInGrid, tabFromSelectEditorStaysInGrid, deleteClears,
//   editorOnlyWhereEditable, editorRowDisplayed, numberColumnsHoldNumbers.
// - Saving (REST): writesSettle, rejectedWritesMarked (the second from the
//   fake server's refusal ledger).
// - Clipboard: copyShape, pasteBounds (tabular only), roundTripUnchanged.
// Oracles: editability comes from shared/columns.json and the row kind (a
// spec-side table, not the grid's capability report); whether row selection
// is stored comes from the test page's column plan; where a rule compares the bridge with the
// DOM (`rowSelectionMatchesBridge`, `cursorRowDisplayed`,
// `numberColumnsHoldNumbers`) it is a consistency check of the grid's
// report against its screen or its data, not an independent oracle.
//
// - Cursor: arrows, Home, End, Ctrl-jumps and Page keys move the cursor the
//   right way, at most one step, without skipping rows; a key followed by
//   its opposite comes back to the start cell. Tab moves cell by cell and
//   never leaves the grid. List-style presets move a row cursor instead.
// - Selection: plain moves and Escape clear a cell range; the rows marked
//   selected on screen are the ones the grid reports.
// - Editing: typing a letter opens an editor holding that letter; Escape
//   cancels; Enter and Tab commit and move on; Delete empties the cell; an
//   editor opens only where the column is editable.
// - Saving (fake server): pending writes finish in time; failed ones are
//   marked invalid.
// - Clipboard: a copy has the size of the selection; a paste changes only
//   the cells it covers; copying a selection and pasting it back changes
//   nothing.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `ix` reader
// (extract/interaction.ts), the `debug` reader (the peek-inside window;
// rules that use it pass when it is absent), `epoch` and `lastAction`.
//
// No rule predicts the exact cell a key lands on: that would re-implement
// the grid's key handling inside the test and only check the copy against
// the original. The rules are relations instead (direction, at most one
// step, no data row skipped, Ctrl jumps reach the last data row, Page keys
// at most ten rows) or round trips (`inverseKeysReturn`). Tab follows the
// grid's intended behaviour: cell by cell, wrapping to the next row,
// staying put at the last cell, never leaving a cell grid. The exact key
// map is tested in the grid's Vitest suites.
//
// Every transition rule accepts "nothing changed" where a key can do
// nothing, and passes across a new document (reload).
//
// A rule that fails because of a known grid bug is exported under a
// `known*` name and kept out of the green runnable specs, for
// known-properties.ts to run. None is left here: bugs 11 and 12 are fixed.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { busyLevels, epoch, landedLevels, rows } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { ix, lines, parseCur, winRows, type Coord, type Ix, type RangeDigest } from "../extract/interaction.ts";
import { currentAction, rowIdsOf, rowsWindowed, settles, whenBridge, type NormalAction } from "../lib/formulas.ts";
import { ROW_KIND_WRITES, isWritingHostAction } from "../lib/host-names.ts";
import { WIDE_COLUMNS, copiedRecords, numberTextLabel } from "../lib/values.ts";
import keysJson from "../lib/keys.json";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";

// ---------------------------------------------------------------------------
// Helpers (Boa side)

function cur(): Ix {
  return ix.current as unknown as Ix;
}

/** Column kind by id; `row-selection` for the checkbox column. */
const KIND: Record<string, string> = (() => {
  const out: Record<string, string> = { [columnsJson.rowSelectionColumn]: "row-selection" };
  for (const level of Object.values(columnsJson.levels)) {
    for (const c of level.columns) out[c.id] = c.kind;
  }
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
})();

// Which columns and rows are editable, from the fixture's configuration and
// the documented contract, not from the grid's own report of its
// capabilities (the bridge's `rowWriteTo` / `editStartsOn` would let a grid
// that wrongly reported a rollup row or the `id` column as editable agree
// with itself):
// - a column is editable when `shared/columns.json` (or the extended and
//   wide column files) say so; every editable column's gestures include
//   typing (the preset default, `edit: "default"`); the row-selection
//   checkbox column is not editable;
// - a row takes writes when its kind does (`ROW_KIND_WRITES`,
//   lib/host-names.ts: data rows and drafts).

/** Column editability by id (every level shares ids); the checkbox column is not editable. */
const EDITABLE: Record<string, boolean> = (() => {
  const out: Record<string, boolean> = { [columnsJson.rowSelectionColumn]: false };
  for (const level of Object.values(columnsJson.levels)) {
    for (const c of level.columns) out[c.id] = c.editable;
  }
  for (const c of extendedJson.columns) out[c.id] = c.editable;
  for (const [id] of WIDE_COLUMNS) out[id] = true;
  return out;
})();

/** Whether a row of this id takes cell writes (`ROW_KIND_WRITES`); false for a kind it does not list. */
function rowWritable(rowId: string): boolean {
  return ROW_KIND_WRITES[kindOfRow(rowId)] === true;
}

/** The column is editable per the fixture's column files; false for a column they do not list. */
function columnEditable(colId: string): boolean {
  return EDITABLE[colId] === true;
}

/**
 * Whether the level stores a row selection of its own: the test page's
 * column plan gives it the row-selection checkbox column (src/schema.ts adds
 * it exactly under the presets that store row selection independently of
 * the active row). Null on a page without the plan: not claimed.
 */
function storesRowSelection(b: Ix, path: string): boolean | null {
  const planned = b.plannedCols[path];
  if (planned === undefined) return null;
  return planned.split(",").indexOf(columnsJson.rowSelectionColumn) >= 0;
}

const CODE_NAME: Record<number, string> = (() => {
  const out: Record<number, string> = {};
  const plain = keysJson.plain as Record<string, number>;
  for (const name of Object.keys(plain)) out[plain[name]] = name;
  return out;
})();

type Key = { base: string; shift: boolean; ctrl: boolean; meta: boolean; alt: boolean; char: string | null };

/** The key an action pressed: `PressKey` or a `key:<chord>` custom action. */
function keyOf(a: NormalAction): Key | null {
  if (a.kind === "PressKey") {
    const c = a.code;
    if (c >= 65 && c <= 90) {
      const ch = String.fromCharCode(c + 32);
      return { base: ch, shift: false, ctrl: false, meta: false, alt: false, char: ch };
    }
    if (c >= 48 && c <= 57) {
      const ch = String.fromCharCode(c);
      return { base: ch, shift: false, ctrl: false, meta: false, alt: false, char: ch };
    }
    const name = CODE_NAME[c];
    return name ? { base: name, shift: false, ctrl: false, meta: false, alt: false, char: null } : null;
  }
  if (a.kind === "Custom" && a.name.indexOf("key:") === 0) {
    const parts = a.name.slice(4).split("+");
    const base = parts[parts.length - 1];
    return {
      base,
      shift: parts.indexOf("Shift") >= 0,
      ctrl: parts.indexOf("Ctrl") >= 0,
      meta: parts.indexOf("Meta") >= 0,
      alt: parts.indexOf("Alt") >= 0,
      char: null,
    };
  }
  return null;
}

function plain(k: Key): boolean {
  return !k.shift && !k.ctrl && !k.meta && !k.alt;
}

function coordFromKey(key: string): Coord {
  const f = key.split("\t");
  return { path: f[0], rowId: f[1], colId: f[2], status: "editing" };
}

function seqOf(x: Ix): string[] {
  return x.seq === "" ? [] : x.seq.split("\n");
}

/**
 * Whether the rows on the page in both states changed their relative order:
 * a sort answer (REST) landed in the step. A key's move is then not judged
 * against the rows, which moved under it.
 */
function reorderedBetween(b: Ix, a: Ix): boolean {
  const after = new Map<string, number>();
  seqOf(a).forEach((id, i) => after.set(id, i));
  let last = -1;
  for (const id of seqOf(b)) {
    const i = after.get(id);
    if (i === undefined) continue;
    if (i < last) return true;
    last = i;
  }
  return false;
}

/**
 * A load of `path` in flight before the step landed in it (refreshing, then
 * ready): its answer (a sort, a boundary page) may have moved rows or the
 * cursor under the step's action. An error answer lands nothing (runtime
 * README, "Loaded boundaries").
 */
function loadLandedOn(b: Ix, a: Ix, path: string): boolean {
  const st = (x: Ix) => (x.levelStatus ? x.levelStatus[path] : undefined);
  return st(b) === "refreshing" && st(a) === "ready";
}

/** Row ids are `<path>#<kind>#<key>`. */
function pathOfRow(rowId: string): string {
  const i = rowId.indexOf("#");
  return i < 0 ? rowId : rowId.slice(0, i);
}

/**
 * Whether the step from `b` (read in document `e0`) to now can be judged:
 * the same document, and the earlier state had a grid and no uncaught error
 * yet (after one the grid's state is undefined, and `noUncaughtExceptions`
 * already reports it).
 */
export function judgeableStep(b: Ix, e0: unknown): boolean {
  return epoch.current === e0 && b.ready && !b.crashed;
}

/** A transition: `check(before, after, action)` on each pair of consecutive states that `judgeableStep` admits. */
export function step(check: (b: Ix, a: Ix, act: NormalAction) => boolean | Formula): Formula {
  return always(() => {
    const b = cur();
    const e0 = epoch.current;
    return next(() => {
      if (!judgeableStep(b, e0)) return true;
      return check(b, cur(), currentAction());
    });
  });
}

// ---------------------------------------------------------------------------
// Cursor movement: relational rules, no model of the grid's navigation
//
// Rows are the page's rows in DOM order (`seq`, every kind). The grid keeps
// render order and navigation order the same (core/interaction/visible-order.ts),
// so DOM order is a measurement, not a prediction. The only claim a step
// makes about the rows it passes is that it skips no data row: a data row is
// always a keyboard target. Which other kinds a step may pass (footers,
// structural rows in row lists), the exact landing column across levels and
// the exact key map are pinned in Vitest (key-handling.test.ts,
// visible-order.test.ts, coordinator.test.ts), not restated here.

/** Row ids are `<path>#<kind>#<key>`. */
function kindOfRow(rowId: string): string {
  return rowId.split("#")[1] || "";
}

/** Data rows strictly between positions `i` and `j` of `order`. */
function dataBetween(order: string[], i: number, j: number): number {
  let n = 0;
  for (let k = Math.min(i, j) + 1; k < Math.max(i, j); k++) if (kindOfRow(order[k]) === "data") n++;
  return n;
}

/** Data rows after position `j` (dir 1) or before it (dir -1). */
function dataBeyond(order: string[], j: number, dir: 1 | -1): number {
  let n = 0;
  for (let k = j + dir; k >= 0 && k < order.length; k += dir) if (kindOfRow(order[k]) === "data") n++;
  return n;
}

/**
 * `ok(order, i, j)` with the start row at `i` and the end row at `j`, on the
 * row order before the key or the one after it: a REST write settling in the
 * same step can re-sort the level, so either order may be the one the grid
 * moved over. In the order before the key, a draft that saved in the step is
 * found under its draft row (same key): leaving a filled draft saves it and
 * the cursor stays on that record as it joins the data rows (owner ruling
 * 29, `sp-host-draftrest-7`), so the move is judged where the record was. No
 * claim when no single order holds both rows (a page turn, a committed draft
 * hidden by a filter).
 */
function inSomeOrder(b: Ix, a: Ix, from: string, to: string, ok: (order: string[], i: number, j: number) => boolean): boolean {
  let seen = false;
  for (const [order, beforeKey] of [[seqOf(b), true], [seqOf(a), false]] as const) {
    const i = rowIndex(order, from, beforeKey);
    const j = rowIndex(order, to, beforeKey);
    if (i < 0 || j < 0) continue;
    seen = true;
    if (ok(order, i, j)) return true;
  }
  return !seen;
}

/** `rowId`'s position in `order`; before the key, a data row not yet there is looked up as the draft row with its key. */
function rowIndex(order: string[], rowId: string, beforeKey: boolean): number {
  const i = order.indexOf(rowId);
  if (i >= 0 || !beforeKey || kindOfRow(rowId) !== "data") return i;
  const key = rowId.slice(pathOfRow(rowId).length + "#data#".length);
  return order.indexOf(pathOfRow(rowId) + "#phantom#" + key);
}

/** A level's column ids in rendered order (cards: title first), or schema order. */
function colsOf(b: Ix, a: Ix, rowId: string, schema: boolean): string[] {
  const p = pathOfRow(rowId);
  const src = schema ? (a.schemaCols[p] || b.schemaCols[p]) : (a.cols[p] || b.cols[p]);
  return (src || "").split(",");
}

type Move = { from: Coord; to: Coord };

/** Within one level the column does not change on a vertical move (Ctrl+Home and Ctrl+End keep the column too, by design). */
function keepsColumn(m: Move): boolean {
  return pathOfRow(m.from.rowId) !== pathOfRow(m.to.rowId) || m.from.colId === m.to.colId;
}

/** A vertical step in direction `dir` that passes at most `maxData` data rows. */
function vertical(b: Ix, a: Ix, m: Move, dir: 1 | -1, maxData: number): boolean {
  if (m.from.rowId === m.to.rowId || !keepsColumn(m)) return false;
  return inSomeOrder(b, a, m.from.rowId, m.to.rowId, (o, i, j) => Math.sign(j - i) === dir && dataBetween(o, i, j) <= maxData);
}

/**
 * Ctrl jump: no data row beyond the landing row in direction `dir`. No
 * claim on the direction of travel: from a row past the last focusable one
 * (a footer cell holding the cursor on `shape=ledger`, before index row 16
 * was fixed), Ctrl+End moves up to it.
 */
function edge(b: Ix, a: Ix, m: Move, dir: 1 | -1): boolean {
  if (m.from.rowId === m.to.rowId || !keepsColumn(m)) return false;
  return inSomeOrder(b, a, m.from.rowId, m.to.rowId, (o, _i, j) => dataBeyond(o, j, dir) === 0);
}

/** One column left or right in the same row, rendered order. */
function horizontal(b: Ix, a: Ix, m: Move, dir: 1 | -1): boolean {
  if (m.from.rowId !== m.to.rowId) return false;
  const cols = colsOf(b, a, m.from.rowId, false);
  const i = cols.indexOf(m.from.colId);
  if (i < 0) return true;
  return cols.indexOf(m.to.colId) - i === dir;
}

/** Home, End, Ctrl+Left, Ctrl+Right: the first or last column of the same row, in rendered or schema order. */
function rowEnd(b: Ix, a: Ix, m: Move, dir: 1 | -1): boolean {
  if (m.from.rowId !== m.to.rowId) return false;
  return [false, true].some((schema) => {
    const cols = colsOf(b, a, m.from.rowId, schema);
    return m.to.colId === (dir === 1 ? cols[cols.length - 1] : cols[0]);
  });
}

/**
 * Tab and Shift+Tab: the next or previous cell of the
 * row in rendered order; from the last (first) cell, the first (last) cell
 * of the next (previous) row, passing no data row.
 */
function tabStep(b: Ix, a: Ix, m: Move, dir: 1 | -1): boolean {
  const cols = colsOf(b, a, m.from.rowId, false);
  const j = cols.indexOf(m.from.colId);
  if (j < 0) return true;
  if (m.to.rowId === m.from.rowId) {
    const k = cols.indexOf(m.to.colId);
    if (k - j === dir) return true;
    // OPEN QUESTION: Tab from the last cell of a draft row can land on that
    // draft's first cell, where the general rule says Tab stays put at the
    // last cell. Accepted for now, until it is decided which is right.
    return dir === 1 && kindOfRow(m.from.rowId) === "phantom" && j === cols.length - 1 && k === 0;
  }
  if (dir === 1 ? j !== cols.length - 1 : j !== 0) return false;
  const tc = colsOf(b, a, m.to.rowId, false);
  if (m.to.colId !== (dir === 1 ? tc[0] : tc[tc.length - 1])) return false;
  return inSomeOrder(b, a, m.from.rowId, m.to.rowId, (o, i, k) => Math.sign(k - i) === dir && dataBetween(o, i, k) === 0);
}

/** Cards, plain arrows: forward or back within the row, or to the adjacent row, passing no data row. */
function fieldStep(b: Ix, a: Ix, m: Move, dir: 1 | -1): boolean {
  if (m.to.rowId === m.from.rowId) {
    const cols = colsOf(b, a, m.from.rowId, false);
    const i = cols.indexOf(m.from.colId);
    return i < 0 || Math.sign(cols.indexOf(m.to.colId) - i) === dir;
  }
  return inSomeOrder(b, a, m.from.rowId, m.to.rowId, (o, i, k) => Math.sign(k - i) === dir && dataBetween(o, i, k) === 0);
}

/**
 * Data rows a Page key may pass over. Today a Page key moves ten rows
 * (`PAGE_SIZE`), so nine lie between. Under a declared row window a Page key
 * is meant to move one viewport, which is at most
 * the rows the window mounts, so the allowance is the level's mounted rows
 * before or after the key, and never less than nine.
 */
function pageAllowance(b: Ix, a: Ix, path: string): number {
  if (!rowsWindowed()) return 9;
  return Math.max(9, b.rowCounts[path] || 0, a.rowCounts[path] || 0);
}

/** Whether a cell-grid key may have moved the cursor from `m.from` to `m.to` (a different cell). */
function moveAllowed(b: Ix, a: Ix, m: Move, k: Key): boolean {
  const ctrl = k.ctrl || k.meta;
  switch (k.base) {
    case "ArrowDown":
    case "ArrowUp":
    case "ArrowLeft":
    case "ArrowRight": {
      const dir: 1 | -1 = k.base === "ArrowDown" || k.base === "ArrowRight" ? 1 : -1;
      if (b.presentation === "cards" && !ctrl) return fieldStep(b, a, m, dir) || tabStep(b, a, m, dir);
      if (k.base === "ArrowDown" || k.base === "ArrowUp") return ctrl ? edge(b, a, m, dir) : vertical(b, a, m, dir, 0);
      if (k.ctrl) return rowEnd(b, a, m, dir);
      if (k.meta) return m.from.rowId === m.to.rowId;
      return horizontal(b, a, m, dir);
    }
    case "Home":
      return ctrl ? edge(b, a, m, -1) : rowEnd(b, a, m, -1);
    case "End":
      return ctrl ? edge(b, a, m, 1) : rowEnd(b, a, m, 1);
    case "PageDown":
      return vertical(b, a, m, 1, pageAllowance(b, a, pathOfRow(m.from.rowId)));
    case "PageUp":
      return vertical(b, a, m, -1, pageAllowance(b, a, pathOfRow(m.from.rowId)));
    case "Tab":
      return tabStep(b, a, m, k.shift ? -1 : 1);
    default:
      // Escape, Enter, Space, Delete, Backspace, letters, digits, Shift+Space:
      // the cursor stays (an editor may open on the same cell).
      return false;
  }
}

/** Cell-grid key preconditions: focus on the active root that holds the cursor, not editing. */
export function cellKeyReady(b: Ix): Coord | null {
  if (b.mode !== "cell" || b.focusKind !== "grid" || !b.focusOk) return null;
  const c = parseCur(b.cur);
  return c && c.status === "focus" ? c : null;
}

// ---------------------------------------------------------------------------
// Cursor

/**
 * @rule In a cell grid, an arrow moves the cursor at most one row or column,
 *   Ctrl-jumps go to the last data row, Page keys move at most ten rows, and
 *   any other key leaves the cursor where it is.
 * @why Keyboard users rely on the cursor going exactly where the key says.
 *
 * Cell grid: a navigation key leaves the cursor where it was or moves it by
 * the relational rules above (one row or column, Ctrl jumps to the last data
 * row, Page keys at most ten rows, Tab as in `tabStep`); any other key
 * leaves it on the same cell. Windowed: under a declared row window a Page
 * key moves one viewport, so it may pass as many data rows as the level
 * mounts (`pageAllowance`); rows are counted over the mounted rows. No claim once the cursor's row has left the
 * display: a key that edits, such as Delete or Backspace, can make the row
 * stop matching an active client filter, and the cursor then moves to the
 * nearest surviving row (index row 03, owner question 3), which
 * `cursorRowDisplayed` and `cursorOffFilteredRow` cover. Otherwise the
 * cursor does not vanish. A step in which the rows on the page changed
 * their relative order (a REST sort answer landing with the key), or in
 * which a load of the cursor's level landed (a sort answer, or a boundary
 * load's landing, which moves the cursor to the new page's edge whatever
 * moved it meanwhile), is not judged.
 */
export const cursorFollowsKeys = step((b, a, act) => {
  const k = keyOf(act);
  const c = cellKeyReady(b);
  if (!k || !c) return true;
  const ac = parseCur(a.cur);
  if (ac && ac.rowId === c.rowId && ac.colId === c.colId) return true;
  if (seqOf(a).indexOf(c.rowId) < 0) return true;
  if (!ac) return false;
  if (reorderedBetween(b, a) || loadLandedOn(b, a, c.path)) return true;
  return moveAllowed(b, a, { from: c, to: ac }, k);
});

const INVERSE_ARROW: Record<string, string> = {
  ArrowDown: "ArrowUp",
  ArrowUp: "ArrowDown",
  ArrowLeft: "ArrowRight",
  ArrowRight: "ArrowLeft",
};

function inversePair(k1: Key, k2: Key): boolean {
  if (k1.base === "Tab" && k2.base === "Tab") {
    return !k1.ctrl && !k1.meta && !k1.alt && !k2.ctrl && !k2.meta && !k2.alt && k1.shift !== k2.shift;
  }
  return plain(k1) && plain(k2) && INVERSE_ARROW[k1.base] === k2.base;
}

/**
 * @rule In a cell grid, a key that moved the cursor followed by its opposite
 *   key returns the cursor to where it started.
 * @why Down then Up, or Tab then Shift+Tab, should be a round trip; if not,
 *   the user loses their place.
 *
 * Metamorphic, cell grid: a plain arrow (or Tab) that moved the cursor,
 * followed by the opposite key, returns the cursor to the cell it started
 * on, when the rows and columns on the page did not change across the two
 * keys. A vertical pair counts only when the first key kept the column.
 * Needs no model of where either key lands.
 */
export const inverseKeysReturn = always(() => {
  const x0 = cur();
  const e0 = epoch.current;
  const c0 = x0.ready && !x0.crashed ? cellKeyReady(x0) : null;
  if (!c0) return true;
  return next(() => {
    const x1 = cur();
    const k1 = keyOf(currentAction());
    const c1 = cellKeyReady(x1);
    if (epoch.current !== e0 || !k1 || !c1 || x1.crashed) return true;
    if (c1.rowId === c0.rowId && c1.colId === c0.colId) return true;
    const vert = k1.base === "ArrowDown" || k1.base === "ArrowUp";
    if (vert && c1.colId !== c0.colId) return true;
    // The pending draft-row Tab landing (see tabStep) has no inverse.
    if (k1.base === "Tab" && kindOfRow(c0.rowId) === "phantom") return true;
    const cols0 = JSON.stringify(x0.cols);
    return next(() => {
      const x2 = cur();
      const k2 = keyOf(currentAction());
      if (epoch.current !== e0 || !k2 || !inversePair(k1, k2) || x2.crashed) return true;
      if (x1.seq !== x0.seq || x2.seq !== x0.seq) return true;
      if (JSON.stringify(x1.cols) !== cols0 || JSON.stringify(x2.cols) !== cols0) return true;
      const c2 = parseCur(x2.cur);
      return !!c2 && c2.rowId === c0.rowId && c2.colId === c0.colId;
    });
  });
});

/**
 * @rule In a cell grid, Tab keeps keyboard focus inside the grid.
 * @why In a cell grid Tab moves between cells, like a spreadsheet; leaving
 *   the grid would end keyboard work mid-row.
 *
 * Tab in a cell grid (not editing) keeps DOM focus on a grid root: Tab never leaves a cell grid, by design.
 */
export const tabStaysInGrid = step((b, a, act) => {
  const k = keyOf(act);
  if (!k || k.base !== "Tab" || !cellKeyReady(b)) return true;
  return a.focusKind === "grid";
});

/**
 * @rule In a list, arrows move the row cursor one row, jumps land on the
 *   first or last row, Page keys move at most nine rows, and Tab moves no row
 *   cursor.
 * @why Keyboard users rely on the cursor going exactly where the key says.
 *
 * Row lists, relational: Tab and other non-navigation keys move no row
 * cursor; arrows move it one row in their direction passing no data row;
 * Ctrl/Meta jumps land with no data row beyond; Page keys pass at most nine
 * data rows (under a declared row window, as many as the level mounts:
 * `pageAllowance`); Home and End move toward the start or end. Left, Right
 * and Space are expansion (tree properties).
 */
export const rowListKeys = step((b, a, act) => {
  const k = keyOf(act);
  if (!k || b.mode !== "row" || b.focusKind !== "grid" || !b.focusOk || !b.rowCur) return true;
  if (k.base === "ArrowLeft" || k.base === "ArrowRight" || k.base === "Space") return true;
  const after = a.focusPath === b.focusPath && a.rowCur !== null ? a.rowCur : null;
  if (after === null || after === b.rowCur) return true;
  const from = b.rowCur;
  const ctrl = k.ctrl || k.meta;
  const toward = (dir: 1 | -1, maxData: number) =>
    inSomeOrder(b, a, from, after, (o, i, j) => Math.sign(j - i) === dir && dataBetween(o, i, j) <= maxData);
  const toEdge = (dir: 1 | -1) => inSomeOrder(b, a, from, after, (o, _i, j) => dataBeyond(o, j, dir) === 0);
  switch (k.base) {
    case "ArrowDown": return ctrl ? toEdge(1) : toward(1, 0);
    case "ArrowUp": return ctrl ? toEdge(-1) : toward(-1, 0);
    case "Home": return ctrl ? toEdge(-1) : toward(-1, Infinity);
    case "End": return ctrl ? toEdge(1) : toward(1, Infinity);
    case "PageDown": return toward(1, pageAllowance(b, a, b.focusPath ?? ""));
    case "PageUp": return toward(-1, pageAllowance(b, a, b.focusPath ?? ""));
    default: return false;
  }
});

/**
 * @rule At most one cell on the page is the cursor cell or the cell being
 *   edited.
 * @why Keys and typing need a single target.
 *
 * From the DOM: at most one cell on the page has status `focus` or `editing`.
 */
export const oneCursorCell = always(() => cur().curCount <= 1);

/**
 * @rule The cell cursor is never on a footer row.
 * @why A footer cannot hold the cursor (index row 16, owner ruling
 *   2026-11-25): keys pass over it, a press on it is inert, and copy on it
 *   leaves the cursor where it was.
 *
 * From the DOM: the first cell with status `focus` or `editing` is not in a
 * row whose id has kind `footer`.
 */
export const cursorNeverOnFooter = always(() => {
  const c = parseCur(cur().cur);
  return !c || kindOfRow(c.rowId) !== "footer";
});

// ---------------------------------------------------------------------------
// Selection

/**
 * @rule The selected cells of a level, together with the cursor cell, always
 *   form a rectangle.
 * @why A copy or a Delete acts on the selection, so the highlighted cells
 *   must be the ones it acts on.
 * @bug 14
 *
 * Per level, the `in-selection` cells plus that level's cursor cell form a
 * rectangle. Caught bug 14 (fixed): after a write made a client sort move
 * rows under a range, rows whose values had not changed kept their old
 * marks. The grid now redraws the rectangle between the range's anchor and
 * head rows in the order shown (repros/14-stale-range-after-sort).
 */
export const rangeIsRectangle = always(() => {
  const r = cur().ranges;
  return Object.keys(r).every((p) => r[p].ok);
});

/**
 * @rule In a grid set to allow no cell selection, no key creates a selected
 *   range.
 * @why A grid configured without ranges must not grow one.
 *
 * Under `CELL_EDITING_NO_SELECTION_GRID`, a key never creates a range.
 */
export const noRangeFromKeys = step((b, a, act) => {
  if (b.preset !== "CELL_EDITING_NO_SELECTION_GRID" || !keyOf(act)) return true;
  if (Object.keys(b.ranges).length > 0) return true;
  return Object.keys(a.ranges).length === 0;
});

/**
 * @rule A plain arrow or Tab that moves the cursor clears any selected range.
 * @why Only Shift-moves extend a selection; a plain move starts afresh.
 *
 * A plain arrow or Tab that moved the cursor leaves no range in the level
 * the cursor left or entered (tabular; Tab in cards too). A key that did not
 * move the cursor (at an edge) is not claimed.
 */
export const plainMoveClearsRange = step((b, a, act) => {
  const k = keyOf(act);
  const c = cellKeyReady(b);
  if (!k || !c || !plain(k)) return true;
  const isArrow = k.base.indexOf("Arrow") === 0;
  if (!(k.base === "Tab" || (isArrow && b.presentation === "tabular"))) return true;
  const ac = parseCur(a.cur);
  const moved = !!ac && (ac.rowId !== c.rowId || ac.colId !== c.colId);
  if (!moved) return true;
  if (a.ranges[c.path]) return false;
  return !ac || !a.ranges[ac.path];
});

/**
 * @rule Escape clears the current selection and moves nothing.
 * @why Escape is the universal way out of a selection.
 *
 * Escape, cell grid, not editing: a range in the focused level is cleared and
 * nothing moves; otherwise row selection is cleared everywhere or (when the
 * level holds a range that is not on screen) left alone. Row lists: Escape
 * clears the focused level's stored row selection. Whether a selection is
 * stored is the test page's column plan (`plannedCols`: the level was built
 * with the row-selection checkbox column, which src/schema.ts adds exactly
 * under those presets); on a page without the plan the row-selection parts
 * are not claimed.
 *
 * Windowed: under a declared row window, the selections compared are the
 * bridge's `selectedRowIds`, not the rows marked on screen. The mounted rows
 * can change in the same step (the window moves, a retained row is
 * released), so the marks on screen are not the selection.
 */
export const escapeClears = always(() => {
  const b = cur();
  const e0 = epoch.current;
  const windowed = rowsWindowed();
  const sb = windowed ? bridgeSelection() : b.selectedDom;
  return next(() => {
    if (epoch.current !== e0 || !b.ready || b.crashed) return true;
    const a = cur();
    const k = keyOf(currentAction());
    if (!k || k.base !== "Escape" || !plain(k) || b.focusKind !== "grid" || !b.focusOk || !b.focusPath) return true;
    const sa = windowed ? bridgeSelection() : a.selectedDom;
    if (!sa || !sb) return true;
    const path = b.focusPath;
    const stored = storesRowSelection(b, path);
    if (b.mode === "row") {
      if (stored !== true) return true;
      return !sa[path];
    }
    if (b.ranges[path]) {
      return !a.ranges[path] && a.cur === b.cur && sameRecord(sa, sb);
    }
    if (sb[path] && stored === true) {
      // Left alone only for a range the screen does not show: the bridge
      // holds one and the DOM marks none (`b.ranges` is empty here), as for
      // a range of the cursor's own cell.
      return Object.keys(sa).length === 0 || (!!b.fullRanges[path] && sameRecord(sa, sb));
    }
    return true;
  });
});

/**
 * The bridge's selected rows per level, in the shape of `selectedDom`
 * (sorted ids, one per line; levels without a selection left out). Null
 * without the bridge.
 */
function bridgeSelection(): Record<string, string> | null {
  const d = debug.current as { interaction?: { perLevel?: Record<string, { selectedRowIds?: string[] }> } } | null;
  if (!d || !d.interaction) return null;
  const out: Record<string, string> = {};
  const per = d.interaction.perLevel || {};
  for (const path of Object.keys(per)) {
    const ids = ((per[path] && per[path].selectedRowIds) || []).slice().sort();
    if (ids.length) out[path] = ids.join("\n");
  }
  return out;
}

function sameRecord(x: Record<string, string>, y: Record<string, string>): boolean {
  const kx = Object.keys(x), ky = Object.keys(y);
  return kx.length === ky.length && kx.every((k) => x[k] === y[k]);
}

/**
 * @rule The rows marked as selected on screen are the rows the grid holds as
 *   selected.
 * @why Actions on selected rows must act on the rows the user sees marked.
 *
 * Per level on screen, rows with `aria-selected="true"` are the bridge's
 * `selectedRowIds` (the effective selection). Needs the bridge.
 *
 * Windowed: under a declared row window, the marked rows are the bridge's
 * selected rows that are mounted. Weaker: a selected row that is not
 * mounted is not checked on screen.
 */
export const rowSelectionMatchesBridge = always(whenBridge((d) => {
  const x = cur();
  const per = (d.interaction && d.interaction.perLevel) || {};
  const windowed = rowsWindowed();
  const r = rows.current as Record<string, { idPrefix: string; ids: string }> | null;
  for (const path of Object.keys(x.rowCounts)) {
    const dom = lines(x.selectedDom[path] || "").slice().sort();
    let br: string[] = ((per[path] && per[path].selectedRowIds) || []).slice();
    if (windowed) {
      // Under a row window, only the mounted rows can show the mark.
      const mounted = new Set(rowIdsOf(r ? r[path] : null));
      br = br.filter((id) => mounted.has(id));
    }
    br.sort();
    if (dom.join("\n") !== br.join("\n")) return false;
  }
  return true;
}));

// ---------------------------------------------------------------------------
// Editing

/**
 * @rule An open editor is always on a row that is on screen. When a collapse
 *   or filter hides the row, the edit is committed; when a refresh removes
 *   it, the edit is cancelled.
 * @why An editor left open on a hidden row locked the level's keys and could
 *   throw on the next click.
 * @bug 02
 *
 * An open editor is on a row on screen: a level's `editing` (bridge) names
 * a row in the displayed sequence. A collapse or filter that hides the row
 * commits the edit, a refetch that removes it cancels it (index row 02,
 * owner question 2); either way the editor closes in the same state.
 */
export const editorRowDisplayed = always(whenBridge((d) => {
  const per = (d.interaction && d.interaction.perLevel) || {};
  const seq = seqOf(cur());
  for (const path of Object.keys(per)) {
    const e = per[path] && per[path].editing;
    if (e && seq.indexOf(e.rowId) < 0) return false;
  }
  return true;
}));

/**
 * @rule Typing a letter or digit on a cell whose column starts an edit by
 *   typing opens an editor; a text input editor holds exactly that
 *   character.
 * @why Spreadsheet users start an edit by typing; the first key must not be
 *   lost or doubled.
 *
 * Start: a letter or digit on a focused cell of an editable column (per
 * `shared/columns.json`), on a data or draft row, opens an editor on that
 * cell. Boolean columns are left
 * out: their editor writes the toggled value at once and never shows (see
 * `mayRewrite`). When the editor is a
 * text input, its value is exactly that character. Checked on the first
 * state where the editor shows. If it has not shown on the state after the
 * key, only Waits may follow until it does, within two seconds: any other
 * action first fails the rule, so "typing opened no editor" cannot pass. A
 * row that leaves the page because a load landed on its level (busy before
 * the key, not busy now) ends the check, as does a draft row that leaves
 * the page with no saved row of its key in its place: an insert answered
 * under another query than the rows shown shows nothing until a fetch
 * places it (snapshot causal design, the view table: "answered, another
 * epoch"). On a draft whose insert is out, the
 * editor may show on the saved row of the draft's key: an insert answered
 * meanwhile makes the draft that row, and the open editor goes with it
 * (snapshot causal design, "The runtime": the cursor, the selection and an
 * open editor move to the saved row in the same step).
 */
export const typingStartsEdit = always(() => {
  const b = cur();
  const e0 = epoch.current;
  const busyBefore = busyLevels();
  return next(() => {
    if (epoch.current !== e0 || !b.ready || b.crashed) return true;
    const k = keyOf(currentAction());
    const c = cellKeyReady(b);
    if (!k || !k.char || !c) return true;
    if (!columnEditable(c.colId) || KIND[c.colId] === "boolean") return true;
    // Rollup and structural rows are never edited (bug 07).
    if (!rowWritable(c.rowId)) return true;
    // A draft whose insert the data source holds takes edits under the
    // snapshot causal design, so typing opens an editor there too.
    const ch = k.char;
    const savedRow = kindOfRow(c.rowId) === "phantom" ? c.path + "#data#" + c.rowId.slice(c.rowId.indexOf("#phantom#") + "#phantom#".length) : null;
    const editOn = (rowId: string) => c.path + "\t" + rowId + "\t" + c.colId;
    const shown = (x: Ix) =>
      x.focusKind === "editor" && !!x.edit && x.edit.open && (x.edit.key === editOn(c.rowId) || (savedRow !== null && x.edit.key === editOn(savedRow)));
    const holds = (x: Ix) => x.editorKind !== "text" || x.editorValue === ch;
    // The typed row left the page because a load landed on its level (busy
    // before the key, such as a REST filter's answer, and not busy now): it
    // took the row and its edit away, so the key is not judged.
    const gone = (x: Ix) =>
      lines(x.seq).indexOf(c.rowId) < 0 &&
      (landedLevels(busyBefore).indexOf(c.path) >= 0 || (savedRow !== null && lines(x.seq).indexOf(savedRow) < 0));
    const a = cur();
    if (shown(a)) return holds(a);
    if (gone(a)) return true;
    // Not shown yet: only Waits until it is.
    const follow = (): boolean | Formula => {
      if (epoch.current !== e0) return true;
      const x = cur();
      if (shown(x)) return holds(x);
      if (gone(x)) return true;
      if (currentAction().kind !== "Wait") return false;
      return next(follow);
    };
    return eventually(() => epoch.current !== e0 || shown(cur()) || gone(cur())).within(2, "seconds").and(next(follow));
  });
});

/** Text, number and date editors. */
function lineEditorOpen(b: Ix): boolean {
  return b.mode === "cell" && b.focusKind === "editor" && !!b.edit && b.edit.open && (b.editorKind === "text" || b.editorKind === "date");
}

/**
 * The hand label (typed-values.json `numberLabels`) of the open editor's
 * text in a number or currency column: "number", "not-number", or null for
 * text with no label; "other" outside those columns. A label, not a parse:
 * the spec does not decide what the grid can read.
 */
function numberEditorLabel(b: Ix, colId: string): "number" | "not-number" | "other" | null {
  const kind = KIND[colId];
  if (kind !== "number" && kind !== "currency") return "other";
  return numberTextLabel(b.editorValue ?? "");
}

/** A select or lookup editor (a combobox) is open in a cell grid and holds focus. */
function selectEditorOpen(b: Ix): boolean {
  return b.mode === "cell" && b.focusKind === "editor" && !!b.edit && b.edit.open && b.editorKind === "combobox";
}

/**
 * @rule Escape in an editor closes it, discards what was typed, and the cell
 *   shows the value the data source holds now.
 * @why Escape must undo an edit you did not mean to make, without undoing a
 *   change the application made meanwhile.
 *
 * Cancel: Escape in a text, number or date editor closes it (memory source,
 * no write in flight). What the source holds for the cell is read through
 * the test page's bridge, from the data source (a draft: the level's draft
 * store), not from the grid (`sourceAtOpen`, `sourceNow` in the `ix`
 * extractor). When it is the same as when the editor opened, or cannot be
 * read, the cell shows its text from when the editor opened. When it
 * changed while the editor was open (a host `writeCell`, owner ruling
 * 28(b)), a text cell shows the source's value, and a number, currency,
 * date or select cell shows text different from when the editor opened; the
 * rule does not format values itself (as `hostWriteShown`). Boolean cells
 * have no line editor.
 */
export const escapeCancelsEdit = step((b, a, act) => {
  const k = keyOf(act);
  if (!k || k.base !== "Escape" || !plain(k) || !lineEditorOpen(b) || !b.edit) return true;
  if (b.source === "rest" || b.pending !== "") return true;
  if (!a.edit || a.edit.key !== b.edit.key) return true;
  // In a date editor Space opens Chrome's own picker, and the next Escape
  // closes the picker, not the editor.
  if (a.edit.open) return b.editorKind === "date";
  if (a.edit.textNow === null) return true;
  const now = a.edit.sourceNow;
  if (!a.edit.movedUnder || !now) return a.edit.textNow === b.edit.textAtOpen;
  const kind = KIND[coordFromKey(a.edit.key).colId];
  if (kind === "text") return a.edit.textNow === (now.v === null ? "" : String(now.v));
  return a.edit.textNow !== b.edit.textAtOpen;
});

/**
 * @rule Enter, Tab or Shift+Tab in a text, number or date editor, and Tab or
 *   Shift+Tab in a select or lookup editor, commits the edit, closes the
 *   editor, and moves the cursor down, right or left (or leaves it where it
 *   is).
 * @why This is how spreadsheet users enter a row of values without the mouse.
 *
 * Commit: Enter, Tab or Shift+Tab in a text, number or date editor, and Tab
 * or Shift+Tab in a select or lookup editor (index row 15, owner question
 * 4), closes it and leaves the cursor, or moves it as the relational rules
 * allow: Enter one row down (cards: also the next field), Tab and Shift+Tab
 * as in `tabStep`. Enter in a select or lookup editor commits the option
 * chosen from the keyboard, never a hovered one, and is not claimed here. No
 * claim once the edited row has left the display: the committed value can
 * make it stop matching an active client filter, and the cursor then moves
 * to the nearest surviving row (index row 03), as in `cursorFollowsKeys`; a
 * REST refetch can remove it too, and an editor then open on another row is
 * not claimed either.
 * Enter in a number or currency editor holding text labelled not a number
 * (index row 10; `numberTextLabel`) leaves the editor open on the same cell
 * instead; Tab there cancels the edit and moves as usual. Enter on text with
 * no label is not claimed.
 */
export const commitMoves = step((b, a, act) => {
  const k = keyOf(act);
  const line = lineEditorOpen(b);
  if (!k || !(line || selectEditorOpen(b)) || !b.edit) return true;
  const enter = line && k.base === "Enter" && plain(k);
  const tab = k.base === "Tab" && !k.ctrl && !k.meta && !k.alt;
  if (!enter && !tab) return true;
  const c = coordFromKey(b.edit.key);
  const ac = parseCur(a.cur);
  const label = numberEditorLabel(b, c.colId);
  if (enter && label === null) return true;
  if (enter && label === "not-number") {
    return !!ac && ac.status === "editing" && ac.rowId === c.rowId && ac.colId === c.colId;
  }
  // The edited row left the display (a filter, or a refetch that landed in
  // the same step): the cursor, and an editor Enter then opened on the next
  // row, are not claimed.
  if (seqOf(a).indexOf(c.rowId) < 0) return true;
  // In a date editor Space opens Chrome's own picker, which then takes Tab
  // and Enter, so the editor stays open (as for Escape in
  // `escapeCancelsEdit`).
  if (ac && ac.status === "editing") return b.editorKind === "date" && !!a.edit && a.edit.open;
  if (!ac) return false;
  if (ac.rowId === c.rowId && ac.colId === c.colId) return true;
  const m: Move = { from: c, to: ac };
  if (tab) return tabStep(b, a, m, k.shift ? -1 : 1);
  return vertical(b, a, m, 1, 0) || (b.presentation === "cards" && (fieldStep(b, a, m, 1) || tabStep(b, a, m, 1)));
});

/**
 * @rule Tab or Shift+Tab from a text, number or date editor keeps keyboard
 *   focus in the grid.
 * @why Tabbing out of an edit should move to the next cell, not off the grid.
 *
 * Tab or Shift+Tab in a text, number or date editor keeps DOM focus in the grid.
 */
export const tabFromEditorStaysInGrid = step((b, a, act) => {
  const k = keyOf(act);
  if (!k || k.base !== "Tab" || !lineEditorOpen(b)) return true;
  return a.focusKind === "grid" || a.focusKind === "editor";
});

/**
 * @rule Tab or Shift+Tab in an open select or lookup editor keeps keyboard
 *   focus in the grid.
 * @why Tab should commit the choice and move to the next cell, as it does in
 *   the other editors.
 * @bug 15
 *
 * Tab or Shift+Tab in a select or lookup editor, with its option list open
 * or empty, commits and closes it, and DOM focus lands on a grid root: Tab
 * never leaves a cell grid (index row 15, owner question 4). The editor
 * used to leave Tab to the browser, which moved focus to `<body>` or the
 * fixture's filter and cancelled the edit.
 */
export const tabFromSelectEditorStaysInGrid = step((b, a, act) => {
  const k = keyOf(act);
  if (!k || k.base !== "Tab" || k.ctrl || k.meta || k.alt || !selectEditorOpen(b)) return true;
  return a.focusKind === "grid";
});

/**
 * @rule Delete or Backspace on an editable cell empties it without opening an
 *   editor; on a one-column range it empties every editable cell of it.
 * @why Clearing cells is a common bulk edit, and it must not touch cells
 *   outside the selection.
 *
 * Delete or Backspace on a focused editable cell (not boolean) opens no
 * editor and empties the cell; a one-column range over several rows empties
 * every editable cell of it, a wider range changes no other cell (the
 * grid's intended rule). Memory source only (REST writes can be rejected).
 * Editable means the column is editable in shared/columns.json and the row
 * is a data or draft row (the same fixture-side oracle as `typingStartsEdit`).
 */
export const deleteClears = step((b, a, act) => {
  const k = keyOf(act);
  const c = cellKeyReady(b);
  if (!k || !c || !plain(k) || (k.base !== "Delete" && k.base !== "Backspace")) return true;
  const kind = KIND[c.colId] || "";
  if (kind === "boolean" || kind === "") return true;
  if (!columnEditable(c.colId)) return true;
  // On rows the grid does not write (rollup, opening, closing, subtotal and
  // footer) Delete and Backspace do nothing (bug 07: a rollup cell used to
  // throw here).
  if (!rowWritable(c.rowId)) return true;
  if (a.focusKind === "editor" || (a.edit && a.edit.open)) return false;
  if (b.source === "rest") return true;
  const ac = parseCur(a.cur);
  if (!ac || ac.rowId !== c.rowId || ac.colId !== c.colId) return true;
  if (a.curText !== "") return false;
  const rg = b.ranges[c.path];
  const ar = a.ranges[c.path];
  if (!rg || !rg.ok || !rg.hasCursor || !ar || !ar.ok) return true;
  const before = cellMap(rg), after = cellMap(ar);
  for (const key of Object.keys(after)) {
    if (!(key in before)) continue;
    const [rowId, colId] = key.split("\t");
    if (rg.w === 1 && rg.h > 1) {
      // Summary rows in the range (rollup, subtotal) keep their values.
      if (!rowWritable(rowId)) continue;
      if (KIND[colId] !== "boolean" && columnEditable(colId) && after[key] !== "") return false;
    } else if (rowId.indexOf("#group#") >= 0) {
      // A group row's cells are its label, count and aggregates: a Delete on
      // a member changes them (row grouping).
      continue;
    } else if (key !== c.rowId + "\t" + c.colId && after[key] !== before[key]) {
      return false;
    }
  }
  return true;
});

function cellMap(r: RangeDigest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of lines(r.cells)) {
    const f = l.split("\t");
    out[f[0] + "\t" + f[1]] = f.slice(2).join("\t");
  }
  return out;
}

/**
 * @rule An editor opens only on an editable column of an editable row, and
 *   never in a list.
 * @why A read-only value must never be editable from the keyboard.
 *
 * An editor appears only on an editable column of a data or draft row, never
 * in row lists. Rollup rows are summaries and never open one (bug 07, fixed:
 * they used to open an editor whose commit threw). A draft whose save is in
 * flight may open one: under the snapshot causal design a saving draft takes
 * edits, each a set queued behind its insert (audit summary, cause 1; this
 * rule's saving clause, bug 04's, is gone with the build). Editable column
 * and row come from the fixture side, not the grid: the column is
 * `editable` in shared/columns.json (or the extended and wide files) and the
 * row is a data or draft row. The DOM checks cover row mode and unknown
 * columns.
 */
export const editorOnlyWhereEditable = always(() => {
  const x = cur();
  if (x.editingBad.length > 0) return false;
  for (const key of x.editingCells) {
    const [path, rowId, colId] = key.split("\t");
    if (!rowWritable(rowId)) return false;
    if (!columnEditable(colId)) return false;
  }
  return true;
});

/**
 * Actions that can write cells again: paste, the copy-paste round trip,
 * Delete/Backspace, Enter/Tab (an editor commit), Space, a letter or a
 * digit, which write a boolean cell, or every cell of a boolean range,
 * without an editor, and the host calls that write cells or can commit an
 * open edit (`isWritingHostAction`, lib/host-names.ts).
 */
function mayRewrite(a: NormalAction): boolean {
  if (a.kind === "Custom") return a.name === "paste" || a.name === "roundtrip" || isWritingHostAction(a.name);
  if (a.kind !== "PressKey") return false;
  const c = a.code;
  return c === 8 || c === 46 || c === 13 || c === 9 || c === 32 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90);
}

/**
 * @rule With a server source, every pending save finishes within one server
 *   answer for each commit that goes out ahead of it, plus its own, each
 *   within two seconds, five times the server delay, or twice the longest
 *   the server can take to answer, whichever is largest.
 * @why A save that stays pending forever is a lost edit; the grid keeps one
 *   commit in flight per source, so a save waits for the commits ahead of
 *   it.
 *
 * REST: a pending write settles within max(2 s, 5 × latency, 2 × the
 * server's worst answer delay) of its last write, and of each grid commit
 * (write, insert or remove; not a fetch) the ledger shows going out ahead of
 * the cell's write: arriving after that write was made and before it
 * arrived (the design's "Pending ends": one round trip per commit that goes
 * out ahead, plus its own). `writeAhead` (extract/interaction.ts) changes
 * each time one does and restarts the window, which is how a bound that
 * depends on later commits is stated without a clock. Once the cell's write
 * has arrived, only writing the cell again restarts it, so a cell left
 * pending after its own answer fails within one window. Ops of the cell's
 * own commit that arrive before it count as ahead, which only loosens the
 * bound. The worst answer delay is
 * the server's own (`worstAnswerDelay`, src/sources/rest.ts): a reorder hold
 * and a finite hang are in it. Without `reorder` and `hang` it is the
 * jitter's maximum (src/random.ts); while that stays under 2.5 × latency,
 * the bound is max(2 s, 5 × latency). A server whose calls can
 * hang for ever (`hangMs=0`) never answers: the rule is not judged there.
 * Holds trivially on memory.
 *
 * A cell written again while still pending stays pending without a break,
 * so the clock restarts when the cell is written again (`always` then opens
 * a fresh obligation from that state). On REST the restart is per cell: the
 * fake server's ledger gives the arrival tick of the latest grid write to
 * each pending cell (extract/interaction.ts `writeArrival`), and only a
 * later arrival for that cell restarts it, so a cell stuck pending is caught
 * while the run keeps writing other cells. Where the page has no ledger (a
 * pending write on the in-memory source, `memoryLatency=1`), any writing
 * action restarts every pending cell, as before (the readers say nothing
 * about which cell a write touched there).
 */
export const writesSettle = always(() => {
  const x = cur();
  if (x.pending === "") return true;
  // A server that can hang for ever never answers: no bound, not judged.
  if (x.worstAnswerDelay === null) return true;
  const bound = serverAnswerBoundMs(x.latency, x.worstAnswerDelay);
  const keys = lines(x.pending);
  const t0 = x.tick;
  let f: Formula | null = null;
  for (const key of keys) {
    const arrival0 = x.writeArrival ? x.writeArrival[key] : undefined;
    const ahead0 = x.writeAhead ? x.writeAhead[key] : undefined;
    const g = eventually(() => {
      const y = cur();
      if (lines(y.pending).indexOf(key) < 0) return true;
      if (y.writeArrival) {
        // Written again, or a commit went out ahead of the cell's write
        // (one more answer to wait for): a fresh window.
        return (y.writeArrival[key] !== undefined && y.writeArrival[key] !== arrival0) || (!!y.writeAhead && y.writeAhead[key] !== ahead0);
      }
      return y.tick > t0 && mayRewrite(currentAction());
    }).within(bound, "milliseconds");
    f = f ? f.and(g) : g;
  }
  return f as Formula;
});

/**
 * How long a grid operation on the fixture's server may take to settle, in
 * ms: max(2 s, 5 x `latency`, 2 x the server's `worstAnswerDelay()`). A
 * server whose calls can hang for ever (`worstAnswerDelay` null) has no
 * answer bound; this returns max(2 s, 5 x latency) for it, and each caller
 * decides whether to judge such a server (`writesSettle` does not). The
 * length of each of `writesSettle`'s windows (see its doc), and the one
 * bound every rule that waits on the server uses (each adds its own slack).
 */
export function serverAnswerBoundMs(latency: number, worstAnswerDelay: number | null): number {
  return Math.max(2000, 5 * latency, 2 * (worstAnswerDelay ?? 0));
}

/**
 * @rule With a server source, a cell whose save the server refused is
 *   marked invalid, give or take a second.
 * @why The user must see that their edit did not stick.
 *
 * REST, root level. The expectation comes from the fake server's own ledger
 * (extract/interaction.ts `refusedUnmarked`), not from the grid: a cell
 * whose latest grid write the server refused and answered, with no later
 * write to it, shows `data-cell-write="rejected"` with `aria-invalid="true"`
 * (or `pending`, once it is written again) while its row is on screen. The
 * data source's contract (types.ts `CellWriteState`): a rejected mark lasts
 * until the cell is edited again. Window: the grid learns of the refusal a
 * moment after the server answers. Not judged under `reorder` and in child
 * levels (see the reader). Holds trivially on memory.
 *
 * Replaces a rule that compared `data-cell-write="rejected"` with
 * `aria-invalid`, which the product sets from one prop (CellShell.tsx) and so
 * could not fail.
 */
export const rejectedWritesMarked: Formula = settles(() => cur().refusedUnmarked.length > 0, 1, "seconds");

// ---------------------------------------------------------------------------
// Clipboard

/** What a copy on the focused level covers: its range if the cursor is in it, else the cursor cell. */
function copyExtent(b: Ix): { h: number; w: number; cols: string[] } | null {
  const c = cellKeyReady(b);
  if (!c) return null;
  // Under a declared window the screen may show only part of the range: its
  // extent comes from the bridge's anchor and head instead
  // (README, "Windowed rules"). Weaker: the copy is then checked against
  // the grid's own range, not the marks the user sees.
  if (b.windowed) {
    const fr = b.fullRanges[c.path];
    if (fr && fr.cursorInside) return { h: fr.h, w: fr.w, cols: fr.cols.split(",") };
    return { h: 1, w: 1, cols: [c.colId] };
  }
  const rg = b.ranges[c.path];
  if (rg && rg.ok && rg.hasCursor) return { h: rg.h, w: rg.w, cols: rg.cols.split(",") };
  return { h: 1, w: 1, cols: [c.colId] };
}

/**
 * @rule Copying a range produces one line per row and one field per column.
 * @why Pasting the copy into a spreadsheet must land the values in the same
 *   shape.
 * @bug 12
 *
 * Shape: a copy writes to the clipboard within two seconds, and the first
 * text written after it (the fixture counts clipboard writes, so an older
 * copy of the same shape cannot stand in for it) has one line per range
 * row and one tab-separated field per range column, select columns
 * included: they copy one field, the label (index row 12, owner question
 * 14f). Every row ends with a line break ("copy ends every row"), so a
 * range whose last row is empty still has one line per row. The text is
 * read as the clipboard reference states the copied TSV (`copiedRecords`:
 * quoted fields, inner quotes doubled), since the fixture's paste texts put
 * quotes and tabs into cells. Needs the fixture's copy counter.
 *
 * Windowed: under a declared row or column window the range's extent is
 * the bridge's (anchor to head, in the whole level), because part of the
 * range may not be mounted. Without a declared window, the extent on screen,
 * as before.
 *
 * A source whose calls answer later (REST, or the in-memory source with its
 * latency): when the cursor or the range changed in the copy's own
 * step, a filter or sort answer landed in it, before or after the copy
 * event. A copy that arrived in that step has the shape of the range
 * before or the range after; when none arrived, no claim (the grid copies
 * nothing once the cursor's row is filtered out).
 */
export const copyShape = step((b, a, act) => {
  if (act.kind !== "Custom" || act.name !== "copy") return true;
  const ext = copyExtent(b);
  if (!ext || b.copies < 0) return true;
  const n0 = b.copies;
  const e1 = epoch.current;
  const arrived = (x: Ix) => x.copies > n0;
  const shapeOf = (x: Ix, e: { h: number; w: number }) => {
    const recs = copiedRecords(x.copyText ?? "");
    return !!recs && recs.length === e.h && recs.every((r) => r.length === e.w);
  };
  const shapeOk = (x: Ix) => shapeOf(x, ext);
  // A copy changes neither the cursor nor the range. When they changed in
  // the copy's own step, a server answer (a filter or sort) landed in it,
  // before or after the copy event (f5-gate-triage, `probe-copy-filter.mjs`).
  // A copy that arrived in that step has the shape of the range before or
  // of the range after; one that did not may have found no cursor row and
  // copied nothing. No other claim then.
  if (!b.answersAtOnce) {
    const ea = copyExtent(a);
    if (a.cur !== b.cur || !ea || ea.h !== ext.h || ea.w !== ext.w) {
      if (!arrived(a)) return true;
      return shapeOk(a) || (!!ea && shapeOf(a, ea));
    }
  }
  return firstArrival(e1, arrived, shapeOk);
});

/**
 * From the current state on: `check` holds on the first state where
 * `arrived` does, and that state comes within two seconds. Passes across a
 * new document.
 */
function firstArrival(e0: string, arrived: (x: Ix) => boolean, check: (x: Ix) => boolean): boolean | Formula {
  const follow = (): boolean | Formula => {
    if (epoch.current !== e0) return true;
    const x = cur();
    return arrived(x) ? check(x) : next(follow);
  };
  const x0 = cur();
  if (arrived(x0)) return check(x0);
  return eventually(() => epoch.current !== e0 || arrived(cur())).within(2, "seconds").and(next(follow));
}

/**
 * A pasted text's block size as an upper bound: lines by fields, split on
 * line breaks and tabs. A trailing line break or a quoted tab counts one
 * more, which only widens what a paste rule lets the paste change.
 */
export function blockSize(text: string): { h: number; w: number } {
  const blk = text.split("\n");
  return { h: blk.length, w: Math.max(...blk.map((l) => l.split("\t").length)) };
}

/**
 * The cells of the `win` rows (matched by row id) whose text changed from
 * `b` to `a`. Not judged, so left out: a cell not mounted in `a`, and a cell
 * whose write was pending in `b` (it may settle, or be rejected and revert,
 * in the same step). Empty unless both states hold a window of the same level.
 */
export function changedCells(b: Ix, a: Ix): { rowId: string; idx: number; col: string }[] {
  if (!b.win || !a.win || a.win.path !== b.win.path) return [];
  const path = b.win.path;
  const pendingBefore = lines(b.pending);
  const after: Record<string, Record<string, string>> = {};
  for (const r of winRows(a.win)) after[r.id] = r.cells;
  const out: { rowId: string; idx: number; col: string }[] = [];
  for (const row of winRows(b.win)) {
    const now = after[row.id];
    if (!now) continue;
    for (const col of Object.keys(row.cells)) {
      if (!(col in now) || row.cells[col] === now[col]) continue;
      if (pendingBefore.indexOf(path + "\t" + row.id + "\t" + col) >= 0) continue;
      out.push({ rowId: row.id, idx: row.idx, col });
    }
  }
  return out;
}

/**
 * @rule A paste changes only the cells it covers and adds no rows.
 * @why A paste that spills beyond its target overwrites data the user did not
 *   select.
 *
 * Bounds: a paste changes no cell outside the rectangle from the range's
 * top-left (or the cursor cell) with the larger of the range's and the
 * block's height and width, columns counted in schema order, and adds no
 * rows, except on a filtered tree level, where a pasted value can make a
 * row match and show its subtree. No row-count claim when the level was not
 * `ready` before or after: a refetch still in flight can land in the same
 * step. Checked over the window of rows the `ix` cell hashes
 * (`changedCells`).
 * A load in flight before the paste may land first and move the cursor off
 * a row it took away; the paste's rectangle may then start at the cursor's
 * new cell, in the new order, with every changed cell in that one
 * rectangle.
 *
 * Not judged in `presentation=cards`: there a paste follows the rendered
 * order, not the schema's, and `cardsPasteFollowsScreen`
 * (properties/cards.ts) judges it.
 *
 * Windowed: rows are placed by their level index and cells by column id,
 * so only mounted cells are compared; under a declared window the range is
 * the bridge's (part of it may not be mounted) and "adds no rows" counts
 * the whole level. With every row and column mounted the hashed span and
 * positions are the old ones.
 */
export const pasteBounds = step((b, a, act) => {
  if (b.presentation === "cards") return true;
  if (act.kind !== "Custom" || act.name !== "paste") return true;
  const c = cellKeyReady(b);
  if (!c || !b.win || !a.win || a.win.path !== b.win.path || b.win.path !== c.path) return true;
  // Under a filter on a tree level, a pasted value can make a row match, and
  // a matching row shows its whole subtree (the in-memory source's default
  // `ancestors-and-descendants`), so rows may appear.
  // Windowed: rows added are counted in the whole level (the bridge), since
  // the mounted count changes with the window.
  const count = (x: Ix) => (x.windowed ? x.rowTotals[c.path] : x.rowCounts[c.path]) || 0;
  // On a grouped level a pasted value can open a new group (one more group
  // row) or move the cursor's row into a collapsed group, which the grid
  // expands to keep the row shown.
  // A level that was not `ready` before or after (a REST sort or filter
  // still refreshing) may take its refetch in the same step: no row-count
  // claim then. Without the bridge the status is unknown and the claim holds.
  const settled = (x: Ix) => { const st = x.levelStatus?.[c.path]; return st === undefined || st === "ready"; };
  const countClaimed = settled(b) && settled(a);
  if (countClaimed && count(a) > count(b) && !filteredTreeLevel(c.path) && !groupedLevel(c.path)) return false;
  const blk = blockSize(String(act.args[0] ?? ""));
  const cursorRow = winRows(b.win).find((r) => r.id === c.rowId);
  const dom = (b.schemaCols[c.path] || "").split(",");
  const rg = b.ranges[c.path];
  const fr = b.fullRanges[c.path];
  let top: number, left: number, h: number, w: number;
  if (b.windowed && fr && fr.cursorInside) {
    top = fr.top; left = fr.left; h = fr.h; w = fr.w;
  } else if (!b.windowed && rg && rg.ok && rg.hasCursor) {
    top = rg.top; left = rg.left; h = rg.h; w = rg.w;
  } else {
    if (!cursorRow) return true;
    top = cursorRow.idx; left = dom.indexOf(c.colId); h = 1; w = 1;
  }
  const H = Math.max(h, blk.h), W = Math.max(w, blk.w);
  const inRect = (idx: number, col: string, t: number, l: number) => {
    const j = dom.indexOf(col);
    return idx >= t && idx < t + H && j >= l && j < l + W;
  };
  const changed = changedCells(b, a);
  if (changed.every((x) => inRect(x.idx, x.col, top, left))) return true;
  // A load in flight before the paste can land first in the same step and
  // move the cursor off a row it took away: the paste then starts at the
  // cursor's new cell, in the new order, and every cell it changed is in
  // that one rectangle.
  const ac = loadLandedOn(b, a, c.path) ? cellKeyReady(a) : null;
  if (!ac || ac.path !== c.path || !a.win) return false;
  const aIdx: Record<string, number> = {};
  for (const r of winRows(a.win)) aIdx[r.id] = r.idx;
  if (aIdx[ac.rowId] === undefined) return false;
  const t = aIdx[ac.rowId], l = dom.indexOf(ac.colId);
  return changed.every((x) => aIdx[x.rowId] !== undefined && inRect(aIdx[x.rowId], x.col, t, l));
});

/** The level at `path` is grouped (row grouping; bridge `groupBy`, false without it). */
function groupedLevel(path: string): boolean {
  let out = false;
  whenBridge((d) => {
    for (const level of d.levels || []) {
      if (level.path !== path) continue;
      const by = (level as { groupBy?: unknown }).groupBy;
      out = Array.isArray(by) && by.length > 0;
    }
    return true;
  })();
  return out;
}

/** The level at `path` is a tree level with a filter set (bridge; false without it). */
function filteredTreeLevel(path: string): boolean {
  let out = false;
  whenBridge((d) => {
    for (const level of d.levels || []) {
      if (level.path !== path) continue;
      const f = level.filter;
      const filtered = f !== null && f !== undefined && f !== "" && JSON.stringify(f) !== "{}" && JSON.stringify(f) !== "[]";
      const ids = String(level.ids || "");
      out = filtered && ids.indexOf("data#") >= 0 && cur().shape.indexOf("tree") === 0;
    }
    return true;
  })();
  return out;
}

/**
 * @rule Copying a range and pasting it back on the same place changes
 *   nothing.
 * @why If copy and paste do not agree on formats, data degrades every time it
 *   is moved.
 * @bug 12
 *
 * Round trip: `roundtrip` (copy, then paste the copied text on the same
 * place) leaves every cell's text unchanged, for a range or cursor cell of
 * any data column (memory source), select columns included: they copy the
 * label and paste matches it (index row 12, owner question 14f). A round
 * trip that pasted nothing (the copy never reached the clipboard, or was
 * empty) fails instead of passing unchanged; the handler waits for the
 * fixture's copy counter to move, so it never pastes an older copy.
 */
export const roundTripUnchanged = step((b, a, act) => {
  if (act.kind !== "Custom" || act.name !== "roundtrip") return true;
  const ext = copyExtent(b);
  const c = cellKeyReady(b);
  if (!ext || !c) return true;
  if (ext.cols.some((id) => KIND[id] === "row-selection")) return true;
  if (b.copies >= 0 && !(a.roundTrip.n > b.roundTrip.n && a.roundTrip.pasted)) return false;
  if (b.source === "rest") return true;
  const rg = b.ranges[c.path];
  if (rg && rg.ok && rg.hasCursor) {
    const ar = a.ranges[c.path];
    if (!ar || !ar.ok) return true;
    const before = cellMap(rg), after = cellMap(ar);
    return Object.keys(before).every((key) => !(key in after) || after[key] === before[key]);
  }
  const ac = parseCur(a.cur);
  if (!ac || ac.rowId !== c.rowId || ac.colId !== c.colId) return true;
  return a.curText === b.curText;
});

// ---------------------------------------------------------------------------
// Rules that read the bridge (passing: no known failure is left here)

/**
 * @rule A number or currency column only ever holds a number or nothing.
 * @why Text stored in a number column breaks totals, sorting and whatever
 *   reads the data next.
 * @bug 10
 *
 * Index row "A number editor stores text it cannot parse" (owner question
 * 14c): every raw value of a number or currency column the bridge reports
 * (cursor row and neighbours) is a finite number or null. Text the column
 * cannot parse is never written, by an editor or by paste.
 *
 * Narrow by design (throughput: every JSON value in a snapshot costs): the
 * bridge digest keeps full rows (`detail`, extract/debug.ts) only for the
 * cursor row and the one either side, so a bad value written elsewhere is
 * seen only while the cursor is next to it. An editor commit lands on the
 * cursor row; a paste lands from the cursor down and is seen when the
 * cursor is within a row of a pasted number cell. Widening it would put
 * every raw row in every state.
 */
export const numberColumnsHoldNumbers = always(whenBridge((d) => {
  const numeric = Object.keys(KIND).filter((id) => KIND[id] === "number" || KIND[id] === "currency");
  for (const level of d.levels || []) {
    for (const row of level.detail || []) {
      const raw = row.raw || {};
      for (const id of numeric) {
        const v = raw[id];
        if (v === undefined || v === null) continue;
        if (typeof v !== "number" || !isFinite(v)) return false;
      }
    }
  }
  return true;
}));

/**
 * @rule The grid's cursor is always on a row that is on screen, unless the
 *   level has no rows; a filter or refresh that removes its row moves it to
 *   the nearest remaining row.
 * @why A cursor on a removed row makes the arrow keys do nothing.
 * @bug 03
 *
 * The bridge's cell cursor and row cursor are on a row on screen, unless
 * their level has no rows. A filter or refresh that removes the cursor's row
 * moves the cursor to the nearest surviving row (index row 03, owner
 * question 3).
 */
export const cursorRowDisplayed = always(whenBridge((d) => {
  const i = d.interaction || {};
  const x = cur();
  for (const c of [i.cellCursor, i.rowCursor] as Array<{ path: string; rowId: string } | null>) {
    if (!c || !x.rowCounts[c.path]) continue;
    if (seqOf(x).indexOf(c.rowId) < 0) return false;
  }
  return true;
}));

/**
 * @rule In a grid set to allow no cell selection, no cell is ever shown as
 *   selected.
 * @why Shift+click must not create a selection the configuration forbids.
 * @bug 11
 *
 * Index row "Shift+click on a data cell makes a range when selectedCells is
 * none" (owner question 14d): under `CELL_EDITING_NO_SELECTION_GRID` no cell
 * is ever `in-selection`; Shift+click on a data cell acts as a plain click.
 */
export const noRangeWithoutCellSelection = always(() => {
  const x = cur();
  return x.preset !== "CELL_EDITING_NO_SELECTION_GRID" || Object.keys(x.ranges).length === 0;
});

