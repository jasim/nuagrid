// Rules for the values the grid stores in its typed columns: the select
// column `color`, the boolean `done`, the date `due` and, with
// `columns=extended` (shared/extended-columns.json), the foreign-key column
// `owner` and the static lookup column `status`.
//
// - Stored values: a choice column holds one of its entries' values or
//   nothing, never free text; a boolean holds a boolean; a date holds a real
//   calendar date.
// - Paste (index row 12, owner question 14f): text naming an entry by label
//   or value stores it; a disabled entry, a label two entries share and
//   text that names no entry leave the cell unchanged while the rest of the
//   paste is written, and nothing outside the pasted block changes. A
//   foreign-key column matches only entries already loaded (owner question
//   23). A date or boolean column stores what it can read and leaves other
//   text alone (owner question 14c).
// - Copy then paste back leaves every choice, boolean and date unchanged.
// - Toggling a boolean flips exactly that cell.
// - The select and lookup editors (index row 15, owner question 4): Tab
//   commits the highlighted option, else the starting value; Enter with no
//   option highlighted does nothing; Escape keeps the value. The pointer
//   never highlights an option (a hover is never a choice), so the highlight
//   is the choice.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads `colx`
// (extract/column-types.ts), `ix` (extract/interaction.ts), `epoch` and
// `lastAction`. The rules read stored values through the debug bridge and
// pass when it is absent. Value rules that depend on writes run on the
// memory source only (a REST write can be rejected and revert).
//
// What a pasted field must do is not computed here: the paste texts are a
// fixed list, and lib/column-texts.json says by hand, per column, which
// value each one must store and which must leave the cell alone. A rule
// that worked it out from the text would be a second copy of the grid's
// parsers, and would agree with them when both are wrong.
import { always, next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { ix, type Ix } from "../extract/interaction.ts";
import { colx, type Colx } from "../extract/column-types.ts";
import { currentAction, levelWindow, pathOfRowId, rowsWindowed, type NormalAction } from "../lib/formulas.ts";
import { WIDE_COLUMNS, plainRecords } from "../lib/values.ts";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import texts from "../lib/column-texts.json";

// ---------------------------------------------------------------------------
// Helpers (Boa side)

function cx(): Colx {
  return colx.current as unknown as Colx;
}

function cur(): Ix {
  return ix.current as unknown as Ix;
}

type Entry = { value: unknown; label: string; disabled?: boolean };

const KIND: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const c of columnsJson.levels.items.columns) out[c.id] = c.kind;
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
})();

const ENTRIES: Record<string, Entry[]> = (() => {
  const out: Record<string, Entry[]> = {};
  for (const id of Object.keys(KIND)) {
    if (KIND[id] === "select") out[id] = columnsJson.selectOptions;
  }
  const e = extendedJson.entries as Record<string, Entry[]>;
  for (const id of Object.keys(e)) out[id] = e[id];
  return out;
})();

type Change = { path: string; rowId: string; colId: string; before: string; after: string };

function changesOf(x: Colx): Change[] {
  if (!x.changes) return [];
  return x.changes.split("\n").map((l) => {
    const f = l.split("\t");
    return { path: f[0], rowId: f[1], colId: f[2], before: f[3], after: f[4] };
  });
}

function changeAt(x: Colx, rowId: string, colId: string): Change | null {
  for (const c of changesOf(x)) if (c.rowId === rowId && c.colId === colId) return c;
  return null;
}

type Coord = { path: string; rowId: string; colId: string; status: string };

function parseCur(s: string | null): Coord | null {
  if (!s) return null;
  const f = s.split("\t");
  return { path: f[0], rowId: f[1], colId: f[2], status: f[3] };
}

function rowKind(rowId: string): string {
  return rowId.split("#")[1] || "";
}

/** A cell-grid key on the focused cursor cell, no editor open. */
function cellKeyReady(b: Ix): Coord | null {
  if (b.mode !== "cell" || b.focusKind !== "grid" || !b.focusOk) return null;
  const c = parseCur(b.cur);
  return c && c.status === "focus" ? c : null;
}

/**
 * The rows a commit on cell `c` may write: `c`'s own, or any row of its
 * column (null) when a one-column range holds the cursor: the grid writes a
 * commit to every cell of such a range, as Delete clears them (owner
 * question 14e). The range digest lists only the rows in the DOM, so a range
 * longer than the window cannot be listed.
 */
