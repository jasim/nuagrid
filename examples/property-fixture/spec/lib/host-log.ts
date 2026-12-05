// The page-side log of host calls (`window.__nuagridHostLog`) and its record
// type, shared by the host actions (lib/host.ts) and their reader
// (extract/host.ts). No imports, so neither imports the other.
import type { JSON } from "@antithesishq/bombadil";

export const HOST_LOG_KEY = "__nuagridHostLog";


export type Coord3 = { path: string; rowId: string; colId: string | null };
/**
 * The open edit (`EditingState`): its cell, its id, whether its editor has
 * reported a value through `setValue` (`reported`), that value (`pending`,
 * null when it has not), and the cell's value when the edit opened
 * (`startValue`).
 */
export type EditorRef = { path: string; rowId: string; colId: string; id: number; reported: boolean; pending: JSON; startValue: JSON };

/**
 * The outcome of one call: `ok` (returned normally, `true` for the boolean
 * commands), `false` (returned false), `throw`, or `miss` (no target).
 */
export type Outcome = "ok" | "false" | "throw" | "miss";

export type HostCall = {
  seq: number;
  /** The action name, then the call's own name, e.g. `writeCell`. */
  action: string;
  call: string;
  target: string;
  path: string | null;
  rowId: string | null;
  colId: string | null;
  /** The target row's kind (`data`, `phantom`, `footer`, …), from its id. */
  kind: string | null;
  /** Whether the target row is in the DOM (its level's grid root renders it) just before the call. */
  shown: boolean | null;
  outcome: Outcome;
  result: JSON;
  error: string | null;
  /** The documented outcome; `any` where the documentation says nothing. */
  expect: Outcome | "any";
  why: string;
  /**
   * The cursor and open edit as the grid's public API reports them, just
   * before and after the call. Used to pick targets and to classify a call
   * (was an editor open on another cell?), never as the evidence a rule
   * checks: rules check the DOM and the data source.
   */
  cursorBefore: Coord3 | null;
  cursorAfter: Coord3 | null;
  editorBefore: EditorRef | null;
  editorAfter: EditorRef | null;
  /**
   * What the data source received during the call (src/host.ts records it
   * outside the grid): cell changes and row creations, with their level path.
   */
  sourceWrites: Array<{ op: string; path: string; rowKey: string; colId: string | null; value: JSON }>;
  /**
   * Commits the data source's adapter had out just before the call
   * (`sourceCommitsOut`, src/host.ts; -1 without it). The grid sends one
   * commit at a time per data source, so a write made while one is out
   * reaches the source after the call.
   */
  commitsOut?: number;
  /** Writes: the value written, and the cell's stored value before the call (to tell whether it changes). */
  value?: JSON;
  storedBefore?: JSON;
  /** Writes to a draft: its state just before the call, as the grid reports it (to read traces only). */
  draftState?: string | null;
  /** Writes to a draft: the data source held an insert for it just before the call (the insert log, not the grid). The write is made then too: a set queued behind the insert. */
  sourcePending?: boolean;
  /** The cell's text on screen just before the call (null when not rendered). */
  textBefore?: string | null;
};

/**
 * How the promise of a call whose settling is documented (`removeRow`)
 * settled, recorded when it does: usually in a later state than the call.
 * `seq`, `target`, `path` and `rowId` (the row the role aimed at) are the
 * call's. `facts` were read just before the call: the key passed, whether
 * the data row with that key was displayed in the level, and whether the
 * level could write.
 */
export type HostSettlement = {
  seq: number;
  call: string;
  target: string;
  path: string | null;
  rowId: string | null;
  /**
   * `draftInLog`: the level holds a draft with that key that is in the data
   * source's log (`drafts.get()`: saving, refused, may have been saved, or
   * holding a value; the blank entry row is the runtime's own).
   */
  facts: { rowKey: string; dataRowShown: boolean; canWrite: boolean; draftInLog?: boolean };
  outcome: "resolved" | "rejected";
  error: string | null;
};

export type HostLog = {
  seq: number;
  /** Calls not yet read by `hostCalls` (extract/host.ts), which drains them. */
  calls: HostCall[];
  /**
   * The last `HISTORY` calls, oldest first, never drained: for readers that
   * keep their own place (`hostCallsSince`).
   */
  history: HostCall[];
  /** Records not kept because their list was full (calls or settlements). */
  dropped: number;
  /** Rejections of the promises the host does not wait for (commit, refetch). */
  async: string[];
  /** Settlements of the calls whose settling is documented, oldest first. */
  settled: HostSettlement[];
  /**
   * Every call that returned a promise, and how it has settled so far,
   * oldest first; never drained. A pending one is kept until it settles
   * (`trackPromise`). Read by extract/lifecycle.ts for the promises pending
   * when a runtime is disposed.
   */
  promises: HostPromise[];
};

/** A call's promise (`seq` is the call's) and how it has settled so far. */
export type HostPromise = { seq: number; call: string; state: "pending" | "resolved" | "rejected" };

export function hostLog(window: Window): HostLog {
  const w = window as unknown as Record<string, HostLog | undefined>;
  let log = w[HOST_LOG_KEY];
  if (!log) {
    log = { seq: 0, calls: [], history: [], dropped: 0, async: [], settled: [], promises: [] };
    w[HOST_LOG_KEY] = log;
  }
  return log;
}

/** How many promises `promises` holds; settled ones go first. */
const MAX_PROMISES = 50;

/**
 * Adds a call's promise to `promises` as pending and returns its record, for
 * the caller to mark when it settles. Over `MAX_PROMISES`, the oldest
 * settled records go first; a pending one goes only when every record is
 * pending (then the oldest, and a reader that looks for it finds nothing).
 */
export function trackPromise(log: HostLog, seq: number, call: string): HostPromise {
  const rec: HostPromise = { seq, call, state: "pending" };
  log.promises.push(rec);
  for (let i = 0; i < log.promises.length && log.promises.length > MAX_PROMISES; i++) {
    if (log.promises[i]!.state !== "pending") log.promises.splice(i--, 1);
  }
  if (log.promises.length > MAX_PROMISES) log.promises.shift();
  return rec;
}

/** How many records `calls`, `settled` and `async` hold before dropping. */
export const MAX_CALLS = 20;
/** How many calls `history` keeps. */
const HISTORY = 200;

/** Logs one call: for `hostCalls` to drain, and in the history. */
export function logCall(log: HostLog, rec: HostCall): void {
  if (log.calls.length < MAX_CALLS) log.calls.push(rec);
  else log.dropped += 1;
  log.history.push(rec);
  if (log.history.length > HISTORY) log.history.shift();
}

/**
 * The calls logged after `seq`, oldest first, without draining anything: a
 * reader passes the last `seq` it read. Only the last `HISTORY` are kept.
 */
export function hostCallsSince(window: Window, seq: number): HostCall[] {
  return hostLog(window).history.filter((c) => c.seq > seq);
}

