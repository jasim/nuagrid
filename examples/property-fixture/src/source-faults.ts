// Test-only forced faults (`faults=1`), for the lifecycle specs. The page
// wraps its adapter with `faultingAdapter`, innermost of the fixture's
// wrappers (the insert log, src/insert-log.ts, then sees its faults), and
// sets `window.__nuagridFixtureFaults` (`FixtureFaults`,
// src/lifecycle-view.ts):
// - `armBadInsertIdentity()`: the next row insert any level answers comes
//   back with an empty row key, after the source stored the row under its
//   own. An insert's answer must carry the saved row's key (the adapter's
//   obligations); the grid reads an answer without one as a lost answer, so
//   the draft is marked "may have been saved" and its level fetches at once,
//   and a fetch that shows the stored key retires it as saved. The runtime
//   does not fault.
// - `notifyThrow(path)`: the adapter tells the grid the rows at `path`
//   changed, and answers the fetch that follows with the level's last rows
//   and its first row repeated at the end. The grid rejects an answer with a
//   duplicate row key: the fetch fails, and the level goes to
//   `refreshError` and keeps its last rows until a later fetch lands.
// Each answers a short status and records it in `log()`; neither throws.
// Without `faults=1` the page does not use this module.

import type { AdapterLevel, CommitResult, FetchAnswer, GridPath, TreeNode } from "@nuagrid/grid";
import { andThen, wrapLevels, type FixtureAdapter } from "./adapter-wrap";
import type { FaultRecord, FixtureFaults } from "./lifecycle-view";

declare global {
  interface Window {
    __nuagridFixtureFaults?: FixtureFaults;
  }
}

const KEEP = 20;

type FaultLevel = { fire(): string };

const faults = {
  installed: false,
  insertArmed: false,
  seq: 0,
  log: [] as FaultRecord[],
  // The adapter level the grid built last, per path.
  levels: new Map<string, FaultLevel>(),
};

function recordFault(fault: FaultRecord["fault"], path: string | null, result: string): string {
  faults.log.push({ seq: ++faults.seq, fault, path, result });
  while (faults.log.length > KEEP) faults.log.shift();
  return result;
}

function installFaults(): void {
  if (faults.installed) return;
  faults.installed = true;
  window.__nuagridFixtureFaults = Object.freeze({
    armBadInsertIdentity() {
      if (faults.insertArmed) return recordFault("bad-insert-identity", null, "already armed");
      faults.insertArmed = true;
      return recordFault("bad-insert-identity", null, "armed");
    },
    notifyThrow(path: string) {
      const level = faults.levels.get(path);
      return recordFault("notify-throw", path, level ? level.fire() : "no level");
    },
    armed: () => faults.insertArmed,
    log: () => faults.log.map((r) => ({ ...r })),
  });
}

/** What the faulting wrapper keeps of one level path. */
type LevelSeen = {
  /** The rows of the last fetch answer the grid was given, or null before one. */
  rows: readonly TreeNode[] | null;
  /** The next fetch answers with the first row repeated. */
  duplicate: boolean;
};

/** Wraps the page's adapter so every level it builds can be faulted; sets the global. */
export function faultingAdapter<A extends FixtureAdapter>(adapter: A): A {
  installFaults();
  // Who to tell that a level's rows changed: the grid's kernel, once it
  // listens.
  let notify: ((path: GridPath) => void) | null = null;
  const seen = new Map<GridPath, LevelSeen>();
  const wrapped = wrapLevels(adapter, (level, path) => faultLevel(level, path));

  function faultLevel(level: AdapterLevel, path: GridPath): AdapterLevel {
    const mine: LevelSeen = { rows: null, duplicate: false };
    seen.set(path, mine);
    const handle: FaultLevel = {
      fire() {
        if (!notify) return "no subscriber";
        if (mine.rows === null) return "not ready";
        if (mine.rows.length === 0) return "no rows";
        mine.duplicate = true;
        notify(path);
        return "published";
      },
    };
    faults.levels.set(path, handle);
    const commit = level.commit;
    return {
      ...level,
      fetch(signal) {
        const f = level.fetch(signal);
        return {
          request: f.request,
          answer: andThen(f.answer, (rows): FetchAnswer => {
            if (!mine.duplicate || rows.nodes.length === 0) {
              if (!signal.aborted) mine.rows = rows.nodes;
              return rows;
            }
            mine.duplicate = false;
            const { change: _change, ...rest } = rows;
            return { ...rest, nodes: [...rows.nodes, rows.nodes[0]!] };
          }),
        };
      },
      dispose() {
        if (faults.levels.get(path) === handle) faults.levels.delete(path);
        if (seen.get(path) === mine) seen.delete(path);
        level.dispose?.();
      },
      ...(commit
        ? {
            commit(ops) {
              return andThen(commit(ops), (results): readonly CommitResult[] => {
                if (!faults.insertArmed || !Array.isArray(results)) return results;
                return results.map((result, i) => {
                  const op = ops[i];
                  if (!faults.insertArmed || op?.kind !== "insert" || result.status !== "fulfilled") return result;
                  faults.insertArmed = false;
                  const value = result.value as TreeNode | { node: TreeNode } | undefined;
                  const node = value && "node" in value ? value.node : (value as TreeNode | undefined) ?? op.node;
                  recordFault("bad-insert-identity", path, "answered " + String(node.rowKey) + " as an empty key");
                  const bad = { ...node, rowKey: "" };
                  return { status: "fulfilled", value: value && "node" in value ? { ...value, node: bad } : bad };
                });
              });
            },
          }
        : {}),
    };
  }

  return {
    ...wrapped,
    // The kernel listens here; the adapter's own changes still reach it.
    onRowsChanged(fn: (path: GridPath) => void) {
      notify = fn;
      const off = adapter.onRowsChanged?.(fn);
      return () => {
        if (notify === fn) notify = null;
        off?.();
      };
    },
  };
}