function commitRows(b: Ix, c: Coord): string[] | null {
  const rg = b.ranges[c.path];
  return rg && rg.ok && rg.hasCursor && rg.w === 1 ? null : [c.rowId];
}

function rowAllowed(rows: string[] | null, rowId: string): boolean {
  return rows === null || rows.indexOf(rowId) >= 0;
}

/** An open select or lookup editor in a cell grid: its cell. */
function comboboxCell(b: Ix, x: Colx): Coord | null {
  if (b.mode !== "cell" || b.focusKind !== "editor" || b.editorKind !== "combobox" || !b.edit || !b.edit.open || !x.combo.open) return null;
  const f = b.edit.key.split("\t");
  return { path: f[0], rowId: f[1], colId: f[2], status: "editing" };
}

/**
 * A transition over consecutive states of one document whose earlier state
 * had a grid, the bridge and no uncaught error.
 */
function step(check: (b: Ix, a: Ix, bx: Colx, ax: Colx, act: NormalAction) => boolean | Formula): Formula {
  return always(() => {
    const b = cur();
    const bx = cx();
    const e0 = epoch.current;
    return next(() => {
      if (epoch.current !== e0 || !b.ready || b.crashed || !bx.bridge) return true;
      const ax = cx();
      if (!ax.bridge) return true;
      return check(b, cur(), bx, ax, currentAction());
    });
  });
}

/** The key a `PressKey` or `key:<chord>` action sent. */
function keyName(a: NormalAction): string | null {
  if (a.kind === "PressKey") {
    const names: Record<number, string> = { 8: "Backspace", 9: "Tab", 13: "Enter", 27: "Escape", 32: "Space" };
    if (names[a.code]) return names[a.code];
    if ((a.code >= 65 && a.code <= 90) || (a.code >= 48 && a.code <= 57)) return "char";
    return "other";
  }
  if (a.kind === "Custom" && a.name.indexOf("key:") === 0) return a.name.slice(4);
  return null;
}

/** JSON text of each value the entries with this label could store; [] if none. */
function valuesForLabel(colId: string, label: string | null): string[] {
  if (label === null) return [];
  return (ENTRIES[colId] || []).filter((e) => !e.disabled && e.label === label).map((e) => JSON.stringify(e.value));
}

type ColumnOutcomes = { values: Record<string, unknown>; unchecked?: string[]; needsLoad?: string[] };

const OUTCOMES = texts.pasteOutcomes as unknown as Record<string, ColumnOutcomes>;

/** Every field of the fixed paste texts. */
const PASTE_FIELDS: string[] = (() => {
  const out: string[] = [];
  for (const t of texts.paste) for (const line of t.split("\n")) for (const f of line.split("\t")) if (out.indexOf(f) < 0) out.push(f);
  return out;
})();

/**
 * What a pasted field must do to a cell of `colId`, from the hand-written
 * table in lib/column-texts.json: null when the table says nothing (another
 * spec's paste text, a field with no ruling, a column it does not cover);
 * else the JSON of the value the cell must hold, or `keep`. `may` when the
 * cell may also stay unchanged: an owner name pasted before the owner
 * search has loaded (owner question 23).
 */
function pasteOutcome(colId: string, field: string, ownersLoaded: boolean | null): { keep: boolean; value: string; may: boolean } | null {
  const o = colId.charAt(0) === "_" ? undefined : OUTCOMES[colId];
  if (!o) return null;
  if (Object.prototype.hasOwnProperty.call(o.values, field)) {
    const may = (o.needsLoad || []).indexOf(field) >= 0 && ownersLoaded !== true;
    return { keep: false, value: JSON.stringify(o.values[field]), may };
  }
  if ((o.unchecked || []).indexOf(field) >= 0 || PASTE_FIELDS.indexOf(field) < 0) return null;
  return { keep: true, value: "", may: false };
}

type Landing = { rowId: string; colId: string; field: string; before: string };

/**
 * The cells a paste block lands on, when the paste is anchored at the cursor
 * cell (no range), in tabular presentation, memory source, and every row the
 * block covers is a data row, and the text holds no quote; else null.
 * Fields beyond the last row or column are dropped.
 */
