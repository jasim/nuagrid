// The test page's handle to the grid's public host API
// (`window.__nuagridHost`), and a recorder of what the data source receives,
// for specs that call the grid the way an
// application does while the user is working: cursor and focus commands,
// `writeCell`, drafts, expand and collapse, refetch.
//
// It holds the runtime mounted now and the public functions a host imports
// from `@nuagrid/grid`. Spec handlers run in the page but are bundled apart
// from it, so they cannot import the grid themselves: a second copy of the
// module would not know this runtime (`cursorManagerFor` keys its wrappers
// on the runtime object). Nothing here touches the grid's DOM or adds a prop;
// it is the same API an application has. Kept for the page's lifetime, like
// `window.__nuagridDebug`; between mounts `runtime()` returns null.

import {
  capabilitiesFor,
  childPath,
  controllerFor,
  cursorManagerFor,
  makeRowId,
  rowKeyOfRowId,
  trailingEdge,
  type AdapterLevel,
  type CommitOp,
  type CommitResult,
  type GridPath,
  type GridRuntime,
  type TreeNode,
} from "@nuagrid/grid";
import { andThen, callCommit, onRows, wrapLevels, type FixtureAdapter } from "./adapter-wrap";

/**
 * One write as it reached the data source's adapter, outside the grid: an op
 * of a commit the grid sent (`set`: a cell's new value; `insert`: a new row,
 * its columns as `value`; `remove`: a row, `colId` and `value` null). The
 * recorder is the fixture's one record of the writes the grid sent: `seq`
 * grows with each, so a reader that compares `sourceWriteSeq()` across
 * states knows whether any write reached the source in between. A write is
 * recorded when its commit goes out, which is when it is made, unless a
 * commit is in flight (one at a time per data source): then it waits its
 * turn. Ops of one commit are recorded in op order.
 */
export type SourceWrite = {
  readonly seq: number;
  readonly path: string;
  readonly op: CommitOp["kind"];
  readonly rowKey: string;
  readonly colId: string | null;
  readonly value: unknown;
};

const MAX_SOURCE_WRITES = 200;
const sourceWrites: SourceWrite[] = [];
let sourceSeq = 0;
// Commits sent to the newest recording adapter and not yet answered.
let commitsOut = 0;
// Commits the adapter answered (its results came back, or it threw or
// rejected), counted before the grid acts on the answer, whichever recording
// adapter made them. For `sourceCommitAnswers`.
let commitAnswers = 0;

function recordWrite(entry: Omit<SourceWrite, "seq">): void {
  sourceWrites.push({ seq: ++sourceSeq, ...entry });
  if (sourceWrites.length > MAX_SOURCE_WRITES) sourceWrites.shift();
}

/**
 * What the source holds, per level path, as the adapter of the page's newest
 * data source learned it: the rows of the level's last fetch answer, with
 * each write answered since applied (a set's value, an inserted row, a
 * removed row). For `sourceValue`.
 */
let held = new Map<string, TreeNode[]>();

function heldAnswer(path: string, op: CommitOp, result: CommitResult): void {
  if (result.status !== "fulfilled") return;
  const rows = held.get(path);
  if (!rows) return;
  const value = result.value as { values?: Record<string, unknown>; node?: TreeNode; rowKey?: unknown } | undefined;
  switch (op.kind) {
    case "set": {
      const at = rows.findIndex((n) => String(n.rowKey) === String(op.rowKey));
      if (at < 0) return;
      const saved = value?.values && op.colId in value.values ? value.values[op.colId] : op.value;
      rows[at] = { ...rows[at]!, columns: { ...rows[at]!.columns, [op.colId]: saved } };
      return;
    }
    case "insert": {
      const node = value && typeof value.rowKey === "string" ? (value as unknown as TreeNode) : value?.node ?? op.node;
      rows.push(node);
      return;
    }
    case "remove": {
      const at = rows.findIndex((n) => String(n.rowKey) === String(op.rowKey));
      if (at >= 0) rows.splice(at, 1);
      return;
    }
  }
}

function recordingLevel(level: AdapterLevel, path: GridPath, store: Map<string, TreeNode[]>): AdapterLevel {
  const commit = level.commit;
  return {
    ...level,
    fetch(signal) {
      const f = level.fetch(signal);
      return {
        request: f.request,
        answer: onRows(f.answer, (rows) => {
          if (!signal.aborted) store.set(path, [...rows.nodes]);
        }),
      };
    },
    ...(commit
      ? {
          commit(ops) {
            for (const op of ops) {
              if (op.kind === "set") {
                recordWrite({ path, op: "set", rowKey: String(op.rowKey), colId: String(op.colId), value: op.value });
              } else if (op.kind === "insert") {
                recordWrite({ path, op: "insert", rowKey: String(op.node.rowKey), colId: null, value: op.node.columns });
              } else {
                recordWrite({ path, op: "remove", rowKey: String(op.rowKey), colId: null, value: null });
              }
            }
            const mine = store === held;
            if (mine) commitsOut++;
            return andThen(callCommit(commit, ops), (results) => {
              commitAnswers++;
              if (mine && store === held) {
                commitsOut--;
                results.forEach((r, i) => heldAnswer(path, ops[i]!, r));
              }
              return results;
            });
          },
        }
      : {}),
  };
}

/**
 * Wraps the page's adapter so every op the grid commits is recorded with its
 * level path, for `sourceWritesSince`, and what each level's source holds is
 * kept, for `sourceValue`.
 * Test-only: the host rules check what reached the source, not what the
 * grid's own model echoes back.
 */
