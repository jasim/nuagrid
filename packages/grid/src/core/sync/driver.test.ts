// The data source over the kernel, driven through a controllable adapter:
// the tests written at the build for the log, the refresh, failures,
// inserts and closing, as DESIGN.md states them.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommitOp,
  CommitResult,
  FetchAnswer,
  LevelDataSource,
  WriteEvent,
} from "../data-sources/types";
import { childPath, rootPath, type GridPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import { DataSourceClosedError } from "./driver";
import { syncGridDataSource } from "./level";

const root = rootPath("items");
const row = (rowKey: string, v: unknown, extra: Record<string, unknown> = {}): TreeNode => ({
  rowKey,
  levelName: "items",
  columns: { v, ...extra },
});

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

// A server the test answers by hand: each fetch and each commit waits until
// the test settles it.
function harness(opts: { refreshDelay?: number; refreshMaxWait?: number; refetchOnChildWrite?: boolean; child?: boolean } = {}) {
  const fetches: { path: GridPath; d: Deferred<FetchAnswer> }[] = [];
  const commits: { path: GridPath; ops: readonly CommitOp[]; d: Deferred<readonly CommitResult[]> }[] = [];
  const events: string[] = [];
  const ds = syncGridDataSource({
    rootPath: root,
    level: (path) => ({
      fetch: () => {
        const d = deferred<FetchAnswer>();
        fetches.push({ path, d });
        return { request: {}, answer: d.promise };
      },
      commit: (ops) => {
        const d = deferred<readonly CommitResult[]>();
        commits.push({ path, ops, d });
        return d.promise;
      },
      ...(path === root && opts.refetchOnChildWrite === false ? { refetchOnChildWrite: false } : {}),
    }),
    canHaveChildRows: () => true,
    refreshDelay: opts.refreshDelay ?? 100,
    refreshMaxWait: opts.refreshMaxWait ?? 1000,
  });
  ds.onWrite!((e: WriteEvent) =>
    events.push(e.kind === "saved" ? `saved ${e.op.kind}` : `failed ${e.op.kind} ${e.mark}`),
  );
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const land = async (i: number, nodes: readonly TreeNode[]) => {
    fetches[i].d.resolve({ nodes });
    await flush();
  };
  const answer = async (i: number, results: readonly CommitResult[]) => {
    commits[i].d.resolve(results);
    await flush();
  };
  const values = (s: LevelDataSource) => s.state().snapshot.nodes.map((n) => `${n.rowKey}=${String(n.columns.v)}`);
  return { ds, fetches, commits, events, flush, land, answer, values };
}

const ok = (value: unknown = {}): CommitResult => ({ status: "fulfilled", value: value as never });
const lost: CommitResult = { status: "unknown", reason: "timeout" };
const no = (reason = "no"): CommitResult => ({ status: "rejected", reason });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the log", () => {
  it("a fetch sent before a write's answer and landing after keeps the answered value (R3); one sent after replaces it", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    void s.query!.refetch!(); // sent before the answer
    await h.answer(0, [ok()]);
    await h.land(1, [row("a", 1)]); // served before the write
    expect(h.values(s)).toEqual(["a=2"]);
    expect(s.state().snapshot.updating?.level).toBe(true);
    await vi.advanceTimersByTimeAsync(100); // the refresh, sent after the answer
    expect(h.fetches).toHaveLength(3);
    await h.land(2, [row("a", 3)]); // another client's value since
    expect(h.values(s)).toEqual(["a=3"]);
    expect(s.state().snapshot.updating).toBeUndefined();
  });

  it("an answer without values settles at the submitted value", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    expect(s.state().snapshot.cellWrites?.get("a")?.get("v")).toEqual({ kind: "pending" });
    await h.answer(0, [ok()]);
    expect(h.values(s)).toEqual(["a=2"]);
    expect(s.state().snapshot.cellWrites).toBeUndefined();
    expect(h.events).toEqual(["saved set"]);
  });

  it("changes at two levels reach the server one commit at a time, in made order", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    const lines = h.ds.resolveChild(root, "a", "lines");
    await h.land(1, [{ rowKey: "l", levelName: "lines", columns: { v: 0 } }]);
    lines.write!.edit([{ rowKey: "l", colId: "v", value: 1 }]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    expect(h.commits.map((c) => c.path)).toEqual([childPath(root, "a", "lines")]);
    await h.answer(0, [ok()]);
    expect(h.commits.map((c) => c.path)).toEqual([childPath(root, "a", "lines"), root]);
  });

  it("a newer set to a queued cell replaces it and goes to the back", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]); // goes out
    s.write!.edit([{ rowKey: "a", colId: "v", value: 3 }]);
    s.write!.edit([{ rowKey: "b", colId: "v", value: 3 }]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 4 }]);
    await h.answer(0, [ok()]);
    expect(h.commits[1].ops.map((op) => op.kind === "set" && `${op.rowKey}=${String(op.value)}`)).toEqual(["b=3", "a=4"]);
  });
});

