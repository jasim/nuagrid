// A reference model of packages/grid/src/core/sync/DESIGN.md.
//
// This is the design written as code. It holds the state the doc names and
// the kernel (`view`, `includedIn`, `needed`, `dirty`, and the `after` and
// `needs` relations). Every mark is computed from the state by `cellMark`
// and `rowMark`. It never imports the grid.
//
// What the grid does with an input is in three parts. `plan` turns a state
// and an input into an ordered list of steps, and holds every rule
// (ordering, outcomes, inserts). `apply` carries one step out and decides
// nothing. `checkStep` judges a step against the state it changes. `step`
// runs the three for one event. Each step names the rule that produced it,
// from `RULES`.
//
// Where the doc leaves a choice open or contradicts itself, the code makes
// the choice and the line carries a `RULING` comment with a number. The
// numbers match model/RULINGS.md.
//
// The world is small on purpose. It has a column `x`, and in one scope a
// second column `y` (RULING 22), a root level at path "", and the detail
// level under root row `k` at path `k`. A level can
// be a tree: `tree` gives a row's parent row at the same path, so a row and
// the rows above it in the tree share one path (RULING 12). A fake
// server applies each request when the request is delivered, so it is
// linearizable. The grid's requests and the server's deliveries, answers and
// fetches are separate events, and `enabled` lists the ones possible in a
// state, so a property tester can try them in any order.
//
// The model also keeps a little ghost state that the grid doesn't have:
// `intents` (what the user last asked for on each cell and row),
// `appliedAt` on ops (the server version that applied them), and `gone` (the
// answered ops the log let go, so a check can still ask whether the shown
// fetch saw them), and `openAtRemove` (the detail levels the user had open
// under a row when they removed it). Only the invariants in
// sync-invariants.ts read them. So does `thrown`: the inserts a host
// refused by throwing after the server had saved them. And `told`: the last
// event the host was told of each op.

export type Path = string;
export type Key = string;
export type Val = number;
// RULING 22: a row's cells. `y` is a second column, in the scopes that have
// one; a draft leaves it empty (absent) until the user writes it.
export type Col = "x" | "y";
// `d`: RULING 23, a master row's derived column, the sum of `x` over its
// detail level, which the server computes and the user never edits.
export type Cells = { x: Val; y?: Val; d?: Val };
export const COLS: Col[] = ["x", "y"];
export const ALL_COLS: (Col | "d")[] = ["x", "y", "d"];
// RULING 23: what an answer restates beside the row: the level's footer (the
// sum of `x` over its rows) and, for an op in a detail level, the master
// row's derived `d`.
export type Restated = { footer: Val; parent?: Val };

// `up`: in a tree level, the keys of the rows above the op's row at its own
// path, nearest first. The op records them when it is made (RULING 12).
// An insert's `written`: the columns the user wrote on the draft, its
// non-empty cells when it was made and every edit since (RULING 22).
export type Op =
  | { kind: "set"; path: Path; key: Key; c: Col; v: Val; up?: Key[] }
  | { kind: "remove"; path: Path; key: Key; up?: Key[] }
  | { kind: "insert"; path: Path; key: Key; v: Cells; written: Col[]; up?: Key[] };

export type Outcome =
  // RULING 1: the doc's Outcome has no case for a draft the user hasn't
  // saved yet, though it says a draft is an Insert in the log "unsent
  // while the user types". The model adds `draft`.
  | { tag: "draft" }
  | { tag: "queued" }
  | { tag: "inFlight" }
  // `via`: "server" when the server's answer settled it, "fetch" when an
  // unknown op was confirmed by a fetch (RULING 2).
  // `value`: the row's values the answer or the fetch carried, if any.
  // `restated`: the footer and parent values the answer restated (RULING 23).
  | { tag: "answered"; t: number; value: Partial<Cells> | null; via: "server" | "fetch"; restated?: Restated }
  // `refused`: on an insert saved again, the server refused the last attempt
  // while an earlier one is in doubt (RULING 9). The draft shows the refusal
  // beside "may have been saved".
  // `resolving`: the host's resolveUnknown has the op ("out"), or answered
  // that it can't tell ("done"), and a fetch resolves it instead.
  | { tag: "unknown"; t: number; refused?: boolean; resolving?: "out" | "done" }
  | { tag: "refused"; by: "server" | "local" };

// `earlier`: on an insert saved again, when an earlier attempt went unknown
// (RULING 9). Null when no earlier attempt is in doubt.
// `batch`: ghost. The removes made by one delete of several rows share a
// number, so a check can ask that the rows below went first (RULING 12).
export type LoggedOp = {
  id: number;
  op: Op;
  madeIn: number;
  outcome: Outcome;
  appliedAt: number | null;
  earlier: number | null;
  batch: number | null;
};

export type Rows = Record<Key, Cells>;
// `footer`: the level's footer, in the scopes with derived values.
export type Fetch = { rows: Rows; epoch: number; sentAt: number; servedAt: number; footer?: Val };
export type FetchOut = {
  epoch: number;
  sentAt: number;
  hidden: Key | null;
  served: { rows: Rows; version: number; footer?: Val } | null;
};
// `hidden` is the level's query: a filter the grid doesn't understand, which
// hides one key. Changing it starts a new epoch.
// `reopen`: the level was open when the grid's own remove took its master
// row from view, so it opens again if the row comes back (RULING 15).
// `failed`: the level's latest fetch failed (an error phase), until one lands.
// `editing`: an editor is open at the level, which holds its refresh.
export type Level = {
  live: boolean;
  epoch: number;
  hidden: Key | null;
  last: Fetch | null;
  out: FetchOut | null;
  reopen: boolean;
  failed: boolean;
  editing: boolean;
};

// `passed`: ghost. The held ops this op covers and went out ahead of, as
// they stood when its commit was sent (RULING 12).
// `savedKey`: the key an applied insert's row took at the server.
// `stored`: the row's values as the server holds them after applying it.
// `restated`: the footer and parent values after applying it (RULING 23).
export type Req = {
  opId: number;
  op: Op;
  state: "pending" | "applied" | "refused";
  stored: Cells | null;
  passed: number[];
  savedKey?: Key;
  restated?: Restated;
};

// `reachedAt`: the server version at which the server first held what this
// intent asks for, since the user asked. A fetch served at or after it has
// seen the user's ask. A draft's own cell is an intent too, carried by its
// insert.
export type Intent =
  | { kind: "cell"; path: Path; key: Key; c: Col; opId: number; v: Val; reachedAt?: number }
  | { kind: "remove"; path: Path; key: Key; opId: number; reachedAt?: number }
  | { kind: "insert"; path: Path; key: Key; opId: number; reachedAt?: number }
  // The user removed a draft whose insert may reach the server. The row
  // must not come back unmarked.
  | { kind: "absent"; path: Path; key: Key; opId: number };

export type State = {
  clock: number;
  log: LoggedOp[];
  levels: Record<Path, Level>;
  commit: Req[] | null;
  late: Req[];
  server: { version: number; rows: Record<Path, Rows> };
  // A tree level's shape: at a path, each row's parent row. Rows don't move.
  tree: Record<Path, Record<Key, Key>>;
  nextBatch: number;
  nextOp: number;
  nextEpoch: number;
  // The rows drafts were made for. makeRowKey never returns a key twice
  // (the adapter obligation Keys are unique), so a key is used once.
  madeKeys: string[];
  intents: Record<string, Intent>;
  gone: LoggedOp[];
  // Ghost: a detail level the user had open under a row when they removed
  // it, and the remove (RULING 15).
  openAtRemove: Record<Path, number>;
  // Ghost: inserts the host refused by throwing after the server saved
  // them. commitEach counts a throw as a refusal (Q1), so the grid shows
  // them rejected though the server holds the row (RULING 16).
  thrown: { opId: number; path: Path; key: Key }[];
  // Ghost: the last event the host was told of each op, by op id.
  told: Record<number, "saved" | "failed">;
  // RULING 14: the data source was disposed. Nothing is shown and nothing
  // more is sent. Requests already out may still reach the server.
  closed: boolean;
  // The levels whose host opted out of refreshing on a write below them
  // (`refetchOnChildWrite: false`).
  optOut: Path[];
  // The host can check an unknown op itself (`resolveUnknown`).
  resolver: boolean;
  // RULING 23: the server computes footers and master rows' `d`.
  derived: boolean;
  // RULING 24: the ops the host holds an unsettled promise for. The
  // driver's, not the kernel's, but planned with the rest.
  promises: number[];
  budget: { user: number; fetch: number; other: number };
};

export type Scope = {
  name: string;
  // The server's rows, by their `x`. With a second column, `y` starts at 0.
  server: Record<Path, Record<Key, Val>>;
  // RULING 22: the second column, `y`, the user can edit.
  columns?: Col[];
  live: Path[];
  details: Path[];
  drafts: Record<Path, Key[]>;
  // A tree level: at a path, each row's parent row, for server rows and for
  // the drafts the user can add.
  tree: Record<Path, Record<Key, Key>>;
  // The server refuses to remove a row that has rows below it in the tree,
  // as a foreign key without cascade does. Otherwise it removes them too.
  strict: boolean;
  filters: Record<Path, Key>;
  values: Val[];
  // The server refuses a set or insert of this value: a validation rule,
  // so a refusal can be fixed by the user. Null for none.
  invalid: Val | null;
  budget: { user: number; fetch: number; other: number };
  allow: {
    remove: boolean;
    retryKeep: boolean;
    query: boolean;
    expand: boolean;
    refuseValid: boolean;
    restate: boolean;
    lose: boolean;
    close: boolean;
    // A host function that throws after the server saved an insert: the
    // grid sees a refusal (Q1), and the server holds the row.
    thrown: boolean;
    // A fetch the server fails.
    failFetch?: boolean;
    // Refreshes coming due, and an editor opening and closing at a level.
    refresh?: boolean;
    editor?: boolean;
  };
  // Levels with `refetchOnChildWrite: false`.
  optOut?: Path[];
  // The host passes `resolveUnknown`.
  resolver?: boolean;
  // RULING 23: footers and a master row's derived `d`, which an answer
  // with values (`okValue`) restates.
  derived?: boolean;
  // RULING 24: the host's saves and removes return promises.
  promises?: boolean;
  // The server assigns a new row's key (RULING 21): it saves draft `n` as
  // `savedKeyOf(n)`, and an insert's answer carries that key.
  serverKeys?: boolean;
};

// The key a server that assigns keys gives the row of draft `key`: never
// one it gave before, as a database sequence does.
export const savedKeyOf = (key: Key, version: number): Key => `${key}@${version}`;
// A row the server saved for draft `key`.
export const isSavedKeyOf = (saved: Key, key: Key): boolean => saved.startsWith(`${key}@`);

// `c`: the column, `x` when absent.
export type Event =
  | { e: "edit"; path: Path; key: Key; v: Val; c?: Col }
  // `promise`: RULING 24, the host's call returns a promise of the write
  // (`saveDraft`, `remove`).
  | { e: "remove"; path: Path; key: Key; promise?: true }
  | { e: "removeBranch"; path: Path; key: Key; promise?: true }
  | { e: "newDraft"; path: Path; key: Key }
  | { e: "save"; path: Path; key: Key; promise?: true }
  | { e: "discard"; path: Path; key: Key }
  | { e: "retry"; opId: number }
  | { e: "keep"; opId: number }
  | { e: "query"; path: Path }
  | { e: "expand"; path: Path }
  | { e: "collapse"; path: Path }
  | { e: "close" }
  | { e: "fetch"; path: Path }
  | { e: "serve"; path: Path }
  | { e: "land"; path: Path }
  | { e: "deliver"; opId: number; refuse: boolean }
  | { e: "answer"; results: Result[] }
  | { e: "lose"; opId: number }
  | { e: "other"; path: Path; key: Key; v: Val; c?: Col }
  // The server fails the fetch out at a level.
  | { e: "failFetch"; path: Path }
  // A refresh comes due: the level's writes went quiet, its maximum wait
  // passed, or an unknown op (or an insert answered under another epoch)
  // makes it due at once. When is the driver's timing; the plan judges it.
  | { e: "due"; path: Path; why: "quiet" | "maxWait" | "atOnce" }
  | { e: "editor"; path: Path; open: boolean }
  // The host's resolveUnknown answers for the ops it was asked about.
  | { e: "resolved"; results: { opId: number; r: "applied" | "notApplied" | "stillUnknown" }[] };

// `thrown`: the host function threw after the server saved the op, which
// the grid takes as a refusal (Q1).
export type Result = "ok" | "okValue" | "refused" | "unknown" | "thrown";

// ---------------------------------------------------------------- identity

export const childPath = (path: Path, key: Key): Path => (path === "" ? key : `${path}/${key}`);

export function parentOf(path: Path): { path: Path; key: Key } | null {
  if (path === "") return null;
  const i = path.lastIndexOf("/");
  return i < 0 ? { path: "", key: path } : { path: path.slice(0, i), key: path.slice(i + 1) };
}

const isUnder = (path: Path, base: Path): boolean => path === base || path.startsWith(base + "/");

// `up`: the keys of the rows above this one at its own path, nearest first.
// Empty where the rows at a path are siblings.
type Row = { path: Path; key: Key; up?: Key[] };
const rowOf = (op: Op): Row => ({ path: op.path, key: op.key, up: op.up ?? [] });
const sameRow = (a: Row, b: Row): boolean => a.path === b.path && a.key === b.key;

