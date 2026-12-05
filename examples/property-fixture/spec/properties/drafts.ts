// Rules module (properties; no actions): property rules for draft rows
// (`drafts=1`), the blank row a writable level offers for a new entry, from
// blank, through editing and saving, to a saved data row or a failed insert.
// Used by spec/drafts.ts and the drafts specs after it; the reach* builders
// feed spec/reach/drafts.ts. Reader: extract/drafts.ts. Ground truth: the
// insert log, the action ledger and the DOM; the grid's model of a draft is
// checked against them, except that a draft the grid reports moved
// (`phantomRowKeyMoved`) is followed to its new key (see "Ground truth").
// - On screen: draftsOnlyWhenEnabled (drafts only with `drafts=1`),
//   draftsOneUntouchedPerLevel / draftsOneBlankPerLevel (one untouched and
//   one blank draft per level, host-added drafts aside), draftOnEmptyLevel
//   (an empty level shows one), draftMarkMatchesSource (saving / failed
//   marks match the source).
// - Saving: draftCommitAddsOneRow (one row per save with the values entered
//   at the save), draftBlankNotSaved (the grid's own blank draft never
//   sent), draftLeftWithValueIsSent
//   (leaving a filled draft sends it), draftShowingValueNotBlank (a ready
//   level never refuses a draft showing text).
// - In flight: draftSavingUnchanged (a saving draft takes edits),
//   draftHostWriteAnswer (a write to a saving draft answers true),
//   draftHostWriteNeverThrows.
// - Failure and duplicates: draftFailedKept (a refused insert keeps the
//   draft), draftNoDuplicateRows (no row twice), draftNotBesideDataRow (no
//   draft beside a data row of its key).
//
// How the grid offers drafts (packages/grid/src/core/runtime/
// phantom-row-lifecycle.ts): a level with rows shows its draft only once the
// cursor moves past its last row, and keeps it, blank, after the cursor
// leaves; an empty writable level shows one at once. Leaving a filled draft,
// or the host's `drafts.commit`, saves it: the grid sends an insert to the
// data source; an edit to the row while the source holds it is a set queued
// behind the insert (the snapshot causal design; it was read-only before,
// bug 04); and then it becomes a data row or stays as a "failed" draft with
// its values. A committed draft is not replaced by a new blank one until
// the cursor moves past the last row again.
//
// Ground truth. The rules hold no copy of the grid's logic (such as its test
// for a blank draft). What a save did comes from the data source (the
// fixture's insert log: what the grid sent and how the source answered);
// what was entered comes from the actions (host writes and committed `name`
// edits, recorded in the reader's ledger); what the user sees comes from the
// DOM. The grid's model is what gets checked against them. One exception, a
// consistency check and not a correctness check: when a refused insert's
// key was taken by a loaded row, the grid moves the draft to a fresh key and
// says so in a `phantomRowKeyMoved` event; no fixture ledger records the new
// key, so `draftFailedKept` and `draftMarkMatchesSource` follow the grid's
// event to find the draft (extract/drafts.ts `origin`, `movedTo`); the
// insert log's own answer and the values sent are still the fixture's. See
// extract/drafts.ts.
//
// Strict rules hold in every state; transition rules compare a state with
// the next (`stepOrSame`); windowed rules allow a bad state for a bounded
// time. All pass without the debug bridge or the insert log.
import { always, eventually, next, now, type Formula } from "@antithesishq/bombadil";
import { drafts, type DraftLevel, type DraftRow, type Drafts, type Landed } from "../extract/drafts.ts";
import { colsWindowed, levelWindow, rowsWindowed, type NormalAction, same, sameEpoch, stepOrSame } from "../lib/formulas.ts";
import { failingRest, reached, slowRest } from "../lib/reach.ts";
import { isFixtureActionName } from "../lib/action-names.ts";
import { isFixtureTestId } from "../lib/control-names.ts";
import { COLUMN_KIND } from "../lib/values.ts";

const WINDOW_SECONDS = 1;

function x(): Drafts | null {
  return drafts.current as unknown as Drafts | null;
}

function pass(check: (d: Drafts) => boolean): () => boolean {
  return () => {
    const d = x();
    return d === null || check(d);
  };
}

function eachLevel(d: Drafts, check: (path: string, level: DraftLevel) => boolean): boolean {
  return Object.keys(d.levels).every((path) => check(path, d.levels[path]));
}