describe("failures", () => {
  it("a commit that throws leaves its ops unknown; the level fetches at once and that fetch confirms or marks them", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    s.write!.edit([
      { rowKey: "a", colId: "v", value: 2 },
      { rowKey: "b", colId: "v", value: 2 },
    ]);
    h.commits[0].d.reject(new Error("network"));
    await h.flush();
    expect(h.events).toEqual([]); // nothing until the grid has read again
    expect(h.fetches).toHaveLength(2); // at once
    await h.land(1, [row("a", 2), row("b", 9)]);
    expect(h.events).toEqual(["saved set", "failed set unconfirmed"]);
    expect(s.state().snapshot.cellWrites?.get("b")?.get("v")).toMatchObject({ kind: "unconfirmed", value: 2 });
    expect(h.values(s)).toEqual(["a=2", "b=9"]);
    // Retry sends the value again.
    s.write!.retry("b", "v");
    expect(h.commits[1].ops).toMatchObject([{ kind: "set", rowKey: "b", value: 2 }]);
  });

  it("keep server value drops the op and sends nothing; the cell shows the server's value with no mark", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [lost]);
    await h.land(1, [row("a", 9)]);
    s.write!.keepServerValue("a", "v");
    expect(s.state().snapshot.cellWrites).toBeUndefined();
    expect(h.commits).toHaveLength(1);
    expect(h.ds.hasUnsavedWork!()).toBe(false);
  });

  it("a refused set shows a rejected mark keeping its value, until the cell is edited again", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [no("too big")]);
    expect(h.values(s)).toEqual(["a=1"]);
    expect(s.state().snapshot.cellWrites?.get("a")?.get("v")).toEqual({ kind: "rejected", reason: "too big", value: 2 });
    expect(h.events).toEqual(["failed set rejected"]);
    expect(h.ds.hasUnsavedWork!()).toBe(true);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 3 }]);
    expect(s.state().snapshot.cellWrites?.get("a")?.get("v")).toEqual({ kind: "pending" });
  });

  it("an unknown remove stays absent until a fetch that includes it lands, and is marked if that fetch shows the row", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    void s.write!.remove(["a"]);
    expect(h.values(s)).toEqual(["b=1"]);
    await h.answer(0, [lost]);
    expect(h.values(s)).toEqual(["b=1"]);
    await h.land(1, [row("a", 1), row("b", 1)]);
    expect(s.state().snapshot.rowWrites?.get("a")).toMatchObject({ kind: "unconfirmed" });
    expect(h.events).toEqual(["failed remove unconfirmed"]);
  });

  it("a failed refresh leaves the level dirty, in refreshError, and is retried", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [ok()]);
    await vi.advanceTimersByTimeAsync(100);
    h.fetches[1].d.reject(new Error("down"));
    await h.flush();
    expect(s.state().status).toBe("refreshError");
    expect(s.state().snapshot.updating?.level).toBe(true);
    expect(h.values(s)).toEqual(["a=2"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetches).toHaveLength(3);
    await h.land(2, [row("a", 2)]);
    expect(s.state().status).toBe("ready");
    expect(s.state().snapshot.updating).toBeUndefined();
  });

  it("an unknown op at a level in refreshError is resolved by a retried fetch", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [lost]);
    h.fetches[1].d.reject(new Error("down"));
    await h.flush();
    expect(s.state().status).toBe("refreshError");
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetches).toHaveLength(3);
    await h.land(2, [row("a", 2)]);
    expect(h.events).toEqual(["saved set"]);
  });

  // The view table, "answered, another epoch": nothing shows until a fetch
  // places the row, so the level keeps fetching, with backoff, until one lands.
  it("an insert answered under another epoch, at a level in refreshError, shows once a retried fetch lands", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    void s.query!.refetch!({ newEpoch: true });
    s.write!.addDraft(row("n", 5));
    void s.write!.saveDraft("n");
    h.fetches[1].d.reject(new Error("down"));
    await h.flush();
    expect(s.state().status).toBe("refreshError");
    await h.answer(0, [ok(row("n", 5))]);
    expect(h.values(s)).toEqual(["a=1"]);
    expect(s.state().snapshot.drafts).toBeUndefined();
    for (let i = 2; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.fetches).toHaveLength(i + 1);
      h.fetches[i].d.reject(new Error("down"));
      await h.flush();
      expect(s.state().status).toBe("refreshError");
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetches).toHaveLength(6);
    await h.land(5, [row("a", 1), row("n", 5)]);
    expect(s.state().status).toBe("ready");
    expect(h.values(s)).toEqual(["a=1", "n=5"]);
  });
});