// The rows above `key` in the tree at `path`, nearest first.
export function upOf(s: { tree: State["tree"] }, path: Path, key: Key): Key[] {
  const parents = s.tree[path] ?? {};
  const out: Key[] = [];
  for (let k = parents[key]; k !== undefined; k = parents[k]) out.push(k);
  return out;
}

// `a` is `b` or a row below it: a row below it in the tree at its path, or
// a row in a detail level under it, at any depth.
export const atOrBelow = (a: Row, b: Row): boolean =>
  sameRow(a, b) || (a.path === b.path && (a.up ?? []).includes(b.key)) || isUnder(a.path, childPath(b.path, b.key));

function rowsAbove(r: Row): Row[] {
  const up = r.up ?? [];
  const out: Row[] = up.map((key, i) => ({ path: r.path, key, up: up.slice(i + 1) }));
  for (let p = parentOf(r.path); p; p = parentOf(p.path)) out.push(p);
  return out;
}

// --------------------------------------------------- kernel: includedIn

export function settledAt(o: LoggedOp): number | null {
  return o.outcome.tag === "answered" || o.outcome.tag === "unknown" ? o.outcome.t : null;
}

export function includedIn(o: LoggedOp, f: Fetch | null): boolean {
  if (f === null) return false;
  const t = settledAt(o);
  return t !== null && t < f.sentAt;
}

const isUnknownInsert = (o: LoggedOp): boolean => o.op.kind === "insert" && o.outcome.tag === "unknown";

// --------------------------------------------------------- kernel: view

export type ShownKind = "fetched" | "saved" | "draft" | "saving" | "maybeSaved" | "rejectedDraft";
export type Shown = { cells: Cells; kind: ShownKind };
export const isDraftKind = (k: ShownKind): boolean => k !== "fetched" && k !== "saved";

function mergeOrder(ops: LoggedOp[]): LoggedOp[] {
  const settled = ops.filter((o) => settledAt(o) !== null).sort((a, b) => settledAt(a)! - settledAt(b)! || a.id - b.id);
  const rest = ops.filter((o) => settledAt(o) === null).sort((a, b) => a.id - b.id);
  return [...settled, ...rest];
}

// The rows a live level shows, or null when the level isn't live.
export function view(s: State, path: Path): Record<Key, Shown> | null {
  const level = s.levels[path];
  if (!level || !level.live) return null;
  const f = level.last;
  const rows: Record<Key, Shown> = {};
  if (f) for (const k of Object.keys(f.rows)) rows[k] = { cells: f.rows[k], kind: "fetched" };
  const ops = onTop(s, path);
  for (const o of mergeOrder(ops)) {
    if (o.op.path !== path) {
      // RULING 23: an op of a detail level changes no row here. The parent
      // values its answer restated land on its master row.
      const r = rows[parentOf(o.op.path)!.key];
      if (r && o.outcome.tag === "answered" && o.outcome.restated?.parent !== undefined)
        rows[parentOf(o.op.path)!.key] = { ...r, cells: { ...r.cells, d: o.outcome.restated.parent } };
      continue;
    }
    applyOp(rows, o, f ? f.epoch : level.epoch, ops);
  }
  // RULING 12: in a tree level a row shows only under rows that show. So a
  // remove takes the rows below it from view, and a draft under a row that
  // is gone isn't shown, as a detail level isn't under a master row that
  // left.
  for (const k of Object.keys(rows)) if (upOf(s, path, k).some((above) => !(above in rows))) delete rows[k];
  return rows;
}

// The ops a level applies on top of its last fetch: those at its path that
// the fetch doesn't include (an unknown insert always), and, RULING 23,
// the answered ops of its detail levels that restated their master row's
// values and that the fetch doesn't include, unless the level opted out of
// refreshing on a write below it.
export function onTop(s: State, path: Path): LoggedOp[] {
  const f = s.levels[path]?.last ?? null;
  return s.log.filter((o) =>
    o.op.path === path
      ? !includedIn(o, f) || isUnknownInsert(o)
      : o.outcome.tag === "answered" &&
        o.outcome.restated?.parent !== undefined &&
        parentOf(o.op.path)?.path === path &&
        !includedIn(o, f) &&
        reaches(s, o).includes(path),
  );
}

// RULING 23: the footer a live level shows: its last fetch's, or the one
// the latest answer on top restated.
export function footer(s: State, path: Path): Val | undefined {
  const level = s.levels[path];
  if (!level || !level.live) return undefined;
  let v = level.last?.footer;
  for (const o of mergeOrder(onTop(s, path)))
    if (o.op.path === path && o.outcome.tag === "answered" && o.outcome.restated) v = o.outcome.restated.footer;
  return v;
}

// A set the view applies: one on top that isn't refused.
const shownSet = (o: LoggedOp): boolean => o.op.kind === "set" && o.outcome.tag !== "refused" && o.outcome.tag !== "draft";

function applyOp(rows: Record<Key, Shown>, o: LoggedOp, epoch: number, onTop: LoggedOp[]): void {
  const out = o.outcome;
  const op = o.op;
  switch (op.kind) {
    case "set": {
      if (!shownSet(o)) return;
      const r = rows[op.key];
      if (!r) return;
      // RULING 22: the answer's values restate the row, as the server held
      // it when it applied the set. A cell that another op on top wrote (a
      // set to it, or the row's insert, which wrote the draft's written
      // columns) keeps that op's value: the user's own writes stay shown
      // over a restatement, as over a fetch.
      const wrote = (x: LoggedOp, c: Col): boolean =>
        x !== o && x.op.path === op.path && x.op.key === op.key && (x.op.kind === "set" ? shownSet(x) && x.op.c === c : x.op.kind === "insert" && x.op.written.includes(c));
      const restated: Partial<Cells> = {};
      if (out.tag === "answered" && out.value)
        for (const c of COLS) if (out.value[c] !== undefined && !onTop.some((x) => wrote(x, c))) restated[c] = out.value[c];
      rows[op.key] = { ...r, cells: { ...r.cells, [op.c]: op.v, ...restated } };
      return;
    }
    case "remove":
      if (out.tag === "refused") return;
      delete rows[op.key];
      return;
    case "insert":
      switch (out.tag) {
        case "draft":
          rows[op.key] = { cells: op.v, kind: "draft" };
          return;
        case "queued":
        case "inFlight":
          rows[op.key] = { cells: op.v, kind: "saving" };
          return;
        case "unknown":
          rows[op.key] = { cells: op.v, kind: "maybeSaved" };
          return;
        case "refused":
          rows[op.key] = { cells: op.v, kind: "rejectedDraft" };
          return;
        case "answered":
          // Another epoch: not shown; the level fetches once more.
          if (o.madeIn === epoch) rows[op.key] = { cells: savedRow(op, out), kind: "saved" };
          return;
      }
  }
}

// An answered insert's row: the row a fetch showed, or the draft's with the
// values the answer carried.
export const savedRow = (op: Extract<Op, { kind: "insert" }>, out: Extract<Outcome, { tag: "answered" }>): Cells =>
  out.value === null ? op.v : out.via === "fetch" ? (out.value as Cells) : { ...op.v, ...out.value };

// A level is displayed when it is live and its master row is shown as a row.
export function displayed(s: State, path: Path): Record<Key, Shown> | null {
  const rows = view(s, path);
  if (!rows) return null;
  const par = parentOf(path);
  if (!par) return rows;
  const up = displayed(s, par.path);
  const r = up?.[par.key];
  return r && !isDraftKind(r.kind) ? rows : null;
}

// ------------------------------------------------------------------ marks

export type CellMark = { kind: "pending" | "rejected" | "unconfirmed"; v: Val; opId: number };
export type RowMark = { kind: "deleteRejected" | "deleteUnconfirmed"; opId: number };

// The latest set on the cell decides its mark (one verdict per cell).
export function cellMark(s: State, path: Path, key: Key, c: Col): CellMark | null {
  const last = s.levels[path]?.last ?? null;
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "set" || o.op.path !== path || o.op.key !== key || o.op.c !== c) continue;
    const v = o.op.v;
    switch (o.outcome.tag) {
      case "refused":
        return { kind: "rejected", v, opId: o.id };
      case "queued":
      case "inFlight":
        return { kind: "pending", v, opId: o.id };
      case "unknown": {
        if (!includedIn(o, last)) return { kind: "pending", v, opId: o.id };
        const shown = last!.rows[key];
        // Only a row the fetch shows is evidence.
        return shown !== undefined && shown[c] !== v ? { kind: "unconfirmed", v, opId: o.id } : null;
      }
      default:
        return null;
    }
  }
  return null;
}

export function rowMark(s: State, path: Path, key: Key): RowMark | null {
  const last = s.levels[path]?.last ?? null;
  for (let i = s.log.length - 1; i >= 0; i--) {
    const o = s.log[i];
    if (o.op.kind !== "remove" || o.op.path !== path || o.op.key !== key) continue;
    if (o.outcome.tag === "refused") return { kind: "deleteRejected", opId: o.id };
    if (o.outcome.tag === "unknown" && includedIn(o, last) && last!.rows[key] !== undefined)
      return { kind: "deleteUnconfirmed", opId: o.id };
    return null;
  }
  return null;
}

// RULING 17. The op carries a mark that asks the user to act, and the grid
// has stopped working on the op by itself. The host is told `failed` when
// this turns from no to yes. Computed, like every mark.
//
// A rejected mark is read from the log alone. "Couldn't confirm" is read
// from the last fetch as well, so it goes when a fetch doesn't show the row
// or the level closes. "May have been saved" asks once a fetch that includes
// the insert has landed, so it goes when the level closes. Either can come
// back, and the host is then told again.
export type Ask = "rejected" | "unconfirmed" | "mayHaveBeenSaved";

