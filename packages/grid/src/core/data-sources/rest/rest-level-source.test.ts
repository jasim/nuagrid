// The REST level source: the read surface, then the sync rules a REST level
// meets (sync/README.md): one commit in flight, a fetch that lands replaces
// the rows under the writes it doesn't include, and a fetch once the writes
// go quiet.

import { afterEach, describe, expect, it, vi } from "vitest";
import { rootPath } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import { syncGridDataSource } from "../../sync/level";
import { DataSourceClosedError } from "../../sync/driver";
import type {
  CommitOp,
  CommitResult,
  FetchPageRequest,
  FetchPageResponse,
  LevelDataSource,
  LevelWrites,
  WriteEvent,
} from "../types";
import {
  commitEach,
  hostBackedRowQuery,
  refused as refusedBy,
  restLevelAdapter,
  restLevelSource,
  sourceOwnedRowQuery,
  unknown as unknownBy,
  type RestLevelSourceOpts,
} from "./rest-level-source";

// A controllable promise — lets a test resolve / reject the host side
// of a `fetchPage` or `commit` call deterministically.
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Drain pending microtasks: the host's promise, the source's handler, and
// the caller's continuation.
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

const fixtureNodes = (): TreeNode[] => [
  { rowKey: "a", levelName: "rows", columns: { id: "a", v: 1 } },
  { rowKey: "b", levelName: "rows", columns: { id: "b", v: 2 } },
  { rowKey: "c", levelName: "rows", columns: { id: "c", v: 3 } },
];

type TestFilter = Record<string, (value: unknown) => boolean>;

const baseOpts = (
  extra: Partial<RestLevelSourceOpts<TestFilter>> = {},
): RestLevelSourceOpts<TestFilter> => ({
  fetchPage: vi.fn(async () => ({ nodes: fixtureNodes() })),
  rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 10 }),
  ...extra,
});

function requireWrite(src: LevelDataSource): LevelWrites {
  if (!src.write) throw new Error("expected writable source");
  return src.write;
}

