// The kernel's relations: whether a write is in a fetch (`includedIn`), the
// paths a write reaches, when an answered write may leave the log
// (`needed`), whether a level is behind its writes (`dirty`), holding, and
// the row rule that forms a commit. Each is the design's definition of the
// same name (snapshot-causal-design.md, "The kernel" and "Ordering writes").
//
// `reads`, `writes`, `after` and `needs` stay in the reference model. The
// kernel meets them with the one queue and the row rule (`takeCommit`).

import type { ColId } from "../types/identity";
import {
  atOrBelow,
  masterOf,
  pathUnderRow,
  rowOf,
  rowsAbove,
  sameRow,
  settledAt,
  type Fetch,
  type LoggedOp,
  type Path,
  type RowRef,
  type SyncOp,
  type SyncState,
} from "./state";

// An op is in a fetch only if it settled before the fetch was sent. A level
// with no last fetch includes nothing. Nothing else decides inclusion.
export function includedIn(o: LoggedOp, f: Fetch | null): boolean {
  if (f === null) return false;
  const t = settledAt(o);
  return t !== null && t < f.sentAt;
}

export const isUnknownInsert = (o: LoggedOp): boolean =>
  o.op.kind === "insert" && o.outcome.tag === "unknown";

export const isSettled = (o: LoggedOp): boolean => settledAt(o) !== null;

const refetchOnChildWrite = (s: SyncState, p: Path): boolean =>
  s.levels[p]?.shape.refetchOnChildWrite ?? true;

// The paths an op is applied at while the fetch there doesn't include it:
// its own, the levels above it that refresh on a write below them, and, for
// a remove, the levels under the removed row.
export function reaches(s: SyncState, o: LoggedOp): Path[] {
  const out = new Set<Path>([o.op.path]);
  for (let m = masterOf(o.op.path); m; m = masterOf(m.path))
    if (refetchOnChildWrite(s, m.path)) out.add(m.path);
  if (o.op.kind === "remove")
    for (const q of Object.keys(s.levels))
      if (pathUnderRow(q, o.op.path, o.op.key)) out.add(q as Path);
  return [...out];
}

// An answered op stays while a fetch that can still land at a path it
// reaches was sent before it settled. Any other op stays until a rule takes
// it out.
export function needed(s: SyncState, o: LoggedOp): boolean {
  if (o.outcome.tag !== "answered") return true;
  const t = o.outcome.t;
  return reaches(s, o).some((p) => {
    const l = s.levels[p];
    return (
      !!l &&
      l.live &&
      ((l.last !== null && l.last.sentAt < t) ||
        (l.out !== null && l.out.sentAt < t))
    );
  });
}

// A live level is dirty while a settled op that reaches it isn't in its
// last fetch.
export function dirty(s: SyncState, p: Path): boolean {
  const l = s.levels[p];
  if (!l || !l.live) return false;
  return s.log.some(
    (o) => isSettled(o) && !includedIn(o, l.last) && reaches(s, o).includes(p),
  );
}

// The ops that keep a level dirty.
export function dirtying(s: SyncState, p: Path): LoggedOp[] {
  const l = s.levels[p];
  if (!l || !l.live) return [];
  return s.log.filter(
    (o) => isSettled(o) && !includedIn(o, l.last) && reaches(s, o).includes(p),
  );
}

// ------------------------------------------------------------- holding

// The op acts on a draft whose insert is unknown, or on a row below it.
export function held(s: SyncState, o: LoggedOp): boolean {
  return s.log.some(
    (n) =>
      n !== o &&
      n.op.kind === "insert" &&
      n.outcome.tag === "unknown" &&
      atOrBelow(rowOf(o.op), rowOf(n.op)),
  );
}

// Some attempt of the insert may have reached the server.
export const mayHaveLanded = (ins: LoggedOp): boolean =>
  ins.outcome.tag === "inFlight" ||
  ins.outcome.tag === "unknown" ||
  ins.earlier !== null;

export const insertOn = (s: SyncState, r: RowRef): LoggedOp | undefined =>
  s.log.find((o) => o.op.kind === "insert" && sameRow(o.op, r));

// The ops on the insert's row or below it.
export const dependents = (s: SyncState, ins: LoggedOp): LoggedOp[] =>
  s.log.filter((o) => o !== ins && atOrBelow(rowOf(o.op), rowOf(ins.op)));

// ------------------------------------------------- covers and replaces

const cellOf = (op: SyncOp): ColId | null =>
  op.kind === "set" ? op.col : null;

// y writes everything x wrote.
export function covers(y: SyncOp, x: SyncOp): boolean {
  if (y.kind === "set")
    return x.kind === "set" && sameRow(x, y) && x.col === y.col;
  if (y.kind === "remove") return atOrBelow(rowOf(x), rowOf(y));
  return false;
}

// What an op writes, symbolically: a cell (every cell of the row when `col`
// is null), or a removed row with everything below it.
type Written =
  | { readonly t: "C"; readonly row: RowRef; readonly col: ColId | null }
  | { readonly t: "S"; readonly row: RowRef };

function writesOf(op: SyncOp): Written {
  if (op.kind === "remove") return { t: "S", row: op };
  return { t: "C", row: op, col: cellOf(op) };
}

function overlaps(a: Written, b: Written): boolean {
  if (a.t === "S" && b.t === "S")
    return atOrBelow(a.row, b.row) || atOrBelow(b.row, a.row);
  if (a.t === "S") return atOrBelow(b.row, a.row);
  if (b.t === "S") return atOrBelow(a.row, b.row);
  return (
    sameRow(a.row, b.row) && (a.col === null || b.col === null || a.col === b.col)
  );
}

// The user's later op y takes the place of x's outcome: a refused set or
// remove that y writes over, or an unknown set to the cell y sets.
export function replaces(y: LoggedOp, x: LoggedOp): boolean {
  if (y.id <= x.id) return false;
  if (x.outcome.tag === "refused")
    return x.op.kind !== "insert" && overlaps(writesOf(x.op), writesOf(y.op));
  if (x.outcome.tag === "unknown")
    return (
      x.op.kind === "set" &&
      y.op.kind === "set" &&
      sameRow(x.op, y.op) &&
      x.op.col === y.op.col
    );
  return false;
}

// ------------------------------------------------------------ the row rule

const changesRows = (op: SyncOp): boolean => op.kind !== "set";

// The later op `o` can't share a commit with the earlier op `a`, which is in
// the commit or waits for the next one.
function blocks(a: LoggedOp, o: LoggedOp, aWaits: boolean): boolean {
  const ra = rowOf(a.op);
  const ro = rowOf(o.op);
  if (sameRow(ra, ro)) return aWaits || changesRows(a.op) || changesRows(o.op);
  if (atOrBelow(ro, ra)) return changesRows(a.op);
  if (atOrBelow(ra, ro)) return o.op.kind === "remove";
  return false;
}

// The next commit: the first eligible op fixes the path, later eligible ops
// at that path join under the row rule, and the first eligible op at
// another path ends it. An op is eligible when it is queued and not held.
export function takeCommit(s: SyncState): LoggedOp[] {
  const out: LoggedOp[] = [];
  const waiting: LoggedOp[] = [];
  let path: Path | null = null;
  for (const o of s.log) {
    if (o.outcome.tag !== "queued" || held(s, o)) continue;
    if (path === null) path = o.op.path;
    else if (o.op.path !== path) break;
    const waits =
      out.some((a) => blocks(a, o, false)) ||
      waiting.some((a) => blocks(a, o, true));
    if (waits) waiting.push(o);
    else out.push(o);
  }
  return out;
}

export { rowsAbove };
