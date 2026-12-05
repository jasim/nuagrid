// Rules (properties/): data correctness, the right values end up stored and
// shown. Readers: extract/data.ts and extract/interaction.ts. Each rule
// compares two things the grid produced, never a value predicted from grid
// logic.
//
// - commitShowsTyped: after Enter or Tab the cell shows what the editor held.
// - dateCommitStoresShownValue: the same for a date editor (an input that
//   shows no date saves nothing).
// - escapeKeepsStored: Escape in an editor writes nothing.
// - rejectedRestoresStored: a save the server refuses reverts the cell.
// - pasteShowsPastedText / pasteAgainChangesNothing: a changed cell shows a
//   pasted field; the same paste twice changes nothing the second time.
// - displayMatchesStored: every rendered cell's text agrees with its value.
// - serverMatchesGrid: (REST, root only) quiet grid rows equal the fake
//   server's store. Its 1 s window is excused by any new server call, so a
//   mix that calls the server more often than once a second can hide a lasting
//   disagreement; settledEqualsServer (server-truth.ts) accrues quiet time
//   across calls and is the strict form. Kept as is for the specs that run it.
// - dataReaderSeesGrid: the reader sees the same editor as the grid and
//   checks some cells (a self-check of the reader).
//
// - Commit: after Enter or Tab, the cell shows the text that was typed.
// - Cancel: Escape leaves the stored value as it was; so does a save the
//   server rejects.
// - Paste: every cell a paste changes shows one of the pasted fields, and
//   pasting the same text again in the same place changes nothing
//   (pasteBounds in interaction.ts covers the cells outside).
// - Display: every rendered cell's text agrees with its stored value.
// - Server: with `source=rest`, once writes settle the grid's rows hold what
//   the fake server stores, and show every row it has.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `data` reader
// (extract/data.ts), the `ix` reader (extract/interaction.ts) for the open
// editor and cell texts, `epoch` and `lastAction`.
//
// No rule predicts a value from the grid's logic: not how a column parses
// text, not which cells a paste covers. Each compares two things the grid
// produced (the text typed and the text shown, the text shown and the value
// stored, the stored value before and after, the grid and the server), or
// two runs of the same action. The relations used are in lib/values.ts.
// Where a rule cannot know the outcome (a write already pending on the
// cell, a save rejected in the same step, a row that left the display) it
// makes no claim.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { data, type DataSnap } from "../extract/data.ts";
import { ix, type Ix } from "../extract/interaction.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { COLUMN_KIND, numberTextLabel, pasteRecords, showsText } from "../lib/values.ts";

function d(): DataSnap {
  return data.current as unknown as DataSnap;
}

function x(): Ix {
  return ix.current as unknown as Ix;
}

function lines(s: string): string[] {
  return s === "" ? [] : s.split("\n");
}

/** Enter, Tab, Shift+Tab or Escape, without other modifiers; else null. */
function editKey(a: NormalAction): "Enter" | "Tab" | "Escape" | null {
  if (a.kind === "PressKey") return a.code === 13 ? "Enter" : a.code === 9 ? "Tab" : a.code === 27 ? "Escape" : null;
  if (a.kind === "Custom" && a.name === "key:Shift+Tab") return "Tab";
  return null;
}

/**
 * A transition over consecutive states of one document whose earlier state
 * had a grid, the bridge and no uncaught error.
 */
function dataStep(check: (b: DataSnap, a: DataSnap, bx: Ix, ax: Ix, act: NormalAction) => boolean): Formula {
  return always(() => {
    const b = d();
    const bx = x();
    const e0 = epoch.current;
    return next(() => {
      if (epoch.current !== e0 || !b.ready || !b.bridge || !bx.ready || bx.crashed) return true;
      return check(b, d(), bx, x(), currentAction());
    });
  });
}