function eachDraft(d: Drafts, check: (path: string, row: DraftRow) => boolean): boolean {
  return eachLevel(d, (path, l) => l.drafts.every((row) => check(path, row)));
}

function draftOf(level: DraftLevel | undefined, key: string): DraftRow | null {
  if (!level) return null;
  return level.drafts.find((row) => row.k === key) ?? null;
}

function holds(d: Drafts, path: string, key: string): boolean {
  return d.pending.indexOf(path + "\n" + key) >= 0;
}

/** Equal on every column but `id`, which the data source sets, and those `skip` names. */
function sameValues(a: Record<string, unknown>, b: Record<string, unknown>, skip: (colId: string) => boolean = () => false): boolean {
  const cols = Object.keys(a).concat(Object.keys(b)).filter((c) => c !== "id" && !skip(c));
  return cols.every((c) => same(a[c] ?? null, b[c] ?? null));
}

/** Every value entered into the draft (and not changed since by other means) was sent. */
function sentWhatWasEntered(l: Landed): boolean {
  if (!l.ledger) return true;
  return Object.keys(l.ledger.expect).every((col) => l.ledger!.tainted[col] || same(l.ledger!.expect[col], l.sent[col] ?? null));
}

/**
 * Actions that may write cells: an answer from the source can arrive in the
 * same step, before the action, so the row it settled may already hold the
 * action's writes. Keys that only move, open or close an editor do not
 * write (Enter commits an editor before a draft is sent, so its value is in
 * the insert; Enter on a boolean cell is `enterMayWrite`'s).
 */
function mayWrite(a: NormalAction): boolean {
  if (a.kind === "TypeText") return true;
  if (a.kind === "PressKey") return a.code === 8 || a.code === 46 || a.code === 32 || (a.code >= 48 && a.code <= 90);
  if (a.kind === "Custom") return a.name === "paste" || a.name === "roundtrip" || a.name === "draft:set-cell" || a.name.indexOf("key:") === 0;
  if (a.kind === "Click" || a.kind === "DoubleClick") return /:(done|__row_selection)$/.test(a.testId ?? "");
  return false;
}

/**
 * Whether the action may have written column `colId` of a row after its
 * answer arrived: Enter on a boolean cell opens the boolean editor, which
 * commits the flipped value at once. Only boolean columns.
 */
function enterMayWrite(a: NormalAction, colId: string): boolean {
  return a.kind === "PressKey" && a.code === 13 && COLUMN_KIND[colId] === "boolean";
}

/** Actions that change which rows a level holds without a draft: page turns, reloads, remounts, filters. */
function reshapes(a: NormalAction): boolean {
  if (a.kind === "Reload") return true;
  if (a.kind === "Click") return isFixtureTestId(a.testId);
  if (a.kind === "Custom") return a.name === "filter" || isFixtureActionName(a.name);
  return false;
}

// ---------------------------------------------------------------------------
// Draft rows on screen

/**
 * @rule Draft rows appear only when the page turns them on.
 * @why A blank row the host did not ask for would invite entries it cannot
 *   take.
 *
 * Strict, on the DOM. Without `drafts=1` (read from the page's URL) no
 * level renders a draft row (a row whose `data-row-id` is of kind
 * `phantom`). A host `drafts.add` on such a level is `hostDraftAddShown`'s
 * case (bug 26), not this rule.
 */
export const draftsOnlyWhenEnabled = always(pass((d) => d.on || Object.keys(d.domDrafts).every((p) => d.domDrafts[p] === 0)));

/**
 * @rule A level never adds a second draft row while it shows one nothing
 *   was entered into.
 * @why The grid reuses its empty "new row" line; a second one would be an
 *   empty row nobody asked for.
 *
 * Strict. Per level, at most one draft that, as far as the actions show,
 * nothing was ever entered into (no host write, no committed edit, no
 * change to its values by any action). A draft emptied after it held a
 * value is left to `draftsOneBlankPerLevel` (bug 24). A blank draft the host
 * added is not counted: it stays beside the entry row by design (runtime
 * README, "a blank draft the host adds stays, just above the entry row").
 */
export const draftsOneUntouchedPerLevel = always(pass((d) => eachLevel(d, (_p, l) =>
  l.drafts.filter((row) => row.ledger.entered === "no" && !row.ledger.hostAdded).length <= 1,
)));