describe("restLevelSource — read surface", () => {
  it("issues exactly one fetchPage on construction; transitions loading → ready on resolve", async () => {
    const fetched = deferred<FetchPageResponse>();
    const fetchPage = vi.fn(async (_req: FetchPageRequest) => fetched.promise);
    const src = restLevelSource(baseOpts({ fetchPage }));

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(src.state().status).toBe("initialLoading");

    fetched.resolve({ nodes: fixtureNodes(), totalCount: 3 });
    await fetched.promise;
    await flush();

    expect(src.state().status).toBe("ready");
    expect(src.state().snapshot.nodes.map((n) => n.columns.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect("pagination" in src.state().snapshot).toBe(false);
  });

  it("owns immutable fetched row and footer snapshots", async () => {
    const response = {
      nodes: [
        {
          rowKey: "a",
          levelName: "rows",
          columns: { id: "a", v: 1 },
        },
      ],
      footerRows: [{ rowKey: "total", columns: { v: 1 } }],
    };
    const src = restLevelSource(baseOpts({ fetchPage: async () => response }));
    await flush();
    const ready = src.state();

    response.nodes[0].rowKey = "mutated";
    response.nodes[0].columns.v = 99;
    response.footerRows[0].columns.v = 99;

    expect(src.state()).toBe(ready);
    expect(ready.snapshot.nodes[0].rowKey).toBe("a");
    expect(ready.snapshot.nodes[0].columns.v).toBe(1);
    expect(ready.snapshot.footerRows?.[0].columns.v).toBe(1);
    expect(Object.isFrozen(ready)).toBe(true);
    expect(Object.isFrozen(ready.snapshot)).toBe(true);
    expect(Object.isFrozen(ready.snapshot.nodes)).toBe(true);
    expect(Object.isFrozen(ready.snapshot.nodes[0].columns)).toBe(true);
  });

  it("propagates fetchPage rejection: status initialLoading → initialError, error.message verbatim", async () => {
    const fetched = deferred<FetchPageResponse>();
    const fetchPage = vi.fn(async () => fetched.promise);
    const src = restLevelSource(baseOpts({ fetchPage }));

    fetched.reject(new Error("500 Internal Server Error — connection refused"));
    await fetched.promise.catch(() => {});
    await flush();

    const state = src.state();
    expect(state.status).toBe("initialError");
    if (state.status !== "initialError")
      throw new Error("expected initialError");
    expect(state.error?.message).toBe(
      "500 Internal Server Error — connection refused",
    );
  });

  it("publishes an initial error instead of an invalid identity snapshot", async () => {
    const missingKey = {
      levelName: "rows",
      columns: { id: "missing", v: 1 },
    } as unknown as TreeNode;
    const src = restLevelSource(
      baseOpts({ fetchPage: async () => ({ nodes: [missingKey] }) }),
    );

    await flush();
    const state = src.state();
    expect(state.status).toBe("initialError");
    if (state.status !== "initialError") {
      throw new Error("expected initialError");
    }
    expect(state.snapshot.nodes).toEqual([]);
    expect(state.error?.message).toContain("TreeNode.rowKey is required");
  });

  it("preserves the last valid rows when a refresh has duplicate row keys", async () => {
    let fetchCount = 0;
    const fetchPage = vi.fn(async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? { nodes: fixtureNodes() }
        : {
            nodes: [
              { rowKey: "same", levelName: "rows", columns: { id: "one" } },
              { rowKey: "same", levelName: "rows", columns: { id: "two" } },
            ],
          };
    });
    const src = restLevelSource(baseOpts({ fetchPage }));
    await flush();
    const beforeNodes = src.state().snapshot.nodes;

    const result = await src.query!.refetch!();

    expect(result.kind).toBe("error");
    const state = src.state();
    expect(state.status).toBe("refreshError");
    expect(state.snapshot.nodes).toBe(beforeNodes);
    if (state.status !== "refreshError") {
      throw new Error("expected refreshError");
    }
    expect(state.error?.message).toContain('duplicate TreeNode.rowKey "same"');
  });

  it("reports throwing subscribers, continues in order, and keeps duplicate registrations independent", async () => {
    const fetched = deferred<FetchPageResponse>();
    const observerError = new Error("observer failed");
    const report = vi.fn();
    const calls: string[] = [];
    const duplicate = vi.fn(() => calls.push("duplicate"));
    const src = restLevelSource(
      baseOpts({
        fetchPage: async () => fetched.promise,
        onObserverError: report,
      }),
    );
    const unsubscribeFirst = src.subscribe(duplicate);
    src.subscribe(() => {
      calls.push("throw");
      throw observerError;
    });
    src.subscribe(duplicate);

    fetched.resolve({ nodes: fixtureNodes() });
    await fetched.promise;
    await flush();

    expect(calls).toEqual(["duplicate", "throw", "duplicate"]);
    expect(report).toHaveBeenCalledWith(observerError);
    unsubscribeFirst();
    await src.query!.refetch!();
    expect(duplicate).toHaveBeenCalledTimes(4);
  });

  it("setSort triggers exactly one refetch and cancels in-flight prior fetch", async () => {
    const calls: Array<{
      req: FetchPageRequest;
      deferred: ReturnType<typeof deferred<FetchPageResponse>>;
    }> = [];
    const fetchPage = vi.fn(async (req: FetchPageRequest) => {
      const d = deferred<FetchPageResponse>();
      calls.push({ req, deferred: d });
      return d.promise;
    });
    const src = restLevelSource(baseOpts({ fetchPage }));
    expect(calls).toHaveLength(1);

    void src.query!.sort!.set([{ colId: "v", direction: "asc" }]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(calls[1].req.sort).toEqual([{ colId: "v", direction: "asc" }]);

    // Resolve the stale (first) fetch — it should NOT win.
    calls[0].deferred.resolve({
      nodes: [
        {
          rowKey: "stale",
          levelName: "rows",
          columns: { id: "stale", v: 0 },
        },
      ],
      totalCount: 1,
    });
    await calls[0].deferred.promise;
    await flush();
    expect(src.state().status).toBe("initialLoading");

    calls[1].deferred.resolve({ nodes: fixtureNodes(), totalCount: 3 });
    await calls[1].deferred.promise;
    await flush();
    expect(src.state().status).toBe("ready");
    expect(src.state().snapshot.nodes.map((n) => n.columns.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("refetch after rowQuery page change cancels the prior fetch; no stale data wins", async () => {
    const calls: Array<ReturnType<typeof deferred<FetchPageResponse>>> = [];
    const fetchPage = vi.fn(async () => {
      const d = deferred<FetchPageResponse>();
      calls.push(d);
      return d.promise;
    });
    const rowQuery = sourceOwnedRowQuery<TestFilter>({
      page: 0,
      pageSize: 10,
    });
    const src = restLevelSource(baseOpts({ fetchPage, rowQuery }));
    rowQuery.setPageState(1, 10);
    void src.query!.refetch!();
    expect(fetchPage).toHaveBeenCalledTimes(2);

    calls[0].resolve({
      nodes: [
        {
          rowKey: "stale-page-0",
          levelName: "rows",
          columns: { id: "stale-page-0", v: 0 },
        },
      ],
    });
    await calls[0].promise;
    await flush();
    expect(src.state().status).toBe("initialLoading");

    calls[1].resolve({ nodes: fixtureNodes(), totalCount: 3 });
    await calls[1].promise;
    await flush();
    expect(src.state().snapshot.nodes.map((n) => n.columns.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("source-owned rowQuery page changes fetch through refetch", async () => {
    const fetchPage = vi.fn(async (req: FetchPageRequest) => ({
      nodes: fixtureNodes().slice(0, req.pageSize),
      totalCount: 30,
    }));
    const rowQuery = sourceOwnedRowQuery<TestFilter>({
      page: 0,
      pageSize: 10,
    });
    const src = restLevelSource(
      baseOpts({
        fetchPage,
        rowQuery,
      }),
    );
    await flush();

    rowQuery.setPageState(1, 10);
    const result = await src.query!.refetch!();
    expect(result.kind).toBe("ready");
    expect(fetchPage.mock.lastCall?.[0]).toEqual({ page: 1, pageSize: 10 });
  });

  it("source-owned rowQuery rejects non-integer pagination windows", () => {
    const rowQuery = sourceOwnedRowQuery({ page: 0, pageSize: 10 });

    expect(() => rowQuery.setPageState(1.5, 10)).toThrow(
      /page must be an integer/,
    );
    expect(() => rowQuery.setPageState(1, 0)).toThrow(
      /pageSize must be an integer/,
    );
  });

  it("REST snapshots omit query metadata", async () => {
    const src = restLevelSource(baseOpts());
    await flush();
    expect("sort" in src.state().snapshot).toBe(false);
    expect("filter" in src.state().snapshot).toBe(false);
    expect("serverManaged" in src.state().snapshot).toBe(false);
  });

  it("resolves an older load as superseded when a newer refetch starts", async () => {
    const calls: Array<ReturnType<typeof deferred<FetchPageResponse>>> = [];
    const fetchPage = vi.fn(async () => {
      const d = deferred<FetchPageResponse>();
      calls.push(d);
      return d.promise;
    });
    const src = restLevelSource(baseOpts({ fetchPage }));
    expect(calls).toHaveLength(1);

    const first = src.query!.refetch!();
    const second = src.query!.refetch!();

    await expect(first).resolves.toEqual({ kind: "superseded" });

    calls[2].resolve({ nodes: fixtureNodes() });
    const result = await second;
    expect(result.kind).toBe("ready");
    expect(src.state().status).toBe("ready");
  });

  it("resolves a pending load as disposed when the source is disposed", async () => {
    const fetched = deferred<FetchPageResponse>();
    const fetchPage = vi.fn(async () => fetched.promise);
    const src = restLevelSource(baseOpts({ fetchPage }));

    const load = src.query!.refetch!();
    src.dispose();

    await expect(load).resolves.toEqual({ kind: "disposed" });
  });
});

describe("restLevelSource — host-backed row query", () => {
  it("refetch() calls current() and forwards the built request to fetchPage", async () => {
    let cur: FetchPageRequest = {
      page: 2,
      pageSize: 25,
      sort: [{ colId: "v", direction: "desc" }],
    };
    const current = vi.fn(() => cur);
    const fetchPage = vi.fn(async (_req: FetchPageRequest) => ({
      nodes: fixtureNodes(),
      totalCount: 99,
    }));
    const src = restLevelSource({
      fetchPage,
      rowQuery: hostBackedRowQuery({
        current,
        setSortState: () => "unchanged",
        setFilterState: () => "unchanged",
        setPageState: () => "unchanged",
      }),
    });
    await flush();
    await flush();

    expect(current).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage.mock.calls[0][0]).toEqual({
      page: 2,
      pageSize: 25,
      sort: [{ colId: "v", direction: "desc" }],
    });

    cur = {
      page: 5,
      pageSize: 25,
      sort: [{ colId: "v", direction: "asc" }],
    };
    await src.query!.refetch!();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage.mock.calls[1][0]).toEqual({
      page: 5,
      pageSize: 25,
      sort: [{ colId: "v", direction: "asc" }],
    });
  });

  it("refetch reads page state from host row query without publishing pagination metadata", async () => {
    let cur: FetchPageRequest = { page: 1, pageSize: 10 };
    const fetchPage = vi.fn(async (_req: FetchPageRequest) => ({
      nodes: fixtureNodes(),
      totalCount: 42,
    }));
    const src = restLevelSource({
      fetchPage,
      rowQuery: hostBackedRowQuery({
        current: () => cur,
        setSortState: () => "unchanged",
        setFilterState: () => "unchanged",
        setPageState: () => "unchanged",
      }),
    });
    await flush();
    await flush();

    expect(fetchPage.mock.calls[0][0]).toEqual({ page: 1, pageSize: 10 });
    expect("pagination" in src.state().snapshot).toBe(false);

    cur = { page: 7, pageSize: 10 };
    await src.query!.refetch!();
    expect(fetchPage.mock.calls[1][0]).toEqual({ page: 7, pageSize: 10 });
    expect("pagination" in src.state().snapshot).toBe(false);
  });

  it("query capabilities reflect sort/filter from the host-owned query", async () => {
    const filter = { v: (value: unknown) => Number(value) > 1 };
    const fetchPage = vi.fn(async (_req: FetchPageRequest<TestFilter>) => ({
      nodes: fixtureNodes(),
    }));
    const src = restLevelSource({
      fetchPage,
      rowQuery: hostBackedRowQuery({
        current: () => ({
          page: 0,
          pageSize: 10,
          sort: [{ colId: "v", direction: "asc" }],
          filter,
        }),
        setSortState: () => "unchanged",
        setFilterState: () => "unchanged",
        setPageState: () => "unchanged",
      }),
    });
    await flush();
    await flush();

    expect(src.query!.sort!.current()).toEqual([
      { colId: "v", direction: "asc" },
    ]);
    expect(src.query!.filter!.current()).toBe(filter);
    // The snapshot carries the sort of the request that brought its rows,
    // and no other query state.
    expect(src.state().snapshot.sort).toEqual([{ colId: "v", direction: "asc" }]);
    expect("filter" in src.state().snapshot).toBe(false);
  });

  it("query sort/filter mutate host state and fetch; host page changes refetch explicitly", async () => {
    let cur: FetchPageRequest<TestFilter> = {
      page: 0,
      pageSize: 10,
    };
    const fetchPage = vi.fn(async (_req: FetchPageRequest<TestFilter>) => ({
      nodes: fixtureNodes(),
    }));
    const src = restLevelSource<TestFilter>({
      fetchPage,
      rowQuery: hostBackedRowQuery({
        current: () => cur,
        setSortState: (sort) => {
          cur = { ...cur, sort };
          return "changed";
        },
        setFilterState: (filter) => {
          cur = { ...cur, filter };
          return "changed";
        },
        setPageState: (page, pageSize) => {
          cur = { ...cur, page, pageSize };
          return "changed";
        },
      }),
    });
    await flush();
    await flush();
    expect(fetchPage).toHaveBeenCalledTimes(1);

    await src.query!.sort!.set([{ colId: "v", direction: "asc" }]);
    await src.query!.filter!.set({ v: () => true });
    cur = { ...cur, page: 99, pageSize: 99 };
    await src.query!.refetch!();

    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(fetchPage.mock.calls[1][0].sort).toEqual([
      { colId: "v", direction: "asc" },
    ]);
    expect(fetchPage.mock.calls[2][0].filter).toEqual({ v: expect.anything() });
    expect(fetchPage.mock.calls[3][0]).toMatchObject({
      page: 99,
      pageSize: 99,
    });
  });

  it("edit lifecycle is identical: a saved write is told like source-owned mode", async () => {
    const s = writableLevel({
      fetchPage: async () => ({ nodes: fixtureNodes(), totalCount: 3 }),
      rowQuery: hostBackedRowQuery({
        current: () => ({ page: 0, pageSize: 10 }),
        setSortState: () => "unchanged",
        setFilterState: () => "unchanged",
        setPageState: () => "unchanged",
      }),
      commit: commitEach({ patchCell: async () => ({}) }),
    });
    await flush();

    s.write.edit([{ rowKey: "a", colId: "v", value: 42 }]);
    expect(s.src.state().snapshot.nodes[0].columns.v).toBe(42);
    await flush();

    expect(s.events.map(brief)).toEqual([["saved", "set", "a", 42]]);
    s.dispose();
  });
});

// A writable REST level and the host's write events. `restLevelSource` is
// the kernel over one `restLevelAdapter` level; the events are the data
// source's (`GridDataSource.onWrite`), so the harness builds the same thing
// with the data source in reach.
function writableLevel(
  opts: RestLevelSourceOpts<TestFilter>,
  extra: {
    refreshDelay?: number;
    onObserverError?: (error: unknown) => void;
  } = {},
) {
  const data = syncGridDataSource(
    {
      rootPath: rootPath("rows"),
      level: () => restLevelAdapter<TestFilter>(opts),
      canHaveChildRows: () => false,
      refreshDelay: extra.refreshDelay ?? 0,
    },
    extra.onObserverError ? { onObserverError: extra.onObserverError } : {},
  );
  const src = data.rootSource();
  const write = requireWrite(src);
  const events: WriteEvent[] = [];
  data.onWrite!((event) => events.push(event));
  return {
    src,
    data,
    write,
    events,
    dispose() {
      src.dispose();
      data.dispose();
    },
  };
}

// A write event in short: kind, op kind, row key, then the saved value, or
// the mark and the reason.
function brief(e: WriteEvent): unknown[] {
  const key = e.op.kind === "insert" ? e.op.node.rowKey : e.op.rowKey;
  return e.kind === "saved"
    ? [e.kind, e.op.kind, key, ...(e.op.kind === "set" ? [e.value] : [])]
    : [e.kind, e.op.kind, key, e.mark, e.reason];
}

// A server the test answers by hand: every fetch and every commit waits.
// The level fetches again right after its writes go quiet (`refreshDelay`
// 0) unless the test says otherwise.
function manualServer(
  extra: Partial<RestLevelSourceOpts<TestFilter>> & {
    refreshDelay?: number;
  } = {},
) {
  const fetches: Array<{
    req: FetchPageRequest<TestFilter>;
    signal: AbortSignal;
    answer: ReturnType<typeof deferred<FetchPageResponse>>;
  }> = [];
  const commits: Array<{
    ops: readonly CommitOp[];
    answer: ReturnType<typeof deferred<readonly CommitResult[]>>;
  }> = [];
  const { refreshDelay, onObserverError, ...rest } = extra;
  const level = writableLevel(
    {
      rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 10 }),
      fetchPage: (req, signal) => {
        const answer = deferred<FetchPageResponse>();
        fetches.push({ req, signal, answer });
        return answer.promise;
      },
      commit: (ops) => {
        const answer = deferred<readonly CommitResult[]>();
        commits.push({ ops, answer });
        return answer.promise;
      },
      ...rest,
    },
    {
      ...(refreshDelay !== undefined ? { refreshDelay } : {}),
      ...(onObserverError ? { onObserverError } : {}),
    },
  );
  const { src } = level;
  return {
    ...level,
    fetches,
    commits,
    // Answers the last fetch sent.
    async land(nodes: TreeNode[] = fixtureNodes()) {
      fetches[fetches.length - 1].answer.resolve({ nodes });
      await flush();
    },
    async answer(index: number, results: readonly CommitResult[]) {
      commits[index].answer.resolve(results);
      await flush();
    },
    shown: (rowKey: string, colId = "v") =>
      src.state().snapshot.nodes.find((n) => n.rowKey === rowKey)?.columns[
        colId
      ],
    writeState: (rowKey: string, colId = "v") =>
      src.state().snapshot.cellWrites?.get(rowKey)?.get(colId),
    rowKeys: () => src.state().snapshot.nodes.map((n) => n.rowKey),
    // Makes a draft and saves it, as the grid's new-row entry does.
    create(n: TreeNode, atIndex?: number) {
      level.write.addDraft(n, atIndex === undefined ? undefined : { atIndex });
      return level.write.saveDraft(n.rowKey);
    },
  };
}

async function readyServer(
  extra: Partial<RestLevelSourceOpts<TestFilter>> & {
    refreshDelay?: number;
  } = {},
) {
  const server = manualServer(extra);
  await server.land();
  return server;
}

const ok = (value: unknown = {}): CommitResult =>
  ({ status: "fulfilled", value }) as CommitResult;
const refused = (reason: string): CommitResult => ({
  status: "rejected",
  reason: new Error(reason),
});
const lost = (reason: string): CommitResult => ({
  status: "unknown",
  reason: new Error(reason),
});
const node = (rowKey: string, v = 0): TreeNode => ({
  rowKey,
  levelName: "rows",
  columns: { id: rowKey, v },
});

afterEach(() => {
  vi.useRealTimers();
});

describe("restLevelSource — writable discrimination", () => {
  it("without commit, omits the write capability", () => {
    const src = restLevelSource(baseOpts());
    expect(src.write).toBeUndefined();
  });

  it("with commit, exposes a write capability that does not append rows by default", () => {
    const src = restLevelSource(baseOpts({ commit: async () => [] }));
    expect(requireWrite(src).canAppendRow()).toBe(false);
  });

  it("commitEach without row endpoints refuses row changes", async () => {
    const src = restLevelSource(
      baseOpts({ commit: commitEach({ patchCell: async () => ({}) }) }),
    );
    await flush();
    const write = requireWrite(src);
    write.addDraft(node("n"));
    await expect(write.saveDraft("n")).rejects.toThrow(
      /no insertNode endpoint/,
    );
    await expect(write.remove(["a"])).resolves.toEqual([
      {
        rowKey: "a",
        outcome: "refused",
        reason: expect.stringMatching(/no removeNode endpoint/),
      },
    ]);
    expect(src.state().snapshot.nodes.map((n) => n.rowKey)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(src.state().snapshot.drafts?.map((d) => d.state.kind)).toEqual([
      "failed",
    ]);
    src.dispose();
  });

  it("commitEach saves each op with its own call and settles each on its own", async () => {
    const patchCell = vi.fn(async () => ({}));
    const insertNode = vi.fn(async (op: { node: TreeNode }) => op.node);
    const removeNode = vi.fn(async () => {
      throw new Error("in use");
    });
    const commit = commitEach({ patchCell, insertNode, removeNode });
    const set: CommitOp = {
      kind: "set",
      rowKey: "a",
      colId: "v",
      value: 5,
      row: { id: "a", v: 5 },
    };
    const results = await commit([
      set,
      { kind: "insert", node: node("n") },
      { kind: "remove", rowKey: "b" },
    ]);
    expect(patchCell).toHaveBeenCalledWith(set);
    expect(results.map((r) => r.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
  });

  it("commitEach takes refused(reason) as a refusal and unknown(reason) as an unknown result", async () => {
    const commit = commitEach({
      patchCell: async (op) =>
        op.rowKey === "a" ? refusedBy("must be odd") : unknownBy("timeout"),
    });
    const set = (rowKey: string): CommitOp => ({
      kind: "set",
      rowKey,
      colId: "v",
      value: 5,
      row: { id: rowKey, v: 5 },
    });
    const results = await commit([set("a"), set("b")]);
    expect(results).toEqual([
      { status: "rejected", reason: "must be odd" },
      { status: "unknown", reason: "timeout" },
    ]);
  });
});

describe("restLevelSource — one commit in flight", () => {
  it("sends a batch as one commit of set ops, each with the row as shown when it was made", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "a", colId: "id", value: "A" },
    ]);
    expect(s.commits).toHaveLength(1);
    expect(s.commits[0].ops).toEqual([
      { kind: "set", rowKey: "a", colId: "v", value: 10, row: { id: "a", v: 10 } },
      { kind: "set", rowKey: "a", colId: "id", value: "A", row: { id: "A", v: 10 } },
    ]);
  });

  it("holds changes made while a commit is out and sends them together as the next commit", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    s.write.edit([{ rowKey: "b", colId: "v", value: 20 }]);
    s.write.edit([{ rowKey: "c", colId: "v", value: 30 }]);
    expect(s.commits).toHaveLength(1);

    await s.answer(0, [ok()]);
    expect(s.commits).toHaveLength(2);
    expect(s.commits[1].ops.map((op) => op.kind === "set" && op.rowKey)).toEqual([
      "b",
      "c",
    ]);
  });

  it("a change made while answers are delivered queues behind the commit: never two commits out, no fetch with a write out", async () => {
    const s = await readyServer();
    let wrote = false;
    s.data.onWrite!(() => {
      if (wrote) return;
      wrote = true;
      s.write.edit([{ rowKey: "b", colId: "v", value: 20 }]);
    });
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);

    await s.answer(0, [ok()]);
    // The listener's change went out as the next commit, after the answer.
    // The host is told once the levels have published, after the refresh
    // the quiet level sent (refreshDelay 0): that fetch was sent before the
    // listener's change was made.
    expect(s.commits).toHaveLength(2);
    expect(s.fetches).toHaveLength(2);

    s.write.edit([{ rowKey: "c", colId: "v", value: 30 }]);
    expect(s.commits).toHaveLength(2);

    // No refresh goes out while a write at the level is queued or in flight.
    await s.answer(1, [ok()]);
    expect(s.commits).toHaveLength(3);
    expect(s.fetches).toHaveLength(2);

    // A change made now still waits for the commit in flight.
    s.write.edit([{ rowKey: "a", colId: "v", value: 11 }]);
    expect(s.commits).toHaveLength(3);
    await s.answer(2, [ok()]);
    expect(s.commits).toHaveLength(4);
    expect(s.fetches).toHaveLength(2);
    // Quiet again: the refresh goes out.
    await s.answer(3, [ok()]);
    expect(s.fetches).toHaveLength(3);
  });

  it("replaces a queued value of a cell with a newer one; the server takes the writes in the order made", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    s.write.edit([{ rowKey: "a", colId: "v", value: 20 }]);
    s.write.edit([{ rowKey: "a", colId: "v", value: 30 }]);
    expect(s.shown("a")).toBe(30);

    await s.answer(0, [ok({ values: { v: 10 } })]);
    // The older write's answer doesn't move the cell: it still shows, and
    // waits for, its latest value.
    expect(s.shown("a")).toBe(30);
    expect(s.writeState("a")?.kind).toBe("pending");
    expect(s.commits[1].ops).toEqual([
      { kind: "set", rowKey: "a", colId: "v", value: 30, row: { id: "a", v: 30 } },
    ]);

    await s.answer(1, [ok()]);
    expect(s.events.map(brief)).toEqual([
      ["saved", "set", "a", 10],
      ["saved", "set", "a", 30],
    ]);
    expect(s.shown("a")).toBe(30);
    expect(s.writeState("a")).toBeUndefined();
  });

  it("holds a set on a row whose insert is out for the commit after the insert", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    void s.create(node("n")).catch(() => {});
    // A saving draft takes edits: a set queued behind its insert.
    s.write.edit([{ rowKey: "n", colId: "v", value: 5 }]);
    await s.answer(0, [ok()]);
    expect(s.commits[1].ops.map((op) => op.kind)).toEqual(["insert"]);

    await s.answer(1, [ok(node("n"))]);
    expect(s.commits[2].ops).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "n", colId: "v", value: 5 }),
    ]);
  });

  it("a remove goes out after the writes made before it, in the order made", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "c", colId: "v", value: 9 }]);
    void s.write.remove(["a"]);
    s.write.edit([{ rowKey: "b", colId: "v", value: 10 }]);

    await s.answer(0, [ok()]);
    expect(
      s.commits[1].ops.map((op) => [op.kind, op.kind === "insert" ? op.node.rowKey : op.rowKey]),
    ).toEqual([
      ["remove", "a"],
      ["set", "b"],
    ]);
  });

  it("saved: the answer holds the submitted value, or no value", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "b", colId: "v", value: 20 },
    ]);
    expect(s.writeState("a")?.kind).toBe("pending");
    await s.answer(0, [ok({ values: { v: 10 } }), ok({})]);
    expect(s.events.map(brief)).toEqual([
      ["saved", "set", "a", 10],
      ["saved", "set", "b", 20],
    ]);
    expect([s.shown("a"), s.shown("b")]).toEqual([10, 20]);
    expect(s.src.state().snapshot.cellWrites).toBeUndefined();
  });

  it("saved with another value: the rows hold the server's values, sibling cells too, before the event", async () => {
    const s = await readyServer();
    const seen: unknown[] = [];
    s.data.onWrite!(() => seen.push([s.shown("a"), s.shown("a", "id")]));
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok({ values: { v: 11, id: "A" } })]);
    expect(s.events).toEqual([
      expect.objectContaining({
        kind: "saved",
        op: expect.objectContaining({ kind: "set", rowKey: "a", colId: "v", value: 10 }),
        value: 11,
      }),
    ]);
    expect(seen).toEqual([[11, "A"]]);
  });

  it("an answer that leaves out the edited cell settles at the typed value", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok({ values: { id: "A" } })]);
    expect(s.events.map(brief)).toEqual([["saved", "set", "a", 10]]);
    expect([s.shown("a"), s.shown("a", "id")]).toEqual([10, "A"]);
  });

  it("rejected: the cell shows the server's value again, marked with the reason until edited again", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "b", colId: "v", value: 20 },
    ]);
    await s.answer(0, [refused("must be odd"), ok()]);
    expect(s.events.map(brief)).toEqual(
      expect.arrayContaining([
        ["saved", "set", "b", 20],
        ["failed", "set", "a", "rejected", "must be odd"],
      ]),
    );
    expect(s.shown("a")).toBe(1);
    expect(s.writeState("a")).toEqual({
      kind: "rejected",
      reason: "must be odd",
      value: 10,
    });
    expect(s.src.state().status).toBe("ready");

    s.write.edit([{ rowKey: "a", colId: "v", value: 11 }]);
    expect(s.writeState("a")).toEqual({ kind: "pending" });
  });

  it("a commit that rejects makes every op unknown: the level fetches at once, and marks what the fetch doesn't show", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "b", colId: "v", value: 20 },
    ]);
    s.commits[0].answer.reject(new Error("transaction failed"));
    await flush();
    // Nothing is told until the grid has read again.
    expect(s.events).toEqual([]);
    expect(s.fetches).toHaveLength(2);

    // The server applied the write to a, not the one to b.
    await s.land([node("a", 10), node("b", 2), node("c", 3)]);
    expect(s.events.map((e) => [e.kind, e.op.kind === "set" && e.op.rowKey])).toEqual(
      expect.arrayContaining([
        ["saved", "a"],
        ["failed", "b"],
      ]),
    );
    expect(s.writeState("a")).toBeUndefined();
    expect(s.writeState("b")).toMatchObject({ kind: "unconfirmed", value: 20 });
  });

  it("a commit result of the wrong length makes every op unknown", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "b", colId: "v", value: 20 },
    ]);
    await s.answer(0, [ok()]);
    expect(s.events).toEqual([]);
    expect(s.fetches).toHaveLength(2);
    await s.land();
    expect(s.events.map(brief)).toEqual([
      ["failed", "set", "a", "unconfirmed", expect.any(String)],
      ["failed", "set", "b", "unconfirmed", expect.any(String)],
    ]);
    expect(s.writeState("a")).toMatchObject({ kind: "unconfirmed", value: 10 });
    expect(s.writeState("b")).toMatchObject({ kind: "unconfirmed", value: 20 });
  });

  it("a write answer that is not an object makes the write unknown", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok(42)]);
    expect(s.events).toEqual([]);
    expect(s.fetches).toHaveLength(2);
    await s.land();
    expect(s.events.map(brief)).toEqual([
      ["failed", "set", "a", "unconfirmed", expect.any(String)],
    ]);
  });

  it("an unconfirmed cell offers retry, which sends the user's value again, and keep server value, which drops it", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "a", colId: "v", value: 10 },
      { rowKey: "b", colId: "v", value: 20 },
    ]);
    await s.answer(0, [lost("timeout"), lost("timeout")]);
    await s.land();
    expect(s.writeState("a")?.kind).toBe("unconfirmed");
    expect(s.writeState("b")?.kind).toBe("unconfirmed");

    s.write.retry("a", "v");
    expect(s.commits[1].ops).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "a", colId: "v", value: 10 }),
    ]);
    s.write.keepServerValue("b", "v");
    expect(s.writeState("b")).toBeUndefined();
    expect(s.shown("b")).toBe(2);
  });

  it("sends a change to a row the level doesn't show with the row the caller gives", async () => {
    const s = await readyServer();
    s.write.edit([
      { rowKey: "zz", colId: "v", value: 10, row: { id: "zz", v: 0 } },
    ]);
    expect(s.commits[0].ops).toEqual([
      { kind: "set", rowKey: "zz", colId: "v", value: 10, row: { id: "zz", v: 10 } },
    ]);
    expect(s.rowKeys()).toEqual(["a", "b", "c"]);
  });

  it("isolates write observers", async () => {
    const report = vi.fn();
    const s = await readyServer({ onObserverError: report });
    const failure = new Error("observer failed");
    s.data.onWrite!(() => {
      throw failure;
    });
    const after = vi.fn();
    s.data.onWrite!(after);
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok()]);
    expect(report).toHaveBeenCalledWith(failure);
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("restLevelSource — rows", () => {
  it("an insert sends the draft with its index, and the saved row replaces the draft once answered", async () => {
    const s = await readyServer();
    const created = s.create(node("n"), 1);
    expect(s.commits[0].ops).toEqual([
      { kind: "insert", node: node("n"), atIndex: 1 },
    ]);
    expect(s.src.state().snapshot.drafts).toEqual([
      expect.objectContaining({ rowKey: "n", state: { kind: "saving" } }),
    ]);

    await s.answer(0, [ok(node("n", 7))]);
    await expect(created).resolves.toEqual(node("n", 7));
    expect(s.src.state().snapshot.drafts).toBeUndefined();
    expect(s.rowKeys()).toContain("n");
    expect(s.shown("n")).toBe(7);
    expect(s.events.map(brief)).toEqual([["saved", "insert", "n"]]);
  });

  it("an insert answered under another key renames the draft to the saved key", async () => {
    const s = await readyServer();
    const created = s.create(node("n"));
    await s.answer(0, [ok(node("n-saved", 7))]);
    await expect(created).resolves.toEqual(node("n-saved", 7));
    expect(s.rowKeys()).toContain("n-saved");
    expect(s.rowKeys()).not.toContain("n");
    expect(s.events).toEqual([
      expect.objectContaining({
        kind: "saved",
        draftKey: "n",
        node: node("n-saved", 7),
      }),
    ]);
  });

  it("an insert whose row a fetch already brought adds nothing", async () => {
    const s = await readyServer();
    const created = s.create(node("n"));
    void s.src.query!.refetch!();
    await s.land([...fixtureNodes(), node("n", 5)]);

    await s.answer(0, [ok(node("n", 5))]);
    await expect(created).resolves.toEqual(node("n", 5));
    expect(s.rowKeys()).toEqual(["a", "b", "c", "n"]);
  });

  it("a refused insert rejects with the server's reason, adds nothing, and keeps the draft as failed", async () => {
    const s = await readyServer();
    const created = s.create(node("n"));
    await s.answer(0, [refused("quota")]);
    await expect(created).rejects.toThrow("quota");
    expect(s.rowKeys()).toEqual(["a", "b", "c"]);
    expect(s.src.state().snapshot.drafts).toEqual([
      expect.objectContaining({
        rowKey: "n",
        state: { kind: "failed", reason: "quota" },
      }),
    ]);
    expect(s.events.map(brief)).toEqual([
      ["failed", "insert", "n", "rejected", "quota"],
    ]);
  });

  it("validates the new row before sending it", async () => {
    const s = await readyServer();
    const keyless = { levelName: "rows", columns: {} } as unknown as TreeNode;
    try {
      s.write.addDraft(keyless);
    } catch {
      // A refusal to take the draft at all is one way to meet this.
    }
    expect(s.commits).toHaveLength(0);
    // The snapshot never carries a row without a key.
    for (const d of s.src.state().snapshot.drafts ?? [])
      expect(typeof d.rowKey === "string" && d.rowKey !== "").toBe(true);
  });

  it("a remove takes the row out of view at once, and settles as removed once answered", async () => {
    const s = await readyServer();
    const removed = s.write.remove(["b"]);
    expect(s.commits[0].ops).toEqual([{ kind: "remove", rowKey: "b" }]);
    expect(s.rowKeys()).toEqual(["a", "c"]);

    await s.answer(0, [ok(undefined)]);
    await expect(removed).resolves.toEqual([
      { rowKey: "b", outcome: "removed" },
    ]);
    expect(s.rowKeys()).toEqual(["a", "c"]);
  });

  it("a refused remove brings the row back, marked with the reason", async () => {
    const s = await readyServer();
    const removed = s.write.remove(["b"]);
    await s.answer(0, [refused("in use")]);
    await expect(removed).resolves.toEqual([
      { rowKey: "b", outcome: "refused", reason: "in use" },
    ]);
    expect(s.rowKeys()).toEqual(["a", "b", "c"]);
    expect(s.src.state().snapshot.rowWrites?.get("b")).toEqual({
      kind: "rejected",
      reason: "in use",
    });
  });

  it("a remove whose row a fetch already dropped settles", async () => {
    const s = await readyServer();
    const removed = s.write.remove(["b"]);
    void s.src.query!.refetch!();
    await s.land([node("a"), node("c")]);
    await s.answer(0, [ok(undefined)]);
    await expect(removed).resolves.toEqual([
      { rowKey: "b", outcome: "removed" },
    ]);
    expect(s.rowKeys()).toEqual(["a", "c"]);
  });

  it("removing a draft that was never sent discards it, sending nothing", async () => {
    const s = await readyServer();
    s.write.addDraft(node("n"));
    await expect(s.write.remove(["n"])).resolves.toEqual([
      { rowKey: "n", outcome: "removed" },
    ]);
    expect(s.commits).toHaveLength(0);
    expect(s.src.state().snapshot.drafts).toBeUndefined();
  });
});

