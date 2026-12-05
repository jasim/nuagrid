// Reader for the draft-row lifecycle rules (properties/drafts.ts).
//
// The rules must not check the grid against itself, so this reader gathers
// four kinds of fact that do not come from the grid's own model of a draft:
//
// - The data source's side of every save (`window.__nuagridFixtureInserts`,
//   src/insert-log.ts): what the grid sent, and whether the source still
//   holds the insert, saved it (under which key) or refused it. Only the
//   newest runtime's records count (their `runtime` stamp,
//   `newestRuntimeId` in lifecycle.ts), through an unmount until the next
//   runtime is made; a new runtime starts the ledger again.
// - What the actions entered into each draft (the "ledger", kept on
//   `window`): host writes with the value written, and committed edits of
//   the `name` column with the text the editor showed. An edit of another
//   column, a change the step's action may have made (`mayChange`: paste,
//   Delete, a key or click on a boolean, a host call) and a change in the
//   read where the draft's insert was answered mark that column "tainted",
//   so no rule claims a value for it. Any other change leaves the entered
//   value standing.
// - The DOM: the rendered draft rows, their `data-row-phantom-state` mark,
//   the text each cell shows, the editing cell, and the data rows.
// - The host command log (`window.__nuagridFixture.log()`, src/commands.ts):
//   how each host commit settled, and the level's status when it was called.
//
// The grid's model (the debug bridge) is read only for what is checked
// against these: the rows a level holds and their raw values. The drafts
// the grid holds (`drafts.get()` through `window.__nuagridHost`) say only
// when a draft has left, so that its ledger entry is not handed to a later
// draft under the same key. The bridge's `phantomRowKeyMoved` events say
// only which key a draft the grid moved off a loaded row's key holds now:
// its ledger entry follows it, and `origin` names the key its inserts were
// sent under.
//
// Returns `null` without the bridge or the insert log, so the rules pass on
// a page without them. Never throws: a failure is recorded for
// `noActionErrors`, as in core.ts. The runtime is read only when it is
// readable (`readableRuntime` in debug.ts): a disposed or faulted one is no
// runtime to read.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, ownedBy, pathOf, rowsOfLevel, visibleCentre } from "../lib/dom.ts";
import { scrollBoxRect } from "./core.ts";
import { COLUMN_KIND } from "../lib/values.ts";
import { actionOf, type NormalAction } from "../lib/formulas.ts";
import { isHostAction } from "../lib/host-names.ts";
import { clickedColumn, isClearKey, isUnrecordedWrite, mayFlipBoolean } from "../lib/cell-writes.ts";
import { readableRuntime } from "./debug.ts";
import { unreadEvents, type RingEvent, type RingSeen } from "./event-ring.ts";
import { newestRuntimeId } from "./lifecycle.ts";

/** The tree shapes' parent-key column (src/dataset.ts). */
const PARENT_KEY_FIELD = "parent_id";

export const DRAFT_SPEC_KEY = "__nuagridDraftSpec";
const MAX_LIST = 20;

/** One host write into a draft, recorded by the `draft:set-cell` action. */
export type HostWrite = { path: string; key: string; pending: boolean; level: string | null; result: string };

/** What the actions entered into one draft. */
export type Ledger = {
  /** "no": nothing entered yet; "yes": a value was entered; "maybe": changed by an action whose value the reader does not know. */
  entered: "no" | "yes" | "maybe";
  /** Column values entered by host writes and committed `name` edits. */
  expect: Record<string, JSON>;
  /** Columns changed since by other means: no value is claimed for them. */
  tainted: Record<string, true>;
  /**
   * The host added this draft (`drafts.add`, blank or filled): not the
   * grid's entry row. Under the design a host draft is in the log from the
   * call, blank or not (runtime README: "a blank draft the host adds stays").
   */
  hostAdded?: true;
};

/** The grid's public API through the host handle: each registered level's drafts. */
type HostRuntime = {
  registeredLevels(): ReadonlyArray<{ path: string; drafts: { get(): ReadonlyArray<{ rowKey: string; state: { kind: string } }> } }>;
};

