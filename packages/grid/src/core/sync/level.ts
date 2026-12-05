// A level source as a projection of the data source's state at one path.
// It holds no state of its own: its `state()` is `view` at its path, with
// the load phase beside it. It keeps the snapshot it last published, so
// that unchanged rows keep their identity and a change to cells only is
// published as a `nodesChange`. Building it puts "open" on the driver's
// queue, and disposing it puts "close".

import { createObserverList } from "../observer-notification";
import { rowKeyOfTreeNode } from "../row-identity";
import { childPath, type ColId, type GridPath, type RowKey } from "../types/identity";
import type { PhantomRow, PhantomRowState, TreeNode } from "../types/level-row";
import type {
  CellsChange,
  CellWriteState,
  GridAdapter,
  GridDataSource,
  LevelDataSource,
  LevelQueryCapabilities,
  LevelSnapshot,
  LevelSourceState,
  LevelWrites,
  RowRemoveOutcome,
  RowWriteState,
  SourceLoadResult,
} from "../data-sources/types";
import type { SyncStep } from "./apply";
import { createSyncDriver, DataSourceClosedError, type OpSettlement, type SyncDriver } from "./driver";
import type { SyncInput } from "./plan";
import { reaches } from "./relations";
import type { Fetch, FetchedRows, LevelRecord, LoggedOp, Path, SyncState } from "./state";
import {
  cellMark,
  cellMarks,
  hasUnsavedWork,
  rowMark,
  rowMarks,
  updating,
  view,
  type ShownRow,
} from "./view";

const EMPTY_NODES: readonly TreeNode[] = Object.freeze([]);

// The data source the grid reads: the kernel over one adapter.
export function syncGridDataSource(
  adapter: GridAdapter,
  opts: {
    readonly onObserverError?: (error: unknown) => void;
    // Adds verbs of the adapter's own to each level source it builds.
    readonly extendLevel?: (path: GridPath, source: LevelDataSource) => LevelDataSource;
  } = {},
): GridDataSource & { readonly driver: SyncDriver } {
  const driver = createSyncDriver({ adapter, ...(opts.onObserverError ? { onObserverError: opts.onObserverError } : {}) });
  const build = (path: GridPath): LevelDataSource => {
    const source = createLevelSource(driver, path, opts.onObserverError);
    return opts.extendLevel ? opts.extendLevel(path, source) : source;
  };
  return {
    driver,
    rootSource: () => build(adapter.rootPath),
    resolveChild: (parentPath, parentRowKey, childLevelName) =>
      build(childPath(parentPath, parentRowKey, childLevelName)),
    canHaveChildRows: (parentPath, node, childLevelName) => adapter.canHaveChildRows(parentPath, node, childLevelName),
    hasUnsavedWork: () => hasUnsavedWork(driver.state()),
    onWrite: (fn) => driver.onWrite(fn),
    onRename: (fn) => driver.onRename(fn),
    dispose: () => driver.dispose(),
  };
}

function draftStateOf(row: ShownRow): PhantomRowState {
  switch (row.kind) {
    case "saving":
      return SAVING;
    case "maybeSaved":
      return Object.freeze({ kind: "maybeSaved", ...(row.reason ? { reason: row.reason } : {}) });
    case "rejectedDraft":
      return Object.freeze({ kind: "failed", reason: row.reason ?? "" });
    default:
      return EDITING;
  }
}
const EDITING: PhantomRowState = Object.freeze({ kind: "editing" });
const SAVING: PhantomRowState = Object.freeze({ kind: "saving" });

