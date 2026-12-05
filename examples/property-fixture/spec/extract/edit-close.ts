// Reader for the edit-under-motion rules (spec/properties/edit-under-motion.ts):
// one cell, `editClose`.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps, page-side state
// is idempotent (one answer per captured state, by `pageSpecState().tick`).
//
// In every state it reads the open edit through the grid's public API
// (lib/host.ts `editorOf`: the first registered level whose
// `controllerFor(...).getState().editing` is set): its level, row, row key
// and column, the edit's id, whether the editor has reported a value
// (`pending`, set through `CellEditorProps.setValue`) and which, the cell's
// value when the edit opened (`startValue`), the editor input's kind and
// text (DOM), the rows above it (with the group rows of a grouped level),
// whether DOM focus is inside the editor, the row's index among the level's
// displayed rows, and whether its column is one the level's sort or filter
// reads (`moving`: a commit there can move or hide the row), and whether the
// level's filter rejects the row with the reported value in its cell
// (`filterRejectsPending`, the spec-local `matcherFor` of
// extract/sort-filter.ts over the row's filter column, read through
// `__nuagridHost.sourceValue`: a commit of that value takes the row out of
// the level's source). It keeps that
// edit on `window` with the data source's write counter
// (`__nuagridHost.sourceWriteSeq()`).
//
// In the next state it reports, for that kept edit (`prev`): whether an edit
// with the same level and id is still open, and if so its row key, column
// and text; the values the data source received for that cell since
// (`sourceWritesSince`: every set the grid's commits brought to any level's
// adapter, REST and in-memory alike, with level path, row key and column;
// src/host.ts), and whether a commit was out at either read
// (`sourceCommitsOut`: a write made then waits its turn and reaches the
// adapter later); whether the level is still registered and the source the
// fixture gave it still holds the row (`held`, `__nuagridHost.sourceValue`:
// what the level's adapter last learned the source holds);
// whether the row is displayed
// (its level shown and the row among its displayed rows, from the debug
// bridge's `levels()`); its displayed index now; and which of the group
// rows it was under when read the DOM shows expanded now (`groupsOpenNow`,
// `aria-expanded` on the mounted group row).
//
// It also lists the levels that went from `refreshing` to `ready` since the
// previous read (`landed`), the levels that were `refreshing` at the
// previous read (`refreshingBefore`: a load pending then can be answered
// between that read and the step's action), and where DOM focus is.
//
// A new document starts with nothing kept; a remount (another runtime
// object) drops the kept edit, so no rule judges across one.
//
// Page-side code here never hands a callback to a browser method: extractors
// run in a forced debugger pause, where such a callback never runs (README,
// "Spec structure and constraints").
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, describeFocus, editorInputKind } from "../lib/dom.ts";
import { ctxOf, editorOf, parentRowOf } from "../lib/host.ts";
import { FILTER_COLUMN, matcherFor } from "./sort-filter.ts";
import { pageSpecState } from "./core.ts";
import { readableRuntime } from "./debug.ts";

/** One open edit, as read in one state. */
export type EditRef = {
  path: string;
  rowId: string;
  rowKey: string;
  colId: string;
  /** The edit's id (`EditingState.id`), unique per controller. */
  id: number;
  /** The editor input's kind (lib/dom.ts `editorInputKind`), null when no input is rendered. */
  input: string | null;
  /** The editor input's text, null when no input is rendered. */
  text: string | null;
  /** The editor has reported a value through `setValue` (`EditingState.pending`). */
  reported: boolean;
  /** The value it reported (null when it has not). */
  pending: JSON;
  /** The cell's value when the edit opened (`EditingState.startValue`). */
  startValue: JSON;
  /**
   * The row's own id, then the rows above it, nearest first: its group rows
   * in a grouped level (`level.groups.groupOf`), its tree parent, then the
   * row a child level opens under.
   */
  ancestors: string[];
  /** DOM focus is inside the editor overlay. */
  focusIn: boolean;
  /** The row's index among its level's displayed rows, -1 when not displayed. */
  index: number;
  /** Its column is in the level's sort, or a filter is set and the filter reads its column. */
  moving: boolean;
  /**
   * The editor reported a value, the level has a filter, and the documented
   * filter (extract/sort-filter.ts `matcherFor`) rejects the row with that
   * value in this cell: a commit of it takes the row out of the level's source.
   */
  filterRejectsPending: boolean;
};