type PageDraftState = {
  /** The newest runtime's lifecycle id (`newestRuntimeId`) at the previous read. */
  runtime: number;
  ledger: Record<string, Ledger>;
  /** Columns written this step by a recorded means (host write or edit commit): `path\nkey\ncol`. */
  explained: Record<string, true>;
  prevRaw: Record<string, Record<string, JSON>>;
  /** The editor open on a draft at the previous capture, with the cell's stored value when it opened. */
  prevEdit: { path: string; key: string; col: string; text: string; rawAtOpen: JSON } | null;
  /** Last status seen per insert seq. */
  seen: Record<number, string>;
  /**
   * Per `path\nkey`, the last insert seq of a draft that left (its ledger
   * entry was retired). The grid's keys are unique only among the drafts it
   * holds now, so a later draft may take the key again; its inserts come
   * after this seq.
   */
  retired: Record<string, number>;
  /** Last fixture command result read (`window.__nuagridFixture.log()`). */
  lastCommandSeq: number;
  hostWrites: HostWrite[];
  /** The bridge's event log read so far, for `phantomRowKeyMoved`. */
  events: RingSeen;
  /** Per `path\nkey` of a moved draft, the key its inserts were sent under. */
  origin: Record<string, string>;
  /**
   * Per insert seq still pending, the draft's ledger and the level's view
   * (`viewOf`) when the insert was first seen sent, and whether the view
   * differed from it at any read since (`moved`).
   */
  sentAt: Record<number, { ledger: Ledger | null; view: string; moved: boolean }>;
  /**
   * Per level, its view (`viewOf`) at the last read where it was ready: the
   * view its rows answer. A level asked for another view (a sort, filter or
   * page) shows the rows of the one before until that fetch lands, and not
   * at all when it fails (`refreshError`).
   */
  readyView?: Record<string, string>;
  /** Every draft's ledger at the end of the previous read (a copy). */
  prevLedger?: Record<string, Ledger>;
  /**
   * Per "path\nkey" of a draft the grid holds as saving whose insert the
   * insert log has not seen yet, its ledger at the read before it was first
   * seen saving. The grid sends one commit at a time per data source, so a
   * saved draft's insert may wait its turn, and a cell written meanwhile is
   * a set queued behind the insert, not part of it.
   */
  savedLedger?: Record<string, Ledger>;
};

/** Page-side state of this reader and of the draft actions, per document. */
export function pageDraftState(window: Window): PageDraftState {
  const w = window as unknown as Record<string, PageDraftState | undefined>;
  let s = w[DRAFT_SPEC_KEY];
  if (!s) {
    s = { runtime: -1, ledger: {}, explained: {}, prevRaw: {}, prevEdit: null, seen: {}, retired: {}, lastCommandSeq: 0, hostWrites: [], events: { seq: 0, dropped: 0 }, origin: {}, sentAt: {} };
    w[DRAFT_SPEC_KEY] = s;
  }
  return s;
}

export function ledgerOf(s: PageDraftState, path: string, key: string): Ledger {
  const id = path + "\n" + key;
  return (s.ledger[id] ??= { entered: "no", expect: {}, tainted: {} });
}

/**
 * Records a value entered into a draft column. With `claim`, the value is
 * what the column must hold (a host write, a committed `name` edit);
 * without, the column is only marked as changed.
 */
export function enter(s: PageDraftState, path: string, key: string, col: string, value: JSON, claim: boolean): void {
  const l = ledgerOf(s, path, key);
  if (value !== "" && value !== null) l.entered = "yes";
  else if (l.entered === "no") l.entered = "maybe";
  if (claim) {
    l.expect[col] = value;
    delete l.tainted[col];
  } else {
    l.tainted[col] = true;
  }
  s.explained[path + "\n" + key + "\n" + col] = true;
}

export type DraftRow = {
  k: string;
  /** Raw values the grid holds for the draft. */
  v: Record<string, JSON>;
  /** Rendered `data-row-phantom-state`, or null when the row is not in the DOM. */
  dom: string | null;
  /** Rendered cell texts by column (no row-selection column); null when not rendered. */
  text: Record<string, string> | null;
  /** A cell of this row has status `editing`. */
  editing: boolean;
  ledger: Ledger;
};

export type DraftLevel = {
  status: string;
  filter: string;
  /** Data rows the grid holds for display. */
  data: number;
  drafts: DraftRow[];
  /**
   * The level root is in the DOM; under a declared row window, also its
   * body area is on screen or one of its rows is mounted.
   */
  rendered: boolean;
  /** Data row ids rendered more than once. */
  dupDom: string[];
  /** The level shows group rows (row grouping): a collapsed group hides its rows from `data`. */
  grouped: boolean;
  /**
   * Rows the bridge reports expanded (`expanded` true): expanding or
   * collapsing a tree row changes the rows `data` counts.
   */
  expanded: number;
  /**
   * The level pages, so a saved row may land on another page: the root
   * level (the bridge's `parent` is null) while the page's paging probe
   * reports its root query (`window.__nuagridFixturePaging.pager()`,
   * src/paging-probe.ts; child levels never page).
   */
  paged: boolean;
};