export function createLevelSource(
  driver: SyncDriver,
  path: Path,
  onObserverError?: (error: unknown) => void,
): LevelDataSource {
  const adapterLevel = driver.adapterLevel(path);
  const subscribers = createObserverList<[]>(onObserverError);
  let disposed = false;

  // What was last published, and what it was made from.
  let published: LevelSourceState | null = null;
  let madeFrom: { level: LevelRecord | undefined; ops: readonly LoggedOp[]; closed: boolean } | null = null;
  let lastDrafts: readonly PhantomRow[] | undefined;
  // How the nodes last published were made, when they are a fetch's rows
  // with only some replaced (`LevelView.over`): then the nodes of the next
  // view can differ from them only at those positions, the next view's, and
  // the rows a fetch since replaced, and are compared only there.
  let madeOver: { readonly base: readonly TreeNode[]; readonly at: readonly number[] } | null = null;

  function relevantOps(s: SyncState): LoggedOp[] {
    return s.log.filter((o) => o.op.path === path || reaches(s, o).includes(path));
  }

  function sameOps(a: readonly LoggedOp[], b: readonly LoggedOp[]): boolean {
    return a.length === b.length && a.every((o, i) => o === b[i]);
  }

  function compute(): LevelSourceState {
    const s = driver.state();
    const level = s.levels[path];
    const ops = relevantOps(s);
    if (published && madeFrom && madeFrom.level === level && madeFrom.closed === s.closed && sameOps(madeFrom.ops, ops))
      return published;
    madeFrom = { level, ops, closed: s.closed };
    if (!level || !level.live || s.closed) {
      madeOver = null;
      published ??= Object.freeze({
        status: "initialLoading",
        snapshot: Object.freeze({ nodes: EMPTY_NODES, epoch: level?.epoch ?? 0 }),
      });
      return published;
    }
    const v = view(s, path)!;
    const prev = published?.snapshot;
    const base = level.last?.rows.nodes ?? EMPTY_NODES;
    const near = v.over && madeOver ? nearOf(madeOver, base, level.last?.rows.change, v.over) : undefined;
    madeOver = v.over ? { base, at: v.over } : null;
    const nodes = prev && sameNodes(prev.nodes, v.nodes, near) ? prev.nodes : v.nodes;

    const cellWrites = buildCellWrites(s, prev?.cellWrites);
    const rowWrites = buildRowWrites(s, prev?.rowWrites);
    const drafts = buildDrafts(v.drafts, level.last);
    const up = updating(s, path);
    const prevUp = prev?.updating;
    const upd =
      prevUp && prevUp.level === up.level && arraysEqual(prevUp.rows, up.rows)
        ? prevUp
        : up.level || up.rows.length > 0
          ? Object.freeze({ level: up.level, rows: Object.freeze([...up.rows]) })
          : undefined;
    const last = level.last;
    const snapshot: LevelSnapshot = Object.freeze({
      nodes,
      ...(v.footerRows ? { footerRows: v.footerRows } : {}),
      ...(last?.rows.treeContextRowKeys ? { treeContextRowKeys: last.rows.treeContextRowKeys } : {}),
      ...(last?.rows.grouping ? { grouping: last.rows.grouping } : {}),
      ...(cellWrites ? { cellWrites } : {}),
      ...(rowWrites ? { rowWrites } : {}),
      ...(drafts ? { drafts } : {}),
      ...(upd ? { updating: upd } : {}),
      ...(last?.rows.sort ? { sort: last.rows.sort } : {}),
      epoch: v.epoch,
    });
    const status = level.phase.tag;
    const error = level.phase.tag === "initialError" || level.phase.tag === "refreshError" ? level.phase.error : undefined;
    if (prev && published && published.status === status && published.error === error && snapshotsEqual(prev, snapshot))
      return published;
    const change = prev && prev.epoch === snapshot.epoch ? cellsChange(prev.nodes, nodes, near) : undefined;
    published = Object.freeze({
      status,
      snapshot,
      ...(error ? { error } : {}),
      ...(change ? { nodesChange: change } : {}),
    });
    return published;
  }

  function buildCellWrites(
    s: SyncState,
    prev: LevelSnapshot["cellWrites"],
  ): LevelSnapshot["cellWrites"] {
    const marks = cellMarks(s, path);
    if (marks.size === 0) return undefined;
    const out = new Map<RowKey, ReadonlyMap<ColId, CellWriteState>>();
    for (const [key, cols] of marks) {
      const row = new Map<ColId, CellWriteState>();
      for (const [col, m] of cols)
        row.set(
          col,
          m.kind === "pending"
            ? PENDING
            : Object.freeze({ kind: m.kind, reason: m.reason ?? "", value: m.value }),
        );
      out.set(key, row);
    }
    return prev && cellWritesEqual(prev, out) ? prev : out;
  }

  function buildRowWrites(s: SyncState, prev: LevelSnapshot["rowWrites"]): LevelSnapshot["rowWrites"] {
    const marks = rowMarks(s, path);
    if (marks.size === 0) return undefined;
    const out = new Map<RowKey, RowWriteState>();
    for (const [key, m] of marks)
      out.set(key, Object.freeze({ kind: m.kind === "deleteRejected" ? "rejected" : "unconfirmed", reason: m.reason ?? "" }));
    if (prev && prev.size === out.size && [...out].every(([k, v]) => prev.get(k)?.kind === v.kind && prev.get(k)?.reason === v.reason))
      return prev;
    return out;
  }

  // A draft keeps its place among the drafts while it shows. The view lists
  // them in log order, and the log requeues a saved draft's insert at its
  // back (`save.insert`): that orders the sends, not the rows on screen. The
  // drafts shown before keep their order; a new one takes its place in the
  // view's.
  function inPlace(rows: readonly ShownRow[], prev: readonly PhantomRow[] | undefined): readonly ShownRow[] {
    if (!prev || rows.length < 2) return rows;
    const at = new Map<RowKey, number>();
    prev.forEach((d, i) => at.set(d.rowKey, i));
    const known = rows.filter((r) => at.has(r.key)).sort((a, b) => at.get(a.key)! - at.get(b.key)!);
    let k = 0;
    return rows.map((r) => (at.has(r.key) ? known[k++]! : r));
  }

  // The drafts the view shows. A draft the grid has not sent whose key the
  // last fetch holds is a key collision (`PhantomRow.keyTaken`): the view
  // hides the loaded row under it.
  function buildDrafts(rows: readonly ShownRow[], last: Fetch | null): readonly PhantomRow[] | undefined {
    if (rows.length === 0) {
      lastDrafts = undefined;
      return undefined;
    }
    const prev = lastDrafts;
    const next = inPlace(rows, prev).map((r, i): PhantomRow => {
      const old = prev?.[i];
      const st = draftStateOf(r);
      const keyTaken = st === EDITING && last !== null && last.byKey.has(r.key);
      if (
        old &&
        old.rowKey === r.key &&
        old.columns === r.node.columns &&
        statesEqual(old.state, st) &&
        (old.keyTaken ?? false) === keyTaken
      )
        return old;
      return Object.freeze({ rowKey: r.key, columns: r.node.columns, state: st, ...(keyTaken ? { keyTaken } : {}) });
    });
    if (prev && arraysEqual(prev, next)) return prev;
    lastDrafts = Object.freeze(next);
    return lastDrafts;
  }

  function state(): LevelSourceState {
    return compute();
  }

  const detach = driver.attach(path, () => {
    if (disposed) return;
    const before = published;
    const next = compute();
    if (next !== before) subscribers.notify();
  });

  driver.input({
    e: "open",
    path,
    shape: {
      ...(adapterLevel.parentKeyField !== undefined ? { parentKeyField: adapterLevel.parentKeyField } : {}),
      refetchOnChildWrite: adapterLevel.refetchOnChildWrite ?? true,
    },
  });

  // ------------------------------------------------------------- loads

  function load(input: SyncInput): Promise<SourceLoadResult> {
    if (disposed || driver.state().closed) return Promise.resolve({ kind: "disposed" });
    return new Promise((resolve) => {
      driver.input(input, (steps) => {
        const f = steps.find((st): st is Extract<SyncStep, { step: "fetch" }> => st.step === "fetch" && st.path === path);
        if (!f) {
          queueMicrotask(() => resolve({ kind: "unchanged", state: state() }));
          return;
        }
        driver.watchFetch(path, f.at, (r) => {
          if (r === "closed") return resolve({ kind: "disposed" });
          if (r === "superseded") return resolve({ kind: "superseded" });
          const st = state();
          resolve(r === "landed" ? { kind: "ready", state: st } : { kind: "error", state: st });
        });
      });
    });
  }

  // The request a fetch would send now differs from the rows' own: the host
  // changed its query outside the setters, such as a page turn.
  function requestMoved(): boolean {
    const last = driver.state().levels[path]?.last;
    if (!last || !adapterLevel.request) return false;
    try {
      return JSON.stringify(adapterLevel.request()) !== JSON.stringify(last.request);
    } catch {
      return true;
    }
  }

  function unchanged(): Promise<SourceLoadResult> {
    return Promise.resolve({ kind: "unchanged", state: state() });
  }

  function querySetter<T>(set: (value: T) => "changed" | "unchanged") {
    return (value: T): Promise<SourceLoadResult> => {
      let change: "changed" | "unchanged";
      try {
        change = set(value);
      } catch (error) {
        return Promise.reject(error);
      }
      return change === "changed" ? load({ e: "query", path }) : unchanged();
    };
  }

  const aq = adapterLevel.query;
  const query: LevelQueryCapabilities = {
    ...(aq?.sort ? { sort: { current: aq.sort.current, set: querySetter(aq.sort.set) } } : {}),
    ...(aq?.filter ? { filter: { current: aq.filter.current, set: querySetter(aq.filter.set) } } : {}),
    ...(aq?.group ? { group: { current: aq.group.current, set: querySetter(aq.group.set) } } : {}),
    refetch: (o) => load({ e: "refetch", path, ...(o?.newEpoch || requestMoved() ? { newEpoch: true } : {}) }),
  };

  // ------------------------------------------------------------- writes

  function watchAll(
    ids: readonly number[],
    each: (s: OpSettlement, id: number) => void,
  ): void {
    for (const id of ids) driver.watch(id, (s) => each(s, id));
  }

  const write: LevelWrites = {
    edit(edits) {
      if (edits.length === 0) return;
      driver.input({
        e: "edit",
        path,
        edits: edits.map((e) => ({ key: e.rowKey, col: e.colId, value: e.value, ...(e.row ? { row: e.row } : {}) })),
      });
    },
    remove(rowKeys) {
      if (disposed || driver.state().closed) return Promise.reject(new DataSourceClosedError());
      return new Promise((resolve, reject) => {
        const outcomes = new Map<RowKey, RowRemoveOutcome>();
        let waiting = 0;
        let planned = false;
        const finish = () => {
          if (!planned || waiting > 0) return;
          resolve(rowKeys.map((k) => outcomes.get(k) ?? { rowKey: k, outcome: "removed" }));
        };
        driver.input({ e: "remove", path, keys: rowKeys, promise: true }, (steps) => {
          const made = steps.filter(
            (st): st is Extract<SyncStep, { step: "make" }> => st.step === "make" && st.rule === "remove",
          );
          waiting = made.length;
          watchAll(
            made.map((m) => m.id),
            (s, id) => {
              const key = made.find((m) => m.id === id)!.op.key;
              if (s.kind === "closed") return reject(new DataSourceClosedError());
              if (s.kind === "failed") outcomes.set(key, { rowKey: key, outcome: "refused", reason: s.reason });
              else if (s.kind === "dropped" && s.reason === "keptServerValue")
                outcomes.set(key, { rowKey: key, outcome: "refused", reason: "the user kept the server's row" });
              else if (s.kind === "dropped" && s.reason === "replaced")
                outcomes.set(key, { rowKey: key, outcome: "refused", reason: "the server refused the remove" });
              else if (s.kind === "dropped" && s.reason === "disposed") return reject(new DataSourceClosedError());
              else outcomes.set(key, { rowKey: key, outcome: "removed" });
              waiting--;
              finish();
            },
          );
          planned = true;
          finish();
        });
      });
    },
    addDraft(node, o) {
      rowKeyOfTreeNode(node, "addDraft");
      driver.input({
        e: "newDraft",
        path,
        node,
        ...(o?.atIndex !== undefined ? { atIndex: o.atIndex } : {}),
        ...(o?.hostAdded ? { hostAdded: true } : {}),
      });
    },
    saveDraft(rowKey) {
      if (disposed || driver.state().closed) return Promise.reject(new DataSourceClosedError());
      return new Promise((resolve, reject) => {
        driver.input({ e: "save", path, key: rowKey, promise: true }, (steps, s) => {
          const requeued = steps.find(
            (st): st is Extract<SyncStep, { step: "requeue" }> => st.step === "requeue" && st.rule === "save.insert",
          );
          const ins =
            requeued?.newId ??
            s.log.find((o) => o.op.kind === "insert" && o.op.path === path && o.op.key === rowKey)?.id;
          if (ins === undefined) {
            reject(new Error(`GridRuntime: no draft with rowKey "${rowKey}" at path "${path}".`));
            return;
          }
          const op = s.log.find((o) => o.id === ins);
          if (op && op.outcome.tag === "answered") {
            const answer = op.outcome.answer;
            resolve(answer.node ?? (op.op as Extract<LoggedOp["op"], { kind: "insert" }>).node);
            return;
          }
          driver.watch(ins, (st) => {
            if (st.kind === "saved") {
              const node = st.answer.node ?? (st.op.kind === "insert" ? st.op.node : undefined);
              resolve(node as TreeNode);
            } else if (st.kind === "failed") reject(new Error(st.reason));
            else if (st.kind === "closed" || (st.kind === "dropped" && st.reason === "disposed"))
              reject(new DataSourceClosedError());
            else reject(new Error(`the draft "${rowKey}" was ${st.reason === "nothingToRemove" ? "removed" : "discarded"} before it was saved`));
          });
        });
      });
    },
    discardDraft(rowKey) {
      driver.input({ e: "discard", path, key: rowKey });
    },
    retry(rowKey, colId) {
      const id = markedOp(rowKey, colId);
      if (id !== undefined) driver.input({ e: "retry", id });
    },
    keepServerValue(rowKey, colId) {
      const id = markedOp(rowKey, colId);
      if (id !== undefined) driver.input({ e: "keep", id });
    },
    editorOpen(open) {
      driver.input({ e: "editor", path, open });
    },
    canAppendRow() {
      const s = driver.state();
      const level = s.levels[path];
      if (!level?.live || !adapterLevel.canAppendRow) return false;
      return adapterLevel.canAppendRow({
        request: level.last?.request,
        visibleCount: state().snapshot.nodes.length,
        totalCount: level.last?.rows.totalCount,
      });
    },
  };

  // The op behind a "couldn't confirm" mark.
  function markedOp(rowKey: RowKey, colId: ColId | undefined): number | undefined {
    const s = driver.state();
    if (colId !== undefined) {
      const m = cellMark(s, path, rowKey, colId);
      return m?.kind === "unconfirmed" ? m.opId : undefined;
    }
    const m = rowMark(s, path, rowKey);
    return m?.kind === "deleteUnconfirmed" ? m.opId : undefined;
  }

  return {
    state,
    subscribe: (fn) => subscribers.subscribe(fn),
    dispose() {
      if (disposed) return;
      disposed = true;
      detach();
      subscribers.clear();
      driver.input({ e: "close", path });
    },
    query,
    ...(adapterLevel.commit ? { write } : {}),
  };
}