/** The open editor in `bx` as the bridge names it, with its kind: "line" (text, number, date) or "choice". */
function openEditor(b: DataSnap, bx: Ix): { key: string; colId: string; kind: "line" | "choice" } | null {
  if (bx.mode !== "cell" || bx.focusKind !== "editor" || !bx.edit || !bx.edit.open) return null;
  if (!b.editing || b.editing !== bx.edit.key) return null;
  const kind = bx.editorKind === "text" || bx.editorKind === "date" ? "line" : bx.editorKind === "combobox" ? "choice" : null;
  if (!kind) return null;
  return { key: b.editing, colId: b.editing.split("\t")[2], kind };
}

/** The stored value of the watched cell `key`, as JSON; undefined when unknown, null when its row is not displayed. */
function watched(s: DataSnap, key: string): string | null | undefined {
  return s.watch && s.watch.key === key ? s.watch.raw : undefined;
}

/** Row ids are `<path>#<kind>#<key>`; data rows only (summary rows derive their text from others). */
function isDataRow(rowId: string): boolean {
  return rowId.split("#")[1] === "data";
}

function texts(s: DataSnap, id: string): Record<string, string> | null {
  const t = s.textById[id];
  return t ? (JSON.parse(t) as Record<string, string>) : null;
}

/**
 * @rule After Enter or Tab commits a text, number or date editor, the cell
 *   shows the text that was in the editor; text a number column cannot
 *   read is not written, and the cell keeps what it showed.
 * @why A commit that saves something other than what was typed loses data
 *   silently.
 * @bug 10
 *
 * On the state after Enter, Tab or Shift+Tab closes a text, number or date
 * editor, the edited cell's text shows the editor's text from the state
 * before (`showsText`: the same text, or the same number within the
 * rounding the cell shows). In a number or currency column the editor's
 * text is judged by its hand label (`numberTextLabel`, typed-values.json),
 * not by a parser: text labelled not a number (index row 10, owner
 * question 14c) leaves the cell showing what it showed when the editor
 * opened after Tab (Enter keeps the editor open: no claim here,
 * `commitMoves` checks it); text with no label gets no claim. The stored value is held
 * to the cell's text by `displayMatchesStored`. Select and lookup editors
 * are not claimed: the reader cannot see which option they hold. A date
 * editor whose input shows no date is left to `dateCommitStoresShownValue`
 * (bug 22). No claim when the editor stays
 * open (a date picker), when the row has left the display, or on a server
 * source while an earlier write of the cell is pending or when this write
 * is rejected in the same step.
 */
export const commitShowsTyped = dataStep((b, a, bx, ax, act) => commitCheck(b, a, bx, ax, act, false));

/**
 * The rule for `commitShowsTyped` and `dateCommitStoresShownValue`.
 * `dateOnly`: check only date editors, including the case `commitShowsTyped`
 * leaves out: a date input that shows no date.
 */
function commitCheck(b: DataSnap, a: DataSnap, bx: Ix, ax: Ix, act: NormalAction, dateOnly: boolean): boolean {
  const k = editKey(act);
  if (k !== "Enter" && k !== "Tab") return true;
  const ed = openEditor(b, bx);
  if (!ed || ed.kind !== "line" || !bx.edit) return true;
  const isDate = bx.editorKind === "date";
  if (dateOnly !== isDate) return true;
  const typed = bx.editorValue ?? "";
  // A date input that shows no date is `dateCommitStoresShownValue`'s case.
  if (!dateOnly && isDate && typed === "") return true;
  if (a.editing === ed.key || !ax.edit || ax.edit.key !== ed.key || ax.edit.open) return true;
  const shown = ax.edit.textNow;
  if (shown === null) return true;
  if (lines(b.pending).indexOf(ed.key) >= 0 || lines(a.rejected).indexOf(ed.key) >= 0) return true;
  const kind = COLUMN_KIND[ed.colId] || "";
  // The source changed the cell while the editor was open (a host write,
  // owner ruling 28): a commit of the text the edit opened on writes
  // nothing, and the cell keeps the new value (`editorCommitAfterHostWrite`);
  // a refused text keeps what the cell showed before the key.
  if (bx.edit.movedUnder && showsText(kind, bx.edit.textAtOpen, typed, ed.colId)) return true;
  if (kind === "number" || kind === "currency") {
    const label = numberTextLabel(typed);
    if (label === null) return true;
    if (label === "not-number") return shown === (bx.edit.movedUnder ? bx.edit.textNow : bx.edit.textAtOpen);
  }
  // A cell showing text that is not a date opens an input showing no date,
  // and the fix of bug 22 keeps that text when the editor commits unchanged.
  const keptNonDate = typed === "" && shown === bx.edit.textAtOpen && !/^\d{4}-\d{2}-\d{2}$/.test(shown);
  if (dateOnly) return shown === typed || keptNonDate;
  return showsText(kind, shown, typed, ed.colId);
}