/** An insert whose answer arrived since the previous state. */
export type Landed = {
  path: string;
  key: string;
  status: "saved" | "refused";
  savedKey: string | null;
  /** Columns the grid sent. */
  sent: Record<string, JSON>;
  /** What the actions entered into the draft, as the ledger held it when the insert was first seen sent. */
  ledger: Ledger | null;
  /** Columns the ledger changed since then, or that are tainted (a cell written after the send): the saved row may hold them. */
  later: string[];
  /**
   * The level's view (`viewOf`: sort, filter, page, shown) differed from the
   * one at the send at some read until the answer, or differs now, or the
   * row's tree parent hides it now: no row is owed.
   */
  reshaped: boolean;
  /** Data rows the grid holds with the saved key (refused: with the draft key). */
  n: number;
  /**
   * Refused: the key the grid moved the draft to, because a loaded row holds
   * the key it was sent under (`phantomRowKeyMoved`); null otherwise.
   */
  movedTo: string | null;
  v: Record<string, JSON> | null;
  /** Rendered data rows with that id; -1 when the level is not rendered. */
  domN: number;
  /** Text of the saved row's rendered `name` cell, or null. */
  domName: string | null;
};

export type Drafts = {
  on: boolean;
  /** Rendered draft rows (`data-row-id` of kind `phantom`) per level root in the DOM. */
  domDrafts: Record<string, number>;
  source: string;
  latency: number;
  levels: Record<string, DraftLevel>;
  /** "path\nkey" of inserts the source still holds. */
  pending: string[];
  /**
   * Commits the grid sent to the data source's adapter and that are not yet
   * answered (`__nuagridHost.sourceCommitsOut()`, src/host.ts; 0 without
   * it). The grid sends one commit at a time per data source, so while one
   * is out a saved draft's insert may wait its turn before the insert log
   * sees it.
   */
  commitsOut: number;
  /** Per "path\nkey", how the source answered the draft's latest insert ("pending", "saved", "refused"). */
  lastInsert: Record<string, string>;
  /**
   * Per "path\nkey" of a draft the grid moved off a loaded row's key, the key
   * its inserts were sent under. A draft not listed was never moved.
   */
  origin: Record<string, string>;
  /** Inserts the grid sent since the previous state, with what the ledger knew of their draft. */
  sent: Array<{ path: string; key: string; entered: string; hostAdded: boolean }>;
  landed: Landed[];
  dupData: string[];
  draftAndData: string[];
  hostWrites: HostWrite[];
  /** The draft the cell cursor (a cell with status `focus` or `editing`) is on, from the DOM; null when it is on no draft. */
  cursorDraft: { path: string; key: string } | null;
  /**
   * The editor open on a draft cell (from the DOM), with its input text.
   * `commitsEmpty`: whether its column shows nothing once the editor commits
   * (a text, number, currency or date editor whose readable text is blank,
   * trimmed as cell texts are); null when the text does not tell (a select
   * or lookup editor's input holds search text, not the value; focus outside
   * the editor). Null when no editor is open.
   */
  editor: { path: string; key: string; col: string; text: string; commitsEmpty: boolean | null } | null;
  /** Host command results since the previous state ("command: result"), for reading traces. */
  commands: string[];
  /**
   * Host commits the grid itself refused in this step, before the data
   * source (no insert of that draft landed, saved or refused, in this step,
   * by the insert log), on a level whose status was "ready" when the commit
   * was called (the command log's `levelAtCall`, src/commands.ts) and is
   * ready now, for a draft whose row still shows a value: "path#key: reason".
   */
  refusedShowingValue: string[];
  points: string[];
  enter: string[];
};

function sourceCommitsOut(window: Window): number {
  const h = (window as unknown as { __nuagridHost?: { sourceCommitsOut?: () => number } }).__nuagridHost;
  return h && typeof h.sourceCommitsOut === "function" ? Number(h.sourceCommitsOut()) : 0;
}

type BridgeRow = { id: string; kind: string; raw: Record<string, unknown>; expanded?: boolean | null };
type BridgeLevel = { path: string; status: string; filter: unknown; sort?: unknown; parent?: { path: string } | null; shown?: boolean; rows: BridgeRow[] };
type Bridge = {
  levels(): BridgeLevel[];
  windowing?(): { rows: boolean; columns: boolean };
  events?(): RingEvent[];
  eventsDropped?(): number;
};

/**
 * A level's view: its sort, filter, page (the root's, from the paging probe)
 * and whether it is shown (every ancestor row displayed and expanded), ""
 * when it is not registered: under the design a change to any of these is a
 * new subscription, and an insert answered in another one shows nothing until
 * a fetch holds it.
 */
function viewOf(level: BridgeLevel | undefined, pager: unknown): string {
  if (!level) return "";
  const page = level.parent === null && pager ? (pager as { page?: unknown }).page ?? null : null;
  return JSON.stringify([level.sort ?? null, level.filter ?? null, page, level.shown !== false]);
}