const PENDING: CellWriteState = Object.freeze({ kind: "pending" });

// The positions where nodes made over `base` at `at` (`madeOver`) and nodes
// made over the fetch's rows `next` at `nextAt` can differ, or undefined
// when the two aren't related so.
function nearOf(
  made: { readonly base: readonly TreeNode[]; readonly at: readonly number[] },
  next: readonly TreeNode[],
  change: FetchedRows["change"],
  nextAt: readonly number[],
): ReadonlySet<number> | undefined {
  if (made.base.length !== next.length) return undefined;
  const fetched = made.base === next ? [] : change && change.from === made.base ? change.at : undefined;
  if (fetched === undefined) return undefined;
  return new Set([...made.at, ...fetched, ...nextAt]);
}

// `a` and `b` hold the same nodes, compared only at `near` when given.
function sameNodes(a: readonly TreeNode[], b: readonly TreeNode[], near: ReadonlySet<number> | undefined): boolean {
  if (!near || a.length !== b.length) return arraysEqual(a, b);
  for (const i of near) if (a[i] !== b[i]) return false;
  return true;
}

function arraysEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function statesEqual(a: PhantomRowState, b: PhantomRowState): boolean {
  if (a.kind !== b.kind) return false;
  return (a as { reason?: string }).reason === (b as { reason?: string }).reason;
}