/**
 * @rule Enter or Tab in a date editor saves the date the editor shows, or
 *   nothing when it shows none.
 * @why A date picker that looks empty must not save text the user cannot
 *   see as the date.
 * @bug 22 (fixed in `216aa04`)
 *
 * Index row 22: typing a letter on a date cell opened the date editor with
 * that letter as its value; `<input type="date">` cannot show it, so the
 * editor looked empty, and Tab or Enter stored the letter as the date. On
 * the state after Enter, Tab or Shift+Tab closes a date editor, the cell
 * shows exactly the editor's shown value: the shown date, or nothing when
 * the input shows none. A cell showing text that is not a date opens an
 * input that shows none, and may keep that text (the fix keeps it when the
 * editor commits unchanged).
 */
export const dateCommitStoresShownValue = dataStep((b, a, bx, ax, act) => commitCheck(b, a, bx, ax, act, true));

// ---------------------------------------------------------------------------

/**
 * @rule Escape in an editor leaves the cell's stored value as it was before
 *   the edit.
 * @why Escape is the user's way out; it must not write anything.
 *
 * On the state after Escape closes a text, number, date, select or lookup
 * editor, the edited cell's stored value equals the one in the state
 * before (an open editor writes nothing until it commits). No claim while
 * an earlier write of the cell is pending on a server source, or when the
 * row has left the display.
 */
export const escapeKeepsStored = dataStep((b, a, bx, _ax, act) => {
  if (editKey(act) !== "Escape") return true;
  const ed = openEditor(b, bx);
  if (!ed || a.editing === ed.key) return true;
  const before = watched(b, ed.key);
  const after = watched(a, ed.key);
  if (before === undefined || before === null || after === undefined || after === null) return true;
  if (lines(b.pending).indexOf(ed.key) >= 0) return true;
  return after === before;
});

/**
 * @rule A save the server rejects leaves the cell holding the value it had
 *   before that edit.
 * @why A refused save that kept the typed value would show data the server
 *   never accepted.
 *
 * Server source: in the state where a cell goes from pending to rejected
 * (`data-cell-write`), its stored value is the one the reader saw in the
 * state before the write, or else the value the fake server holds for it.
 * The value before is the reader's own observation, not anything the grid
 * reports about itself. A cell's writes are the changes to it the data
 * source received (the test page's recorder, `sourceWritesSince`,
 * src/host.ts), not grid events; a stretch whose records the recorder no
 * longer holds counts as several. Checked only when the rejected write was
 * the cell's only write since it last settled (more writes leave several
 * possible values) and the row was displayed before and after. Holds
 * trivially on memory.
 */
export const rejectedRestoresStored = always(() =>
  d().rejectedNow.every((r) =>
    r.writes !== 1 || r.before === null || r.now === null || r.now === r.before || (r.server !== null && r.now === r.server),
  ),
);

