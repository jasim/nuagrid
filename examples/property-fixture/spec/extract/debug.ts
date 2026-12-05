// Reader for the debug bridge (the peek-inside window,
// `window.__nuagridDebug`): a digest of what the grid itself thinks, which
// the screen does not show. It returns `null` when the bridge is absent, and
// rules that need it then pass (`whenBridge` in lib/formulas.ts), so the same
// rules run against a page without it.
//
// Same size rule as `rows` in core.ts: per level, row ids in order (one
// newline-joined string without the `<path>#` prefix, the `rows` cell's
// format, so `rowIdsOf` in lib/formulas.ts reads both) and full rows (with
// `raw`) only for the cursor row and its neighbours. The bridge is
// `packages/grid/testing/debug-bridge.ts`, mounted by the test page's
// `src/debug.ts`. Some of its functions and fields are optional and read
// here only when present (`runtimeMessage`, `eventsDropped`,
// `observerErrors`, `bridgeErrors`, the per-level `error`, `parent`, `shown`,
// `appliedQuery`, `seq` on events, and `rowSelectable` on rows, digested
// here per level as `selectable`: how many displayed rows a row cursor can
// rest on, or `null` when the bridge does not report it). The bridge promises never to throw, but every call
// is still guarded, since a throw here would end the run with exit 1.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import type { DebugRuntimeState } from "../../../../packages/grid/testing/bridge-contract.ts";
import { focusHoldOf, pinnedColumnsOf, pinnedRowsOf } from "../lib/pinned.ts";

type BridgeRow = {
  id: string;
  kind: string;
  depth: number | null;
  parentId: string | null;
  expanded: boolean | null;
  raw: Record<string, unknown>;
  rowSelectable?: boolean;
};

type BridgeLevel = {
  path: string;
  status: string;
  sort: unknown;
  filter: unknown;
  rows: BridgeRow[];
  [extra: string]: unknown;
};

type Bridge = {
  runtime(): string;
  levels(): BridgeLevel[];
  interaction(): {
    cellCursor: { path: string; rowId: string; colId: string } | null;
    rowCursor: { path: string; rowId: string } | null;
    perLevel: Record<string, unknown>;
  };
  counters(): Record<string, number>;
  renders(): unknown;
  events(): Array<{ seq?: number; type: string; payload: unknown }>;
  lastCopy(): string | null;
  runtimeMessage?(): string | null;
  eventsDropped?(): number;
  observerErrors?(): Array<{ seq: number; message: string }>;
  bridgeErrors?(): string[];
  columns?(): Record<string, string[]>;
  windowing?(): { rows: boolean; columns: boolean; pinnedRows?: Record<string, string[]>; pinnedColumns?: Record<string, string[]> };
};

/**
 * The runtime the host handle (`window.__nuagridHost`) holds, when the
 * bridge's `runtime()` says it is `live`; otherwise `null`, with the state
 * that says why. The bridge and the host handle are mounted on the same
 * runtime in one call (src/debug.ts), and the bridge classifies a refused
 * read (`runtimeFailureOf`, packages/grid/testing/bridge-contract.ts), so a
 * disposed or faulted runtime is no runtime to a reader, not a reader
 * error; the fault itself is the lifecycle reader's (extract/lifecycle.ts)
 * and `bridgeRuntimeLive`'s (properties/structure.ts, half of
 * `bridgeHealthy`). A runtime faults or is disposed only in a task of
 * its own (a source's answer, a React cleanup, an action), never during a
 * read, so the answer holds for the rest of the reader's synchronous call.
 * Without the bridge or the host handle: `unmounted`.
 */
export function readableRuntime<R>(window: Window): { runtime: R | null; state: DebugRuntimeState } {
  const w = window as unknown as { __nuagridDebug?: { runtime(): DebugRuntimeState }; __nuagridHost?: { runtime(): R | null } };
  if (!w.__nuagridDebug || !w.__nuagridHost) return { runtime: null, state: "unmounted" };
  const state = w.__nuagridDebug.runtime();
  return { runtime: state === "live" ? w.__nuagridHost.runtime() : null, state };
}

const MAX_EVENTS = 10;

function call<T>(errors: string[], name: string, f: () => T): T | null {
  try {
    return f();
  } catch (e) {
    errors.push(name + ": " + String(e));
    return null;
  }
}

/** Round-trips a bridge value through JSON, dropping what does not serialise. */
function plain(value: unknown): JSON {
  try {
    return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as JSON);
  } catch {
    return null;
  }
}