describe("restLevelSource — a fetch that lands replaces the rows", () => {
  it("keeps pending edits on top of the fetched rows", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    void s.src.query!.refetch!();
    await s.land([node("a", 5), node("b", 6)]);
    expect(s.shown("a")).toBe(10);
    expect(s.shown("b")).toBe(6);
    expect(s.writeState("a")?.kind).toBe("pending");
  });

  it("an answered write stays on top until a fetch sent after its answer lands", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    void s.src.query!.refetch!();
    await s.answer(0, [ok()]);
    expect(s.shown("a")).toBe(10);
    // The refetch was sent before the answer, so the refresh after the
    // writes went quiet replaced it: it never lands.
    expect(s.fetches).toHaveLength(3);
    expect(s.fetches[1].signal.aborted).toBe(true);
    expect(s.src.state().snapshot.updating).toEqual({ level: true, rows: [] });
    await s.land([node("a", 10), node("b", 2), node("c", 3)]);
    expect(s.shown("a")).toBe(10);
    expect(s.src.state().snapshot.updating).toBeUndefined();
  });

  it("starting a fetch aborts the one in flight, and only the last one lands", async () => {
    const s = manualServer();
    void s.src.query!.refetch!();
    expect(s.fetches[0].signal.aborted).toBe(true);
    expect(s.fetches[1].signal.aborted).toBe(false);
    s.fetches[0].answer.resolve({ nodes: [node("stale")] });
    await flush();
    expect(s.src.state().status).toBe("initialLoading");
    await s.land();
    expect(s.rowKeys()).toEqual(["a", "b", "c"]);
  });

  it("a load a caller awaits settles as superseded by a newer fetch, and a newer load settles when its fetch lands", async () => {
    const s = await readyServer();
    const first = s.src.query!.refetch!();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok()]);
    // The fetch after the writes went quiet replaced the awaited one.
    expect(s.fetches).toHaveLength(3);
    await expect(first).resolves.toEqual({ kind: "superseded" });
    await s.land();

    const second = s.src.query!.refetch!();
    const third = s.src.query!.refetch!();
    await expect(second).resolves.toEqual({ kind: "superseded" });
    await s.land();
    await expect(third).resolves.toMatchObject({ kind: "ready" });
  });

  it("dispose aborts the fetch in flight and ignores its answer", async () => {
    const s = manualServer();
    const sub = vi.fn();
    s.src.subscribe(sub);
    s.dispose();
    expect(s.fetches[0].signal.aborted).toBe(true);
    await s.land();
    expect(sub).not.toHaveBeenCalled();
  });
});

