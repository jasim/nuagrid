// What a level shows, and every mark, computed from the kernel's state: the
// rows of the level's last fetch with the log's writes the fetch doesn't
// include applied on top (`view`), the cell and row marks, the updating
// state, and the unsaved-work answer. Nothing here is stored.

import type { ColId, RowKey } from "../types/identity";
import type { FooterRow, TreeNode } from "../types/level-row";
import {
  dirty,
  includedIn,
  isSettled,
  isUnknownInsert,
  reaches,
} from "./relations";
import {
  masterOf,
  pathUnderRow,
  settledAt,
  type Epoch,
  type Fetch,
  type LoggedOp,
  type OpId,
  type Path,
  type SyncState,
} from "./state";

// How a shown row came to be shown.
export type ShownKind =
  | "fetched"
  | "saved"
  // A draft whose insert the user hasn't saved.
  | "draft"
  // Its insert is queued or in flight.
  | "saving"
  // Its insert is unknown.
  | "maybeSaved"
  // Its insert was refused.
  | "rejectedDraft";

export const isDraftKind = (k: ShownKind): boolean =>
  k !== "fetched" && k !== "saved";

export type ShownRow = {
  readonly key: RowKey;
  readonly node: TreeNode;
  readonly kind: ShownKind;
  // The insert behind a draft or saved row.
  readonly opId?: OpId;
  // A draft's refusal: of its insert, or of a second save while an earlier
  // attempt is in doubt.
  readonly reason?: string;
};

export type LevelView = {
  // The data rows, fetched and saved, in order. With nothing on top, the
  // last fetch's own array.
  readonly nodes: readonly TreeNode[];
  // The drafts, in the order they were made.
  readonly drafts: readonly ShownRow[];
  // The rows shown as saved: answered inserts the fetch doesn't include.
  readonly saved: ReadonlyMap<RowKey, OpId>;
  readonly footerRows?: readonly FooterRow[];
  readonly epoch: Epoch;
  // Every shown row by key, data rows and drafts.
  readonly byKey: ShownIndex;
  // When `nodes` are the last fetch's rows with only some replaced in place,
  // their positions; else undefined.
  readonly over?: readonly number[];
};

export type ShownIndex = {
  readonly get: (key: RowKey) => ShownRow | undefined;
  readonly has: (key: RowKey) => boolean;
  readonly values: () => Iterable<ShownRow>;
};

function mergeOrder(ops: LoggedOp[]): LoggedOp[] {
  const settled = ops
    .filter((o) => settledAt(o) !== null)
    .sort((a, b) => settledAt(a)! - settledAt(b)! || a.id - b.id);
  const rest = ops.filter((o) => settledAt(o) === null);
  return [...settled, ...rest];
}

// A row's parent in a tree level, read from its parent-key column.
function parentKeyOf(node: TreeNode, field: ColId | undefined): RowKey | null {
  if (field === undefined) return null;
  const v = node.columns[field];
  return v === null || v === undefined || v === "" ? null : String(v);
}

const NO_DRAFTS: readonly ShownRow[] = Object.freeze([]);
const NO_SAVED: ReadonlyMap<RowKey, OpId> = new Map();
const NO_POSITIONS: readonly number[] = Object.freeze([]);

// The fetched rows by key, as shown rows, made when asked.
function fetchedIndex(f: Fetch | null): ShownIndex {
  if (!f) return EMPTY_INDEX;
  const shown = (node: TreeNode): ShownRow => ({ key: node.rowKey, node, kind: "fetched" });
  return {
    get: (key) => {
      const node = f.byKey.get(key);
      return node ? shown(node) : undefined;
    },
    has: (key) => f.byKey.has(key),
    values: () => f.rows.nodes.map(shown),
  };
}
const EMPTY_INDEX: ShownIndex = { get: () => undefined, has: () => false, values: () => [] };

const EMPTY: readonly TreeNode[] = Object.freeze([]);