describe("the refresh", () => {
  it("a burst of edits costs one fetch, refreshDelay after the last answer; nothing fetches while a write is out", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [ok()]);
    await vi.advanceTimersByTimeAsync(60);
    s.write!.edit([{ rowKey: "b", colId: "v", value: 2 }]);
    await vi.advanceTimersByTimeAsync(80);
    expect(h.fetches).toHaveLength(1); // b is out
    await h.answer(1, [ok()]);
    await vi.advanceTimersByTimeAsync(99);
    expect(h.fetches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fetches).toHaveLength(2);
  });

  it("refreshMaxWait fires with a write still out, and leaves it on top", async () => {
    const h = harness({ refreshDelay: 100, refreshMaxWait: 300 });
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [ok()]);
    for (let i = 0; i < 5; i++) {
      s.write!.edit([{ rowKey: "b", colId: "v", value: 10 + i }]);
      await vi.advanceTimersByTimeAsync(80);
      await h.answer(h.commits.length - 1, [ok()]);
    }
    expect(h.fetches.length).toBeGreaterThan(1);
    // Land what is out, then leave a write unanswered past refreshMaxWait.
    await h.land(h.fetches.length - 1, [row("a", 2), row("b", 14)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 3 }]);
    await h.answer(h.commits.length - 1, [ok()]);
    s.write!.edit([{ rowKey: "b", colId: "v", value: 99 }]);
    const fetched = h.fetches.length;
    const sent = h.commits.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(h.fetches).toHaveLength(fetched + 1);
    await h.land(fetched, [row("a", 3), row("b", 14)]);
    expect(h.commits).toHaveLength(sent); // b is still out
    expect(s.state().snapshot.nodes.map((n) => n.columns.v)).toEqual([3, 99]);
  });

  it("an open editor holds the refresh past refreshMaxWait; closing it lets it go", async () => {
    const h = harness({ refreshDelay: 100, refreshMaxWait: 300 });
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.editorOpen(true);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    await h.answer(0, [ok()]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetches).toHaveLength(1);
    s.write!.editorOpen(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.fetches).toHaveLength(2);
  });

  it("an edit at a detail level dirties the level above and its master row shows updating; refetchOnChildWrite: false opts out", async () => {
    for (const refetch of [true, false]) {
      const h = harness({ refetchOnChildWrite: refetch });
      const s = h.ds.rootSource();
      await h.land(0, [row("a", 1)]);
      const lines = h.ds.resolveChild(root, "a", "lines");
      await h.land(1, [{ rowKey: "l", levelName: "lines", columns: { v: 0 } }]);
      lines.write!.edit([{ rowKey: "l", colId: "v", value: 1 }]);
      await h.answer(0, [ok()]);
      expect(s.state().snapshot.updating).toEqual(refetch ? { level: true, rows: ["a"] } : undefined);
      await vi.advanceTimersByTimeAsync(100);
      const lines_ = childPath(root, "a", "lines");
      expect(h.fetches.slice(2).map((f) => f.path).sort()).toEqual(refetch ? [root, lines_].sort() : [lines_]);
    }
  });

  it("an answer that restates footer rows and parent values shows them at once", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1, { total: 1 })]);
    const lines = h.ds.resolveChild(root, "a", "lines");
    await h.land(1, [{ rowKey: "l", levelName: "lines", columns: { v: 1 } }]);
    lines.write!.edit([{ rowKey: "l", colId: "v", value: 5 }]);
    await h.answer(0, [ok({ footerRows: [{ rowKey: "sum", columns: { v: 5 } }], parentValues: { total: 5 } })]);
    expect(lines.state().snapshot.footerRows).toEqual([{ rowKey: "sum", columns: { v: 5 } }]);
    expect(s.state().snapshot.nodes[0].columns.total).toBe(5);
  });
});