/**
 * @rule A level never shows more than one empty draft row of its own (drafts
 *   the host added aside).
 * @why Two empty "new row" lines make it unclear where a new entry goes, and
 *   one of them is left behind for good.
 *
 * Strict, on the DOM. Per level, at most one rendered draft row, not saving
 * or failed, shows no text in any cell. A draft the host added (`drafts.add`,
 * blank or filled) is not counted: under the design it is in the log from
 * the call, blank or not; the grid's own blank entry row is the one this
 * checks. (A draft holding only `false` in the
 * `done` column looks empty too.) Until the fix in `ba0a386`, a draft whose
 * insert failed, emptied with Delete (or a host write), stayed beside the
 * fresh blank draft.
 *
 * Windowed: under a declared column window only drafts with every column
 * mounted are judged. Weaker.
 *
 * @bug 24 (fixed in `ba0a386`)
 */
export const draftsOneBlankPerLevel = always(pass((d) => eachLevel(d, (p, l) =>
  l.drafts.filter((row) => !row.ledger.hostAdded && row.dom === "editing" && row.text !== null && allShown(p, row.text) && Object.keys(row.text).every((c) => row.text![c] === "")).length <= 1,
)));

/**
 * Under a declared column window, whether a draft's shown text covers every
 * column of its level: a draft is judged blank only on all its columns.
 * Always true without a column window.
 */
function allShown(path: string, text: Record<string, string>): boolean {
  if (!colsWindowed()) return true;
  const w = levelWindow(path);
  return !w || !w.cols || w.cols.every((c) => c in text);
}

/** A level on screen, ready, empty and unfiltered, that renders no draft row. */
function lacksDraft(d: Drafts, path: string): boolean {
  const l = d.levels[path];
  // A grouped level with every group collapsed shows no data rows but is
  // not empty (the grid adds its blank draft only to a level with no rows).
  return !!l && l.rendered && l.status === "ready" && l.data === 0 && l.filter === "null" && !l.grouped && !(d.domDrafts[path] > 0);
}

/**
 * @rule An empty level that can take new rows shows a draft row.
 * @why With no rows and no draft row there is nowhere to type the first
 *   entry.
 *
 * Window, on the DOM. A level on screen that the grid reports ready, with
 * no data rows and no filter, and with `drafts=1`, renders at least one
 * draft row within a second: the blank one the grid adds, or the one being
 * filled (the grid adds no second draft while a filled one is there). Only
 * the case is read from the grid; the draft row is read from the DOM. A
 * level with rows shows its draft only once the cursor moves past the last
 * row, so it is not covered here. Under a declared row window a level is on
 * screen only when its body area (below the header) is in the viewport or
 * one of its rows is mounted: a window mounts no rows of a level below it.
 */
export const draftOnEmptyLevel: Formula = always(() => {
  const d = x();
  if (!d || !d.on) return true;
  const empty = Object.keys(d.levels).filter((p) => lacksDraft(d, p));
  if (empty.length === 0) return true;
  return eventually(() => {
    const e = x();
    return !e || empty.every((p) => !lacksDraft(e, p));
  }).within(WINDOW_SECONDS, "seconds");
});

/**
 * @rule A draft row is marked "saving" exactly while the server holds its
 *   insert, and "failed" only after the server refused it.
 * @why The marks are how the user knows an entry is on its way or was not
 *   saved; a mark that disagrees with the server misleads them.
 *
 * One state of slack. For every rendered draft row, `data-row-phantom-state`
 * is "saving" if and only if the data source holds an insert for that draft
 * (the fixture's insert log), and "failed" only when the source refused the
 * draft's latest insert. The insert log sees an insert when the grid's
 * commit carrying it reaches the adapter, and the grid sends one commit at
 * a time per data source: a draft saved while a commit is out
 * (`commitsOut`) is "saving" before its insert goes out, so "saving"
 * without an insert held is allowed then. A draft the grid moved off a
 * loaded row's key keeps its state, so its inserts are the ones sent under
 * the key it had then (`origin`: the grid's own `phantomRowKeyMoved`
 * report, so for a moved draft this is a consistency check against the
 * insert log, not an independent one).
 *
 * Changed with the build (audit summary, cause 5): with one commit in
 * flight per data source a save can wait its turn. The audit's fix records
 * each save attempt when the user saves; the insert log records it when it
 * reaches the adapter instead (it wraps the adapter's calls), so this rule
 * takes the commit in flight as the wait's witness.
 */