// The ops a level applies on top of its last fetch: those at its path that
// the fetch doesn't include (an unknown insert always), and, from levels
// below, the answered ones whose parentValues land here.
export function onTopAt(s: SyncState, path: Path): LoggedOp[] {
  const f = s.levels[path]?.last ?? null;
  return s.log.filter((o) =>
    o.op.path === path
      ? !includedIn(o, f) || isUnknownInsert(o)
      : o.outcome.tag === "answered" &&
        o.outcome.answer.parentValues !== undefined &&
        masterOf(o.op.path)?.path === path &&
        !includedIn(o, f) &&
        reaches(s, o).includes(path),
  );
}

// The views made of each state, by path. A state is never changed once
// made, so a view of it is made once: a plan asks for a level's view for
// every level below it, and asks again of a state no step has changed.
const views = new WeakMap<SyncState, Map<Path, LevelView | null>>();

// The rows a live level shows, or null when the level isn't live.
export function view(s: SyncState, path: Path): LevelView | null {
  let made = views.get(s);
  if (made === undefined) views.set(s, (made = new Map()));
  let v = made.get(path);
  if (v === undefined) {
    const level = s.levels[path];
    v = !level || !level.live || s.closed ? null : viewOf(s, path, onTopAt(s, path));
    made.set(path, v);
  }
  return v;
}