export function asks(s: State, o: LoggedOp): Ask | null {
  const out = o.outcome;
  // An op refused locally asks nothing of its own: the insert it needs does.
  if (out.tag === "refused" && out.by === "local") return null;
  switch (o.op.kind) {
    case "set": {
      const m = cellMark(s, o.op.path, o.op.key, o.op.c);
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
      // A second save the server refused says so at once. Otherwise the
      // draft asks once a fetch that includes its insert has landed without
      // its key: until then the grid is still finding out.
      if (out.refused) return "rejected";
      return includedIn(o, s.levels[o.op.path]?.last ?? null) ? "mayHaveBeenSaved" : null;
  }
}

// ------------------------------------------------------------ unsaved work

// The user can get to a level: it is the root, or its master row is shown
// at a level they can get to. A level that isn't live and has a master row
// they can get to is one expand away.
export function reachable(s: State, path: Path): boolean {
  const par = parentOf(path);
  if (!par) return true;
  if (!reachable(s, par.path)) return false;
  return !s.levels[par.path].live || view(s, par.path)?.[par.key] !== undefined;
}

// RULING 14: what the host is told when it asks whether the grid holds
// unsaved work, which is what closing the grid now would drop. Yes while an
// op is queued or in flight, and while a row the user can get to is a draft
// that isn't saved, or shows pending or a mark that asks the user to act.
// At a level that isn't live no fetch can check an op, so every op there
// that isn't answered counts. An op whose row the user can't get to doesn't
// count: no row carries its mark, and the user can do nothing about it.
export function unsaved(s: State): boolean {
  return s.log.some((o) => {
    const tag = o.outcome.tag;
    if (tag === "answered") return false;
    if (tag === "queued" || tag === "inFlight") return true;
    const { path, key } = o.op;
    const level = s.levels[path];
    if (!reachable(s, path)) return false;
    if (!level.live) return true;
    // Pending: an unknown remove no fetch has checked hides its own row.
    if (o.op.kind === "remove" && tag === "unknown" && !includedIn(o, level.last)) return true;
    if (view(s, path)?.[key] === undefined) return false;
    if (o.op.kind === "insert") return true;
    return (o.op.kind === "set" ? cellMark(s, path, key, o.op.c) : rowMark(s, path, key))?.opId === o.id;
  });
}

// -------------------------------------------- kernel: reaches and needed

export function reaches(s: State, o: LoggedOp): Path[] {
  const ps = [o.op.path];
  // The levels above, unless their host opted out (`refetchOnChildWrite`).
  for (const r of rowsAbove(rowOf(o.op))) if (r.path === o.op.path || !s.optOut.includes(r.path)) ps.push(r.path);
  if (o.op.kind === "remove") {
    const base = childPath(o.op.path, o.op.key);
    for (const q of Object.keys(s.levels)) if (isUnder(q, base)) ps.push(q);
  }
  return [...new Set(ps)];
}

export function needed(s: State, o: LoggedOp): boolean {
  if (o.outcome.tag !== "answered") return true;
  const t = o.outcome.t;
  return reaches(s, o).some((p) => {
    const l = s.levels[p];
    return !!l && l.live && ((l.last !== null && l.last.sentAt < t) || (l.out !== null && l.out.sentAt < t));
  });
}

// Derived values: a live level is dirty while a settled op that reaches it
// isn't in its last fetch.
export function dirty(s: State, p: Path): boolean {
  const l = s.levels[p];
  if (!l || !l.live) return false;
  return s.log.some((o) => settledAt(o) !== null && reaches(s, o).includes(p) && !includedIn(o, l.last));
}

// The settled ops that keep a level dirty.
export function dirtying(s: State, p: Path): LoggedOp[] {
  const l = s.levels[p];
  if (!l || !l.live) return [];
  return s.log.filter((o) => settledAt(o) !== null && reaches(s, o).includes(p) && !includedIn(o, l.last));
}

// RULING 19: a level due at once: an unknown op no fetch includes, not out
// with the host's resolveUnknown, or an insert answered under another epoch
// than the last fetch's.
export function dueAtOnce(s: State, p: Path): LoggedOp[] {
  const l = s.levels[p];
  if (!l || !l.live) return [];
  const epoch = l.last ? l.last.epoch : l.epoch;
  return s.log.filter((o) => {
    if (o.op.path !== p || includedIn(o, l.last)) return false;
    if (o.outcome.tag === "unknown") return o.outcome.resolving !== "out";
    return o.op.kind === "insert" && o.outcome.tag === "answered" && o.madeIn !== epoch;
  });
}

// ------------------------------- kernel: reads, writes, after, needs, covers

// Exists, a cell (every cell of the row when `c` is null), or a removed
// subtree.
type Item = { t: "E" | "C" | "S"; row: Row; c?: Col | null };

function reads(op: Op): Item[] {
  const above = rowsAbove(rowOf(op)).map((row): Item => ({ t: "E", row }));
  if (op.kind === "set") return [{ t: "E", row: rowOf(op) }, ...above];
  if (op.kind === "insert") return above; // atIndex is a placement hint, not a read
  return [{ t: "E", row: rowOf(op) }];
}

function writes(op: Op): Item[] {
  if (op.kind === "set") return [{ t: "C", row: rowOf(op), c: op.c }];
  if (op.kind === "insert") return [{ t: "E", row: rowOf(op) }, { t: "C", row: rowOf(op), c: null }];
  return [{ t: "S", row: rowOf(op) }];
}

function overlap(a: Item, b: Item): boolean {
  if (a.t === "S" && b.t === "S") return atOrBelow(a.row, b.row) || atOrBelow(b.row, a.row);
  if (a.t === "S") return atOrBelow(b.row, a.row);
  if (b.t === "S") return atOrBelow(a.row, b.row);
  if (a.t !== b.t || !sameRow(a.row, b.row)) return false;
  return a.t === "E" || a.c == null || b.c == null || a.c === b.c;
}

const anyOverlap = (xs: Item[], ys: Item[]): boolean => xs.some((x) => ys.some((y) => overlap(x, y)));

// b must reach the server after a (a made first).
export function after(a: LoggedOp, b: LoggedOp): boolean {
  return a.id < b.id && (anyOverlap(writes(a.op), [...reads(b.op), ...writes(b.op)]) || anyOverlap(writes(b.op), reads(a.op)));
}

// y writes everything x wrote.
export function covers(y: Op, x: Op): boolean {
  if (y.kind === "set") return x.kind === "set" && sameRow(rowOf(x), rowOf(y)) && x.c === y.c;
  if (y.kind === "remove") return atOrBelow(rowOf(x), rowOf(y));
  return false;
}

// ---------------------------------------------------------------- ordering

const insertOn = (s: State, r: Row): LoggedOp | undefined =>
  s.log.find((o) => o.op.kind === "insert" && sameRow(rowOf(o.op), r));

// Held: the op acts on a draft whose insert is unknown, or on a row below it.
export function held(s: State, o: LoggedOp): boolean {
  return s.log.some(
    (n) => n !== o && n.op.kind === "insert" && n.outcome.tag === "unknown" && atOrBelow(rowOf(o.op), rowOf(n.op)),
  );
}

// RULING 12. The ancestry test of the row rule: the later op `o` can't share
// a commit with the earlier op `a`, which is in the commit or waits for the
// next one. Where the rows at a path are siblings only the first line can
// hold, and it is takeCommit's row rule as the doc had it. In a tree level a
// row and the rows above it share the path, so the test also reads `up`.
const changesRows = (op: Op): boolean => op.kind !== "set";
function blocks(a: LoggedOp, o: LoggedOp, aWaits: boolean): boolean {
  const ra = rowOf(a.op);
  const ro = rowOf(o.op);
  if (sameRow(ra, ro)) return aWaits || changesRows(a.op) || changesRows(o.op);
  if (atOrBelow(ro, ra)) return changesRows(a.op);
  if (atOrBelow(ra, ro)) return o.op.kind === "remove";
  return false;
}

// The next commit: the first eligible op fixes the path, later eligible ops
// at that path join under takeCommit's row rule, and the first eligible op
// at another path ends it.
export function takeCommit(s: State): LoggedOp[] {
  const out: LoggedOp[] = [];
  const waiting: LoggedOp[] = [];
  let path: Path | null = null;
  for (const o of s.log) {
    if (o.outcome.tag !== "queued" || held(s, o)) continue;
    if (path === null) path = o.op.path;
    else if (o.op.path !== path) break;
    const waits = out.some((a) => blocks(a, o, false)) || waiting.some((a) => blocks(a, o, true));
    if (waits) waiting.push(o);
    else out.push(o);
  }
  return out;
}

// ---------------------------------------------------------------- server

export function serverRows(s: State, path: Path, hidden: Key | null): Rows {
  const par = parentOf(path);
  if (par && s.server.rows[par.path]?.[par.key] === undefined) return {};
  const rows: Rows = {};
  for (const [k, v] of Object.entries(s.server.rows[path] ?? {})) {
    if (k === hidden) continue;
    rows[k] = { ...v };
    // RULING 23: a master row's `d` sums `x` over its detail level.
    const below = s.server.rows[childPath(path, k)];
    if (s.derived && below) rows[k].d = sumX(below);
  }
  return rows;
}

const sumX = (rows: Rows): Val => Object.values(rows).reduce((n, r) => n + r.x, 0);

// RULING 23: a level's footer, the sum of `x` over the rows a fetch serves.
export const serverFooter = (s: State, path: Path, hidden: Key | null): Val | undefined =>
  s.derived ? sumX(serverRows(s, path, hidden)) : undefined;

// What an answer restates beside the row: the footer of the op's level,
// and the master row's `d` for an op in a detail level.
function restatedNow(s: State, path: Path): Restated | undefined {
  if (!s.derived) return undefined;
  const par = parentOf(path);
  return { footer: sumX(serverRows(s, path, null)), ...(par ? { parent: sumX(s.server.rows[path] ?? {}) } : {}) };
}

// Ghost, after every step: the intents whose ask the server holds now.
function markReached(s: State): void {
  for (const i of Object.values(s.intents)) {
    if (i.kind === "absent") continue;
    const v = s.server.rows[i.path]?.[i.key];
    if (i.reachedAt !== undefined) continue;
    if (i.kind === "cell" ? v?.[i.c] === i.v : i.kind === "remove" ? v === undefined : v !== undefined) i.reachedAt = s.server.version;
  }
}

function serverApply(s: State, op: Op, refuse: boolean, scope: Scope): { applied: boolean; stored: Cells | null; savedKey?: Key } {
  const rows = (s.server.rows[op.path] ??= {});
  const exists = rows[op.key] !== undefined;
  const par = parentOf(op.path);
  const parentExists = !par || s.server.rows[par.path]?.[par.key] !== undefined;
  const treeParent = s.tree[op.path]?.[op.key];
  const treeParentExists = treeParent === undefined || rows[treeParent] !== undefined;
  if (refuse) return { applied: false, stored: null };
  const invalid = (v: Val | undefined): boolean => v !== undefined && v === scope.invalid;
  if (op.kind === "set" && invalid(op.v)) return { applied: false, stored: null };
  if (op.kind === "insert" && COLS.some((c) => invalid(op.v[c]))) return { applied: false, stored: null };
  switch (op.kind) {
    case "set":
      // RULING 10: a set on a row the server no longer has is refused (404).
      if (!exists) return { applied: false, stored: null };
      rows[op.key] = { ...rows[op.key], [op.c]: op.v };
      break;
    case "remove": {
      if (!exists) return { applied: false, stored: null };
      // RULING 12: the rows below it in the tree. A strict server refuses
      // to remove a row that still has them, and any other removes them too.
      const below = Object.keys(rows).filter((k) => upOf(s, op.path, k).includes(op.key));
      if (scope.strict && below.length > 0) return { applied: false, stored: null };
      delete rows[op.key];
      for (const k of below) delete rows[k];
      const base = childPath(op.path, op.key);
      for (const q of Object.keys(s.server.rows)) if (isUnder(q, base)) s.server.rows[q] = {};
      break;
    }
    case "insert":
      // A key the server already holds is refused (409), and so is a row
      // whose master row or tree parent the server doesn't have.
      if (!parentExists || !treeParentExists) return { applied: false, stored: null };
      if (scope.serverKeys) {
        const key = savedKeyOf(op.key, s.server.version + 1);
        rows[key] = { ...op.v };
        s.server.version++;
        return { applied: true, stored: { ...op.v }, savedKey: key };
      }
      if (exists) return { applied: false, stored: null };
      rows[op.key] = { ...op.v };
      break;
  }
  s.server.version++;
  return { applied: true, stored: op.kind === "remove" ? null : { ...rows[op.key] } };
}

// ----------------------------------------------------------------- state

export function initial(scope: Scope): State {
  const levels: Record<Path, Level> = {};
  const server: Record<Path, Rows> = {};
  const second = (scope.columns ?? []).includes("y");
  for (const [p, rows] of Object.entries(scope.server))
    server[p] = Object.fromEntries(Object.entries(rows).map(([k, x]) => [k, second ? { x, y: 0 } : { x }]));
  for (const p of [...scope.live, ...scope.details]) server[p] ??= {};
  for (const p of scope.live)
    levels[p] = { live: true, epoch: 1, hidden: null, last: { rows: {}, epoch: 1, sentAt: 0, servedAt: 0 }, out: null, reopen: false, failed: false, editing: false };
  for (const p of scope.details) levels[p] ??= { live: false, epoch: 0, hidden: null, last: null, out: null, reopen: false, failed: false, editing: false };
  const s: State = {
    clock: 1,
    log: [],
    levels,
    commit: null,
    late: [],
    server: { version: 0, rows: server },
    tree: clone(scope.tree),
    nextBatch: 1,
    nextOp: 1,
    nextEpoch: 2,
    madeKeys: [],
    intents: {},
    gone: [],
    openAtRemove: {},
    thrown: [],
    told: {},
    closed: false,
    optOut: [...(scope.optOut ?? [])],
    resolver: scope.resolver === true,
    derived: scope.derived === true,
    promises: [],
    budget: { ...scope.budget },
  };
  for (const p of scope.live) {
    const footer = serverFooter(s, p, null);
    s.levels[p].last = { rows: serverRows(s, p, null), epoch: 1, sentAt: 0, servedAt: 0, ...(footer === undefined ? {} : { footer }) };
  }
  return s;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
// A cell's intent is per column: `cell|path|key|c`.
export const intentKey = (kind: Intent["kind"], path: Path, key: Key, c?: Col): string =>
  kind === "cell" ? `cell|${path}|${key}|${c ?? "x"}` : `${kind === "insert" ? "insert" : "row"}|${path}|${key}`;
const intentKeyOf = (i: Intent): string => intentKey(i.kind, i.path, i.key, i.kind === "cell" ? i.c : undefined);

// ------------------------------------------------------------------ rules
//
// Every rule the planner can apply, by name. A step in a plan names the rule
// that produced it, so a test can read why each step is there, and a run can
// count which rules it reached.

export const RULES = {
  // What an input does.
  "edit.set": "An edit to a row makes a set, queued at the back.",
  "edit.coalesce": "A new set to a cell takes the place of the queued set to it (coalescing).",
  "edit.draft": "An edit to a draft that is unsent or refused changes the insert's row. No set is made (ruling 3).",
  "edit.draft-clears-refused": "An edit to an unsent or refused draft retires the refused sets on its row (ruling 3).",
  "retry.set": "Retrying a set the grid couldn't confirm queues a new set of the value at the back.",
  "retry.remove": "Retrying a remove the grid couldn't confirm puts a new remove in its place (ruling 4).",
  "keep": "Keep server value drops the op and sends nothing.",
  "remove": "A remove of a row is queued at the back. A draft that may have reached the server is removed like any row (ruling 5).",
  "remove.discards-draft": "A remove of a draft no attempt of which may have reached the server discards it (ruling 5).",
  "draft.new": "A new draft is an insert in the log, unsent.",
  "save.insert": "Saving a draft queues a new insert at the back, with the values the user sees. It remembers an earlier attempt in doubt (rulings 6, 9, 11).",
  "save.dependent": "Saving a draft queues again, behind it, the ops on it or below it that were waiting or refused (ruling 6).",
  "discard": "Discarding a draft drops its insert and the ops on it or below it (ruling 7).",
  "query": "A query change starts a new epoch and fetches.",
  "expand": "Expanding a level starts a subscription: a new epoch and a fresh fetch.",
  "collapse": "Collapsing a level ends its subscription. It holds no fetch.",
  "refetch": "A level fetches its current request.",
  "close": "Disposing the data source drops every op unsent and closes every level (ruling 14).",
  "answer.received": "A commit's answer is handled: the clock is stamped and the channel is free.",
  "answer.fulfilled": "A fulfilled result settles the op as answered.",
  "answer.unknown": "A result the adapter can't vouch for leaves the op unknown, never refused.",
  "answer.refused": "A rejected result refuses the op.",
  "insert.refused-again": "A refusal of an insert with an earlier attempt in doubt leaves it unknown (ruling 9).",
  "insert.refused-nothing-to-remove": "The server refused the only attempt of a draft the user removed: the draft is discarded (ruling 5).",
  "insert.local-refusal": "The queued ops on a refused insert's row or below it are refused locally.",
  "land": "The level's latest fetch lands and becomes its last fetch.",
  "land.confirms-set": "A fetch sent after an unknown set settled, showing the set's value, confirms it (ruling 2).",
  "land.retires-insert": "A fetch showing an unknown insert's key retires it as saved (ruling 2).",
  "fetch.failed": "The level's latest fetch fails: the level shows the error and keeps its rows (ruling 18).",
  "refresh.quiet": "A dirty level whose writes are quiet fetches, unless an editor is open there or a fetch sent after its last settle is out (ruling 19).",
  "refresh.max-wait": "A dirty level fetches once its maximum wait passed, even with writes out, unless an editor is open there (ruling 19).",
  "refresh.at-once": "A level with an unknown op, or an insert answered under another epoch, that no fetch includes, fetches at once unless an editor is open there (ruling 19).",
  editor: "An editor opens or closes at a level. An open editor holds the level's refresh (ruling 19).",
  "resolve.ask": "The host's resolveUnknown is asked about the unknown ops in place of a fetch (ruling 20).",
  "resolve.applied": "The host says an unknown op was applied: it becomes answered (ruling 20).",
  "resolve.not-applied": "The host says an unknown op wasn't applied: it becomes refused (ruling 20).",
  "resolve.unknown": "The host can't tell: a fetch resolves the op instead (ruling 20).",
  // What follows from the state, after any input. Tried in this order, to a
  // fixpoint.
  "retire.refused-insert": "A last fetch showing a refused insert's key retires it as saved (ruling 16).",
  "retire.requeue": "The ops refused locally for an insert that is retired as saved are queued again.",
  "retire.resend-edit": "A cell of a retired draft that differs from the fetched row, with no later set, becomes a set (ruling 16).",
  "supersede": "An answered op supersedes the earlier ops it covers.",
  "replace": "A later op of the user's replaces a refused or unknown op (ruling 8).",
  "release": "An answered op leaves once no fetch that can still land was sent before it settled.",
  "level.closes": "A detail level whose master row left the view closes. The grid remembers it when its own remove took the row (ruling 15).",
  "level.reopens": "A level closed by the grid's own remove opens again, with a fresh fetch, when the row is back (ruling 15).",
  // What goes out.
  "commit.next": "With no commit in flight, the next commit goes out, and it carries the oldest eligible op (ruling 13).",
  // What the host is told, once the rest of the plan is made.
  "host.saved": "The host is told saved when an op becomes answered: by the server's answer, by a confirming fetch, or by a fetch that shows an insert's key.",
  "host.failed": "The host is told failed when an op's mark that asks the user to act appears: absent before the input, there after it (ruling 17).",
  // The promises the grid gave the host (ruling 24).
  "promise.made": "The host's save or remove returns a promise of the op it queues.",
  "promise.follows": "A promise follows its op into the op that takes its place doing the same thing: a save again, or a newer op of its kind on its cell or row.",
  "promise.saved": "A promise settles as saved when the host is told its op was saved.",
  "promise.failed": "A promise settles as failed when the host is told its op failed.",
  "promise.dropped": "A promise settles as dropped when its op leaves the log unanswered and no op takes its place, with the reason it left.",
  "promise.closed": "Disposing the data source rejects every unsettled promise.",
} as const;

export type Rule = keyof typeof RULES;

// ------------------------------------------------------------------ steps
//
// What the grid does with an input is a plan: an ordered list of steps.
// `plan` decides, and every rule of the design is in it. `apply` carries one
// step out and decides nothing. `checkStep` judges a step against the state
// it is about to change. A step is planned against the state the steps
// before it left, so a plan is read top to bottom.
//
// Ids, epochs and clock stamps are in the step, so `apply` reads them and
// never works them out.

export type DropReason =
  | "coalesced" // a newer set to the cell took its place
  | "draftEdited" // a refused set on an unsent draft whose cell the user edited
  | "replaced" // a later op of the user's replaces it
  | "superseded" // an answered op made after it covers it
  | "notNeeded" // answered, and every fetch that can still land includes it
  | "keptServerValue"
  | "retried" // an unconfirmed remove the user retried
  | "discarded" // its draft was discarded
  | "nothingToRemove" // its draft's only attempt was refused after the user removed the draft
  | "disposed";

export type GridStep =
  // A new op at the back of the log.
  | { step: "make"; rule: Rule; id: number; op: Op; outcome: "queued" | "draft"; madeIn: number; batch: number | null }
  // The insert's own row changes.
  | { step: "editDraft"; rule: Rule; id: number; c: Col; v: Val }
  // The op leaves its place and goes to the back, queued, under a new id.
  | { step: "requeue"; rule: Rule; id: number; newId: number; op: Op; madeIn: number; earlier: number | null }
  // The op's outcome changes. Not named "settle": an op is settled only
  // when it is answered or unknown, and this step also refuses and requeues.
  | { step: "outcome"; rule: Rule; id: number; outcome: Outcome; at?: number }
  // The op leaves the log. `by`: the op that made it leave, when one did.
  | { step: "drop"; rule: Rule; id: number; reason: DropReason; by: number | null }
  // Every op that names a draft's key names its saved key (RULING 21).
  | { step: "rename"; rule: Rule; path: Path; from: Key; to: Key }
  // A commit goes out. Effect: the adapter's commit endpoint for the path.
  | { step: "send"; rule: Rule; path: Path; ids: number[]; at: number }
  // The commit in flight is over.
  | { step: "received"; rule: Rule; at: number }
  // A fetch goes out, in place of the one before. Effect: the adapter's fetch.
  | { step: "fetch"; rule: Rule; path: Path; at: number }
  // The fetch that is out becomes the level's last fetch.
  | { step: "land"; rule: Rule; path: Path; at: number }
  | { step: "query"; rule: Rule; path: Path; hidden: Key | null; epoch: number }
  | { step: "open"; rule: Rule; path: Path; epoch: number }
  | { step: "close"; rule: Rule; path: Path; reopen: boolean }
  | { step: "dispose"; rule: Rule }
  // The fetch that is out failed.
  | { step: "fetchFailed"; rule: Rule; path: Path; at: number }
  | { step: "editor"; rule: Rule; path: Path; open: boolean }
  // The unknown ops go to the host's resolveUnknown.
  | { step: "resolve"; rule: Rule; ids: number[]; at: number }
  // The host is told of a write. Effect: the host's listener. `value`: what
  // the op saved, the answer's value or the submitted one. `why`: the mark.
  // For a set, the value of its cell; for an insert, the saved row.
  | { step: "emit"; rule: Rule; event: "saved"; id: number; op: Op; value: Val | Cells | null }
  | { step: "emit"; rule: Rule; event: "failed"; id: number; op: Op; why: Ask }
  // RULING 24: a promise the grid gave the host is made, follows its op
  // into another (`to`), or settles. Effect: the host's promise.
  | { step: "promise"; rule: Rule; id: number; to?: number; reason?: DropReason };

// Bookkeeping for the checks only. The grid has none of it. It rides in the
// plan so that it replays in order.
export type GhostStep = {
  step: "ghost";
  g:
    | { t: "ask"; key: string; intent: Intent }
    | { t: "unask"; key: string }
    | { t: "absent"; path: Path; key: Key }
    | { t: "repointCell"; key: string; from: number; to: number }
    | { t: "openAtRemove"; paths: Path[]; id: number }
    | { t: "forgetOpen"; path: Path }
    | { t: "thrown"; opId: number; path: Path; key: Key }
    | { t: "batch"; n: number };
};

export type Step = GridStep | GhostStep;

export const isGridStep = (st: Step): st is GridStep => st.step !== "ghost";

// ------------------------------------------------------------------ apply

const opById = (s: State, id: number): LoggedOp => {
  const o = s.log.find((x) => x.id === id);
  if (!o) throw new Error(`a step names op ${id}, which isn't in the log`);
  return o;
};

// Carries one step out. No rule is decided here.
export function apply(s: State, st: Step): void {
  switch (st.step) {
    case "make":
      s.log.push({ id: st.id, op: clone(st.op), madeIn: st.madeIn, outcome: { tag: st.outcome }, appliedAt: null, earlier: null, batch: st.batch });
      s.nextOp = st.id + 1;
      return;
    case "editDraft": {
      const o = opById(s, st.id);
      if (o.op.kind !== "insert") throw new Error("editDraft names an op that isn't an insert");
      o.op = { ...o.op, v: { ...o.op.v, [st.c]: st.v }, written: o.op.written.includes(st.c) ? o.op.written : [...o.op.written, st.c] };
      return;
    }
    case "requeue":
      s.log = s.log.filter((o) => o.id !== st.id);
      s.log.push({ id: st.newId, op: clone(st.op), madeIn: st.madeIn, outcome: { tag: "queued" }, appliedAt: null, earlier: st.earlier, batch: null });
      s.nextOp = st.newId + 1;
      for (const i of Object.values(s.intents)) if (i.opId === st.id) i.opId = st.newId; // ghost
      return;
    case "outcome":
      opById(s, st.id).outcome = clone(st.outcome);
      if (st.at !== undefined) s.clock = st.at;
      return;
    case "drop": {
      // Ghost: an op that left because it was answered and no longer needed
      // keeps its intent, so the checks go on asking whether the shown fetch
      // saw it. One the user replaced or dropped takes its intent with it.
      if (st.reason === "notNeeded") s.gone.push(opById(s, st.id));
      else for (const [k, i] of Object.entries(s.intents)) if (i.kind !== "absent" && i.opId === st.id) delete s.intents[k];
      s.log = s.log.filter((o) => o.id !== st.id);
      return;
    }
    case "send": {
      const ops = st.ids.map((id) => opById(s, id));
      s.clock = st.at;
      for (const o of ops) o.outcome = { tag: "inFlight" };
      // Ghost: the held ops each op covers and goes out ahead of.
      const passedBy = (o: LoggedOp): number[] =>
        s.log.filter((a) => a.id < o.id && a.outcome.tag === "queued" && held(s, a) && covers(o.op, a.op)).map((a) => a.id);
      s.commit = ops.map((o) => ({ opId: o.id, op: clone(o.op), state: "pending", stored: null, passed: passedBy(o) }));
      return;
    }
    case "received":
      s.clock = st.at;
      s.commit = null;
      return;
    case "fetch": {
      if (s.closed) throw new Error("a fetch was sent after the data source was disposed");
      const l = s.levels[st.path];
      l.out = { epoch: l.epoch, sentAt: st.at, hidden: l.hidden, served: null };
      s.clock = st.at;
      return;
    }
    case "land": {
      const l = s.levels[st.path];
      const out = l.out!;
      l.last = { rows: out.served!.rows, epoch: out.epoch, sentAt: out.sentAt, servedAt: out.served!.version, ...(out.served!.footer === undefined ? {} : { footer: out.served!.footer }) };
      l.out = null;
      l.failed = false;
      s.clock = st.at;
      return;
    }
    case "query": {
      const l = s.levels[st.path];
      l.hidden = st.hidden;
      l.epoch = st.epoch;
      s.nextEpoch = st.epoch + 1;
      return;
    }
    case "open": {
      const l = s.levels[st.path];
      l.live = true;
      l.epoch = st.epoch;
      s.nextEpoch = st.epoch + 1;
      l.last = null;
      l.reopen = false;
      l.failed = false;
      return;
    }
    case "close": {
      const l = s.levels[st.path];
      l.live = false;
      l.last = null;
      l.out = null;
      l.reopen = st.reopen;
      l.failed = false;
      return;
    }
    case "rename": {
      const { path, from, to } = st;
      const renameOp = (op: Op): Op => {
        let next = op;
        if (op.path === path && op.key === from) next = { ...next, key: to };
        if (op.path === path && op.up?.includes(from)) next = { ...next, up: op.up.map((k) => (k === from ? to : k)) };
        if (path === "" && op.path === from) next = { ...next, path: to };
        return next;
      };
      for (const o of [...s.log, ...s.gone]) o.op = renameOp(o.op);
      for (const r of [...(s.commit ?? []), ...s.late]) r.op = renameOp(r.op);
      const tree = s.tree[path];
      if (tree) {
        if (tree[from] !== undefined) {
          tree[to] = tree[from];
          delete tree[from];
        }
        for (const k of Object.keys(tree)) if (tree[k] === from) tree[k] = to;
      }
      if (path === "" && s.levels[from]) {
        s.levels[to] = s.levels[from];
        delete s.levels[from];
      }
      // Ghost: the user's asks follow the row.
      const intents: Record<string, Intent> = {};
      for (const i of Object.values(s.intents)) {
        const moved = { ...i, ...(i.path === path && i.key === from ? { key: to } : {}), ...(path === "" && i.path === from ? { path: to } : {}) } as Intent;
        intents[intentKeyOf(moved)] = moved;
      }
      s.intents = intents;
      return;
    }
    case "fetchFailed": {
      const l = s.levels[st.path];
      l.out = null;
      l.failed = true;
      s.clock = st.at;
      return;
    }
    case "editor":
      s.levels[st.path].editing = st.open;
      return;
    case "resolve":
      for (const id of st.ids) {
        const o = opById(s, id);
        if (o.outcome.tag === "unknown") o.outcome = { ...o.outcome, resolving: "out" };
      }
      s.clock = st.at;
      return;
    case "dispose":
      s.closed = true;
      s.intents = {}; // ghost: nothing is shown from here on
      s.openAtRemove = {};
      return;
    case "emit":
      s.told[st.id] = st.event; // ghost: the grid keeps no record of what it told
      return;
    case "promise":
      if (st.rule === "promise.made") s.promises.push(st.id);
      else if (st.rule === "promise.follows") s.promises = s.promises.map((id) => (id === st.id ? st.to! : id));
      else s.promises = s.promises.filter((id) => id !== st.id);
      return;
    case "ghost":
      applyGhost(s, st.g);
      return;
  }
}

function applyGhost(s: State, g: GhostStep["g"]): void {
  switch (g.t) {
    case "ask":
      s.intents[g.key] = clone(g.intent);
      return;
    case "unask":
      delete s.intents[g.key];
      return;
    case "absent":
      // The user's ask that a discarded draft's row not come back. A host
      // that threw after the server saved it broke that before the user
      // asked, so the row may come back at the next fetch (Q1's cost).
      if (s.thrown.some((x) => x.path === g.path && x.key === g.key)) return;
      s.intents[intentKey("absent", g.path, g.key)] = { kind: "absent", path: g.path, key: g.key, opId: 0 };
      return;
    case "repointCell": {
      const i = s.intents[g.key];
      if (i?.kind === "cell" && i.opId === g.from) i.opId = g.to;
      return;
    }
    case "openAtRemove":
      for (const p of g.paths) s.openAtRemove[p] = g.id;
      return;
    case "forgetOpen":
      delete s.openAtRemove[g.path];
      return;
    case "thrown":
      s.thrown.push({ opId: g.opId, path: g.path, key: g.key });
      return;
    case "batch":
      s.nextBatch = g.n + 1;
      return;
  }
}

// ------------------------------------------------- relations the plan reads

// RULING 8: a later op the user made replaces an earlier one it overlaps,
// whichever was made or settled first (Keep intent: a later write the user made
// through the grid). A refused set or remove leaves once the log holds a
// later op that writes over part of what it wrote. An unknown set leaves
// once the log holds a later set to its cell (one verdict per cell). The doc
// said "until the user makes a later op" for refused ops, which read as
// made after the refusal, and the checker found the mark coming back.
function replaces(y: LoggedOp, x: LoggedOp): boolean {
  if (y.id <= x.id) return false;
  if (x.outcome.tag === "refused") return x.op.kind !== "insert" && anyOverlap(writes(x.op), writes(y.op));
  if (x.outcome.tag === "unknown") return x.op.kind === "set" && y.op.kind === "set" && sameRow(rowOf(x.op), rowOf(y.op)) && x.op.c === y.op.c;
  return false;
}

// Some attempt of the insert may have reached the server.
const mayHaveLanded = (ins: LoggedOp): boolean =>
  ins.outcome.tag === "inFlight" || ins.outcome.tag === "unknown" || ins.earlier !== null;

// Ops on the insert's row or below it.
const dependents = (s: State, ins: LoggedOp): LoggedOp[] =>
  s.log.filter((o) => o !== ins && atOrBelow(rowOf(o.op), rowOf(ins.op)));

// Ghost: the detail levels open under a row, at any depth.
function openBelow(s: State, path: Path, key: Key): Path[] {
  const base = childPath(path, key);
  return Object.keys(s.levels).filter((p) => isUnder(p, base) && displayed(s, p) !== null);
}

// RULING 15: the grid's own remove has the row out of view: a remove of the
// row, or of a row above it, that `view` applies over the last fetch.
function removedByGrid(s: State, r: Row): boolean {
  return s.log.some(
    (o) => o.op.kind === "remove" && o.outcome.tag !== "refused" && atOrBelow(r, rowOf(o.op)) && !includedIn(o, s.levels[o.op.path]?.last ?? null),
  );
}

// The level's master row is shown as a saved row.
function masterShown(s: State, path: Path): boolean {
  const par = parentOf(path);
  const r = par ? displayed(s, par.path)?.[par.key] : undefined;
  return r !== undefined && !isDraftKind(r.kind);
}

// ------------------------------------------------------------------- plan

// The planner's hands: `w` is the state as the steps emitted so far leave
// it, and `emit` adds a step and carries it out on `w`.
type Ctx = { w: State; emit: (st: Step) => void };

// The plan for one input: what the input does, then what follows from the
// state, then what goes out, then what the host is told. Pure: `s` isn't
// changed.
export function plan(s: State, ev: Event, scope: Scope): Step[] {
  const w = clone(s);
  const steps: Step[] = [];
  const c: Ctx = {
    w,
    emit: (st) => {
      steps.push(st);
      apply(w, st);
    },
  };
  planInput(c, ev, scope);
  planConsequences(c);
  planSchedule(c);
  planNotify(c, s, steps);
  return steps;
}

const ghost = (c: Ctx, g: GhostStep["g"]): void => c.emit({ step: "ghost", g });
const ask = (c: Ctx, intent: Intent): void => ghost(c, { t: "ask", key: intentKeyOf(intent), intent });

// A new op at the back. RULING 12: it records the rows above it when it is
// made.
function make(c: Ctx, rule: Rule, made: Op, outcome: "queued" | "draft" = "queued", batch: number | null = null): number {
  const up = upOf(c.w, made.path, made.key);
  const op: Op = up.length > 0 ? { ...made, up } : made;
  const id = c.w.nextOp;
  c.emit({ step: "make", rule, id, op, outcome, madeIn: c.w.levels[op.path].epoch, batch });
  return id;
}

// A fetch of the level's current request. Sending it takes the place of the
// one before (Latest request wins).
const sendFetch = (c: Ctx, rule: Rule, path: Path): void => c.emit({ step: "fetch", rule, path, at: c.w.clock + 1 });

// RULING 7: discarding removes the insert and drops what needs it.
function discard(c: Ctx, rule: Rule, ins: LoggedOp, reason: DropReason = "discarded"): void {
  for (const d of dependents(c.w, ins)) c.emit({ step: "drop", rule, id: d.id, reason, by: ins.id });
  c.emit({ step: "drop", rule, id: ins.id, reason, by: null });
}

// The user removes one row the grid shows.
function removeRow(c: Ctx, path: Path, key: Key, batch: number | null): void {
  const ins = insertOn(c.w, { path, key });
  if (ins && ins.outcome.tag !== "answered") {
    // RULING 5: a draft no attempt of which may have reached the server
    // is discarded, and nothing is sent. One that may have (its insert
    // in flight or unknown, or an earlier attempt unknown) gets a remove
    // like any row, queued behind the insert. The doc discarded it in
    // every case, and the checker found the row coming back unmarked
    // once the insert landed.
    if (!mayHaveLanded(ins)) {
      discard(c, "remove.discards-draft", ins);
      ghost(c, { t: "absent", path, key });
      return;
    }
  }
  const open = openBelow(c.w, path, key);
  const id = make(c, "remove", { kind: "remove", path, key }, "queued", batch);
  ghost(c, { t: "openAtRemove", paths: open, id });
  ghost(c, { t: "unask", key: intentKey("insert", path, key) }); // the user's ask for the row is now that it goes
  ask(c, { kind: "remove", path, key, opId: id });
}

// A fetch that shows a draft's key retires its insert as saved: an unknown
// insert (RULING 2) or a refused one (RULING 16), with `t` its settledAt.
// The ops the grid refused locally for the insert's sake go out after all.
//
// RULING 16: a cell where the draft's value differs from the fetched row,
// and no later set of the user's covers, becomes a set queued behind it.
// The row may come from an attempt the grid took as refused, made before
// the user edited the rejected draft, and an edit to a rejected draft lives
// in the insert's values, not in a set (RULING 3). Ruling 11 dropped this
// step as redundant with the sets held behind an unknown insert. The
// checker found an edit of a rejected draft lost without it, after a host
// threw on a save the server had made and the next save's answer was lost.
//
// RULING 22: only the columns the user wrote on the draft (`written`: its
// non-empty cells when it was made, and every edit since). A cell the user
// left empty isn't the user's ask, so a value another client gave it
// stands.
function retireAsSaved(c: Ctx, rule: Rule, o: LoggedOp, fetched: Cells, t: number): void {
  c.emit({ step: "outcome", rule, id: o.id, outcome: { tag: "answered", t, value: fetched, via: "fetch" } });
  for (const d of dependents(c.w, o))
    if (d.outcome.tag === "refused" && d.outcome.by === "local") c.emit({ step: "outcome", rule: "retire.requeue", id: d.id, outcome: { tag: "queued" } });
  if (o.op.kind !== "insert") return;
  const ins = o.op;
  for (const col of ins.written) {
    const v = ins.v[col]!;
    if (v === fetched[col]) continue;
    const later = c.w.log.some((x) => x.op.kind === "set" && x.id > o.id && sameRow(rowOf(x.op), rowOf(ins)) && x.op.c === col);
    if (later) continue;
    const set = make(c, "retire.resend-edit", { kind: "set", path: ins.path, key: ins.key, c: col, v });
    ghost(c, { t: "repointCell", key: intentKey("cell", ins.path, ins.key, col), from: o.id, to: set });
  }
}

// What the input does. The server's and the network's own events (serve,
// deliver, lose, other) are not the grid's inputs, and plan nothing here.
function planInput(c: Ctx, ev: Event, scope: Scope): void {
  const { w, emit } = c;
  switch (ev.e) {
    case "edit": {
      const col: Col = ev.c ?? "x";
      const shown = displayed(w, ev.path)?.[ev.key];
      if (!shown) throw new Error("edit on a row that isn't shown");
      if (shown.kind === "draft" || shown.kind === "rejectedDraft") {
        // RULING 3: editing an unsent draft changes the insert's row, and
        // retires the refused sets on that cell.
        const ins = insertOn(w, { path: ev.path, key: ev.key })!;
        emit({ step: "editDraft", rule: "edit.draft", id: ins.id, c: col, v: ev.v });
        ask(c, { kind: "cell", path: ev.path, key: ev.key, c: col, opId: ins.id, v: ev.v });
        for (const o of [...w.log])
          if (o.op.kind === "set" && o.outcome.tag === "refused" && sameRow(rowOf(o.op), rowOf(ins.op)) && o.op.c === col)
            emit({ step: "drop", rule: "edit.draft-clears-refused", id: o.id, reason: "draftEdited", by: ins.id });
        return;
      }
      const op: Op = { kind: "set", path: ev.path, key: ev.key, c: col, v: ev.v };
      // Coalescing: a newer set replaces a queued set to the cell and goes to
      // the back. RULING 22: the cell, not the row.
      for (const o of [...w.log])
        if (o.op.kind === "set" && o.outcome.tag === "queued" && sameRow(rowOf(o.op), rowOf(op)) && o.op.c === col)
          emit({ step: "drop", rule: "edit.coalesce", id: o.id, reason: "coalesced", by: w.nextOp });
      const id = make(c, "edit.set", op);
      ask(c, { kind: "cell", path: ev.path, key: ev.key, c: col, opId: id, v: ev.v });
      return;
    }
    case "retry": {
      const old = w.log.find((o) => o.id === ev.opId)!;
      if (old.op.kind === "set") {
        const op: Op = { ...old.op };
        const id = make(c, "retry.set", op);
        ask(c, { kind: "cell", path: op.path, key: op.key, c: op.c, opId: id, v: op.v });
      } else {
        // RULING 4: retrying an unconfirmed remove replaces it.
        emit({ step: "drop", rule: "retry.remove", id: old.id, reason: "retried", by: w.nextOp });
        const open = openBelow(w, old.op.path, old.op.key);
        const id = make(c, "retry.remove", { ...old.op });
        ghost(c, { t: "openAtRemove", paths: open, id });
        ask(c, { kind: "remove", path: old.op.path, key: old.op.key, opId: id });
      }
      return;
    }
    case "keep":
      emit({ step: "drop", rule: "keep", id: ev.opId, reason: "keptServerValue", by: null }); // send nothing
      return;
    case "remove": {
      if (!displayed(w, ev.path)?.[ev.key]) throw new Error("remove on a row that isn't shown");
      const from = w.nextOp;
      removeRow(c, ev.path, ev.key, null);
      if (ev.promise) promiseMade(c, from);
      return;
    }
    case "removeBranch": {
      const rows = displayed(w, ev.path) ?? {};
      if (!rows[ev.key]) throw new Error("remove on a row that isn't shown");
      // RULING 12: a delete of several rows is made deepest row first, so
      // each layer of the tree goes in its own commit, the rows below before
      // the rows above. That order works whether the server removes the rows
      // below a removed row, refuses to remove a row that has them, or does
      // neither.
      const depth = (k: Key): number => upOf(w, ev.path, k).length;
      const keys = Object.keys(rows)
        .filter((k) => k === ev.key || upOf(w, ev.path, k).includes(ev.key))
        .sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));
      const batch = w.nextBatch;
      ghost(c, { t: "batch", n: batch });
      const from = w.nextOp;
      for (const k of keys) removeRow(c, ev.path, k, batch);
      if (ev.promise) promiseMade(c, from);
      return;
    }
    case "newDraft": {
      // Its `x` is filled in and its `y` left empty (RULING 22).
      const id = make(c, "draft.new", { kind: "insert", path: ev.path, key: ev.key, v: { x: scope.values[0] }, written: ["x"] }, "draft");
      ask(c, { kind: "insert", path: ev.path, key: ev.key, opId: id });
      ask(c, { kind: "cell", path: ev.path, key: ev.key, c: "x", opId: id, v: scope.values[0] });
      return;
    }
    case "save": {
      const ins = insertOn(w, { path: ev.path, key: ev.key })!;
      // A draft whose insert is queued or in flight is already on its way.
      // The edits made since are sets queued behind it, and a second insert
      // would only make a duplicate.
      if (ins.outcome.tag === "queued" || ins.outcome.tag === "inFlight") return;
      // RULING 6: saving queues a new insert at the back with the level's
      // current epoch. Its dependents (refused locally, or held behind an
      // unknown insert) are queued again behind it, in their order. Saving
      // an unknown draft again replaces its insert; the old request may
      // still arrive, and the new insert remembers that (RULING 9).
      //
      // RULING 11: the new insert carries the values the user sees, which
      // include the sets made on the draft while its save was in doubt.
      // Those sets stay queued behind it, in case an earlier attempt made
      // the row. The doc sent the insert's old values, and the checker
      // found a draft the user had fixed refused for the old value forever.
      //
      // RULING 22: the columns the user wrote now include those of the sets
      // made on the draft.
      if (ins.op.kind !== "insert") throw new Error("save names an op that isn't an insert");
      const draft = ins.op;
      const seen = displayed(w, ev.path)?.[ev.key]?.cells;
      const written = [...draft.written];
      for (const o of w.log) if (o.op.kind === "set" && sameRow(rowOf(o.op), rowOf(draft)) && !written.includes(o.op.c)) written.push(o.op.c);
      const sent: Op = { ...draft, v: seen !== undefined ? seen : draft.v, written };
      const earlier = ins.outcome.tag === "unknown" ? ins.outcome.t : ins.earlier;
      const deps = dependents(w, ins).filter((o) => o.outcome.tag === "queued" || o.outcome.tag === "refused");
      for (const o of [ins, ...deps]) {
        const made = o === ins ? sent : o.op;
        const up = upOf(w, made.path, made.key);
        emit({
          step: "requeue",
          rule: o === ins ? "save.insert" : "save.dependent",
          id: o.id,
          newId: w.nextOp,
          op: up.length > 0 ? { ...made, up } : made,
          madeIn: w.levels[made.path].epoch,
          earlier: o === ins ? earlier : null,
        });
      }
      if (ev.promise) c.emit({ step: "promise", rule: "promise.made", id: insertOn(w, { path: ev.path, key: ev.key })!.id });
      return;
    }
    case "discard":
      discard(c, "discard", insertOn(w, { path: ev.path, key: ev.key })!);
      return;
    case "query": {
      const l = w.levels[ev.path];
      emit({ step: "query", rule: "query", path: ev.path, hidden: l.hidden === null ? scope.filters[ev.path] : null, epoch: w.nextEpoch });
      sendFetch(c, "query", ev.path);
      return;
    }
    case "expand":
      emit({ step: "open", rule: "expand", path: ev.path, epoch: w.nextEpoch });
      sendFetch(c, "expand", ev.path);
      ghost(c, { t: "forgetOpen", path: ev.path });
      return;
    case "collapse":
      emit({ step: "close", rule: "collapse", path: ev.path, reopen: false });
      ghost(c, { t: "forgetOpen", path: ev.path });
      return;
    case "close":
      // RULING 14: disposing the data source drops what isn't sent yet. Every
      // op leaves the log, the queued ones unsent, and every level stops
      // showing and fetching. The commit in flight and any late request are
      // out of the grid's hands: they may still reach the server, and their
      // answers are ignored. Nothing is shown from here on, so the checks of
      // what is shown have nothing left to ask.
      emit({ step: "dispose", rule: "close" });
      for (const o of [...w.log]) emit({ step: "drop", rule: "close", id: o.id, reason: "disposed", by: null });
      for (const p of Object.keys(w.levels)) emit({ step: "close", rule: "close", path: p, reopen: false });
      return;
    case "fetch":
      sendFetch(c, "refetch", ev.path);
      return;
    case "land": {
      const out = w.levels[ev.path].out!;
      const f = { rows: out.served!.rows, sentAt: out.sentAt };
      emit({ step: "land", rule: "land", path: ev.path, at: w.clock + 1 });
      // RULING 2: confirmation is a stored transition, made when a fetch
      // lands at the op's path and shows the row. An unknown set becomes
      // answered, keeping its t, when the fetch was sent after t and shows
      // its value. An unknown insert is retired as saved by any fetch that
      // shows its key.
      for (const o of [...w.log]) {
        if (o.op.path !== ev.path || o.outcome.tag !== "unknown") continue;
        const t = o.outcome.t;
        if (o.op.kind === "set" && t < f.sentAt && f.rows[o.op.key]?.[o.op.c] === o.op.v)
          emit({ step: "outcome", rule: "land.confirms-set", id: o.id, outcome: { tag: "answered", t, value: null, via: "fetch" } });
        if (o.op.kind === "insert" && f.rows[o.op.key] !== undefined) retireAsSaved(c, "land.retires-insert", o, f.rows[o.op.key], t);
      }
      return;
    }
    case "answer": {
      const reqs = w.commit!;
      const t = w.clock + 1;
      emit({ step: "received", rule: "answer.received", at: t });
      reqs.forEach((req, i) => {
        const res = ev.results[i];
        const o = w.log.find((x) => x.id === req.opId);
        if (!o) return; // discarded while in flight
        if (res === "ok" || res === "okValue") {
          // RULING 23: an answer with values restates the footer and the
          // master row's values too, in the scopes with derived values.
          const restated = res === "okValue" && req.restated ? { restated: req.restated } : {};
          emit({ step: "outcome", rule: "answer.fulfilled", id: o.id, outcome: { tag: "answered", t, value: res === "okValue" ? req.stored : null, via: "server", ...restated } });
          // RULING 21: an insert answered under another key renames the draft.
          if (o.op.kind === "insert" && req.savedKey !== undefined && req.savedKey !== o.op.key)
            emit({ step: "rename", rule: "answer.fulfilled", path: o.op.path, from: o.op.key, to: req.savedKey });
        }
        else if (res === "unknown") emit({ step: "outcome", rule: "answer.unknown", id: o.id, outcome: { tag: "unknown", t } });
        if (res === "thrown") ghost(c, { t: "thrown", opId: o.id, path: o.op.path, key: o.op.key });
        if (res !== "refused" && res !== "thrown") return;
        // RULING 9: a refusal speaks for the attempt it answers. When an
        // earlier attempt of the insert is unknown, the row may exist from
        // that one, so the insert stays unknown and a fetch showing its key
        // retires it as saved. The doc's replacement forgot the earlier
        // attempt, and the checker found a rejected draft covering the
        // server's row forever.
        if (o.op.kind === "insert" && o.earlier !== null)
          emit({ step: "outcome", rule: "insert.refused-again", id: o.id, outcome: { tag: "unknown", t, refused: true } });
        else if (o.op.kind === "insert" && dependents(w, o).some((d) => d.op.kind === "remove" && sameRow(rowOf(d.op), rowOf(o.op)))) {
          // RULING 5: the user removed the draft while its insert was out,
          // and the server refused the only attempt. Nothing is left to
          // remove, so the draft is discarded.
          discard(c, "insert.refused-nothing-to-remove", o, "nothingToRemove");
          ghost(c, { t: "absent", path: o.op.path, key: o.op.key });
        } else {
          emit({ step: "outcome", rule: "answer.refused", id: o.id, outcome: { tag: "refused", by: "server" } });
          // Local refusal: the queued ops on a refused insert's row or below.
          if (o.op.kind === "insert")
            for (const d of dependents(w, o))
              if (d.outcome.tag === "queued") emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local" } });
        }
      });
      return;
    }
    case "failFetch": {
      // RULING 18: a failed fetch leaves the level's rows and its dirt as they
      // were. A refresh is retried as it comes due again; a first load is
      // retried by the user (`refetch`).
      if (!w.levels[ev.path].out) return;
      emit({ step: "fetchFailed", rule: "fetch.failed", path: ev.path, at: w.clock + 1 });
      return;
    }
    case "editor": {
      const l = w.levels[ev.path];
      if (l.editing === ev.open) return;
      emit({ step: "editor", rule: "editor", path: ev.path, open: ev.open });
      return;
    }
    case "due": {
      // RULING 19: when a refresh comes due is the driver's timing. Whether
      // it fetches is the plan's: the level must be live with no editor open,
      // and no fetch of it sent after its last settle may be out, since that
      // one will clear it when it lands.
      const l = w.levels[ev.path];
      if (!l.live || l.editing) return;
      const last = Math.max(0, ...dirtying(w, ev.path).map((o) => settledAt(o)!));
      if (l.out && l.out.sentAt > last) return;
      if (ev.why === "atOnce") {
        const ops = dueAtOnce(w, ev.path);
        if (ops.length === 0) return;
        // RULING 20: with the host's resolveUnknown, no fetch goes out.
        const ask = w.resolver ? ops.filter((o) => o.outcome.tag === "unknown" && o.outcome.resolving === undefined) : [];
        if (ask.length > 0 && ask.length === ops.length) {
          emit({ step: "resolve", rule: "resolve.ask", ids: ask.map((o) => o.id), at: w.clock + 1 });
          return;
        }
        sendFetch(c, "refresh.at-once", ev.path);
        return;
      }
      if (dirtying(w, ev.path).length === 0) return;
      if (ev.why === "quiet") {
        const busy = w.log.some((o) => (o.outcome.tag === "queued" || o.outcome.tag === "inFlight") && reaches(w, o).includes(ev.path));
        if (busy) return;
        sendFetch(c, "refresh.quiet", ev.path);
        return;
      }
      sendFetch(c, "refresh.max-wait", ev.path);
      return;
    }
    case "resolved": {
      // RULING 20: the host's answer is a fact about the server. Applied: the
      // op is answered, at the clock when the grid learns of it, so only a
      // fetch sent from now on includes it. Not applied: refused. Can't
      // tell: a fetch resolves it instead.
      const t = w.clock + 1;
      let stamped = false;
      for (const { opId, r } of ev.results) {
        const o = w.log.find((x) => x.id === opId);
        if (!o || o.outcome.tag !== "unknown" || o.outcome.resolving !== "out") continue;
        const at = stamped ? {} : { at: t };
        stamped = true;
        if (r === "applied")
          emit({ step: "outcome", rule: "resolve.applied", id: opId, outcome: { tag: "answered", t, value: null, via: "fetch" }, ...at });
        else if (r === "notApplied" && o.op.kind === "insert") {
          // An insert the host says wasn't applied is refused as the server's
          // no would refuse it, with what follows from that (RULING 20).
          if (o.earlier !== null)
            emit({ step: "outcome", rule: "resolve.not-applied", id: opId, outcome: { tag: "unknown", t: o.outcome.t, refused: true, resolving: "done" }, ...at });
          else if (dependents(w, o).some((d) => d.op.kind === "remove" && sameRow(rowOf(d.op), rowOf(o.op)))) {
            // Nothing stamps the clock here: the next step that does, does.
            if (at.at !== undefined) stamped = false;
            discard(c, "insert.refused-nothing-to-remove", o, "nothingToRemove");
            ghost(c, { t: "absent", path: o.op.path, key: o.op.key });
          } else {
            emit({ step: "outcome", rule: "resolve.not-applied", id: opId, outcome: { tag: "refused", by: "server" }, ...at });
            for (const d of dependents(w, o))
              if (d.outcome.tag === "queued") emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local" } });
          }
        } else if (r === "notApplied") emit({ step: "outcome", rule: "resolve.not-applied", id: opId, outcome: { tag: "refused", by: "server" }, ...at });
        else emit({ step: "outcome", rule: "resolve.unknown", id: opId, outcome: { ...o.outcome, resolving: "done" }, ...at });
      }
      return;
    }
    case "serve":
    case "deliver":
    case "lose":
    case "other":
      return;
  }
}