const marksMatchSource = pass((d) => eachDraft(d, (path, row) => {
  if (row.dom === null) return true;
  const sentAs = d.origin[path + "\n" + row.k] ?? row.k;
  const id = path + "\n" + sentAs;
  const held = holds(d, path, sentAs);
  if (row.dom === "saving" ? !held && d.commitsOut === 0 : held) return false;
  return row.dom !== "failed" || d.lastInsert[id] === "refused";
}));
export const draftMarkMatchesSource: Formula = always(now(marksMatchSource).or(next(marksMatchSource)));

// ---------------------------------------------------------------------------
// Saving

/**
 * @rule Saving a draft adds exactly one data row, holding the values that
 *   were entered when it was saved, and the draft leaves.
 * @why A save that drops, doubles or changes the entry loses or corrupts the
 *   user's data.
 *
 * Transition, on the inserts the data source saved in this step:
 * - the insert carried every value entered into the draft when it was sent
 *   (host writes and committed `name` edits, unless changed since by other
 *   means). "Sent" is the insert reaching the data source's adapter in a
 *   commit (the insert log, src/insert-log.ts), with the values the grid
 *   showed when the user saved: the design queues the insert then. The
 *   ledger is read when the reader first sees the insert, and a cell
 *   written after that is not held against the rule: under the design an
 *   edit to a saving draft is a set queued behind the insert;
 * - the grid holds no draft with that key, and none is rendered;
 * - the grid holds at most one data row with the saved key, exactly one
 *   unless a filter, its level's paging (the root, with `pageSize`) or
 *   grouping may hide it, or its level's view moved at any read between the
 *   send and the answer (extract/drafts.ts `viewOf`): a new sort, filter or
 *   page, or the level closed or hidden (each a new subscription under the
 *   design, even when it comes back: an insert answered in another epoch
 *   shows nothing until a fetch includes it), or the level was saved into
 *   a view whose rows have not landed (a sort whose fetch is out or failed:
 *   the rows shown answer the query before), or other expanded rows (a
 *   display reason: a tree row may sit under a collapsed parent), and the
 *   DOM renders it as often (once, when its level is on screen);
 * - that row holds what was sent (every column but `id`), and its rendered
 *   `name` cell shows the `name` that was entered, unless the step's action
 *   may have written cells after the answer arrived (an Enter, only the
 *   boolean columns it may have flipped);
 * - on a level a save landed on, when its filter is unchanged and it was
 *   ready on both sides, and the action did not turn a page, reload, remount
 *   or filter, expand or collapse a row, the number of data rows grew by
 *   exactly the number of saves.
 *
 * Windowed: under a declared row window the saved row is rendered at most
 * once (it may sit outside the mounted rows). Weaker: a saved row that
 * should be mounted but is not goes unnoticed here; `treeBridgeAgreement`
 * and the window rules check what is mounted.
 */
export const draftCommitAddsOneRow = stepOrSame(drafts, sameEpoch((before, after, action) => {
  const b = before as unknown as Drafts | null;
  const a = after as unknown as Drafts | null;
  if (!b || !a) return true;
  const saved = a.landed.filter((l) => l.status === "saved");
  for (const l of saved) {
    if (!sentWhatWasEntered(l)) return false;
    const level = a.levels[l.path];
    const draft = draftOf(level, l.key);
    if (draft) return false;
    if (l.n > 1 || l.domN > 1) return false;
    const mayHide = !level || level.filter !== "null" || level.paged || level.grouped;
    // An insert answered in another epoch (the level's view moved since the
    // send, `reshaped`) shows nothing until a fetch holds it.
    if (l.n === 0 && !mayHide && !l.reshaped) return false;
    // Under a declared row window the saved row may be displayed but not
    // mounted (README, "Windowed rules"): rendered at most once, then.
    if (l.n === 1 && level && level.rendered && l.domN !== 1 && !(rowsWindowed() && l.domN === 0)) return false;
    if (mayWrite(action)) continue;
    // Cells written after the send are not held against the rule: an edit to
    // a saving draft is a set queued behind the insert.
    if (l.v && !sameValues(l.sent, l.v, (c) => enterMayWrite(action, c) || l.later.indexOf(c) >= 0)) return false;
    const name = l.ledger && !l.ledger.tainted.name && l.later.indexOf("name") < 0 ? l.ledger.expect.name : undefined;
    if (typeof name === "string" && l.domName !== null && l.domName !== name.trim()) return false;
  }
  if (reshapes(action)) return true;
  return Object.keys(a.levels).every((path) => {
    const lb = b.levels[path];
    const la = a.levels[path];
    // Only a level a save landed on: rows also come and go without one (a
    // host `removeRow`, a removal a latent source applies a step later).
    const saves = saved.filter((l) => l.path === path).length;
    if (saves === 0) return true;
    // A save answered in another epoch adds no row until a fetch holds it.
    if (saved.some((l) => l.path === path && l.reshaped)) return true;
    if (!lb || lb.status !== "ready" || la.status !== "ready" || lb.filter !== "null" || la.filter !== "null") return true;
    // Expanding or collapsing a group or a tree row, or regrouping, changes
    // the data rows shown.
    if (lb.grouped || la.grouped || lb.expanded !== la.expanded) return true;
    return la.data - lb.data === saves;
  });
}));