// `view`, given the ops on top (`onTopAt`).
export function viewOf(s: SyncState, path: Path, onTop: readonly LoggedOp[]): LevelView {
  const level = s.levels[path];
  const f = level.last;
  const epoch = f ? f.epoch : level.epoch;
  const fetched = f ? f.rows.nodes : EMPTY;
  if (onTop.length === 0)
    return {
      nodes: fetched,
      drafts: NO_DRAFTS,
      saved: NO_SAVED,
      ...(f?.rows.footerRows ? { footerRows: f.rows.footerRows } : {}),
      epoch,
      byKey: fetchedIndex(f),
      over: NO_POSITIONS,
    };
  if (f && onTop.every((o) => o.op.path === path && o.op.kind === "set")) return setsOn(f, onTop);

  type Entry = { row: ShownRow | null; data: boolean };
  const entries: Entry[] = [];
  const index = new Map<RowKey, number>();
  for (const node of fetched) {
    index.set(node.rowKey, entries.length);
    entries.push({ row: { key: node.rowKey, node, kind: "fetched" }, data: true });
  }
  let footerRows = f?.rows.footerRows;

  const put = (row: ShownRow, data: boolean, atIndex?: number): void => {
    const at = index.get(row.key);
    if (at !== undefined && entries[at].row !== null && entries[at].data === data) {
      entries[at] = { row, data };
      return;
    }
    if (at !== undefined) entries[at] = { row: null, data: entries[at].data };
    if (data) {
      // A saved row sits after the data rows, or at its index among them.
      let seen = 0;
      let slot = entries.length;
      for (let i = 0; i < entries.length; i++) {
        if (!entries[i].data) {
          slot = Math.min(slot, i);
          continue;
        }
        if (entries[i].row === null) continue;
        if (atIndex !== undefined && seen === atIndex) {
          slot = i;
          break;
        }
        seen++;
      }
      entries.splice(slot, 0, { row, data });
      index.clear();
      entries.forEach((e, i) => e.row && index.set(e.row.key, i));
      return;
    }
    index.set(row.key, entries.length);
    entries.push({ row, data });
  };
  const drop = (key: RowKey): void => {
    const at = index.get(key);
    if (at === undefined) return;
    entries[at] = { row: null, data: entries[at].data };
    index.delete(key);
  };
  const shown = (key: RowKey): ShownRow | null => {
    const at = index.get(key);
    return at === undefined ? null : entries[at].row;
  };

  // The parents of the rows before any write, for the tree rule below.
  const field = level.shape.parentKeyField;
  const parents = new Map<RowKey, RowKey | null>();
  if (field !== undefined) for (const node of fetched) parents.set(node.rowKey, parentKeyOf(node, field));

  // The ops on top at this path by row, made when an answer restates a row.
  let byRow: Map<RowKey, LoggedOp[]> | null = null;
  // A cell another op on top wrote keeps that op's value over a restatement
  // in a set's answer: a set to the cell, or the row's insert, which wrote
  // the draft's written columns.
  const restated = (o: LoggedOp, key: RowKey, values: Readonly<Record<ColId, unknown>>): Record<ColId, unknown> => {
    if (byRow === null) {
      byRow = new Map();
      for (const x of onTop)
        if (x.op.path === path) {
          const list = byRow.get(x.op.key);
          if (list) list.push(x);
          else byRow.set(x.op.key, [x]);
        }
    }
    return keptOver((byRow.get(key) ?? []).filter((x) => x !== o), values);
  };

  const saved = new Map<RowKey, OpId>();
  for (const o of mergeOrder([...onTop])) {
    const out = o.outcome;
    if (o.op.path !== path) {
      // An op from below changes no row here. Only the parentValues its
      // answer carries land on the master row above it.
      const m = masterOf(o.op.path);
      const pv = out.tag === "answered" ? out.answer.parentValues : undefined;
      if (pv && m && m.path === path) {
        const r = shown(m.key);
        if (r) put({ ...r, node: withColumns(r.node, pv) }, !isDraftKind(r.kind));
      }
      continue;
    }
    if (out.tag === "answered" && out.answer.footerRows) footerRows = out.answer.footerRows;
    const op = o.op;
    switch (op.kind) {
      case "set": {
        if (out.tag === "refused" || out.tag === "draft") break;
        const r = shown(op.key);
        if (!r) break;
        const values =
          out.tag === "answered" && out.answer.values
            ? { [op.col]: op.value, ...restated(o, op.key, out.answer.values) }
            : { [op.col]: op.value };
        put({ ...r, node: withColumns(r.node, values) }, !isDraftKind(r.kind));
        break;
      }
      case "remove":
        if (out.tag === "refused") break;
        drop(op.key);
        saved.delete(op.key);
        break;
      case "insert": {
        if (field !== undefined) parents.set(op.key, parentKeyOf(op.node, field));
        const draft = (kind: ShownKind, reason?: string): void => {
          drop(op.key);
          put({ key: op.key, node: op.node, kind, opId: o.id, ...(reason ? { reason } : {}) }, false);
        };
        switch (out.tag) {
          case "draft":
            draft("draft");
            break;
          case "queued":
          case "inFlight":
            draft("saving");
            break;
          case "unknown":
            draft("maybeSaved", out.refused);
            break;
          case "refused":
            draft("rejectedDraft", out.reason);
            break;
          case "answered": {
            // Another epoch: not shown. The level fetches once more.
            if (o.madeIn !== epoch) break;
            const base = out.answer.node ?? op.node;
            const node = out.answer.values ? withColumns(base, out.answer.values) : base;
            const prior = shown(op.key);
            if (prior && isDraftKind(prior.kind)) drop(op.key);
            if (field !== undefined) parents.set(op.key, parentKeyOf(node, field));
            put({ key: op.key, node, kind: "saved", opId: o.id }, true, prior && !isDraftKind(prior.kind) ? undefined : op.atIndex);
            saved.set(op.key, o.id);
            break;
          }
        }
        break;
      }
    }
  }

  // In a tree level a row shows only under rows that show. A fetched row
  // whose parent the fetch doesn't hold shows at the top, but a row a write
  // took away takes the rows below it, and a new row needs its parent.
  if (field !== undefined) {
    const isNew = (key: RowKey): boolean => {
      const r = shown(key);
      return r !== null && r.kind !== "fetched";
    };
    const gone = (key: RowKey): boolean => {
      const seen = new Set<RowKey>();
      let child = key;
      for (let p = parents.get(key) ?? null; p !== null && !seen.has(p); p = parents.get(p) ?? null) {
        seen.add(p);
        if (!index.has(p) && (parents.has(p) || isNew(child))) return true;
        child = p;
      }
      return false;
    };
    for (const key of [...index.keys()]) if (gone(key)) drop(key);
  }

  const nodes: TreeNode[] = [];
  const drafts: ShownRow[] = [];
  const byKey = new Map<RowKey, ShownRow>();
  let same = true;
  for (const e of entries) {
    if (!e.row) {
      if (e.data) same = false;
      continue;
    }
    if (e.data) {
      if (fetched[nodes.length] !== e.row.node) same = false;
      nodes.push(e.row.node);
    } else drafts.push(e.row);
    byKey.set(e.row.key, e.row);
  }
  if (nodes.length !== fetched.length) same = false;
  return {
    nodes: same ? fetched : Object.freeze(nodes),
    drafts: drafts.length ? Object.freeze(drafts) : NO_DRAFTS,
    saved: saved.size ? saved : NO_SAVED,
    ...(footerRows ? { footerRows } : {}),
    epoch,
    byKey,
  };
}