// What follows from the state, whatever the input was. Each rule looks for
// one thing to do and reports whether it found it. They are tried in this
// order, from the top again after any of them fires, until none does.
//
// In the model's scopes the order changes nothing the grid holds: with the
// list reversed, the log, the levels and the clock come out the same after
// every event. Only the checks' bookkeeping differs, in whether an op that
// is both superseded and no longer needed left as one or the other.
const CONSEQUENCES: ((c: Ctx) => boolean)[] = [
  // RULING 16: a fetch showing a refused insert's key retires it as
  // saved, whether it landed before the refusal or after it. By Keys are
  // unique the row is this draft's, so the refusal was wrong: a host that
  // throws after the server saved reports one (Q1). `t` is the clock now:
  // a fetch at another path sent after the refusal may have been served
  // before the server held the row, so only a fetch sent from now on
  // counts as including it, and the level refreshes for its derived values.
  function retireRefusedInsert({ w, emit }) {
    const found = w.log.find(
      (o) => o.op.kind === "insert" && o.outcome.tag === "refused" && w.levels[o.op.path]?.last?.rows[o.op.key] !== undefined,
    );
    if (!found) return false;
    retireAsSaved({ w, emit }, "retire.refused-insert", found, w.levels[found.op.path].last!.rows[found.op.key], w.clock);
    return true;
  },
  // Supersession: a settled op covers the earlier ops it writes over.
  function supersede({ w, emit }) {
    for (const y of w.log) {
      if (y.outcome.tag !== "answered") continue;
      const victim = w.log.find((x) => x.id < y.id && covers(y.op, x.op));
      if (!victim) continue;
      emit({ step: "drop", rule: "supersede", id: victim.id, reason: "superseded", by: y.id });
      return true;
    }
    return false;
  },
  function replace({ w, emit }) {
    for (const x of w.log) {
      const y = w.log.find((later) => replaces(later, x));
      if (!y) continue;
      emit({ step: "drop", rule: "replace", id: x.id, reason: "replaced", by: y.id });
      return true;
    }
    return false;
  },
  function release({ w, emit }) {
    const done = w.log.find((o) => o.outcome.tag === "answered" && !needed(w, o));
    if (!done) return false;
    emit({ step: "drop", rule: "release", id: done.id, reason: "notNeeded", by: null });
    return true;
  },
  // RULING 15: a level closed by the grid's own remove of its master row,
  // or of a row above, opens again when a refusal or a fetch brings the
  // row back. It fetches again under a new epoch, as an expand does. A
  // level whose master row left for any other reason stays closed.
  function levels(c) {
    const { w, emit } = c;
    let changed = false;
    for (const p of Object.keys(w.levels)) {
      const par = parentOf(p);
      const l = w.levels[p];
      if (!par) continue;
      if (l.live && displayed(w, p) === null) {
        const byGrid = removedByGrid(w, { path: par.path, key: par.key, up: upOf(w, par.path, par.key) });
        emit({ step: "close", rule: "level.closes", path: p, reopen: byGrid });
        changed = true;
      } else if (!l.live && l.reopen && masterShown(w, p)) {
        emit({ step: "open", rule: "level.reopens", path: p, epoch: w.nextEpoch });
        sendFetch(c, "level.reopens", p);
        changed = true;
      }
    }
    return changed;
  },
];