function pasteLandings(b: Ix, bx: Colx, act: NormalAction): Landing[] | null {
  if (act.kind !== "Custom" || act.name !== "paste") return null;
  const c = cellKeyReady(b);
  if (!c || b.source !== "memory" || b.presentation !== "tabular" || b.pending !== "") return null;
  const rg = b.ranges[c.path];
  if (rg && rg.ok && rg.hasCursor && (rg.h > 1 || rg.w > 1)) return null;
  if (!bx.win || bx.win.path !== c.path) return null;
  const rows = bx.win.rows.split("\n").map((l) => {
    const i = l.indexOf("\t");
    return { id: l.slice(0, i), values: JSON.parse(l.slice(i + 1)) as Record<string, unknown> | null };
  });
  if (!rows.length || rows[0].id !== c.rowId) return null;
  const block = plainRecords(String(act.args[0] ?? ""));
  if (!block || block.length > rows.length) return null;
  const dom = (b.schemaCols[c.path] || "").split(",");
  const left = dom.indexOf(c.colId);
  if (left < 0) return null;
  const out: Landing[] = [];
  for (let i = 0; i < block.length; i++) {
    const row = rows[i];
    if (rowKind(row.id) !== "data" || !row.values) return null;
    for (let j = 0; j < block[i].length; j++) {
      const colId = dom[left + j];
      if (colId === undefined || !(colId in row.values)) continue;
      out.push({ rowId: row.id, colId, field: block[i][j], before: JSON.stringify(row.values[colId]) });
    }
  }
  return out;
}

/**
 * The JSON of a cell's value in the state before an action, when the cell
 * is in the cursor row (the extractor's window starts at the cursor row);
 * else null.
 */
function cursorRowValue(bx: Colx, path: string, rowId: string, colId: string): string | null {
  if (!bx.win || bx.win.path !== path) return null;
  const first = bx.win.rows.split("\n")[0];
  const i = first.indexOf("\t");
  if (first.slice(0, i) !== rowId) return null;
  const values = JSON.parse(first.slice(i + 1)) as Record<string, unknown> | null;
  if (!values || !(colId in values)) return null;
  return JSON.stringify(values[colId] ?? null);
}

/** The value a pasted cell holds after the paste, or null when its row has left the page. */
function afterValue(a: Ix, ax: Colx, l: Landing): string | null {
  // Under a declared row window a row may be displayed but not mounted: the
  // bridge's displayed order says whether it is still on the page.
  const lw = rowsWindowed() ? levelWindow(pathOfRowId(l.rowId)) : null;
  const shown = lw ? lw.ids : a.seq.split("\n");
  if (shown.indexOf(l.rowId) < 0) return null;
  const ch = changeAt(ax, l.rowId, l.colId);
  return ch ? ch.after : l.before;
}

// ---------------------------------------------------------------------------
// Stored values

/**
 * @rule A select, lookup or foreign-key cell only ever holds the value of
 *   one of its entries, or nothing. It never holds free text.
 * @why A choice column whose value names no entry shows a raw id or a
 *   string the app's backend rejects, and the next reader cannot resolve it.
 * @bug 12
 *
 * Every stored value of `color`, `owner` and `status` (all rows the bridge
 * reports, every level) is the value of an entry of that column, disabled
 * entries included (rows may hold archived entries), or null. Typing a
 * search into the editor and committing, or pasting text, never stores the
 * text itself.
 */
export const choiceHoldsEntry = always(() => cx().badChoice.length === 0);

/**
 * @rule A boolean cell only ever holds true, false or nothing.
 * @why Anything else is neither ticked nor unticked, and filters and totals
 *   that read it go wrong.
 *
 * Every stored value of `done` is true, false or null.
 */
export const booleanHoldsBoolean = always(() => cx().badBoolean.length === 0);

/**
 * @rule A date cell only ever holds a real calendar date, or nothing.
 * @why An invalid date stored as text breaks sorting, date arithmetic and
 *   whatever reads the data next.
 * @bug 17 (fixed in `216aa04`)
 *
 * Every stored value of `due` is a string "YYYY-MM-DD" naming a real date
 * (no 30 February, no month 13) or null. Text that is not a date is never
 * written, by the editor or by paste (owner question 14c: text a column
 * cannot parse is never written). A paste wrote any text until the parser
 * change in `216aa04` (index row 17).
 */