/**
 * Whether a tree row with these columns is out of view under its own parent:
 * the parent is collapsed, or not displayed (a row above it is collapsed).
 */
function underHiddenParent(level: BridgeLevel | undefined, columns: Record<string, unknown>): boolean {
  const parent = columns[PARENT_KEY_FIELD];
  if (!level || parent === null || parent === undefined || parent === "") return false;
  const row = level.rows.find((r) => keyOf(r.id) === String(parent));
  return !row || row.expanded === false;
}

/**
 * Whether the action may change a draft's value in column `col` by a means
 * the ledger records no value for (lib/cell-writes.ts): clear keys, chords,
 * pastes and host calls, any column; keys and clicks that flip, a boolean
 * column.
 */
function mayChange(a: NormalAction, col: string): boolean {
  const toggles = COLUMN_KIND[col] === "boolean";
  if (a.kind === "PressKey") return isClearKey(a.code) || (toggles && mayFlipBoolean(a.code));
  if (a.kind === "Custom") return isUnrecordedWrite(a.name) || isHostAction(a.name) || (toggles && a.name.startsWith("click:"));
  return toggles && clickedColumn(a) === col;
}

function keyOf(rowId: string): string {
  const a = rowId.indexOf("#");
  const b = a < 0 ? -1 : rowId.indexOf("#", a + 1);
  return b < 0 ? rowId : rowId.slice(b + 1);
}

function kindOf(rowId: string): string {
  const parts = rowId.split("#");
  return parts.length >= 3 ? parts[1] : "";
}

function plain(value: unknown): JSON {
  if (value === undefined) return null;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as JSON;
  } catch {
    return String(value);
  }
}

function values(raw: Record<string, unknown>): Record<string, JSON> {
  const out: Record<string, JSON> = {};
  for (const k of Object.keys(raw)) out[k] = plain(raw[k]);
  return out;
}

function sameJson(a: JSON, b: JSON): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether the level root's body area (below its header) overlaps the
 * viewport, clipped to the test page's scroll box when it has one. The area
 * starts at the body's top (or, without a body part, the header's bottom or
 * the root's top) and is at least 1 px tall, so an empty body whose draft
 * row is missing still counts where that row would go.
 */
function bodyOnScreen(window: Window, document: Document, root: Element): boolean {
  const r = root.getBoundingClientRect();
  const body = ownedBy(root, SEL.body)[0];
  let left = r.left;
  let right = r.right;
  let top = r.top;
  let bottom = r.bottom;
  if (body) {
    const b = body.getBoundingClientRect();
    left = b.left;
    right = b.right;
    top = b.top;
    bottom = b.bottom;
  } else {
    for (const h of ownedBy(root, SEL.headerCell)) top = Math.max(top, h.getBoundingClientRect().bottom);
  }
  bottom = Math.max(bottom, top + 1);
  let vl = 0;
  let vt = 0;
  let vr = window.innerWidth;
  let vb = window.innerHeight;
  const box = scrollBoxRect(document);
  if (box) {
    vl = Math.max(vl, box.left);
    vt = Math.max(vt, box.top);
    vr = Math.min(vr, box.right);
    vb = Math.min(vb, box.bottom);
  }
  return Math.min(right, vr) > Math.max(left, vl) && Math.min(bottom, vb) > Math.max(top, vt);
}

function cellTexts(row: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const cell of cellsOfRow(row)) {
    const col = colIdOf(cell);
    if (!col || col === "__row_selection") continue;
    out[col] = (cell.textContent ?? "").trim();
  }
  return out;
}