function planConsequences(c: Ctx): void {
  while (CONSEQUENCES.some((rule) => rule(c)));
}

// RULING 13: after every input, with no commit in flight, the next one goes
// out, and it carries the oldest eligible op. So an op goes out after at
// most one commit per eligible op ahead of it. The idle-channel check in
// sync-invariants.ts holds the first half for every state, and head-of-line
// in checkStep holds the second.
function planSchedule({ w, emit }: Ctx): void {
  if (w.commit !== null) return;
  const ops = takeCommit(w);
  if (ops.length > 0) emit({ step: "send", rule: "commit.next", path: ops[0].op.path, ids: ops.map((o) => o.id), at: w.clock + 1 });
}

// What the host is told, last, when the rest of the plan is made. `saved`
// follows each op that became answered in this plan, whether or not the op
// is still in the log. RULING 17: `failed` follows each op whose mark that
// asks the user to act appeared: `before` didn't have it, and the state the
// plan leaves does. While a mark stands, nothing more is told.
function planNotify({ w, emit }: Ctx, before: State, planned: Step[]): void {
  for (const st of [...planned]) {
    if (st.step !== "outcome" || st.outcome.tag !== "answered") continue;
    const o = before.log.find((x) => x.id === st.id) ?? w.log.find((x) => x.id === st.id);
    if (!o) continue;
    const value = o.op.kind === "remove" ? null : o.op.kind === "set" ? (st.outcome.value?.[o.op.c] ?? o.op.v) : savedRow(o.op, st.outcome);
    emit({ step: "emit", rule: "host.saved", event: "saved", id: o.id, op: o.op, value });
  }
  for (const o of w.log) {
    const why = asks(w, o);
    if (why === null) continue;
    const was = before.log.find((x) => x.id === o.id);
    if (was && asks(before, was) !== null) continue;
    emit({ step: "emit", rule: "host.failed", event: "failed", id: o.id, op: o.op, why });
  }
  planPromises({ w, emit }, before, [...planned]);
}