/**
 * @rule The grid's own draft row is never sent to the server while nothing
 *   was entered into it (a draft the host added may be).
 * @why Leaving the empty "new row" line must not create empty records.
 *
 * Strict, on the inserts the grid sent in this step: none is for a draft
 * that, as far as the actions show, nothing was entered into. A draft the
 * host added (`drafts.add`) is not judged: it is in the log from the call,
 * blank or not, and saving it sends it like any save (design: a host draft
 * is the host's own); the grid's own blank entry row is the one this checks.
 */
export const draftBlankNotSaved = always(pass((d) => d.sent.every((s) => s.entered !== "no" || s.hostAdded)));

/**
 * @rule Leaving a draft row that shows a value sends it to the server.
 * @why Moving off the "new row" line is how a user saves it; an entry left
 *   unsent looks saved but is lost on reload.
 *
 * Transition. When the cell cursor (from the DOM) was on a draft row whose
 * cells show some text, the row was marked "editing" (a failed draft is
 * sent again only after an edit or a host commit), and the cursor is now off
 * that row, the grid sent an insert for that draft in this step (or the
 * source still holds one, or answered one), or, with a commit out at the
 * adapter (`commitsOut`), holds the draft as saving: its insert waits its
 * turn. The row's mark says so; a row the cursor left unmounted (it went to
 * another level, out of the row window) shows no mark, and that step is not
 * judged. Not judged when the level was
 * not ready on both sides, or the action reloaded, remounted, filtered or
 * turned a page. A draft that met a commit the grid refused (a host commit
 * refused as blank or unavailable, or a leave while its level was not
 * ready) is judged too: since the fix of bug 25 a refused commit leaves it
 * savable.
 */
export const draftLeftWithValueIsSent = stepOrSame(drafts, sameEpoch((before, after, action) => {
  const b = before as unknown as Drafts | null;
  const a = after as unknown as Drafts | null;
  if (!b || !a || !b.cursorDraft || reshapes(action)) return true;
  const { path, key } = b.cursorDraft;
  if (a.cursorDraft && a.cursorDraft.path === path && a.cursorDraft.key === key) return true;
  const lb = b.levels[path];
  const la = a.levels[path];
  if (!lb || !la || lb.status !== "ready" || la.status !== "ready") return true;
  const row = draftOf(lb, key);
  if (!row || row.text === null || row.dom !== "editing" || holds(b, path, key)) return true;
  // An editor open on the row whose commit shows nothing (`commitsEmpty`):
  // that column is about to show nothing as the cursor leaves.
  const ed = b.editor && b.editor.path === path && b.editor.key === key && b.editor.commitsEmpty === true ? b.editor.col : null;
  if (Object.keys(row.text).every((c) => c === ed || row.text![c] === "")) return true;
  if (holds(a, path, key) || a.sent.some((x) => x.path === path && x.key === key) || a.landed.some((l) => l.path === path && l.key === key)) return true;
  // One commit at a time per data source: with a commit out, the save waits
  // its turn, shown as saving (changed with the build, audit summary cause 5).
  // A row the cursor left unmounted (another level, out of the row window)
  // shows no mark; the rules don't read the grid's model of a draft, so
  // that step is not judged.
  const left = draftOf(la, key);
  if (a.commitsOut > 0 && left && left.dom === null) return true;
  return a.commitsOut > 0 && left?.dom === "saving";
}));