export const dateHoldsCalendarDate = always(() => cx().badDate.length === 0);

// ---------------------------------------------------------------------------
// Paste

/** Each landed field of the given kinds against the outcome table. */
function pasteFollowsTable(kinds: string[]): Formula {
  return step((b, a, bx, ax, act) => {
    const landings = pasteLandings(b, bx, act);
    if (!landings) return true;
    for (const l of landings) {
      if (kinds.indexOf(KIND[l.colId]) < 0) continue;
      const now = afterValue(a, ax, l);
      if (now === null) continue;
      const want = pasteOutcome(l.colId, l.field, bx.ownersLoaded);
      if (!want) continue;
      if (want.keep) {
        if (now !== l.before) return false;
      } else if (now !== want.value && !(want.may && now === l.before)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * @rule Pasting into select and lookup cells stores the entry the text
 *   names, by label or by value; a disabled entry, a label two entries
 *   share, or text that names no entry leaves the cell unchanged, and the
 *   rest of the paste is still written.
 * @why A paste must never pick an entry the user cannot choose, or guess
 *   between two, and one bad field must not throw away the others.
 * @bug 12
 *
 * A paste of one of the fixed texts in lib/column-texts.json, anchored at
 * the cursor cell (no range, memory source, tabular, every covered row a
 * data row): each field landing on `color`, `owner` or `status` does what
 * that file's `pasteOutcomes` table says, written by hand from the
 * fixture's entries: store the named entry's value, or leave the cell
 * unchanged. An owner name pasted before the fixture's owner search has
 * loaded may leave the cell unchanged (owner question 23); owner ids match
 * at once. Rows a paste moves off the page (a filter) are not checked.
 */
export const pasteMatchesChoices = pasteFollowsTable(["select", "lookupValue", "foreignKey"]);

/**
 * @rule A paste writes only the cells its block covers.
 * @why A paste that also changes a cell next to its block corrupts data
 *   the user never touched.
 * @bug 12
 *
 * Same paste conditions as `pasteMatchesChoices`, any paste text. Every
 * select, lookup, foreign-key, boolean and date value that changes is in a
 * cell the block covers: from the cursor cell, one row per line and one
 * column per field to the right, in the order the columns are shown.
 */
export const pasteWritesOnlyItsBlock = step((b, _a, bx, ax, act) => {
  const landings = pasteLandings(b, bx, act);
  if (!landings) return true;
  const list = changesOf(ax);
  if (ax.changeCount > list.length) return false;
  for (const ch of list) {
    if (!landings.some((l) => l.rowId === ch.rowId && l.colId === ch.colId)) return false;
  }
  return true;
});

/**
 * @rule Pasting text that is not a date into a date cell leaves it
 *   unchanged; a date is stored as pasted.
 * @why A paste must not turn a date column into free text.
 * @bug 17 (fixed in `216aa04`)
 *
 * Same paste conditions as `pasteMatchesChoices`. A field landing on `due`
 * does what the `pasteOutcomes` table says: the real dates in the paste
 * list are stored as pasted; every other text (`tomorrow`, `2026-02-30`,
 * `2026-13-01`, an entry name) leaves the cell unchanged (owner question
 * 14c). The date preset's parser accepted any text until the parser change
 * in `216aa04` (index row 17).
 */
export const pasteSkipsInvalidDates = pasteFollowsTable(["date"]);

/**
 * @rule Pasting text that is neither a yes nor a no word into a boolean
 *   cell leaves it unchanged.
 * @why "maybe" or a name pasted into a Done column must not tick it.
 * @bug 18 (fixed in `216aa04`)
 *
 * Same paste conditions as `pasteMatchesChoices`. A field landing on `done`
 * does what the `pasteOutcomes` table says: `true` and `false` (the text
 * copy writes) store those values; `maybe`, an entry name or a date leaves
 * the cell unchanged (owner question 14c). Other yes and no words are not
 * checked. The boolean parser read any other non-empty text as true until
 * the parser change in `216aa04` (index row 18).
 */
export const pasteSkipsUnreadableBooleans = pasteFollowsTable(["boolean"]);

/**
 * @rule Copying cells and pasting the copy back on the same place leaves
 *   every select, lookup, foreign-key, boolean and date value unchanged.
 * @why Moving data through the clipboard must not change it, whatever type
 *   of column it is in.
 * @bug 12
 *
 * After `roundtrip` (copy, then paste the copied text on the same place;
 * memory source), no stored value of `color`, `owner`, `status`, `done` or
 * `due` changed, a cleared boolean included (empty text pastes as null
 * since the fix of index row 18). Complements `roundTripUnchanged`, which
 * compares the cells' text.
 */
export const roundTripKeepsValues = step((b, _a, _bx, ax, act) => {
  if (act.kind !== "Custom" || act.name !== "roundtrip" || b.source !== "memory" || b.pending !== "") return true;
  return changesOf(ax).length === 0 && ax.changeCount === 0;
});

// ---------------------------------------------------------------------------
// Boolean toggle

/**
 * @rule Toggling a boolean cell, by Space, Enter, typing a letter or a
 *   double click, flips that cell and changes no other value, except the
 *   other cells of a one-column range it is in, which get the same value.
 * @why A tick must land on the row the user is on, once.
 *
 * Memory source, cell grid, a data row. A key on the focused `done` cell
 * (Space, Enter, a letter or digit), or a double click on a `done` cell
 * with no editor open that is still under the click point afterwards (a
 * click can move rows: the footer of the level the cursor leaves hides):
 * in the next state that cell, the one the key was on or the one the click
 * aimed at, holds the opposite of what it held
 * before the action (nothing counts as false), and no other tracked value
 * changed, but for the cells of a one-column range holding the cursor,
 * which take the same value (the grid writes a commit to every cell of
 * such a range, as Delete clears them: owner question 14e).
 */
export const booleanToggleFlipsOneCell = step((b, _a, bx, ax, act) => {
  if (b.source !== "memory" || b.mode !== "cell" || b.pending !== "") return true;
  let target: { path: string; rowId: string; colId: string; before: string } | null = null;
  let rows: string[] | null = null;
  const k = keyName(act);
  if (k === "Space" || k === "Enter" || k === "char") {
    const c = cellKeyReady(b);
    if (!c || KIND[c.colId] !== "boolean") return true;
    const before = cursorRowValue(bx, c.path, c.rowId, c.colId);
    if (before === null) return true;
    target = { path: c.path, rowId: c.rowId, colId: c.colId, before };
    // A commit on a one-column range writes the same value to every
    // selected cell (the grid's rule, as for Delete: owner question 14e).
    rows = commitRows(b, c);
  } else if (act.kind === "DoubleClick" && b.focusKind === "grid") {
    // The cell the click aimed at, by its point, and its value then.
    for (const line of bx.doneTargets) {
      const f = line.split("\t");
      if (Number(f[0]) === act.x && Number(f[1]) === act.y) target = { path: f[2], rowId: f[3], colId: f[4], before: f[5] };
    }
    if (!target) return true;
    // The first click can move the rows (it hides the footer of the level
    // the cursor leaves), so the double click lands elsewhere: no claim
    // unless the cell is still where the click aimed.
    const t0 = target;
    const still = ax.doneTargets.some((line) => {
      const f = line.split("\t");
      return Number(f[0]) === act.x && Number(f[1]) === act.y && f[3] === t0.rowId;
    });
    if (!still) return true;
    rows = [target.rowId];
  } else {
    return true;
  }
  const t = target;
  if (rowKind(t.rowId) !== "data") return true;
  const flipped = t.before === "true" ? "false" : "true";
  const list = changesOf(ax);
  // The change list is capped; past the cap (a long range) only the listed
  // changes can be checked.
  const truncated = ax.changeCount > list.length;
  if (truncated && rows !== null) return false;
  const own = list.filter((ch) => ch.rowId === t.rowId && ch.colId === t.colId)[0];
  if (!own && !truncated) return false;
  return list.every((ch) => ch.colId === t.colId && rowAllowed(rows, ch.rowId) && ch.after === flipped);
});

// ---------------------------------------------------------------------------
// Select and lookup editors (bug 15)

/**
 * A commit in a combobox editor on cell `c`: the cell holds one of
 * `chosen` (the JSON values of the highlighted option's label; two entries
 * may share it), or, with none chosen, keeps `before`. Other changes only
 * in the cells of a one-column range holding the cursor, with a chosen
 * value.
 */
function commitHolds(b: Ix, ax: Colx, c: Coord, before: string, chosen: string[]): boolean {
  const rows = commitRows(b, c);
  const list = changesOf(ax);
  const truncated = ax.changeCount > list.length;
  if (truncated && rows !== null) return false;
  for (const ch of list) {
    if (!rowAllowed(rows, ch.rowId) || ch.colId !== c.colId) return false;
    if (chosen.indexOf(ch.after) < 0) return false;
  }
  const own = changeAt(ax, c.rowId, c.colId);
  if (!own && truncated) return true;
  const now = own ? own.after : before;
  return chosen.length === 0 ? now === before : chosen.indexOf(now) >= 0;
}

/** The highlighted option's values, [] when none or it is disabled. */
function chosenValues(bx: Colx, colId: string): string[] {
  return bx.combo.label === null || bx.combo.disabled ? [] : valuesForLabel(colId, bx.combo.label);
}

/**
 * @rule Tab or Shift+Tab in a select or lookup editor stores the
 *   highlighted option, or keeps the starting value when none is
 *   highlighted; never a disabled option, never the typed search text.
 * @why Tab is how users accept a choice and move on; it must store what
 *   they picked and nothing else.
 * @bug 15
 *
 * Memory source. With a combobox editor open on a cell, Tab or Shift+Tab
 * leaves that cell holding the value of an enabled entry whose label is
 * the highlighted option (two entries may share it). When no option is
 * highlighted, or the highlighted one is disabled, the cell keeps its
 * value. The pointer never highlights an option (a hover is never a
 * choice: owner ruling), so the highlight is always the keyboard's or the
 * search's. No other tracked value changes, but for the cells of a
 * one-column range holding the cursor, which may take the same value.
 */
export const comboboxTabCommitsChoice = step((b, _a, bx, ax, act) => {
  const k = keyName(act);
  if (k !== "Tab" && k !== "Shift+Tab") return true;
  const c = comboboxCell(b, bx);
  if (!c || b.source !== "memory" || b.pending !== "") return true;
  const before = cursorRowValue(bx, c.path, c.rowId, c.colId);
  if (before === null) return true;
  return commitHolds(b, ax, c, before, chosenValues(bx, c.colId));
});

/**
 * @rule Enter in a select or lookup editor with no option highlighted does
 *   nothing; with an option highlighted it stores that option.
 * @why Enter must not commit an empty search by accident, and must commit
 *   the option the user moved to.
 * @bug 15
 *
 * Memory source. With a combobox editor open and no option highlighted,
 * Enter leaves the editor open on the same cell and changes no value (the
 * owner's ruling: Enter with no choice does nothing). With an enabled
 * option highlighted, the cell holds that option's value; with a disabled
 * one highlighted, it keeps its value.
 */
export const comboboxEnterNeedsChoice = step((b, a, bx, ax, act) => {
  if (keyName(act) !== "Enter") return true;
  const c = comboboxCell(b, bx);
  if (!c || b.source !== "memory" || b.pending !== "") return true;
  if (bx.combo.label === null) {
    if (changesOf(ax).length) return false;
    return !!a.edit && a.edit.open && a.edit.key === b.edit!.key;
  }
  const before = cursorRowValue(bx, c.path, c.rowId, c.colId);
  if (before === null) return true;
  return commitHolds(b, ax, c, before, chosenValues(bx, c.colId));
});

/**
 * @rule Escape in a select or lookup editor closes it and keeps the cell's
 *   value.
 * @why Escape must undo a choice the user did not mean to make.
 * @bug 15
 *
 * Memory source. With a combobox editor open, Escape closes it and no
 * stored value changes.
 */
export const comboboxEscapeKeepsValue = step((b, a, bx, ax, act) => {
  if (keyName(act) !== "Escape") return true;
  const c = comboboxCell(b, bx);
  if (!c || b.source !== "memory" || b.pending !== "") return true;
  if (ax.changeCount !== 0) return false;
  return !(a.edit && a.edit.open && a.edit.key === b.edit!.key);
});