// RULING 24: the promises the grid gave the host for its saves and removes,
// read off the plan in order, once the host's events are planned. A promise
// follows its op through a save again, and into a newer op of the same kind
// on the same cell or row that takes its place (coalesced, replaced,
// retried). It settles on the host's event for its op, saved or failed, and
// a saved event wins over the op leaving the log in the same plan, as an
// answered op does once nothing needs it. Otherwise it settles as dropped
// when its op leaves the log, and as closed when the data source is
// disposed.
function planPromises({ w, emit }: Ctx, before: State, planned: Step[]): void {
  const live = new Set(before.promises);
  const answered = new Set<number>();
  const opOf = (id: number): Op | undefined => (w.log.find((x) => x.id === id) ?? before.log.find((x) => x.id === id))?.op;
  for (const st of planned) {
    switch (st.step) {
      case "promise":
        if (st.rule === "promise.made") live.add(st.id);
        break;
      case "outcome":
        if (st.outcome.tag === "answered") answered.add(st.id);
        break;
      case "requeue":
        if (!live.has(st.id)) break;
        emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.newId });
        live.delete(st.id);
        live.add(st.newId);
        break;
      case "dispose":
        for (const id of live) emit({ step: "promise", rule: "promise.closed", id });
        live.clear();
        break;
      case "drop": {
        if (!live.has(st.id) || answered.has(st.id)) break;
        const op = opOf(st.id)!;
        const by = st.by === null ? undefined : opOf(st.by);
        live.delete(st.id);
        if (by && st.by !== null && sameWork(op, by)) {
          emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.by });
          live.add(st.by);
        } else emit({ step: "promise", rule: "promise.dropped", id: st.id, reason: st.reason });
        break;
      }
      case "emit":
        if (!live.has(st.id)) break;
        emit({ step: "promise", rule: st.event === "saved" ? "promise.saved" : "promise.failed", id: st.id });
        live.delete(st.id);
        break;
    }
  }
}