/** The edit kept from the previous read, and what became of it. */
export type EditPrev = {
  edit: EditRef;
  /** An edit with the same level and id is open now. */
  open: boolean;
  /** That edit's row key, column and text now (null when it closed). */
  rowKeyNow: string | null;
  colIdNow: string | null;
  textNow: string | null;
  /** Values the data source received for the cell since the previous read, oldest first. */
  writes: JSON[];
  /**
   * A commit was out at the adapter at the previous read or now
   * (`sourceCommitsOut`): a write the close made may still wait its turn.
   */
  queued: boolean;
  /** The level is still registered. */
  registered: boolean;
  /** The level is registered and its source holds the row (`sourceValue(...).found`). */
  held: boolean;
  /** The level is shown and the row is among its displayed rows. */
  displayed: boolean;
  /** The row's displayed index now, -1 when not displayed. */
  indexNow: number;
  /** The group rows among the edit's `ancestors` (from when it was read) that the screen shows expanded now (DOM `aria-expanded`). */
  groupsOpenNow: string[];
};

export type EditClose = {
  /** A live runtime is mounted and the host handle answered. */
  ready: boolean;
  /** The open edit now. */
  editor: EditRef | null;
  /** The edit kept from the previous read (same runtime), with what became of it. */
  prev: EditPrev | null;
  /** Levels that were `refreshing` at the previous read and are `ready` now. */
  landed: string[];
  /** Levels that were `refreshing` at the previous read. */
  refreshingBefore: string[];
  /** Where DOM focus is (lib/dom.ts `describeFocus`). */
  focus: { kind: string; path: string | null };
};

const KEY = "__nuagridEditClose";
const MAX_WRITES = 5;
const MAX_ANCESTORS = 12;
/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyEditClose(): EditClose {
  return { ready: false, editor: null, prev: null, landed: [], refreshingBefore: [], focus: { kind: "body", path: null } };
}

/** The page-side memory: the runtime read last, its edit, the write counter then, level statuses, and this state's answer. */
type Memory = {
  rt: unknown;
  edit: EditRef | null;
  seq: number;
  status: Record<string, string>;
  tick: number;
  out: EditClose | null;
  /** `sourceCommitsOut()` at the previous read. */
  commitsOut: number;
};

export const editClose = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor editClose: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyEditClose() as unknown as JSON;
  }
});

/* eslint-disable @typescript-eslint/no-explicit-any */
function plain(v: unknown): JSON {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as JSON;
  } catch {
    return String(v);
  }
}

type BridgeLevel = { path: string; shown?: boolean; sort?: Array<{ colId: string }>; filter?: unknown; rows: Array<{ id: string }> };

function bridgeLevels(window: Window): BridgeLevel[] {
  const bridge = (window as any).__nuagridDebug;
  if (!bridge) return [];
  try {
    return bridge.levels() as BridgeLevel[];
  } catch {
    // A level leaving as it is read: read nothing this time.
    return [];
  }
}

function levelOf(levels: BridgeLevel[], path: string): BridgeLevel | null {
  for (const l of levels) if (l.path === path) return l;
  return null;
}

/** The row's index among the level's displayed rows when the level is shown, else -1. */
function displayedIndex(levels: BridgeLevel[], path: string, rowId: string): number {
  const l = levelOf(levels, path);
  if (!l || l.shown === false) return -1;
  for (let i = 0; i < l.rows.length; i++) if (l.rows[i]!.id === rowId) return i;
  return -1;
}