/** The cells that changed between `s` and `t` on the watched rows of `s`: [rowId, colId, text after]. */
function changedCells(s: DataSnap, t: DataSnap, ids: string[]): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const id of ids) {
    if (!isDataRow(id)) continue;
    const tb = texts(s, id), ta = texts(t, id);
    if (!tb || !ta) continue;
    for (const col of Object.keys(ta)) {
      if (col in tb && tb[col] !== ta[col]) out.push([id, col, ta[col]]);
    }
  }
  return out;
}

/**
 * @rule Every cell a paste changes shows one of the pasted values.
 * @why A paste that writes something it was not given corrupts data in
 *   bulk.
 *
 * On the state after a paste, every cell of the watched rows (the cursor's
 * level from the top of its range, by row id, so rows a sort moves are
 * still found) whose text changed shows one of the pasted fields
 * (`showsText`: the same text, the same number within the rounding shown,
 * or a select or lookup entry named by label or value). The fields are the
 * hand-written records next to each paste text (`pasteRecords`), not a
 * parse of the clipboard text. Which cells the paste
 * covers is not predicted: `pasteBounds` checks the cells outside, and
 * `pasteAgainChangesNothing` that it is stable. Data rows only (a summary
 * row's text follows the rows under it). On a server source, cells pending
 * before the paste and cells rejected in the same step are not claimed.
 */
export const pasteShowsPastedText = dataStep((b, a, _bx, _ax, act) => {
  if (act.kind !== "Custom" || act.name !== "paste" || !b.win) return true;
  const recs = pasteRecords(String(act.args[0] ?? ""));
  if (!recs) return true;
  const fields: string[] = [];
  for (const rec of recs) for (const f of rec) fields.push(f);
  const pendingBefore = lines(b.pending);
  const rejectedAfter = lines(a.rejected);
  for (const [id, col, shown] of changedCells(b, a, b.win.ids)) {
    const key = b.win.path + "\t" + id + "\t" + col;
    if (pendingBefore.indexOf(key) >= 0 || rejectedAfter.indexOf(key) >= 0) continue;
    const kind = COLUMN_KIND[col] || "";
    if (!fields.some((f) => showsText(kind, shown, f, col))) return false;
  }
  return true;
});

function rangeShape(xx: Ix): string {
  const out: string[] = [];
  for (const path of Object.keys(xx.ranges).sort()) {
    const r = xx.ranges[path];
    out.push([path, r.ok, r.top, r.left, r.h, r.w].join(":"));
  }
  return out.join(",");
}

/**
 * @rule Pasting the same text again in the same place changes nothing.
 * @why A paste must land the same values every time; one that drifts, or
 *   writes differently the second time, is reading or writing the wrong
 *   cells.
 *
 * Two pastes of the same text in a row (the mix's `pasteAgain` action
 * repeats the last paste) where the first left the place unchanged: the
 * same cursor cell and cell ranges on screen, and the same watched rows in
 * the same order. Then the second paste changes no cell text and no stored
 * value on those rows. On a server source, cells pending after the first
 * paste or rejected after the second are not claimed.
 */
export const pasteAgainChangesNothing = always(() => {
  const s0 = d();
  const x0 = x();
  const e0 = epoch.current;
  return next(() => {
    const a1 = currentAction();
    if (a1.kind !== "Custom" || a1.name !== "paste") return true;
    const s1 = d();
    const x1 = x();
    return next(() => {
      const a2 = currentAction();
      if (epoch.current !== e0 || !s0.ready || !s0.bridge || !x0.ready || x0.crashed) return true;
      if (a2.kind !== "Custom" || a2.name !== "paste" || String(a2.args[0]) !== String(a1.args[0])) return true;
      if (!s0.win || !s1.win || s0.win.path !== s1.win.path || s0.win.ids.join("\n") !== s1.win.ids.join("\n")) return true;
      if (x0.cur !== x1.cur || rangeShape(x0) !== rangeShape(x1)) return true;
      const s2 = d();
      const skip = lines(s1.pending).concat(lines(s2.rejected));
      for (const [id, col] of changedCells(s1, s2, s1.win.ids)) {
        if (skip.indexOf(s1.win.path + "\t" + id + "\t" + col) < 0) return false;
      }
      for (const id of s1.win.ids) {
        if (!isDataRow(id) || !s1.rawById[id] || !s2.rawById[id]) continue;
        if (s1.rawById[id] === s2.rawById[id]) continue;
        const r1 = JSON.parse(s1.rawById[id]) as Record<string, unknown>;
        const r2 = JSON.parse(s2.rawById[id]) as Record<string, unknown>;
        for (const col of Object.keys(r2)) {
          if (JSON.stringify(r1[col]) === JSON.stringify(r2[col])) continue;
          if (skip.indexOf(s1.win.path + "\t" + id + "\t" + col) < 0) return false;
        }
      }
      return true;
    });
  });
});