// `b` does what `a` did: a set to the same cell, an insert of the same row,
// or a remove of the same row or a row above it, which deletes it too.
function sameWork(a: Op, b: Op): boolean {
  if (a.kind === "remove") return b.kind === "remove" && atOrBelow(rowOf(a), rowOf(b));
  return a.kind === b.kind && a.path === b.path && a.key === b.key && (a.kind !== "set" || (b.kind === "set" && a.c === b.c));
}

// RULING 24: the host's call made the removes from op `from` on.
function promiseMade(c: Ctx, from: number): void {
  for (const o of [...c.w.log]) if (o.id >= from && o.op.kind === "remove") c.emit({ step: "promise", rule: "promise.made", id: o.id });
}

// ------------------------------------------------------------- step checks
//
// A step judged against the state it is about to change. These are the
// promises that can be read off one step: a check here names the step that
// broke the promise, where a check over states only sees what it led to.

export function checkStep(s: State, st: Step): string[] {
  const out: string[] = [];
  const find = (id: number): LoggedOp | undefined => s.log.find((o) => o.id === id);
  switch (st.step) {
    case "fetch": {
      // RULING 19: a refresh goes out only for a cause, and never while an
      // editor is open at the level.
      if (!st.rule.startsWith("refresh.")) return out;
      const l = s.levels[st.path];
      if (l.editing) out.push(`editor-hold: a refresh of "${st.path}" went out while an editor was open there`);
      if (dirtying(s, st.path).length === 0 && dueAtOnce(s, st.path).length === 0)
        out.push(`refresh-without-cause: a refresh of "${st.path}" went out with nothing to catch up on`);
      return out;
    }
    case "send": {
      const ops = st.ids.map((id) => find(id)!);
      const oldest = s.log.find((o) => o.outcome.tag === "queued" && !held(s, o));
      if (oldest && !ops.includes(oldest)) out.push(`head-of-line: a commit went out without op ${oldest.id}, the oldest eligible op`);
      if (s.closed) out.push(`sent-after-close: a commit with op ${ops[0].id} went out after the data source was disposed`);
      for (const o of ops)
        for (const n of s.log)
          if (n.op.kind === "insert" && n.outcome.tag !== "answered" && n !== o && atOrBelow(rowOf(o.op), rowOf(n.op)))
            out.push(`needs: op ${o.id} went out while insert ${n.id}, which it needs, is ${n.outcome.tag}`);
      // Ordered writes: a commit holds ops of one path, and no two ops
      // related by `after` share one, because a commit's ops may run in any
      // order.
      for (const o of ops) if (o.op.path !== st.path) out.push(`ordered-writes: op ${o.id} at "${o.op.path}" went in a commit to "${st.path}"`);
      for (const a of ops) for (const b of ops) if (after(a, b)) out.push(`ordered-writes: ops ${a.id} and ${b.id} conflict and share a commit`);
      return out;
    }
    case "land": {
      const l = s.levels[st.path];
      const o_ = l.out!;
      const f: Fetch = { rows: o_.served!.rows, epoch: o_.epoch, sentAt: o_.sentAt, servedAt: o_.served!.version };
      if (l.last && f.servedAt < l.last.servedAt) out.push(`monotonic-reads: ${st.path} landed an older server state`);
      for (const o of s.log)
        if (o.op.path === st.path && o.outcome.tag === "answered" && o.outcome.via === "server" && includedIn(o, f))
          if (o.appliedAt === null || o.appliedAt > f.servedAt)
            out.push(`included-sound: op ${o.id} counted as in a fetch served before it was applied`);
      return out;
    }
    case "drop": {
      // No silent loss: an op leaves the log only for a reason the design
      // names, and the reason holds.
      const x = find(st.id);
      if (!x) return [`unjustified-drop: a step drops op ${st.id}, which isn't in the log`];
      const y = st.by === null ? undefined : find(st.by);
      const tag = x.outcome.tag;
      const ok = ((): boolean => {
        switch (st.reason) {
          case "coalesced":
            return x.op.kind === "set" && tag === "queued";
          case "draftEdited": {
            const ins = insertOn(s, rowOf(x.op));
            return x.op.kind === "set" && tag === "refused" && !!ins && (ins.outcome.tag === "draft" || ins.outcome.tag === "refused");
          }
          case "replaced":
            return !!y && replaces(y, x);
          case "superseded":
            return !!y && y.outcome.tag === "answered" && y.id > x.id && covers(y.op, x.op);
          case "notNeeded":
            return tag === "answered" && !needed(s, x);
          case "keptServerValue":
          case "retried": {
            if (st.reason === "retried" && x.op.kind !== "remove") return false;
            const m = x.op.kind === "set" ? cellMark(s, x.op.path, x.op.key, x.op.c) : rowMark(s, x.op.path, x.op.key);
            return tag === "unknown" && m?.opId === x.id && (m.kind === "unconfirmed" || m.kind === "deleteUnconfirmed");
          }
          case "discarded":
          case "nothingToRemove":
            if (st.by === null) return x.op.kind === "insert" && tag !== "answered";
            return !!y && y.op.kind === "insert" && atOrBelow(rowOf(x.op), rowOf(y.op));
          case "disposed":
            return s.closed;
        }
      })();
      return ok ? [] : [`unjustified-drop: op ${x.id} (${tag}) left the log as ${st.reason}${st.by === null ? "" : ` by op ${st.by}`}, and that doesn't hold`];
    }
    case "outcome": {
      // An outcome changes only along the arrows of the design's diagram.
      // Answered means accepted: an op is refused only on a no, the
      // server's, or the grid's own for an op that needs a refused insert.
      const o = find(st.id);
      if (!o) return [`illegal-outcome: a step changes the outcome of op ${st.id}, which isn't in the log`];
      const from = o.outcome;
      const to = st.outcome;
      const ok = ((): boolean => {
        switch (to.tag) {
          case "answered":
            if (to.via === "server") return from.tag === "inFlight";
            if (st.rule === "resolve.applied") return from.tag === "unknown";
            return from.tag === "unknown" || (from.tag === "refused" && o.op.kind === "insert");
          case "unknown":
            if (st.rule === "resolve.unknown" || st.rule === "resolve.not-applied") return from.tag === "unknown";
            return from.tag === "inFlight";
          case "refused":
            if (to.by === "server") return from.tag === "inFlight" || (st.rule === "resolve.not-applied" && from.tag === "unknown");
            return (
              from.tag === "queued" &&
              s.log.some((n) => n !== o && n.op.kind === "insert" && n.outcome.tag === "refused" && atOrBelow(rowOf(o.op), rowOf(n.op)))
            );
          case "queued":
            return from.tag === "refused" && from.by === "local";
          default:
            return false;
        }
      })();
      return ok ? [] : [`illegal-outcome: op ${o.id} went from ${from.tag} to ${to.tag} under ${st.rule}`];
    }
    default:
      return out;
  }
}

// What the host was told over one plan, against the states before and after
// it. `saved` is told exactly of the ops the plan made answered. `failed` is
// told exactly of the ops whose asking mark is new (RULING 17).
export function checkTold(before: State, after: State, planned: Step[]): string[] {
  const out: string[] = [];
  const told = (event: "saved" | "failed"): number[] => planned.flatMap((st) => (st.step === "emit" && st.event === event ? [st.id] : []));
  const answered = planned.flatMap((st) => (st.step === "outcome" && st.outcome.tag === "answered" ? [st.id] : []));
  for (const id of answered) if (!told("saved").includes(id)) out.push(`host-saved: op ${id} became answered, and the host wasn't told`);
  for (const id of told("saved")) if (!answered.includes(id)) out.push(`host-saved: the host was told op ${id} was saved, and it didn't become answered`);
  const stood = (o: LoggedOp): boolean => {
    const was = before.log.find((x) => x.id === o.id);
    return !!was && asks(before, was) !== null;
  };
  const appeared = after.log.filter((o) => asks(after, o) !== null && !stood(o)).map((o) => o.id);
  for (const id of appeared) if (!told("failed").includes(id)) out.push(`host-failed: op ${id} got a mark that asks the user to act, and the host wasn't told`);
  for (const id of told("failed")) {
    if (appeared.includes(id)) continue;
    const o = after.log.find((x) => x.id === id);
    out.push(`host-failed: the host was told op ${id} failed, and its mark ${o && stood(o) ? "stood before this input" : "isn't there"}`);
  }
  if (before.closed && planned.some((st) => st.step === "emit")) out.push("host-told-after-close: the host was told of a write after the data source was disposed");
  return out;
}