describe("inserts", () => {
  // The log requeues a saved draft's insert at its back, so it goes out in
  // the order it was saved; on screen the draft keeps its place.
  it("a draft saved keeps its place among the drafts", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.addDraft(row("x", 1));
    s.write!.addDraft(row("y", 2));
    void s.write!.saveDraft("x").catch(() => {});
    expect(s.state().snapshot.drafts?.map((d) => `${d.rowKey}:${d.state.kind}`)).toEqual(["x:saving", "y:editing"]);
  });

  it("a fetch that brings a row before its insert's answer doesn't show it twice (R4)", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.addDraft(row("n", 5));
    const saved = s.write!.saveDraft("n");
    void s.query!.refetch!();
    await h.land(1, [row("a", 1), row("n", 5)]);
    expect(h.values(s)).toEqual(["a=1"]);
    expect(s.state().snapshot.drafts?.map((d) => `${d.rowKey}:${d.state.kind}`)).toEqual(["n:saving"]);
    await h.answer(0, [ok(row("n", 5))]);
    expect(h.values(s)).toEqual(["a=1", "n=5"]);
    expect(s.state().snapshot.drafts).toBeUndefined();
    await expect(saved).resolves.toMatchObject({ rowKey: "n" });
  });

  it("an insert answered with another key renames the ops queued on the draft", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, []);
    s.write!.addDraft(row("n", 5));
    void s.write!.saveDraft("n");
    s.write!.edit([{ rowKey: "n", colId: "v", value: 6 }]);
    await h.answer(0, [ok(row("srv-1", 5))]);
    expect(h.commits[1].ops).toMatchObject([{ kind: "set", rowKey: "srv-1", value: 6 }]);
    expect(h.values(s)).toEqual(["srv-1=6"]);
  });

  it("a refused insert refuses the ops on its row; saving again queues them behind the new insert", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, []);
    s.write!.addDraft(row("n", 5));
    void s.write!.saveDraft("n").catch(() => {});
    s.write!.edit([{ rowKey: "n", colId: "v", value: 6 }]);
    await h.answer(0, [no("dup")]);
    expect(s.state().snapshot.drafts?.[0].state).toEqual({ kind: "failed", reason: "dup" });
    expect(h.events).toEqual(["failed insert rejected"]);
    void s.write!.saveDraft("n");
    expect(h.commits[1].ops.map((op) => op.kind)).toEqual(["insert"]);
    await h.answer(1, [ok(row("n", 6))]);
    expect(h.commits[2].ops).toMatchObject([{ kind: "set", rowKey: "n", value: 6 }]);
  });

  it("an unknown insert holds the ops on its draft, passes ops on other rows, and is retired as saved by a fetch showing its key", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.addDraft(row("n", 5));
    void s.write!.saveDraft("n");
    await h.answer(0, [lost]);
    s.write!.edit([{ rowKey: "n", colId: "v", value: 6 }]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    expect(h.commits[1].ops).toMatchObject([{ kind: "set", rowKey: "a" }]);
    expect(s.state().snapshot.drafts?.[0].state.kind).toBe("maybeSaved");
    await h.land(1, [row("a", 1), row("n", 5)]);
    expect(h.events).toEqual(["saved insert"]);
    await h.answer(1, [ok()]);
    expect(h.commits[2].ops).toMatchObject([{ kind: "set", rowKey: "n", value: 6 }]);
  });

  it("removing a draft never sent discards it and sends nothing", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, []);
    s.write!.addDraft(row("n", 5));
    await expect(s.write!.remove(["n"])).resolves.toEqual([{ rowKey: "n", outcome: "removed" }]);
    expect(h.commits).toHaveLength(0);
    expect(h.ds.hasUnsavedWork!()).toBe(false);
  });
});

describe("closing", () => {
  it("drops what isn't sent, rejects every promise left at once, tells the host nothing, and sends nothing more", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1), row("b", 1)]);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]); // out
    const removed = s.write!.remove(["b"]); // queued
    expect(h.ds.hasUnsavedWork!()).toBe(true);
    h.ds.dispose();
    await expect(removed).rejects.toBeInstanceOf(DataSourceClosedError);
    await h.answer(0, [ok()]);
    expect(h.commits).toHaveLength(1);
    expect(h.events).toEqual([]);
    expect(h.ds.hasUnsavedWork!()).toBe(false);
  });

  it("closing completes with an op held behind a draft marked may have been saved", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, []);
    s.write!.addDraft(row("n", 5));
    const saving = s.write!.saveDraft("n");
    await h.answer(0, [lost]);
    s.write!.edit([{ rowKey: "n", colId: "v", value: 6 }]);
    h.ds.dispose();
    await expect(saving).rejects.toBeInstanceOf(DataSourceClosedError);
  });
});