/**
 * @rule Every cell on screen shows its stored value, written the way its
 *   column writes values.
 * @why The screen is the only place the user sees their data; it must
 *   never disagree with what is saved.
 *
 * Strict, in every state: for every rendered cell that is not being edited,
 * its text read back gives its stored value (bridge raw): text and ids as
 * stored, numbers and amounts within the decimals the column shows, dates
 * as stored, a select's option label, a boolean's icon, empty for nothing.
 * The relation is in lib/values.ts; the check runs page-side over every
 * rendered row (extract/data.ts).
 */
export const displayMatchesStored = always(() => d().displayBad.length === 0);

/**
 * @rule With a server, once no save or reload is in flight, the grid's
 *   rows hold the values the server stores, and with no filter and one
 *   page it shows every top-level row the server has.
 * @why An optimistic grid that drifts from the server shows data that is
 *   not saved, or hides data that is.
 *
 * REST: in a quiet state (the fake server has no call in flight and no
 * cell is pending), every data row of the root level is in the server's
 * store with equal values in every column, and, with no filter, no
 * paging and the level `ready`, every top-level stored row is displayed (a
 * failed refetch keeps the rows of the last good fetch under an error
 * band). A quiet state may disagree for a moment while a response is
 * applied; it must agree within one second unless a new server call starts
 * or the page reloads first. With nothing in flight there is nothing left
 * to wait for, and a longer bound would let the edit mix, which calls the
 * server every few seconds, hide a lasting disagreement. Holds trivially
 * on memory and without the fixture's server view.
 */
// Kept as it was for the specs that run it; the every-level, quiet-gated
// form for the phase 13 specs is `settledEqualsServer` and its siblings in
// properties/server-truth.ts.
export const serverMatchesGrid = always(() => {
  const s = d();
  if (!s.server || !s.server.quiet || s.server.bad.length === 0) return true;
  const c0 = s.server.calls;
  const e0 = epoch.current;
  return eventually(() => {
    const y = d();
    if (epoch.current !== e0 || !y.server) return true;
    return y.server.bad.length === 0 || y.server.calls !== c0;
  }).within(1, "seconds");
});


/**
 * @rule The data reader sees the grid it checks: the editor the screen
 *   shows is the one the grid reports, and rendered data rows are checked.
 * @why Without this the data rules could pass because they see nothing.
 *
 * Strict: while the screen shows an open editor that holds focus, the
 * bridge names the same cell (the commit and Escape rules match the two),
 * and while data rows are rendered, the display check covers at least one
 * cell. Passes without the bridge (or without a live runtime, which the
 * reader reports as no bridge).
 */
export const dataReaderSeesGrid = always(() => {
  const s = d();
  const xx = x();
  if (!s.ready || !s.bridge || !xx.ready || xx.crashed) return true;
  if (xx.focusKind === "editor" && xx.edit && xx.edit.open && s.editing !== xx.edit.key) return false;
  return xx.seq.indexOf("#data#") < 0 || s.displayCells > 0;
});