// RULING 22: what the grid sends is what the user asked. A set the plan
// makes carries the user's latest ask for its cell, so a cell the user never
// wrote is never written over another client's value.
export function checkAsked(after: State, planned: Step[]): string[] {
  const out: string[] = [];
  for (const st of planned) {
    if (st.step !== "make") continue;
    const o = after.log.find((x) => x.id === st.id);
    if (!o || o.op.kind !== "set") continue;
    const i = after.intents[intentKey("cell", o.op.path, o.op.key, o.op.c)];
    if (i?.kind !== "cell" || i.v !== o.op.v)
      out.push(`unasked-write: the grid made a set of ${o.op.path}:${o.op.key}.${o.op.c} to ${o.op.v} (op ${o.id}, ${st.rule}), and the user's latest ask there is ${i?.kind === "cell" ? i.v : "none"}`);
  }
  return out;
}

// RULING 24: the promises the grid gave the host, read off one plan. A
// promise never says a write wasn't saved when the plan saved it, says saved
// only of an op the plan made answered, follows only an op that does the
// same thing as its own, and isn't dropped for an op that takes its op's
// place doing the same thing.
export function checkPromises(planned: Step[], before: State, after: State): string[] {
  const out: string[] = [];
  const answered = new Set(planned.flatMap((st) => (st.step === "outcome" && st.outcome.tag === "answered" ? [st.id] : [])));
  const opOf = (id: number): Op | undefined => (after.log.find((x) => x.id === id) ?? before.log.find((x) => x.id === id))?.op;
  for (const st of planned) {
    if (st.step !== "promise") continue;
    if (st.rule === "promise.dropped" && answered.has(st.id))
      out.push(`promise-denies-save: the promise of op ${st.id} settled as dropped (${st.reason}) in the plan that saved it`);
    if (st.rule === "promise.dropped") {
      const a = opOf(st.id);
      const drop = planned.find((x): x is Extract<Step, { step: "drop" }> => x.step === "drop" && x.id === st.id);
      const heir = drop?.by == null ? undefined : opOf(drop.by);
      if (a && heir && sameWork(a, heir))
        out.push(`promise-abandoned: the promise of op ${st.id} settled as dropped (${st.reason}), and op ${drop!.by}, which took its op's place, does its work`);
    }
    if (st.rule === "promise.saved" && !answered.has(st.id)) out.push(`promise-denies-save: the promise of op ${st.id} settled as saved, and the op wasn't answered`);
    if (st.rule === "promise.follows") {
      const a = opOf(st.id);
      const b = opOf(st.to!);
      if (!a || !b || !sameWork(a, b))
        out.push(`promise-wrong-op: the promise of op ${st.id} (${a?.kind}) follows op ${st.to} (${b?.kind}), which doesn't do the same thing`);
    }
  }
  return out;
}

// ------------------------------------------------------------------- step

// The server's and the network's side of an event, and the budgets. None of
// it is the grid's doing, so none of it is in the plan.
function world(s: State, ev: Event, scope: Scope, violations: string[]): void {
  const user = (): void => {
    if (s.budget.user <= 0) throw new Error("no user budget");
    s.budget.user--;
  };
  switch (ev.e) {
    case "edit":
    case "retry":
    case "keep":
    case "remove":
    case "removeBranch":
    case "save":
    case "discard":
    case "query":
    case "expand":
    case "collapse":
      user();
      return;
    case "newDraft":
      user();
      s.madeKeys.push(`${ev.path}:${ev.key}`);
      return;
    case "close":
    case "land":
    case "failFetch":
    case "due":
    case "editor":
    case "resolved":
      return;
    case "fetch":
      if (s.budget.fetch <= 0) throw new Error("no fetch budget");
      s.budget.fetch--;
      return;
    case "serve": {
      const out = s.levels[ev.path].out!;
      const footer = serverFooter(s, ev.path, out.hidden);
      out.served = { rows: serverRows(s, ev.path, out.hidden), version: s.server.version, ...(footer === undefined ? {} : { footer }) };
      return;
    }
    case "deliver": {
      const inCommit = (s.commit ?? []).find((r) => r.opId === ev.opId && r.state === "pending");
      const req = inCommit ?? s.late.find((r) => r.opId === ev.opId && r.state === "pending")!;
      if (inCommit) violations.push(...orderedWrites(s, ev.opId, inCommit.passed), ...branchOrder(s, ev.opId, inCommit.passed));
      const r = serverApply(s, req.op, ev.refuse, scope);
      req.state = r.applied ? "applied" : "refused";
      req.stored = r.stored;
      if (r.savedKey !== undefined) req.savedKey = r.savedKey;
      const restated = r.applied ? restatedNow(s, req.op.path) : undefined;
      if (restated) req.restated = restated;
      const o = s.log.find((x) => x.id === ev.opId);
      if (o && r.applied) o.appliedAt = s.server.version;
      if (!inCommit) s.late = s.late.filter((x) => x !== req);
      return;
    }
    case "answer":
      // A request the grid stops waiting for is still on its way.
      s.commit!.forEach((req, i) => {
        if (ev.results[i] === "unknown" && req.state === "pending") s.late.push(req);
      });
      return;
    case "lose":
      s.late = s.late.filter((r) => r.opId !== ev.opId);
      return;
    case "other":
      if (s.budget.other <= 0) throw new Error("no other budget");
      s.budget.other--;
      s.server.rows[ev.path][ev.key] = { ...s.server.rows[ev.path][ev.key], [ev.c ?? "x"]: ev.v };
      s.server.version++;
      return;
  }
}

export type StepResult = { s: State; violations: string[]; plan: Step[] };

// One event: the world's side of it, then the grid's plan for it, carried
// out one step at a time, each step checked against the state it changes.
export function step(prev: State, ev: Event, scope: Scope): StepResult {
  const s = clone(prev);
  const violations: string[] = [];
  world(s, ev, scope, violations);
  const steps = plan(s, ev, scope);
  for (const st of steps) {
    violations.push(...checkStep(s, st));
    apply(s, st);
  }
  violations.push(...checkTold(prev, s, steps), ...checkAsked(s, steps), ...checkPromises(steps, prev, s));
  markReached(s);
  return { s, violations, plan: steps };
}

// Ordered writes, checked when a commit's request reaches the server. An op
// may go ahead of a held op it covers. RULING 12: that is judged when the
// commit is sent. In a tree level a fetch can confirm an unknown draft while
// a remove of a row above it is out, because the two share a path. The op
// that was held is then free, and it waits for the remove's answer.
function orderedWrites(s: State, opId: number, passed: number[]): string[] {
  const b = s.log.find((o) => o.id === opId);
  if (!b) return [];
  const out: string[] = [];
  for (const a of s.log) {
    if (a === b || !after(a, b)) continue;
    if (a.outcome.tag === "queued" && !(held(s, a) && covers(b.op, a.op)) && !passed.includes(a.id))
      out.push(`ordered-writes: op ${b.id} reached the server before op ${a.id}, which it must follow`);
    if (a.outcome.tag === "inFlight" && (s.commit ?? []).some((r) => r.opId === a.id && r.state === "pending"))
      out.push(`ordered-writes: ops ${a.id} and ${b.id} conflict and went in one commit`);
  }
  return out;
}

// RULING 12, checked when a remove reaches the server: in a delete of
// several rows, no row's remove goes before the remove of a row below it.
function branchOrder(s: State, opId: number, passed: number[]): string[] {
  const b = s.log.find((o) => o.id === opId);
  if (!b || b.batch === null) return [];
  const out: string[] = [];
  for (const a of s.log) {
    if (a === b || a.batch !== b.batch || !atOrBelow(rowOf(a.op), rowOf(b.op))) continue;
    const waiting = a.outcome.tag === "queued" && !held(s, a) && !passed.includes(a.id);
    const out_ = a.outcome.tag === "inFlight" && (s.commit ?? []).some((r) => r.opId === a.id && r.state === "pending");
    if (waiting || out_)
      out.push(`branch-order: the remove of ${b.op.path}:${b.op.key} reached the server before the remove of ${a.op.path}:${a.op.key}, a row below it in the same delete`);
  }
  return out;
}

// ------------------------------------------------------------ the world

// Every event possible in a state, within the scope's budgets. The user acts
// only on rows the grid shows.
export function enabled(s: State, scope: Scope): Event[] {
  const out: Event[] = [];
  const cols: Col[] = scope.columns ?? ["x"];
  const user = s.budget.user > 0;
  // The host closes the grid at any moment, whatever is unsaved.
  if (scope.allow.close && !s.closed) out.push({ e: "close" });
  for (const path of Object.keys(s.levels).sort()) {
    const l = s.levels[path];
    if (!l.live) continue;
    const rows = displayed(s, path);
    if (user && rows) {
      for (const key of Object.keys(rows).sort()) {
        const r = rows[key];
        for (const c of cols) for (const v of scope.values) if (v !== r.cells[c]) out.push(c === "x" ? { e: "edit", path, key, v } : { e: "edit", path, key, v, c });
        const promise = scope.promises ? ({ promise: true } as const) : {};
        if (scope.allow.remove) out.push({ e: "remove", path, key, ...promise });
        if (scope.allow.remove && Object.keys(rows).some((k) => upOf(s, path, k).includes(key))) out.push({ e: "removeBranch", path, key, ...promise });
        if (r.kind === "draft" || r.kind === "rejectedDraft" || r.kind === "maybeSaved") {
          out.push({ e: "save", path, key, ...promise });
          out.push({ e: "discard", path, key });
        }
        const child = childPath(path, key);
        if (scope.allow.expand && !isDraftKind(r.kind) && s.levels[child] && !s.levels[child].live) out.push({ e: "expand", path: child });
        if (scope.allow.retryKeep) {
          for (const c of cols) {
            const cm = cellMark(s, path, key, c);
            if (cm?.kind === "unconfirmed") out.push({ e: "retry", opId: cm.opId }, { e: "keep", opId: cm.opId });
          }
          const rm = rowMark(s, path, key);
          if (rm?.kind === "deleteUnconfirmed") out.push({ e: "retry", opId: rm.opId }, { e: "keep", opId: rm.opId });
        }
      }
      for (const key of scope.drafts[path] ?? []) {
        if (s.madeKeys.includes(`${path}:${key}`)) continue;
        // RULING 12: a child is added only under a saved row.
        const above = s.tree[path]?.[key];
        if (above !== undefined && (!rows[above] || isDraftKind(rows[above].kind))) continue;
        out.push({ e: "newDraft", path, key });
      }
      if (scope.allow.query && scope.filters[path] !== undefined) out.push({ e: "query", path });
      if (scope.allow.expand && path !== "") out.push({ e: "collapse", path });
    }
    if (s.budget.fetch > 0) out.push({ e: "fetch", path });
    if (l.out && !l.out.served) out.push({ e: "serve", path });
    if (l.out && l.out.served) out.push({ e: "land", path });
  }
  for (const path of Object.keys(s.levels).sort()) {
    const l = s.levels[path];
    if (!l.live || s.closed) continue;
    if (scope.allow.failFetch && l.out) out.push({ e: "failFetch", path });
    if (scope.allow.editor && user) out.push({ e: "editor", path, open: !l.editing });
    if (scope.allow.refresh) {
      if (dueAtOnce(s, path).length > 0) out.push({ e: "due", path, why: "atOnce" });
      if (dirtying(s, path).length > 0) out.push({ e: "due", path, why: "quiet" }, { e: "due", path, why: "maxWait" });
    }
  }
  const resolving = s.log.filter((o) => o.outcome.tag === "unknown" && o.outcome.resolving === "out");
  if (resolving.length > 0) {
    out.push({ e: "resolved", results: resolving.map((o) => ({ opId: o.id, r: resolutionOf(s, o.id) })) });
    out.push({ e: "resolved", results: resolving.map((o) => ({ opId: o.id, r: "stillUnknown" as const })) });
  }
  for (const r of [...(s.commit ?? []), ...s.late]) {
    if (r.state !== "pending") continue;
    out.push({ e: "deliver", opId: r.opId, refuse: false });
    if (scope.allow.refuseValid) out.push({ e: "deliver", opId: r.opId, refuse: true });
  }
  if (s.commit) for (const results of answerChoices(s, scope)) out.push({ e: "answer", results });
  if (scope.allow.lose) for (const r of s.late) if (r.state === "pending") out.push({ e: "lose", opId: r.opId });
  if (s.budget.other > 0)
    for (const [path, rows] of Object.entries(s.server.rows).sort())
      for (const key of Object.keys(rows).sort()) for (const c of cols) out.push(c === "x" ? { e: "other", path, key, v: 9 } : { e: "other", path, key, v: 9, c });
  return out;
}

// What the host's resolveUnknown finds for an op: whether the server
// applied its request, or can't tell while the request may still arrive.
export function resolutionOf(s: State, opId: number): "applied" | "notApplied" | "stillUnknown" {
  if (s.late.some((r) => r.opId === opId && r.state === "pending")) return "stillUnknown";
  const o = s.log.find((x) => x.id === opId);
  return o && o.appliedAt !== null ? "applied" : "notApplied";
}

// What each request's answer may be, given what the server did with it.
function answerChoices(s: State, scope: Scope): Result[][] {
  const per = s.commit!.map((r): Result[] => {
    if (r.state === "pending") return ["unknown"]; // a timeout; the request may still arrive
    if (r.state === "refused") return ["refused", "unknown"];
    const thrown: Result[] = scope.allow.thrown && r.op.kind === "insert" ? ["thrown"] : [];
    const restates = scope.allow.restate && (r.op.kind !== "remove" || scope.derived === true);
    return [...(restates ? ["ok", "okValue", "unknown"] : ["ok", "unknown"]), ...thrown] as Result[];
  });
  return per.reduce<Result[][]>((acc, choices) => acc.flatMap((a) => choices.map((c) => [...a, c])), [[]]);
}