// A restatement's values, less the cells another op on the row wrote.
function keptOver(others: readonly LoggedOp[], values: Readonly<Record<ColId, unknown>>): Record<ColId, unknown> {
  const out: Record<ColId, unknown> = {};
  for (const [c, v] of Object.entries(values)) {
    const wrote = others.some((x) =>
      x.op.kind === "set"
        ? x.op.col === c && x.outcome.tag !== "refused" && x.outcome.tag !== "draft"
        : x.op.kind === "insert" && x.op.written.includes(c),
    );
    if (!wrote) out[c] = v;
  }
  return out;
}

// `viewOf` when every op on top is a set at the level: the rows the sets
// write, laid over the fetch by its index, so a write costs time in the
// rows it writes. A set moves no row and takes none away, not even of its
// parent-key column (a tree level's parents are read before any write).
function setsOn(f: Fetch, onTop: readonly LoggedOp[]): LevelView {
  const fetched = f.rows.nodes;
  let footerRows = f.rows.footerRows;
  const written = new Map<RowKey, TreeNode>();
  for (const o of mergeOrder([...onTop])) {
    const out = o.outcome;
    if (out.tag === "answered" && out.answer.footerRows) footerRows = out.answer.footerRows;
    if (o.op.kind !== "set" || out.tag === "refused" || out.tag === "draft") continue;
    const op = o.op;
    const node = written.get(op.key) ?? f.byKey.get(op.key);
    if (!node) continue;
    const values =
      out.tag === "answered" && out.answer.values
        ? { [op.col]: op.value, ...keptOver(onTop.filter((x) => x !== o && x.op.key === op.key), out.answer.values) }
        : { [op.col]: op.value };
    written.set(op.key, withColumns(node, values));
  }
  const positions = f.byKey.positions();
  let nodes = fetched;
  const over: number[] = [];
  for (const [key, node] of written) {
    const i = positions.get(key)!;
    if (fetched[i] === node) continue;
    if (nodes === fetched) nodes = [...fetched];
    (nodes as TreeNode[])[i] = node;
    over.push(i);
  }
  if (nodes !== fetched) Object.freeze(nodes);
  const shown = (node: TreeNode): ShownRow => ({ key: node.rowKey, node, kind: "fetched" });
  return {
    nodes,
    drafts: NO_DRAFTS,
    saved: NO_SAVED,
    ...(footerRows ? { footerRows } : {}),
    epoch: f.epoch,
    byKey: {
      get: (key) => {
        const node = written.get(key) ?? f.byKey.get(key);
        return node ? shown(node) : undefined;
      },
      has: (key) => f.byKey.has(key),
      values: () => nodes.map(shown),
    },
    over: over.length ? Object.freeze(over) : NO_POSITIONS,
  };
}

function withColumns(node: TreeNode, values: Readonly<Record<ColId, unknown>>): TreeNode {
  let changed = false;
  for (const [c, v] of Object.entries(values))
    if (!Object.is(node.columns[c], v)) {
      changed = true;
      break;
    }
  if (!changed) return node;
  return Object.freeze({ ...node, columns: Object.freeze({ ...node.columns, ...values }) });
}

// The level is live and its master row is shown as a saved row.
export function displayed(s: SyncState, path: Path): LevelView | null {
  return isDisplayed(s, path) ? view(s, path) : null;
}