describe("unsaved work", () => {
  it("is no on a fresh grid, yes from an edit until its answer, and no for an answered write still updating", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    expect(h.ds.hasUnsavedWork!()).toBe(false);
    s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
    expect(h.ds.hasUnsavedWork!()).toBe(true);
    await h.answer(0, [ok()]);
    expect(s.state().snapshot.updating?.level).toBe(true);
    expect(h.ds.hasUnsavedWork!()).toBe(false);
  });

  it("is yes for a draft, and for an unanswered op under a collapsed master row", async () => {
    const h = harness();
    const s = h.ds.rootSource();
    await h.land(0, [row("a", 1)]);
    s.write!.addDraft(row("n", 5));
    expect(h.ds.hasUnsavedWork!()).toBe(true);
    s.write!.discardDraft("n");
    const lines = h.ds.resolveChild(root, "a", "lines");
    await h.land(1, [{ rowKey: "l", levelName: "lines", columns: { v: 0 } }]);
    lines.write!.edit([{ rowKey: "l", colId: "v", value: 1 }]);
    await h.answer(0, [no()]);
    lines.dispose(); // collapse
    expect(h.ds.hasUnsavedWork!()).toBe(true);
  });
});

describe("an adapter that answers at once", () => {
  it("has its answer handled once the queue is empty, behind the refresh the input made due, as a later answer would be", async () => {
    // A set goes unknown, which makes the level due at once; its answer also
    // sends the queued remove, whose answer is lost too. Answered at once or
    // later, the level fetches after each unknown.
    const run = async (atOnce: boolean) => {
      const calls: string[] = [];
      const first = deferred<readonly CommitResult[]>();
      const second = deferred<readonly CommitResult[]>();
      let fetches = 0;
      const ds = syncGridDataSource({
        rootPath: root,
        level: () => ({
          fetch: () => {
            calls.push("fetch");
            return { request: {}, answer: fetches++ === 0 ? { nodes: [row("a", 1)] } : new Promise<FetchAnswer>(() => {}) };
          },
          commit: (ops) => {
            calls.push(`commit ${ops.map((o) => o.kind).join()}`);
            if (ops[0].kind === "set") return first.promise;
            return atOnce ? [lost] : second.promise;
          },
        }),
        canHaveChildRows: () => true,
      });
      const s = ds.rootSource();
      await vi.advanceTimersByTimeAsync(0);
      s.write!.edit([{ rowKey: "a", colId: "v", value: 2 }]);
      void s.write!.remove(["a"]).catch(() => {});
      first.resolve([lost]);
      await vi.advanceTimersByTimeAsync(0);
      second.resolve([lost]);
      await vi.advanceTimersByTimeAsync(0);
      return calls;
    };
    const later = await run(false);
    expect(later).toEqual(["fetch", "commit set", "commit remove", "fetch", "fetch"]);
    expect(await run(true)).toEqual(later);
  });
});

describe("the cost of a write", () => {
  // The root's rows count their key reads. A level's view is made once per
  // state, not again for each level open below it, and a set is laid over
  // the fetch by its index, so the rows read for a write don't grow with
  // the rows of the level or the levels open below it.
  it("reads rows in proportion to the rows written, not the levels open", async () => {
    let reads = 0;
    const counted = (key: string): TreeNode =>
      Object.freeze(
        Object.defineProperty({ levelName: "items", columns: Object.freeze({ v: 0 }) }, "rowKey", {
          get: () => {
            reads++;
            return key;
          },
          enumerable: true,
        }) as unknown as TreeNode,
      );
    const h = harness();
    const s = h.ds.rootSource();
    const rows = 200;
    await h.land(0, Array.from({ length: rows }, (_, i) => counted(`r${i}`)));
    const below = 40;
    for (let i = 0; i < below; i++) {
      h.ds.resolveChild(root, `r${i}`, "lines").subscribe(() => {});
      await h.land(i + 1, [{ rowKey: "l", levelName: "lines", columns: { v: 0 } }]);
    }
    s.subscribe(() => {});
    reads = 0;
    s.write!.edit([{ rowKey: "r0", colId: "v", value: 1 }]);
    await h.answer(0, [ok()]);
    // Each level below reads its master row; no row is read for each.
    expect(reads).toBeLessThan(rows);
    // A remove views the level in full, once per state a plan makes: fewer
    // reads than one view for each level below.
    reads = 0;
    void s.write!.remove(["r199"]).catch(() => {});
    await h.answer(1, [ok()]);
    expect(reads).toBeLessThan(rows * below);
  });
});