/**
 * @rule A ready level never refuses to save a draft row that shows a value.
 * @why The user sees an entry in the row; a save the grid throws away, as
 *   "blank" or "unavailable", loses it without telling them why.
 *
 * Strict, on the host commits (`drafts.commit`) the grid itself refused in
 * this step (a commit whose insert the insert log saw land in the step
 * reached the data source: refused there it is a failed save, checked by
 * `draftFailedKept`; saved there it is `draftEventsMatchInsert`'s case):
 * none was for a draft whose row shows text, in a level that was ready
 * when the commit was called (as the command recorded it) and is ready
 * now. Until the fix in `ba0a386`,
 * once a commit of a draft was refused (it was blank, or its level was
 * refreshing), every later commit of it was refused with that same reason,
 * and the save on leave too.
 *
 * @bug 25 (fixed in `ba0a386`)
 */
export const draftShowingValueNotBlank = always(pass((d) => d.refusedShowingValue.length === 0));

/**
 * @rule While the server holds a draft's insert, the draft takes edits: it
 *   shows every value entered into it.
 * @why Under the snapshot causal design an edit to a saving draft is a set
 *   queued behind its insert and shown at once; the saved row ends with it.
 *   An edit dropped or undone while the insert is out would be lost.
 *
 * Strict. For each draft whose insert the data source holds, every column
 * the actions entered a known value into (the ledger's `expect`, host
 * writes and committed `name` edits, not `tainted`) holds that value in the
 * grid. That the saved row ends with it is `draftCommitAddsOneRow`'s
 * (`later`).
 *
 * Changed with the build (audit summary, cause 1): this rule used to claim
 * that a saving draft does not change (bug 04, when a saving draft was
 * read-only). `draftSavingNoEditor`, which claimed no editor opens on a
 * saving draft, is gone for the same reason.
 */
export const draftSavingUnchanged = always(pass((d) => eachDraft(d, (path, row) => {
  if (!holds(d, path, row.k)) return true;
  const { expect, tainted } = row.ledger;
  return Object.keys(expect).every((c) => tainted[c] === true || same(row.v[c] ?? null, expect[c] ?? null));
})));

/**
 * @rule A host write into a draft is made, whatever its save is doing.
 * @why The host's draft calls are the user's: a write into a saving draft is
 *   a set queued behind its insert, so the host must hear `true`.
 *
 * Strict, on the `draft:set-cell` actions of this step, whatever the
 * draft's level was doing (a write while it refreshes, or after a failed
 * refresh, is made as typing is: bug 23): `drafts.setCell` answered `true`.
 *
 * Changed with the build (audit summary, cause 1): it used to answer
 * `false` while the data source held an insert for the draft (bug 04).
 */
export const draftHostWriteAnswer = always(pass((d) => d.hostWrites.every((w) => w.result === "true")));

/**
 * @rule A host write into a draft never throws, whatever its level is
 *   doing.
 * @why The grid documents one reason for `drafts.setCell` to throw, a draft
 *   that does not exist; a host saving a form into the draft row while the
 *   level refetches would otherwise crash, although the user can still type
 *   into that draft.
 *
 * Strict, on the `draft:set-cell` actions of this step: no answer is a
 * thrown error. Until the fix in `ba0a386`, while the level was refreshing
 * (or after a failed refresh) `drafts.setCell` threw "drafts are
 * unavailable while path ... is refreshing", although typing into the same
 * draft wrote it.
 *
 * @bug 23 (fixed in `ba0a386`)
 */
export const draftHostWriteNeverThrows = always(pass((d) => d.hostWrites.every((w) => w.result.indexOf("threw") !== 0)));

/**
 * @rule A refused insert keeps the draft, with the values that were sent,
 *   marked as failed, and adds no row.
 * @why The user must see that the entry was not saved and be able to fix it
 *   and try again without typing it all again.
 *
 * Strict, on the inserts the data source refused in this step: the grid
 * still holds the draft, and the grid holds, and the DOM renders, no data
 * row with its key. A loaded row may hold that key when the server stored
 * the insert it reported refused; the grid then holds the draft under the
 * fresh key it moved it to (`movedTo`, the grid's `phantomRowKeyMoved`), and
 * the row is the server's, not one this insert added. While the row is
 * marked "failed" it holds every value the insert carried (`id` aside),
 * but the columns entered since the send (`later`): an edit to a refused
 * draft edits the insert's row, and the insert stays refused until it is
 * saved again (snapshot causal design, `edit.draft`; `draftMarkMatchesSource`
 * covers the mark).
 */