// Whether `displayed` is a view, asked without making the level's own view:
// only the views of the levels above it.
export function isDisplayed(s: SyncState, path: Path): boolean {
  let made = shown.get(s);
  if (made === undefined) shown.set(s, (made = new Map()));
  let is = made.get(path);
  if (is === undefined) {
    const level = s.levels[path];
    const m = masterOf(path);
    if (!level || !level.live || s.closed) is = false;
    else if (!m) is = true;
    else {
      const r = isDisplayed(s, m.path) ? view(s, m.path)?.byKey.get(m.key) : undefined;
      is = r !== undefined && !isDraftKind(r.kind);
    }
    made.set(path, is);
  }
  return is;
}
const shown = new WeakMap<SyncState, Map<Path, boolean>>();

// ------------------------------------------------------------------ marks

export type CellMark = {
  readonly kind: "pending" | "rejected" | "unconfirmed";
  readonly value: unknown;
  readonly opId: OpId;
  readonly reason?: string;
};
export type RowMark = {
  readonly kind: "deleteRejected" | "deleteUnconfirmed";
  readonly opId: OpId;
  readonly reason?: string;
};

export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

function fetchedValue(f: Fetch | null, key: RowKey, col: ColId): { has: boolean; value: unknown } {
  const node = f?.byKey.get(key);
  return node ? { has: true, value: node.columns[col] } : { has: false, value: undefined };
}

// The mark of one set: the latest set to its cell decides the cell's mark
// (one verdict per cell).
function markOfSet(s: SyncState, o: LoggedOp): CellMark | null {
  if (o.op.kind !== "set") return null;
  const last = s.levels[o.op.path]?.last ?? null;
  const value = o.op.value;
  switch (o.outcome.tag) {
    case "refused":
      return { kind: "rejected", value, opId: o.id, reason: o.outcome.reason };
    case "queued":
    case "inFlight":
      return { kind: "pending", value, opId: o.id };
    case "unknown": {
      if (!includedIn(o, last)) return { kind: "pending", value, opId: o.id };
      const f = fetchedValue(last, o.op.key, o.op.col);
      // Only a row the fetch shows is evidence.
      return f.has && !sameValue(f.value, value)
        ? { kind: "unconfirmed", value, opId: o.id, reason: o.outcome.reason }
        : null;
    }
    default:
      return null;
  }
}

export function cellMark(s: SyncState, path: Path, key: RowKey, col: ColId): CellMark | null {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "set" || o.op.path !== path || o.op.key !== key || o.op.col !== col) continue;
    return markOfSet(s, o);
  }
  return null;
}

// Every cell mark at a level, by row and column, in one pass.
export function cellMarks(s: SyncState, path: Path): Map<RowKey, Map<ColId, CellMark>> {
  const out = new Map<RowKey, Map<ColId, CellMark>>();
  const seen = new Set<string>();
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "set" || o.op.path !== path) continue;
    const cell = JSON.stringify([o.op.key, o.op.col]);
    if (seen.has(cell)) continue;
    seen.add(cell);
    const m = markOfSet(s, o);
    if (!m) continue;
    let row = out.get(o.op.key);
    if (!row) out.set(o.op.key, (row = new Map()));
    row.set(o.op.col, m);
  }
  return out;
}

function markOfRemove(s: SyncState, o: LoggedOp): RowMark | null {
  const last = s.levels[o.op.path]?.last ?? null;
  if (o.outcome.tag === "refused") return { kind: "deleteRejected", opId: o.id, reason: o.outcome.reason };
  if (o.outcome.tag === "unknown" && includedIn(o, last) && last!.byKey.has(o.op.key))
    return { kind: "deleteUnconfirmed", opId: o.id, reason: o.outcome.reason };
  return null;
}

export function rowMark(s: SyncState, path: Path, key: RowKey): RowMark | null {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "remove" || o.op.path !== path || o.op.key !== key) continue;
    return markOfRemove(s, o);
  }
  return null;
}