function registeredLevel(rt: any, path: string): any {
  for (const level of rt.registeredLevels()) if (level.path === path) return level;
  return null;
}

/** The group row directly above a row of a grouped level, null when there is none. */
function groupAbove(level: any, rowId: string): string | null {
  if (!level || !level.groups) return null;
  try {
    const group = level.groups.groupOf(rowId);
    return group ? String(group) : null;
  } catch {
    return null;
  }
}

/**
 * The group rows among `ids` that the screen shows expanded now: the row is
 * mounted with `aria-expanded="true"` (GridRow.tsx sets it from the row's
 * tree facts). Read from the DOM, not from `level.groups.isExpanded`: a
 * group the model calls collapsed whose rows are still drawn must count as
 * open. A group row that is not mounted is not listed.
 */
function groupsShownExpanded(document: Document, ids: string[]): string[] {
  const out: string[] = [];
  for (const row of Array.from(document.querySelectorAll(SEL.row))) {
    const id = row.getAttribute("data-row-id") ?? "";
    if (id.indexOf("#group#") >= 0 && ids.indexOf(id) >= 0 && row.getAttribute("aria-expanded") === "true") out.push(id);
  }
  return out;
}

function editorInput(document: Document): Element | null {
  const overlay = document.querySelector(SEL.editorOverlay);
  return overlay ? overlay.querySelector("input, textarea, [role=\"combobox\"]") : null;
}

function readEdit(document: Document, window: Window, bridge: () => BridgeLevel[]): { edit: EditRef; path: string } | null {
  const c = ctxOf(document, window);
  if (!c) return null;
  const e = editorOf(c);
  if (!e) return null;
  const path = e.path;
  const rowId = String(e.rowId);
  const colId = String(e.colId);
  const rowKey = String(c.h.rowKeyOfRowId(rowId));
  const input = editorInput(document);
  const ancestors: string[] = [rowId];
  let at: { path: string; rowId: string } | null = { path, rowId };
  while (at && ancestors.length < MAX_ANCESTORS) {
    const level = registeredLevel(c.rt, at.path);
    let group = groupAbove(level, at.rowId);
    while (group && ancestors.length < MAX_ANCESTORS) {
      ancestors.push(group);
      group = groupAbove(level, group);
    }
    at = parentRowOf(c, at.path, at.rowId);
    if (at) ancestors.push(at.rowId);
  }
  const levels = bridge();
  const bl = levelOf(levels, path);
  const sorted = !!bl && Array.isArray(bl.sort) && bl.sort.some((s) => s.colId === colId);
  const filter = bl && typeof bl.filter === "string" && bl.filter !== "" ? bl.filter : null;
  const filtered = filter !== null && colId === FILTER_COLUMN;
  // The spec-local restatement of the documented filter (extract/sort-filter.ts
  // `matcherFor`), not the fake server's own predicate: the row matches when
  // its filter column, with the editor's reported value in it, contains the
  // filter.
  const matches = filter !== null && e.reported ? matcherFor(filter) : null;
  let filterRejectsPending = false;
  if (matches) {
    const held = colId === FILTER_COLUMN ? null : c.h.sourceValue(path, rowKey, FILTER_COLUMN);
    filterRejectsPending = !matches({ [FILTER_COLUMN]: colId === FILTER_COLUMN ? e.pending : held && held.found ? held.value : undefined });
  }
  const active = document.activeElement;
  return {
    path,
    edit: {
      path,
      rowId,
      rowKey,
      colId,
      id: Number(e.id),
      input: input ? editorInputKind(input) : null,
      text: input && "value" in input ? String((input as HTMLInputElement).value).slice(0, 200) : null,
      reported: e.reported,
      pending: e.pending,
      startValue: e.startValue,
      ancestors,
      focusIn: !!active && !!active.closest(SEL.editorOverlay),
      index: displayedIndex(levels, path, rowId),
      moving: sorted || filtered,
      filterRejectsPending,
    },
  };
}