export const debug = extract((state: State): JSON => {
  try {
    const bridge = (state.window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
    if (!bridge) return null;
    const errors: string[] = [];
    const interaction = call(errors, "interaction", () => bridge.interaction());
    const cursorPath = interaction?.cellCursor?.path ?? interaction?.rowCursor?.path ?? null;
    const cursorRow = interaction?.cellCursor?.rowId ?? interaction?.rowCursor?.rowId ?? null;
    const bridgeLevels = call(errors, "levels", () => bridge.levels()) ?? [];
    const columns = (bridge.columns ? call(errors, "columns", () => bridge.columns!()) : null) ?? {};
    const declared = (bridge.windowing ? call(errors, "windowing", () => bridge.windowing!()) : null) ?? { rows: false, columns: false };
    const pinnedRows = pinnedRowsOf(bridgeLevels, interaction, declared, focusHoldOf(state.window));
    const pinnedCols = pinnedColumnsOf(interaction, columns, declared);
    const levels = bridgeLevels.map((level) => {
      const { rows, ...rest } = level;
      const ids = (rows ?? []).map((r) => r.id);
      const at = level.path === cursorPath ? ids.indexOf(cursorRow ?? "") : -1;
      const detail = at < 0 ? [] : (rows ?? []).slice(Math.max(0, at - 1), at + 2);
      const idPrefix = level.path + "#";
      const short = ids.map((id) => (id.startsWith(idPrefix) ? id.slice(idPrefix.length) : "=" + id));
      const reported = (rows ?? []).some((r) => typeof r.rowSelectable === "boolean");
      const selectable = reported ? (rows ?? []).filter((r) => r.rowSelectable === true).length : null;
      // `cols`: the schema's column order (null when the bridge does not
      // report it); `pinned`: what a window keeps mounted (lib/window.ts).
      const cols = columns[level.path] ?? null;
      return { ...rest, count: ids.length, selectable, idPrefix, ids: short.join("\n"), detail, cols, pinned: { rows: pinnedRows[level.path] ?? [], cols: pinnedCols[level.path] ?? [] } };
    });
    const events = call(errors, "events", () => bridge.events()) ?? [];
    const last = events[events.length - 1];
    const dropped = bridge.eventsDropped ? call(errors, "eventsDropped", () => bridge.eventsDropped!()) : null;
    const observerErrors = bridge.observerErrors
      ? call(errors, "observerErrors", () => bridge.observerErrors!().slice(-MAX_EVENTS))
      : null;
    return plain({
      runtime: call(errors, "runtime", () => bridge.runtime()),
      // Whether the page declared a row or column window (lib/window.ts).
      windowing: { rows: declared.rows === true, columns: declared.columns === true },
      runtimeMessage: bridge.runtimeMessage ? call(errors, "runtimeMessage", () => bridge.runtimeMessage!()) : null,
      levels,
      interaction,
      counters: call(errors, "counters", () => bridge.counters()),
      // Events: the total recorded so far (the last `seq`, or the ring size
      // plus the dropped count without `seq`) and the last few entries. Use
      // `seq` to find events new since a previous state.
      eventCount: typeof last?.seq === "number" ? last.seq : events.length + (dropped ?? 0),
      lastEvents: events.slice(-MAX_EVENTS),
      lastCopy: call(errors, "lastCopy", () => bridge.lastCopy()),
      observerErrors,
      bridgeErrors: bridge.bridgeErrors ? call(errors, "bridgeErrors", () => bridge.bridgeErrors!()) : null,
      errors,
    });
  } catch (e) {
    return { runtime: null, windowing: { rows: false, columns: false }, runtimeMessage: null, levels: [], interaction: null, counters: null, eventCount: 0, lastEvents: [], lastCopy: null, observerErrors: null, bridgeErrors: null, errors: ["debug: " + String(e)] };
  }
});

/**
 * A count that grows whenever a write is made or reaches the data source:
 * the counting data source's write counters (the grid's `edit`, `saveDraft`
 * and `remove` calls, counted when the write is made; the bridge's
 * `counters()`) plus the test page's recorder of what reached the adapter
 * (`__nuagridHost.sourceWriteSeq()`, src/host.ts). The grid sends one
 * commit at a time per data source, so a write made while one is out
 * reaches the adapter later: a reader that asks "was a write made between
 * two reads" compares this count, not the recorder alone. 0 without either.
 */
export function writeCount(window: Window): number {
  const w = window as unknown as {
    __nuagridDebug?: { counters?: () => Record<string, number> };
    __nuagridHost?: { sourceWriteSeq?: () => number };
  };
  let n = 0;
  try {
    const c = w.__nuagridDebug?.counters?.() ?? {};
    n += (c.sourceApplyChangesCalls ?? 0) + (c.sourceCreateNodeCalls ?? 0) + (c.sourceRemoveNodeCalls ?? 0);
  } catch {
    // no bridge to read
  }
  try {
    n += Number(w.__nuagridHost?.sourceWriteSeq?.() ?? 0);
  } catch {
    // no recorder to read
  }
  return n;
}

/**
 * The guard for "the rows may have changed because of a write", the one
 * place it is defined: `writeCount` plus the commits the data source's
 * adapter answered (`__nuagridHost.sourceCommitAnswers()`, src/host.ts).
 * Rows change when a write is made and again when its commit comes back: a
 * draft becomes a data row under its saved key, a refused remove shows its
 * row again, an answered set shows the answer's value
 * (packages/grid/src/core/sync/DESIGN.md, the `apply` table and "A snapshot
 * marks a draft by its row kind"). Rules that mean "a write was made" use
 * `writeCount`. Only equality across reads means anything.
 */
export function rowsEpoch(window: Window): number {
  let n = writeCount(window);
  try {
    n += Number((window as unknown as { __nuagridHost?: { sourceCommitAnswers?: () => number } }).__nuagridHost?.sourceCommitAnswers?.() ?? 0);
  } catch {
    // no recorder to read
  }
  return n;
}