export function rowMarks(s: SyncState, path: Path): Map<RowKey, RowMark> {
  const out = new Map<RowKey, RowMark>();
  const seen = new Set<RowKey>();
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "remove" || o.op.path !== path || seen.has(o.op.key)) continue;
    seen.add(o.op.key);
    const m = markOfRemove(s, o);
    if (m) out.set(o.op.key, m);
  }
  return out;
}

// The op carries a mark that asks the user to act, and the grid has stopped
// working on it by itself. The host is told `failed` when this turns on.
export type Ask = "rejected" | "unconfirmed" | "mayHaveBeenSaved";

export function asks(s: SyncState, o: LoggedOp): Ask | null {
  const out = o.outcome;
  if (out.tag === "refused" && out.by === "local") return null;
  switch (o.op.kind) {
    case "set": {
      const m = cellMark(s, o.op.path, o.op.key, o.op.col);
      if (m?.opId !== o.id || m.kind === "pending") return null;
      return m.kind;
    }
    case "remove": {
      const m = rowMark(s, o.op.path, o.op.key);
      if (m?.opId !== o.id) return null;
      return m.kind === "deleteRejected" ? "rejected" : "unconfirmed";
    }
    case "insert":
      if (out.tag === "refused") return "rejected";
      if (out.tag !== "unknown") return null;
      if (out.refused !== undefined) return "rejected";
      return includedIn(o, s.levels[o.op.path]?.last ?? null) ? "mayHaveBeenSaved" : null;
  }
}

// ---------------------------------------------------------------- updating

// A dirty level shows updating on its footer and group headers. A master
// row shows updating while a settled op below it isn't in its level's last
// fetch.
export type Updating = {
  readonly level: boolean;
  readonly rows: readonly RowKey[];
};

export function updating(s: SyncState, path: Path): Updating {
  const level = s.levels[path];
  if (!level || !level.live) return { level: false, rows: [] };
  const rows = new Set<RowKey>();
  let isDirty = false;
  for (const o of s.log) {
    if (!isSettled(o) || includedIn(o, level.last)) continue;
    if (!reaches(s, o).includes(path)) continue;
    isDirty = true;
    if (o.op.path === path) continue;
    for (let m = masterOf(o.op.path); m; m = masterOf(m.path))
      if (m.path === path) rows.add(m.key);
  }
  return { level: isDirty, rows: [...rows] };
}

export { dirty };

// ------------------------------------------------------------ unsaved work

// The user can get to a level: it is the root, or its master row is shown
// at a level they can get to. A level that isn't live, under a master row
// they can get to, is one expand away.
export function reachable(s: SyncState, path: Path): boolean {
  const m = masterOf(path);
  if (!m) return true;
  if (!reachable(s, m.path)) return false;
  const parent = s.levels[m.path];
  if (!parent || !parent.live) return true;
  return view(s, m.path)?.byKey.has(m.key) ?? false;
}

// Yes while an op is queued or in flight, and while a row the user can get
// to is a draft that isn't saved, or shows pending or a mark that asks the
// user to act. At a level that isn't live every op that isn't answered
// counts.
export function hasUnsavedWork(s: SyncState): boolean {
  if (s.closed) return false;
  return s.log.some((o) => {
    const tag = o.outcome.tag;
    if (tag === "answered") return false;
    if (tag === "queued" || tag === "inFlight") return true;
    const { path, key } = o.op;
    if (!reachable(s, path)) return false;
    const level = s.levels[path];
    if (!level || !level.live) return true;
    if (o.op.kind === "remove" && tag === "unknown" && !includedIn(o, level.last)) return true;
    if (!view(s, path)?.byKey.has(key)) return false;
    if (o.op.kind === "insert") return true;
    if (o.op.kind === "set") return cellMark(s, path, key, o.op.col)?.opId === o.id;
    return rowMark(s, path, key)?.opId === o.id;
  });
}

// The detail levels under a row that are open.
export function openBelow(s: SyncState, path: Path, key: RowKey): Path[] {
  return (Object.keys(s.levels) as Path[]).filter(
    (p) => pathUnderRow(p, path, key) && s.levels[p].live,
  );
}