function compute(state: State): EditClose {
  const { document, window } = state;
  const h = (window as any).__nuagridHost;
  if (!h || !document.body) return emptyEditClose();
  const w = window as unknown as Record<string, Memory | undefined>;
  const mem = w[KEY] ?? (w[KEY] = { rt: null, edit: null, seq: 0, status: {}, tick: -1, out: null, commitsOut: 0 });
  const tick = pageSpecState(window).tick;
  if (mem.tick === tick && mem.out) return mem.out;

  const rt = h.runtime();
  // Not live: none, disposed or faulted (`readableRuntime`).
  const live = readableRuntime(window).runtime !== null;
  if (rt !== mem.rt) {
    // Another runtime (or none): nothing read under the last one is judged.
    mem.rt = rt;
    mem.edit = null;
    mem.status = {};
  }
  const seq = typeof h.sourceWriteSeq === "function" ? Number(h.sourceWriteSeq()) : 0;
  const commitsOut = typeof h.sourceCommitsOut === "function" ? Number(h.sourceCommitsOut()) : 0;
  const queuedBefore = mem.commitsOut > 0;
  mem.commitsOut = commitsOut;
  if (!live) {
    mem.edit = null;
    mem.seq = seq;
    const out: EditClose = { ...emptyEditClose(), focus: describeFocus(document) };
    mem.tick = tick;
    mem.out = out;
    return out;
  }

  // Levels refreshing at the previous read, and those that finished since.
  const status: Record<string, string> = {};
  const landed: string[] = [];
  const refreshingBefore: string[] = [];
  for (const path of Object.keys(mem.status)) if (mem.status[path] === "refreshing") refreshingBefore.push(path);
  for (const level of rt.registeredLevels()) {
    let st = "";
    try {
      st = String(level.data.state().status);
    } catch {
      continue;
    }
    status[level.path] = st;
    if (mem.status[level.path] === "refreshing" && st === "ready") landed.push(level.path);
  }

  const kept = mem.edit;
  // The bridge's levels carry every row: read them only in a state with an edit to place.
  let read: BridgeLevel[] | null = null;
  const levels = (): BridgeLevel[] => (read ??= bridgeLevels(window));
  const now = readEdit(document, window, levels);

  let prev: EditPrev | null = null;
  if (kept) {
    const sameEdit = now && now.edit.path === kept.path && now.edit.id === kept.id ? now.edit : null;
    const writes: JSON[] = [];
    if (typeof h.sourceWritesSince === "function") {
      for (const x of h.sourceWritesSince(mem.seq) as any[]) {
        if (x.op !== "set" || x.path !== kept.path || String(x.rowKey) !== kept.rowKey || String(x.colId) !== kept.colId) continue;
        if (writes.length < MAX_WRITES) writes.push(plain(x.value));
        else writes.push(null);
      }
    }
    const level = registeredLevel(rt, kept.path);
    const source = level && typeof h.sourceValue === "function" ? h.sourceValue(kept.path, kept.rowKey, kept.colId) : null;
    const indexNow = displayedIndex(levels(), kept.path, kept.rowId);
    prev = {
      edit: kept,
      open: !!sameEdit,
      rowKeyNow: sameEdit ? sameEdit.rowKey : null,
      colIdNow: sameEdit ? sameEdit.colId : null,
      textNow: sameEdit ? sameEdit.text : null,
      writes,
      queued: queuedBefore || commitsOut > 0,
      registered: !!level,
      held: !!source && !!source.found,
      displayed: indexNow >= 0,
      indexNow,
      groupsOpenNow: groupsShownExpanded(document, kept.ancestors),
    };
  }

  const out: EditClose = {
    ready: true,
    editor: now ? now.edit : null,
    prev,
    landed,
    refreshingBefore,
    focus: describeFocus(document),
  };
  mem.edit = now ? now.edit : null;
  mem.seq = seq;
  mem.status = status;
  mem.tick = tick;
  mem.out = out;
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