export function recordingAdapter<A extends FixtureAdapter>(adapter: A): A {
  const store = new Map<string, TreeNode[]>();
  held = store;
  commitsOut = 0;
  return wrapLevels(adapter, (level, path) => recordingLevel(level, path, store));
}

type TreeNodeLike = {
  readonly rowKey: unknown;
  readonly levelName: string;
  readonly columns: Readonly<Record<string, unknown>>;
  readonly children?: Readonly<Record<string, TreeNodeLike | readonly TreeNodeLike[]>>;
};

function findNode(nodes: readonly TreeNodeLike[], rowKey: string): TreeNodeLike | null {
  for (const node of nodes) {
    if (String(node.rowKey) === rowKey) return node;
    // A tree level nests its own rows; other levels' rows live in their own
    // levels.
    for (const child of Object.values(node.children ?? {})) {
      const list = (Array.isArray(child) ? child : [child]) as readonly TreeNodeLike[];
      const found = findNode(
        list.filter((n) => n.levelName === node.levelName),
        rowKey,
      );
      if (found) return found;
    }
  }
  return null;
}

/**
 * The value the data source holds for one cell, as its adapter last learned
 * it (`held`), not read from the grid. `found` is false when that level was
 * never fetched or its rows have no such row.
 */
function sourceValue(path: string, rowKey: string, colId: string): { found: boolean; value: unknown } {
  const rows = held.get(path);
  if (!rows) return { found: false, value: undefined };
  const node = findNode(rows as readonly TreeNodeLike[], rowKey);
  return node ? { found: true, value: node.columns[colId] } : { found: false, value: undefined };
}

export type FixtureHostApi = {
  /** The runtime mounted now, or null while the grid is unmounted. */
  runtime(): GridRuntime | null;
  /**
   * Disposes the runtime mounted now as a host that renders it does: it
   * disposes it and stops drawing its grid in the same act, since every read
   * on a disposed runtime throws by design (runtime README "Disposal"). The
   * grid's component stays mounted, holding the disposed runtime (`runtime()`
   * still returns it), until the mount toggle replaces it. Does nothing when
   * no runtime is mounted or it is disposed already.
   */
  disposeRuntime(): void;
  readonly cursorManagerFor: typeof cursorManagerFor;
  readonly controllerFor: typeof controllerFor;
  readonly makeRowId: typeof makeRowId;
  readonly childPath: typeof childPath;
  readonly trailingEdge: typeof trailingEdge;
  readonly rowKeyOfRowId: typeof rowKeyOfRowId;
  /** What a row of each kind can do (which rows hold a cell or row cursor, take writes, join a selection). */
  readonly capabilitiesFor: typeof capabilitiesFor;
  /** The last write that reached the data source's adapter, numbered from 1 (0: none yet). */
  sourceWriteSeq(): number;
  /** Commits the data source's adapter answered so far (results back, or it threw or rejected). */
  sourceCommitAnswers(): number;
  /**
   * Writes that reached the data source's adapter after `seq`, oldest first (see `SourceWrite`). Only the last
   * `MAX_SOURCE_WRITES` are kept: fewer than `sourceWriteSeq() - seq` come
   * back when older ones were dropped.
   */
  sourceWritesSince(seq: number): readonly SourceWrite[];
  /**
   * Commits the grid sent to the data source's adapter and that are not yet
   * answered (the grid keeps at most one out per data source; a write made
   * meanwhile waits its turn and reaches the adapter later).
   */
  sourceCommitsOut(): number;
  /** What the data source holds for a cell now, as its adapter last learned it (`found` false: no such row there). */
  sourceValue(path: string, rowKey: string, colId: string): { found: boolean; value: unknown };
  /**
   * What a draft row holds for a cell now: a draft lives in the data
   * source's log until its insert is answered, and the level's drafts show
   * it (`found` false: no such draft).
   */
  draftValue(path: string, rowKey: string, colId: string): { found: boolean; value: unknown };
};

declare global {
  interface Window {
    __nuagridHost?: FixtureHostApi;
  }
}

export type FixtureHost = {
  /**
   * Points the handle at a runtime, with the page's function that stops
   * drawing its grid; returns the function that clears it.
   */
  mount(runtime: GridRuntime, stopDrawing: () => void): () => void;
};

export function installHost(): FixtureHost {
  let current: { runtime: GridRuntime; stopDrawing: () => void } | null = null;
  window.__nuagridHost = Object.freeze({
    runtime: () => current?.runtime ?? null,
    disposeRuntime: () => {
      if (!current || current.runtime.isDisposed()) return;
      current.runtime.dispose();
      current.stopDrawing();
    },
    cursorManagerFor,
    controllerFor,
    makeRowId,
    childPath,
    trailingEdge,
    rowKeyOfRowId,
    capabilitiesFor,
    sourceWriteSeq: () => sourceSeq,
    sourceCommitAnswers: () => commitAnswers,
    sourceWritesSince: (seq: number) => sourceWrites.filter((w) => w.seq > seq),
    sourceCommitsOut: () => commitsOut,
    sourceValue,
    draftValue: (path: string, rowKey: string, colId: string) => {
      try {
        const drafts = current?.runtime.level(path as GridPath).drafts.get() ?? [];
        const draft = drafts.find((d) => String(d.rowKey) === rowKey);
        return draft ? { found: true, value: draft.columns[colId] } : { found: false, value: undefined };
      } catch {
        return { found: false, value: undefined };
      }
    },
  });
  return {
    mount(runtime, stopDrawing) {
      const mounted = { runtime, stopDrawing };
      current = mounted;
      return () => {
        if (current === mounted) current = null;
      };
    },
  };
}