function cellWritesEqual(
  a: NonNullable<LevelSnapshot["cellWrites"]>,
  b: NonNullable<LevelSnapshot["cellWrites"]>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, row] of b) {
    const other = a.get(key);
    if (!other || other.size !== row.size) return false;
    for (const [col, st] of row) {
      const o = other.get(col);
      if (!o || o.kind !== st.kind) return false;
      if (st.kind !== "pending" && o.kind !== "pending" && (o.reason !== st.reason || !Object.is(o.value, st.value))) return false;
    }
  }
  return true;
}

function snapshotsEqual(a: LevelSnapshot, b: LevelSnapshot): boolean {
  return (
    a.nodes === b.nodes &&
    a.footerRows === b.footerRows &&
    a.treeContextRowKeys === b.treeContextRowKeys &&
    a.grouping === b.grouping &&
    a.cellWrites === b.cellWrites &&
    a.rowWrites === b.rowWrites &&
    a.drafts === b.drafts &&
    a.updating === b.updating &&
    a.sort === b.sort &&
    a.epoch === b.epoch
  );
}

// How `next` was made from `from` when only some rows were replaced in
// place: same length, same row keys position for position. Undefined when
// rows moved, came or went.
function cellsChange(
  from: readonly TreeNode[],
  next: readonly TreeNode[],
  near?: ReadonlySet<number>,
): CellsChange | undefined {
  if (from === next || from.length !== next.length || !Object.isFrozen(from)) return undefined;
  const at: number[] = [];
  const cols = new Set<ColId>();
  const positions = near ? [...near].sort((x, y) => x - y) : next.keys();
  for (const i of positions) {
    const a = from[i];
    const b = next[i];
    if (a === b) continue;
    if (a.rowKey !== b.rowKey) return undefined;
    at.push(i);
    for (const c of new Set([...Object.keys(a.columns), ...Object.keys(b.columns)]))
      if (!Object.is(a.columns[c], b.columns[c])) cols.add(c);
  }
  // A change of most rows is cheaper rebuilt.
  if (at.length > 64 && at.length * 2 > next.length) return undefined;
  return Object.freeze({ kind: "cells", from, at: Object.freeze(at), colIds: Object.freeze([...cols]) });
}