describe("restLevelSource — a fetch once the writes go quiet", () => {
  it("fetches once after the last answer, not while a commit is out", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    s.write.edit([{ rowKey: "b", colId: "v", value: 20 }]);
    await s.answer(0, [ok()]);
    expect(s.fetches).toHaveLength(1);
    await s.answer(1, [ok()]);
    expect(s.fetches).toHaveLength(2);
  });

  it("waits refreshDelay after the writes go quiet, showing updating meanwhile", async () => {
    vi.useFakeTimers();
    const s = await readyServer({ refreshDelay: 5000 });
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok()]);
    expect(s.fetches).toHaveLength(1);
    expect(s.src.state().snapshot.updating?.level).toBe(true);

    await vi.advanceTimersByTimeAsync(4000);
    // Another write restarts the wait.
    s.write.edit([{ rowKey: "b", colId: "v", value: 20 }]);
    await s.answer(1, [ok()]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.fetches).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(s.fetches).toHaveLength(2);
    await s.land([node("a", 10), node("b", 20), node("c", 3)]);
    expect(s.src.state().snapshot.updating).toBeUndefined();
    s.dispose();
  });

  it("an unknown result makes the level fetch at once, whatever refreshDelay is", async () => {
    vi.useFakeTimers();
    const s = await readyServer({ refreshDelay: 5000 });
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [lost("timeout")]);
    expect(s.fetches).toHaveLength(2);
    s.dispose();
  });

  it("publishes no refreshing state for it, and lands as ready", async () => {
    const s = await readyServer();
    const statuses: string[] = [];
    s.src.subscribe(() => statuses.push(s.src.state().status));
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [ok()]);
    await s.land([node("a", 10), node("b", 2), node("c", 3)]);
    expect(statuses).not.toContain("refreshing");
    expect(s.src.state().status).toBe("ready");
  });

  it("uses the current query", async () => {
    const rowQuery = sourceOwnedRowQuery<TestFilter>({ page: 0, pageSize: 10 });
    const s = await readyServer({ rowQuery });
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    rowQuery.setPageState(2, 10);
    await s.answer(0, [ok()]);
    expect(s.fetches[1].req).toEqual({ page: 2, pageSize: 10 });
  });

  it("fetches after a row change too, but not after a refusal, which changed nothing on the server", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    await s.answer(0, [refused("no")]);
    // A refused op isn't settled: it doesn't make the level dirty.
    expect(s.fetches).toHaveLength(1);
    expect(s.src.state().snapshot.updating).toBeUndefined();
    const removed = s.write.remove(["b"]);
    await s.answer(1, [ok(undefined)]);
    await removed;
    expect(s.fetches).toHaveLength(2);
  });

  it("a failed fetch has no effect on writes", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    void s.src.query!.refetch!();
    s.fetches[1].answer.reject(new Error("offline"));
    await flush();
    expect(s.src.state().status).toBe("refreshError");
    expect(s.writeState("a")?.kind).toBe("pending");
    await s.answer(0, [ok()]);
    expect(s.writeState("a")).toBeUndefined();
    expect(s.events.map(brief)).toEqual([["saved", "set", "a", 10]]);
  });
});