export const drafts = extract((state: State): JSON => {
  const { document, window } = state;
  try {
    const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
    const inserts = window.__nuagridFixtureInserts;
    if (!bridge || !inserts || !document || !document.body) return null;
    const params = new URLSearchParams(window.location.search);
    const page = pageDraftState(window);

    // A remounted grid is a new runtime whose draft keys start again.
    const runtimeId = newestRuntimeId(window);
    if (runtimeId !== page.runtime) {
      page.runtime = runtimeId;
      page.ledger = {};
      page.retired = {};
      page.prevRaw = {};
      page.prevEdit = null;
      page.origin = {};
      page.sentAt = {};
    }

    // Drafts the grid moved off a loaded row's key: the ledger entry and the
    // key the inserts were sent under follow the draft to its new key.
    if (bridge.events) {
      const dropped = bridge.eventsDropped ? bridge.eventsDropped() : 0;
      for (const e of unreadEvents(bridge.events(), dropped, page.events).fresh) {
        if (e.type !== "phantomRowKeyMoved") continue;
        if (e.runtime !== undefined && e.runtime !== runtimeId) continue;
        const m = e.payload as { path: string; from: string; to: string };
        const from = m.path + "\n" + m.from;
        const to = m.path + "\n" + m.to;
        page.origin[to] = page.origin[from] ?? m.from;
        delete page.origin[from];
        if (page.ledger[from]) {
          page.ledger[to] = page.ledger[from];
          delete page.ledger[from];
        }
      }
    }

    // DOM: rendered rows per level.
    type DomRow = { el: HTMLElement; id: string };
    const domRows: Record<string, DomRow[]> = {};
    // Under a declared row window a level root can be mounted off screen
    // with none of its rows: it counts as rendered only when its body area
    // is on screen or one of its rows is mounted.
    const rowsWindowed = !!bridge.windowing && bridge.windowing().rows === true;
    const onScreen: Record<string, boolean> = {};
    const domDrafts: Record<string, number> = {};
    const points: string[] = [];
    const enterTargets: string[] = [];
    for (const root of levelRoots(document)) {
      const path = pathOf(root);
      const list = rowsOfLevel(root).map((el) => ({ el, id: el.getAttribute("data-row-id") ?? "" }));
      domRows[path] = list;
      onScreen[path] = !rowsWindowed || list.length > 0 || bodyOnScreen(window, document, root);
      domDrafts[path] = list.filter((r) => kindOf(r.id) === "phantom").length;
      const last = list[list.length - 1];
      if (last && kindOf(last.id) === "data") enterTargets.push(path);
      for (const r of list) {
        if (kindOf(r.id) !== "phantom") continue;
        for (const cell of cellsOfRow(r.el)) {
          const colId = colIdOf(cell);
          if (!colId || colId === "id" || colId === "__row_selection" || points.length >= MAX_LIST) continue;
          const p = visibleCentre(window, cell);
          if (p) points.push([p.x, p.y, path, r.id, colId].join("\t"));
        }
      }
    }
    const domRow = (path: string, id: string) => (domRows[path] ?? []).find((r) => r.id === id) ?? null;

    // The editor, from the DOM: the editing cell and the focused input's text.
    const editingCell = document.querySelector<HTMLElement>('[data-grid-part="cell"][data-cell-status="editing"]');
    const editingRow = editingCell ? editingCell.closest(SEL.row) : null;
    const editingRoot = editingCell ? editingCell.closest(SEL.root) : null;
    const active = document.activeElement as HTMLInputElement | null;
    const editorText = active && active.closest(SEL.editorOverlay) && "value" in active ? String(active.value) : null;
    const editingId = editingRow ? editingRow.getAttribute("data-row-id") ?? "" : "";
    const cursorCell = document.querySelector<HTMLElement>(SEL.cursorCell);
    const cursorRowId = cursorCell?.closest(SEL.row)?.getAttribute("data-row-id") ?? "";
    const cursorRoot = cursorCell?.closest(SEL.root) ?? null;
    const cursorDraft = cursorRoot && kindOf(cursorRowId) === "phantom" ? { path: pathOf(cursorRoot), key: keyOf(cursorRowId) } : null;
    const editCol = editingCell ? colIdOf(editingCell) ?? "" : "";
    // Text, number, currency and date columns edit in a plain input whose text
    // is what commits; a select's input holds search text.
    const lineEditor = ["text", "number", "currency", "date"].indexOf(COLUMN_KIND[editCol] ?? "") >= 0;
    const nowEdit = editingCell && editingRoot && kindOf(editingId) === "phantom"
      ? {
        path: pathOf(editingRoot), key: keyOf(editingId), col: editCol, text: editorText ?? "",
        commitsEmpty: lineEditor && editorText !== null ? editorText.trim() === "" : null,
      }
      : null;

    // A committed edit: the editor open on a draft at the previous capture is
    // gone (or on another cell), and the action was not Escape.
    const prev = page.prevEdit;
    const lastAction = state.lastAction as unknown as Record<string, any> | null;
    const escaped = !!lastAction && typeof lastAction === "object" && !!lastAction.PressKey && lastAction.PressKey.code === 27;
    const sameCell = !!nowEdit && !!prev && nowEdit.path === prev.path && nowEdit.key === prev.key && nowEdit.col === prev.col;
    if (prev && !sameCell && !escaped) {
      // Only `name` is a plain text column: its stored value is the text
      // typed, exactly. An empty text equals the text the cell opened on
      // when it opened on "" or null, and an untouched edit commits the value
      // it started from (column-preset TextEditor), so "" stays "" and null
      // stays null.
      enter(page, prev.path, prev.key, prev.col, prev.text === "" ? (prev.rawAtOpen === "" ? "" : null) : prev.text, prev.col === "name");
    }
    page.prevEdit = nowEdit === null ? null : {
      path: nowEdit.path, key: nowEdit.key, col: nowEdit.col, text: nowEdit.text,
      rawAtOpen: sameCell && prev ? prev.rawAtOpen : page.prevRaw[nowEdit.path + "\n" + nowEdit.key]?.[nowEdit.col] ?? null,
    };

    // The grid's model, checked against the facts above.
    const probe = (window as unknown as { __nuagridFixturePaging?: { pager(): unknown } }).__nuagridFixturePaging;
    const pager = probe ? probe.pager() : null;
    const levels: Record<string, DraftLevel> = {};
    const byPath: Record<string, BridgeLevel> = {};
    const dupData: string[] = [];
    const draftAndData: string[] = [];
    const nextRaw: Record<string, Record<string, JSON>> = {};
    const readyView = (page.readyView ??= {});
    const action = actionOf(state.lastAction);
    // The inserts the source answered since the previous read, by seq, and
    // their drafts. A lost answer (the fixture's endpoints never give one)
    // says nothing of what the source holds.
    const answeredNow: Record<number, "saved" | "refused"> = {};
    const answeredDrafts: Record<string, true> = {};
    for (const r of inserts.all()) {
      const was = page.seen[r.seq];
      if (r.runtime !== runtimeId || r.status === "pending" || r.status === "unknown") continue;
      if (was !== undefined && was !== "pending") continue;
      answeredNow[r.seq] = r.status;
      answeredDrafts[r.path + "\n" + r.rowKey] = true;
    }
    for (const level of bridge.levels()) {
      byPath[level.path] = level;
      if (level.status === "ready") readyView[level.path] = viewOf(level, pager);
      const dataKeys = new Set<string>();
      const draftRows: DraftRow[] = [];
      let data = 0;
      let expanded = 0;
      for (const row of level.rows) {
        if (row.expanded === true) expanded += 1;
        if (row.kind === "data") {
          data += 1;
          const k = keyOf(row.id);
          if (dataKeys.has(k) && dupData.length < MAX_LIST) dupData.push(level.path + "#" + k);
          dataKeys.add(k);
          continue;
        }
        if (row.kind !== "phantom") continue;
        const k = keyOf(row.id);
        const id = level.path + "\n" + k;
        const v = values(row.raw);
        const dom = domRow(level.path, row.id);
        const text = dom ? cellTexts(dom.el) : null;
        const fresh = !(id in page.ledger);
        const ledger = ledgerOf(page, level.path, k);
        // A draft first seen showing a value, or not shown, has an unknown past.
        if (fresh && (!text || Object.keys(text).some((c) => text[c] !== ""))) ledger.entered = "maybe";
        // A change the action or the draft's own insert answer explains taints
        // its column; any other keeps the value entered, for the rules.
        const before = page.prevRaw[id];
        if (before) {
          for (const col of Object.keys(v)) {
            if (sameJson(before[col] ?? null, v[col]) || page.explained[id + "\n" + col]) continue;
            if (answeredDrafts[id] || mayChange(action, col)) ledger.tainted[col] = true;
            if (ledger.entered === "no") ledger.entered = "maybe";
          }
        }
        nextRaw[id] = v;
        draftRows.push({
          k, v, dom: dom ? dom.el.getAttribute("data-row-phantom-state") : null, text,
          editing: !!dom && dom.el === editingRow, ledger: JSON.parse(JSON.stringify(ledger)) as Ledger,
        });
      }
      for (const d of draftRows) {
        if (dataKeys.has(d.k) && draftAndData.length < MAX_LIST) draftAndData.push(level.path + "#" + d.k);
      }
      const seen = new Set<string>();
      const dupDom: string[] = [];
      for (const r of domRows[level.path] ?? []) {
        if (kindOf(r.id) === "data" && seen.has(r.id) && dupDom.length < MAX_LIST) dupDom.push(r.id);
        seen.add(r.id);
      }
      let filter = "null";
      try {
        filter = JSON.stringify(level.filter === undefined ? null : level.filter);
      } catch {
        filter = "?";
      }
      const grouped = level.rows.some((row) => row.kind === "group");
      const paged = level.parent === null && pager !== null;
      levels[level.path] = { status: level.status, filter, data, drafts: draftRows, rendered: level.path in domRows && onScreen[level.path] === true, dupDom, grouped, expanded, paged };
    }
    page.prevRaw = nextRaw;
    page.explained = {};

    // The source's side of the saves, for this runtime only.
    const pending: string[] = [];
    const sent: Drafts["sent"] = [];
    const landed: Landed[] = [];
    const lastInsert: Record<string, string> = {};
    const lastSeq: Record<string, number> = {};
    const savedNow: string[] = [];
    for (const r of inserts.all()) {
      if (r.runtime !== runtimeId) continue;
      lastSeq[r.path + "\n" + r.rowKey] = r.seq;
      // An insert of a draft that left belongs to it, not to a later draft
      // with the same key.
      if (r.seq > (page.retired[r.path + "\n" + r.rowKey] ?? -Infinity)) lastInsert[r.path + "\n" + r.rowKey] = r.status;
      const was = page.seen[r.seq];
      if (was === undefined) {
        const l = page.ledger[r.path + "\n" + r.rowKey];
        sent.push({ path: r.path, key: r.rowKey, entered: l ? l.entered : "unknown", hostAdded: l?.hostAdded === true });
        // The draft as it was saved: a cell written after the save queues
        // behind the insert as a set, and the saved row may hold it. An
        // insert that waited its turn was saved before the insert log saw
        // it (`savedLedger`).
        const atSave = page.savedLedger?.[r.path + "\n" + r.rowKey] ?? l;
        if (page.savedLedger) delete page.savedLedger[r.path + "\n" + r.rowKey];
        const lv = byPath[r.path];
        page.sentAt[r.seq] = {
          ledger: atSave ? (JSON.parse(JSON.stringify(atSave)) as Ledger) : null,
          view: viewOf(lv, pager),
          moved: false,
        };
      }
      page.seen[r.seq] = r.status;
      if (r.status === "pending") {
        // A view that moves and comes back (sort A, B, A; a level closed and
        // opened again) is still another subscription.
        const at = page.sentAt[r.seq];
        if (at && viewOf(byPath[r.path], pager) !== at.view) at.moved = true;
        pending.push(r.path + "\n" + r.rowKey);
        continue;
      }
      const status = answeredNow[r.seq];
      if (!status) continue;
      const want = status === "saved" ? (r.savedKey ?? r.rowKey) : r.rowKey;
      const level = byPath[r.path];
      const found = level ? level.rows.filter((row) => row.kind === "data" && keyOf(row.id) === want) : [];
      const domList = domRows[r.path];
      const domMatches = domList ? domList.filter((d) => d.id === r.path + "#data#" + want) : [];
      const nameCell = domMatches[0] ? cellsOfRow(domMatches[0].el).find((c) => colIdOf(c) === "name") : undefined;
      let movedTo: string | null = null;
      for (const id of Object.keys(page.origin)) {
        if (page.origin[id] !== r.rowKey || id.slice(0, id.indexOf("\n")) !== r.path) continue;
        if (status === "refused") movedTo = id.slice(id.indexOf("\n") + 1);
      }
      const now = page.ledger[r.path + "\n" + r.rowKey];
      const at = page.sentAt[r.seq];
      delete page.sentAt[r.seq];
      const later: string[] = [];
      if (at && at.ledger && now) {
        for (const c of Object.keys(now.expect).concat(Object.keys(now.tainted), Object.keys(at.ledger.expect), Object.keys(at.ledger.tainted))) {
          if (later.indexOf(c) >= 0) continue;
          // A column tainted now may have been changed again after the send
          // (a paste or Delete into the saving draft, a set queued behind
          // its insert): the ledger cannot tell, so no value is claimed.
          if (!sameJson(now.expect[c] ?? null, at.ledger.expect[c] ?? null) || now.tainted[c] === true || at.ledger.tainted[c] === true) later.push(c);
        }
      }
      const lv = byPath[r.path];
      const viewNow = viewOf(lv, pager);
      landed.push({
        path: r.path, key: r.rowKey, status, savedKey: r.savedKey, movedTo,
        sent: values(r.columns),
        ledger: at ? at.ledger : now ? (JSON.parse(JSON.stringify(now)) as Ledger) : null,
        // Saved in a view whose rows never landed (`readyView`): the rows
        // shown answer another query, and the saved row shows once a fetch
        // of its own does (snapshot causal design, the view table: an
        // insert answered in another epoch shows nothing).
        later, reshaped: underHiddenParent(lv, r.columns) || (!!at && (at.moved || at.view !== viewNow || (readyView[r.path] !== undefined && readyView[r.path] !== at.view))),
        n: found.length, v: found[0] ? values(found[0].raw) : null,
        domN: domList ? domMatches.length : -1, domName: nameCell ? (nameCell.textContent ?? "").trim() : null,
      });
      if (status === "saved") savedNow.push(r.path + "\n" + r.rowKey);
    }

    // Retire the ledger entry of a draft that left. The grid's keys are
    // unique only among the drafts it holds, so a key may come back for a
    // new draft, which must not inherit what was entered into the old one.
    // A draft left when the grid holds no draft under its key on its
    // registered level (`drafts.get()`, shown or not) and no insert of it is
    // pending, or when its save landed now and the draft the grid holds
    // under its key is not saving (a new draft took the key in the same
    // step). A level that is not registered keeps its entries: its drafts
    // may come back. Without a readable runtime (`readableRuntime`: none,
    // disposed or faulted) nothing is retired.
    const held: Record<string, Record<string, string>> = {};
    const { runtime } = readableRuntime<HostRuntime>(window);
    if (runtime) {
      for (const level of runtime.registeredLevels()) {
        const keys: Record<string, string> = {};
        for (const draft of level.drafts.get()) keys[draft.rowKey] = draft.state.kind;
        held[level.path] = keys;
      }
    }
    // A draft the grid holds as saving whose insert the log has not seen:
    // its ledger as it was before this read (see `savedLedger`).
    const savedLedger = (page.savedLedger ??= {});
    for (const path of Object.keys(held)) {
      for (const key of Object.keys(held[path]!)) {
        const id = path + "\n" + key;
        if (held[path]![key] !== "saving" || id in savedLedger || pending.indexOf(id) >= 0) continue;
        const before = page.prevLedger?.[id];
        savedLedger[id] = before ? (JSON.parse(JSON.stringify(before)) as Ledger) : { entered: "no", expect: {}, tainted: {} };
      }
    }
    for (const id of Object.keys(page.ledger)) {
      const cut = id.indexOf("\n");
      const keys = held[id.slice(0, cut)];
      if (!keys) continue;
      const kind = keys[id.slice(cut + 1)];
      const left = kind === undefined && pending.indexOf(id) < 0;
      const replaced = savedNow.indexOf(id) >= 0 && kind !== undefined && kind !== "saving";
      if (!left && !replaced) continue;
      delete page.ledger[id];
      if (page.savedLedger) delete page.savedLedger[id];
      if (lastSeq[id] !== undefined) page.retired[id] = lastSeq[id];
    }

    const fixture = (window as unknown as { __nuagridFixture?: { log(): Array<{ seq: number; command: string; result: string; levelAtCall?: string }> } }).__nuagridFixture;
    const commands: string[] = [];
    const refusedShowingValue: string[] = [];
    for (const e of fixture ? fixture.log() : []) {
      if (e.seq <= page.lastCommandSeq) continue;
      page.lastCommandSeq = e.seq;
      if (commands.length < MAX_LIST) commands.push(e.command + ": " + e.result.slice(0, 160));
      const m = /^commitDraft settled (.*)#([^#]*)$/.exec(e.command);
      if (!m || e.result.indexOf("rejected: ") !== 0) continue;
      const [, path, key] = m;
      const reason = e.result.slice("rejected: ".length);
      // A commit whose insert landed in this step reached the data source:
      // refused there, it is a failed save (`draftFailedKept`); saved there
      // and rejected after, it is the draft events' case
      // (`draftEventsMatchInsert`). Neither was refused by the grid.
      if (landed.some((l) => l.path === path && l.key === key)) continue;
      // A level that was not ready when the commit was called refused it as
      // documented, whatever its status by now. The level is judged ready
      // now as well, as before the call-time status was recorded.
      if (e.levelAtCall !== "ready") continue;
      const level = levels[path];
      const draft = level ? level.drafts.find((d) => d.k === key) : undefined;
      const shows = !!draft && !!draft.text && Object.keys(draft.text).some((c) => draft.text![c] !== "");
      if (level && level.status === "ready" && shows && refusedShowingValue.length < MAX_LIST) {
        refusedShowingValue.push(path + "#" + key + ": " + reason.slice(0, 120));
      }
    }

    page.prevLedger = JSON.parse(JSON.stringify(page.ledger)) as Record<string, Ledger>;

    return {
      on: params.get("drafts") === "1",
      domDrafts,
      source: params.get("source") ?? "memory",
      latency: Number(params.get("latency") ?? 0) || 0,
      levels: levels as unknown as JSON,
      pending,
      lastInsert,
      commitsOut: sourceCommitsOut(window),
      origin: { ...page.origin },
      sent: sent as unknown as JSON,
      landed: landed as unknown as JSON,
      dupData,
      draftAndData,
      hostWrites: page.hostWrites.splice(0) as unknown as JSON,
      cursorDraft,
      editor: nowEdit,
      commands,
      refusedShowingValue,
      points,
      enter: enterTargets,
    };
  } catch (e) {
    try {
      pageActionLog(window).errors.push("extractor drafts: " + String(e));
    } catch {
      // nothing left to do
    }
    return null;
  }
});
