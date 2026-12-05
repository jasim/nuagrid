// Test-only record of the row inserts that reach the data source's adapter,
// seen from the adapter's side: which level, the row key and columns the
// grid sent, and how the source answered (still pending, saved under which
// key, refused, or unknown). The draft rules (spec/properties/drafts.ts) take
// this as the ground truth of a save, rather than the grid's own events or
// draft state. An insert is recorded when the grid's commit carrying it goes
// out: each save attempt of a draft that reaches the source is one record,
// under the draft's key. A save the grid refuses itself (a draft under a
// refused insert) or drops before it is sent (at closing) never reaches it.
//
// It is on `window.__nuagridFixtureInserts` (its shape is
// src/insert-log-view.ts's), and it can inject faults into the inserts of a
// commit for the scratch specs that prove those rules fail
// (`window.__nuagridSourceFault`, set only by spec/scratch/drafts-broken.ts):
//
// - "alter":  the source stores `name` as "altered" instead of what was sent;
// - "drop":   the source answers "saved" but stores nothing;
// - "double": the source stores the row twice;
// - "store-then-refuse": the source stores the row, then answers with a
//   refusal.
//
// The wrapper sits between the grid's kernel and the fixture's adapter (the
// forced faults' wrapper, src/source-faults.ts, inside it) and hands every
// other call and op on unchanged.
//
// Each record names whose insert it is by stamps (src/App.tsx makes one
// stamps object per data source and sets its `runtime` as it makes each
// runtime): `runtime`, the lifecycle log's id of the newest runtime made
// with the data source (src/lifecycle.ts, `LifecycleRuntime.id`), and
// `serverGen`, the `gen()` of the fake REST server it went to (null on the
// in-memory source). A data source serves one grid, so with
// `strictSource=fresh` (and without `strict=1`) the runtime is the one the
// insert came from; with `strictSource=shared` the runtimes of a mount share
// the data source, and an insert is stamped with the newest. Readers pair
// records with a runtime or a server by these stamps (`currentRuntimeId`
// and `newestRuntimeId`, spec/extract/lifecycle.ts).

import type { AdapterLevel, CommitOp, CommitResult, GridPath, TreeNode } from "@nuagrid/grid";
import { andThen, callCommit, wrapLevels, type FixtureAdapter } from "./adapter-wrap";
import type { InsertRecord } from "./insert-log-view";

const LOG_SIZE = 200;

function plain(value: unknown): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(value ?? {})) as Record<string, unknown>;
  } catch {
    return {};
  }
}

type InsertLogStore = { entries: InsertRecord[]; next: () => number };

let pageStore: InsertLogStore | null = null;

function store(): InsertLogStore {
  if (!pageStore) {
    let seq = 0;
    const s: InsertLogStore = { entries: [], next: () => ++seq };
    pageStore = s;
    window.__nuagridFixtureInserts = Object.freeze({
      all: () => s.entries.map((e) => ({ ...e, columns: { ...e.columns } })),
    });
  }
  return pageStore;
}

/** What every record of one wrapped adapter carries (see the header); `runtime` may be set again. */
export type InsertStamps = { runtime: number; serverGen: number | null };

/** Wraps an adapter so every row insert it commits is logged (and, in scratch runs, faulted). */
export function insertLoggedAdapter<A extends FixtureAdapter>(adapter: A, stamps: InsertStamps): A {
  const log = store();
  return wrapLevels(adapter, (level, path) => logged(level, path, log, stamps));
}

function savedKeyOf(value: unknown, node: TreeNode): string {
  const v = value as { rowKey?: unknown; node?: { rowKey?: unknown } } | undefined;
  if (v && typeof v === "object" && "rowKey" in v) return String(v.rowKey);
  if (v && typeof v === "object" && v.node) return String(v.node.rowKey);
  return String(node.rowKey);
}

function logged(level: AdapterLevel, path: GridPath, log: InsertLogStore, stamps: InsertStamps): AdapterLevel {
  const commit = level.commit;
  if (!commit) return level;
  return {
    ...level,
    commit(ops) {
      const fault = window.__nuagridSourceFault ?? "";
      // Per op: its record (inserts only), and where its answer comes from
      // in the ops sent on (-1: answered here, not sent).
      const entries: (InsertRecord | null)[] = [];
      const sent: CommitOp[] = [];
      const at: number[] = [];
      const twice: number[] = [];
      for (const op of ops) {
        if (op.kind !== "insert") {
          entries.push(null);
          at.push(sent.push(op) - 1);
          twice.push(-1);
          continue;
        }
        const entry: InsertRecord = {
          seq: log.next(),
          runtime: stamps.runtime,
          serverGen: stamps.serverGen,
          path,
          rowKey: String(op.node.rowKey),
          columns: plain(op.node.columns),
          status: "pending",
          savedKey: null,
        };
        log.entries.push(entry);
        if (log.entries.length > LOG_SIZE) log.entries.shift();
        entries.push(entry);
        if (fault === "drop") {
          at.push(-1);
          twice.push(-1);
        } else if (fault === "alter") {
          at.push(sent.push({ ...op, node: { ...op.node, columns: { ...op.node.columns, name: "altered" } } }) - 1);
          twice.push(-1);
        } else {
          at.push(sent.push(op) - 1);
          twice.push(fault === "double" ? sent.push(op) - 1 : -1);
        }
      }
      const answer = (results: readonly CommitResult[]): readonly CommitResult[] =>
        ops.map((op, i): CommitResult => {
          const entry = entries[i];
          let result: CommitResult =
            at[i]! < 0 ? { status: "fulfilled", value: (op as Extract<CommitOp, { kind: "insert" }>).node } : results[at[i]!]!;
          const second = twice[i]! >= 0 ? results[twice[i]!]! : null;
          if (second && second.status !== "fulfilled") result = second;
          if (entry && result.status === "fulfilled" && fault === "store-then-refuse") {
            result = { status: "rejected", reason: new Error("fixture: stored, then refused (fault)") };
          }
          if (entry) {
            entry.status = result.status === "fulfilled" ? "saved" : result.status === "rejected" ? "refused" : "unknown";
            if (result.status === "fulfilled") entry.savedKey = savedKeyOf(result.value, (op as Extract<CommitOp, { kind: "insert" }>).node);
          }
          return result;
        });
      if (sent.length === 0) return answer([]);
      return andThen(callCommit(commit, sent), answer);
    },
  };
}