export const draftFailedKept = always(pass((d) => d.landed.every((l) => {
  if (l.status !== "refused") return true;
  const level = d.levels[l.path];
  if (!level) return true;
  const draft = draftOf(level, l.movedTo ?? l.key);
  if (!draft) return false;
  if (l.movedTo === null && (l.n !== 0 || l.domN > 0)) return false;
  return draft.dom !== "failed" || sameValues(l.sent, draft.v, (c) => l.later.indexOf(c) >= 0);
})));

// ---------------------------------------------------------------------------
// Duplicates

/**
 * @rule No data row appears twice.
 * @why A duplicate row looks like a second record and invites the user to
 *   delete or edit the wrong one.
 *
 * Strict. Per level, the grid holds no data row key twice and the DOM
 * renders no data row id twice.
 */
export const draftNoDuplicateRows = always(pass((d) =>
  d.dupData.length === 0 && eachLevel(d, (_p, l) => l.dupDom.length === 0),
));

/**
 * @rule A draft is never held beside a data row of its key.
 * @why The draft and the row look like two records of one key, and the
 *   draft's save is refused or was never sent. Catches R9 (bug 30, fixed: a
 *   new draft took a saved row's key), R4 (bug 32, fixed: a draft reported
 *   failed beside the row a refetch brought; bug 46, fixed: a saving draft
 *   beside its own row, brought by a refetch answered before the insert's
 *   answer), bug 39 (fixed: a draft made with a loaded row's key) and bug 40
 *   (fixed: a row created or fetched with a draft's key).
 *
 * Strict. Per level, no key is held both as a data row and as a draft,
 * whether or not the draft's insert is pending. Each `draftAndData` entry is
 * "path#key".
 */
export const draftNotBesideDataRow = always(pass((d) =>
  d.draftAndData.length === 0,
));

// ---------------------------------------------------------------------------
// Evidence (spec/reach/drafts.ts; see lib/reach.ts)

function drafted(expected: (q: Record<string, string>) => boolean): (q: Record<string, string>) => boolean {
  return (q) => q.drafts === "1" && expected(q);
}

/**
 * `draftSavingUnchanged` met a draft whose insert the source held in two
 * consecutive states, and one with the cell cursor on its row (where a key
 * or a click opens an editor on it).
 */
export function reachDraftSaving(): Formula {
  return reached(drafted(slowRest), () => {
    const b = x();
    if (!b || b.pending.length === 0) return false;
    const held = b.pending.slice();
  return next(() => {
      const a = x();
      return !!a && held.some((id) => a.pending.indexOf(id) >= 0);
    });
  }).and(reached(drafted(slowRest), () => {
    const d = x();
    const c = d && d.cursorDraft;
  return !!d && !!c && holds(d, c.path, c.key);
  }));
}

/** `draftHostWriteAnswer` met a host write into a draft whose insert the source held. */
export function reachDraftHostWritePending(): Formula {
  return reached(drafted(slowRest), () => {
    const d = x();
  return !!d && d.hostWrites.some((w) => w.level === "ready" && w.pending);
  });
}

/**
 * `draftFailedKept` met an insert the source refused, and the failed half of
 * `draftMarkMatchesSource` a rendered row marked "failed".
 */
export function reachDraftFailed(): Formula {
  return reached(drafted(failingRest), () => {
    const d = x();
  return !!d && d.landed.some((l) => l.status === "refused");
  }).and(reached(drafted(failingRest), () => {
    const d = x();
  return !!d && Object.keys(d.levels).some((p) => d.levels[p].drafts.some((r) => r.dom === "failed"));
  }));
}

/** `draftOnEmptyLevel` met an empty level on screen (`shape=nested` or `shape=empty`). */
export function reachDraftEmptyLevel(): Formula {
  return reached(drafted((q) => q.shape === "nested" || q.shape === "empty"), () => {
    const d = x();
  return !!d && Object.keys(d.levels).some((p) => {
      const l = d.levels[p];
      return l.rendered && l.status === "ready" && l.data === 0 && l.filter === "null";
    });
  });
}