// The two gate 2 failures the sync policy was built for
// (the REST sync model, since folded into core/sync/DESIGN.md), on a server that stores a
// write when it answers it.
describe("restLevelSource — the server's truth once quiet", () => {
  function storingServer() {
    const stored: Record<string, number> = { a: 1 };
    const fetches: Array<() => void> = [];
    const writes: Array<() => void> = [];
    const src = restLevelSource({
      rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
      refreshDelay: 0,
      fetchPage: (_req, signal) =>
        new Promise<FetchPageResponse>((resolve) => {
          const answer = () =>
            resolve({
              nodes: Object.entries(stored).map(([k, v]) => node(k, v)),
            });
          fetches.push(answer);
          signal.addEventListener("abort", () =>
            fetches.splice(fetches.indexOf(answer), 1),
          );
        }),
      commit: commitEach({
        patchCell: (op) =>
          new Promise((resolve) => {
            writes.push(() => {
              stored[op.rowKey] = op.value as number;
              resolve({ values: { v: op.value } });
            });
          }),
      }),
    });
    const write = requireWrite(src);
    return { stored, fetches, writes, src, write };
  }

  it("an older write the server answers last cannot leave the grid on another value", async () => {
    const s = storingServer();
    s.fetches.shift()!();
    await flush();
    void s.src.query!.refetch!();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    s.write.edit([{ rowKey: "a", colId: "v", value: 20 }]);
    // One write is out at a time, so the newest the server has is the one
    // sent first.
    expect(s.writes).toHaveLength(1);
    while (s.writes.length > 0) {
      s.writes.pop()!();
      await flush();
    }
    expect(s.fetches).toHaveLength(1);
    s.fetches.shift()!();
    await flush();
    expect(s.src.state().snapshot.nodes[0].columns.v).toBe(s.stored.a);
    expect(s.stored.a).toBe(20);
  });

  it("a cell's pending mark clears with its own answer while refetches keep replacing each other", async () => {
    const s = storingServer();
    s.fetches.shift()!();
    await flush();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    s.write.edit([{ rowKey: "a", colId: "v", value: 20 }]);
    while (s.writes.length > 0) {
      s.writes.shift()!();
      await flush();
    }
    for (let i = 0; i < 10; i++) {
      void s.src.query!.refetch!();
      await flush();
    }
    expect(s.src.state().snapshot.cellWrites).toBeUndefined();
    expect(s.src.state().snapshot.nodes[0].columns.v).toBe(20);
  });
});

describe("restLevelSource — dispose", () => {
  it("dispose stops subscriber notifications and discards in-flight resolutions", async () => {
    const fetched = deferred<FetchPageResponse>();
    const src = restLevelSource(
      baseOpts({ fetchPage: async () => fetched.promise }),
    );
    const sub = vi.fn();
    src.subscribe(sub);

    src.dispose();
    fetched.resolve({ nodes: fixtureNodes(), totalCount: 3 });
    await fetched.promise;
    await flush();

    expect(sub).not.toHaveBeenCalled();
  });

  it("dispose drops the changes not sent and rejects their promises at once", async () => {
    const s = await readyServer();
    s.write.edit([{ rowKey: "a", colId: "v", value: 10 }]);
    const created = s.create(node("n"));
    expect(s.data.hasUnsavedWork!()).toBe(true);
    s.dispose();
    await expect(created).rejects.toBeInstanceOf(DataSourceClosedError);
    // Only the request already out reached the server.
    await s.answer(0, [ok()]);
    expect(s.commits).toHaveLength(1);
    expect(s.events).toEqual([]);
  });
});
