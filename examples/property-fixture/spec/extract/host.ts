// Reader for the host actions (lib/host.ts): the calls made since the
// previous state, drained from `window.__nuagridHostLog`, each with what was
// on screen once the page settled after it. For a write, that is the
// written cell's text and stored value now; for every call, the open editor
// now. The rules in properties/host-api.ts compare these with what the call
// saw synchronously. It also drains how the promises of documented settling
// (`removeRow`) settled since the previous state, and counts the `removeRow`
// promises still pending.
//
// Same rules as the other readers (see core.ts): never throws, bound to a
// top-level const, DOM and `window` only inside the function.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { hostLog, type HostCall, type HostSettlement } from "../lib/host-log.ts";
import { SEL, levelRoots, pathOf } from "../lib/dom.ts";
import { pageActionLog } from "../lib/custom.ts";
import { levelFull } from "./core.ts";
import { readableRuntime } from "./debug.ts";

export type SettledCall = HostCall & {
  /** Writes: the cell's text in the DOM in this state (null when not rendered). */
  textNow?: string | null;
  /**
   * Writes: the text this column showed earlier in the run for the same
   * written value, when it differs from `textNow` (else null).
   */
  textConflict?: string | null;
  /** Writes and `drafts.add`: the row is not rendered in the DOM in this state. */
  goneNow?: boolean;
  /**
   * `drafts.add`: the row is in its level's displayed order (the bridge's),
   * mounted or not; null without the bridge. Read only under a declared row
   * window, where a displayed row need not be mounted.
   */
  displayedNow?: boolean | null;
};

export type HostSnapshot = {
  /** Whether the page has the host handle at all. */
  handle: boolean;
  calls: SettledCall[];
  dropped: number;
  async: string[];
  /**
   * The promises of documented settling (`removeRow`) that settled since the
   * previous state, each with its call's `seq` and what was promised.
   */
  settled: HostSettlement[];
  /**
   * The open editor now, as `editorBefore` in the records, with the grid's
   * `startValue` for it (the cell's value when the edit opened). Used to say
   * which case a write is in, never as proof.
   */
  editorNow: { path: string; rowId: string; colId: string; id: number; pending: JSON; startValue: JSON } | null;
  /**
   * Cell changes, row creations and row removals the data source received
   * since the previous state, from the test page's recorder
   * (`sourceWritesSince`, src/host.ts), whoever made them: a host call or
   * the user's edit.
   */
  sourceLog: SourceLogEntry[];
  /**
   * Commits out at the data source's adapter now (`sourceCommitsOut()`,
   * src/host.ts; 0 without it): a write made while one is out waits its
   * turn and is not yet in `sourceLog`.
   */
  commitsOut: number;
  /** The page shows draft rows (`?drafts=1`), so a host may add drafts. */
  draftRows: boolean;
};

export type SourceLogEntry = { op: string; path: string; rowKey: string; colId: string | null; value: JSON };

export const EMPTY_HOST_SNAPSHOT: HostSnapshot = { handle: false, calls: [], dropped: 0, async: [], settled: [], editorNow: null, draftRows: false, sourceLog: [], commitsOut: 0 };

const SOURCE_SEEN_KEY = "__nuagridHostSourceSeen";
const MAX_SOURCE_LOG = 50;

/* eslint-disable @typescript-eslint/no-explicit-any */
function rowEl(document: Document, path: string, rowId: string): Element | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of Array.from(root.querySelectorAll(SEL.row))) {
      if (row.getAttribute("data-row-id") === rowId) return row;
    }
  }
  return null;
}

function textOf(document: Document, path: string, rowId: string, colId: string): string | null {
  const row = rowEl(document, path, rowId);
  const cell = row && row.querySelector('[data-grid-part="cell"][data-col-id="' + colId + '"]');
  return cell ? (cell.textContent ?? "") : null;
}

const SHOWN_KEY = "__nuagridHostShownText";

function plain(v: unknown): JSON {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as JSON;
  } catch {
    return String(v);
  }
}

export const hostCalls = extract((state: State): JSON => {
  try {
    const { document, window } = state;
    const h = (window as any).__nuagridHost;
    const log = hostLog(window);
    const calls = log.calls.splice(0) as SettledCall[];
    const dropped = log.dropped;
    log.dropped = 0;
    const async = log.async.splice(0);
    const settled = log.settled.splice(0);
    // No editor open without a readable runtime (none, disposed or faulted).
    const rt = readableRuntime<any>(window).runtime;
    let editorNow: HostSnapshot["editorNow"] = null;
    if (rt) {
      for (const level of rt.registeredLevels()) {
        const e = h.controllerFor(rt, level.path).getState().editing;
        if (e) {
          editorNow = {
            path: level.path,
            rowId: e.coord.rowId,
            colId: e.coord.colId,
            id: e.id,
            pending: e.pending ? plain(e.pending.value) : null,
            startValue: plain(e.startValue),
          };
          break;
        }
      }
    }
    // Text shown for each (column, written value) the first time it is
    // seen settled; later writes of the same value must show the same text.
    const w = window as unknown as Record<string, Record<string, string> | undefined>;
    const shownText = (w[SHOWN_KEY] ??= {});
    for (const c of calls) {
      if (c.path === null || c.rowId === null) continue;
      if (c.call === "drafts.add") {
        c.goneNow = !rowEl(document, c.path, c.rowId);
        const full = levelFull(window, c.path);
        c.displayedNow = full ? full.ids.indexOf(c.rowId) >= 0 : null;
        continue;
      }
      if (c.value === undefined || c.colId === null) continue;
      c.goneNow = !rowEl(document, c.path, c.rowId);
      c.textNow = textOf(document, c.path, c.rowId, c.colId);
      c.textConflict = null;
      if (c.outcome === "ok" && c.textNow !== null && c.colId !== "done") {
        const editing = !!rowEl(document, c.path, c.rowId)?.querySelector('[data-col-id="' + c.colId + '"][data-cell-status="editing"]');
        if (!editing) {
          const key = c.colId + "\t" + JSON.stringify(c.value);
          const seen = shownText[key];
          if (seen === undefined) shownText[key] = c.textNow;
          else if (seen !== c.textNow) c.textConflict = seen;
        }
      }
    }
    const draftRows = new URLSearchParams(window.location.search).get("drafts") === "1";
    const sourceLog: SourceLogEntry[] = [];
    if (h && typeof h.sourceWriteSeq === "function") {
      const seen = window as unknown as Record<string, number | undefined>;
      const since = seen[SOURCE_SEEN_KEY] ?? h.sourceWriteSeq();
      for (const w of h.sourceWritesSince(since) as any[]) {
        if (sourceLog.length < MAX_SOURCE_LOG) {
          sourceLog.push({ op: w.op, path: w.path, rowKey: w.rowKey, colId: w.colId, value: plain(w.value) });
        }
      }
      seen[SOURCE_SEEN_KEY] = h.sourceWriteSeq();
    }
    const commitsOut = h && typeof h.sourceCommitsOut === "function" ? Number(h.sourceCommitsOut()) : 0;
    return { handle: !!h, calls, dropped, async, settled, editorNow, draftRows, sourceLog, commitsOut } as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor hostCalls: " + String(e));
    } catch {
      // nothing left to do
    }
    return EMPTY_HOST_SNAPSHOT as unknown as JSON;
  }
});
/* eslint-enable @typescript-eslint/no-explicit-any */
