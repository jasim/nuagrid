// The fake REST server's store and its ledger (`source=rest`): what the
// server holds, and every call it received or change made to it, in order.
// Pure (no grid, no DOM, no timers). src/sources/rest.ts owns the transport
// (when calls are taken in, latency, fault draws, the wire answers); this
// module owns the truth: it is the only one that changes stored rows and
// ledger entries, for the grid's calls and for out-of-band changes alike.
// scripts/server-store-check.mts exercises it under Node.
//
// Levels. A level is keyed by its ancestors' `level:rowKey` and its own
// name, joined with "/" (`items`, `items:r-3/lines`, `items:r-3/lines:r-3-1/notes`).
// `levelKeyOf` is the one place that builds a key, and `levelKeyBelow` the
// one place that reads one (which levels lie below a level, or below one of
// its rows); nothing else parses a key. A tree level (`parentKeyField`)
// holds all its rows in one list and links them by that column.
//
// Tiers. Out-of-band changes name a row by tier and index, so a fixed
// argument means something on every seed and shape: tier 0 is a top row of
// the root level, tier k a row k steps below one (a child level's row for
// `nested`, a tree row at depth k for the tree shapes). Rows are listed per
// tier in store order, parents before their children, and only data rows
// (no `kind`) are targets.
//
// The ledger. One counter (`tick`) numbers every arrival and every answer,
// so arrivals and answers order against each other. An entry is created
// when a call arrives (`arrival`), stamped when the store takes it in
// (`applied`: a fetch read its rows, a write, insert or delete was tried),
// and closed when its answer is handed back (`answer`, `outcome`); an
// injected fault is noted when it takes effect (`faults`). The transport
// (rest.ts) decides when a call is taken in and which faults fire; the
// store only records them. Out-of-band changes arrive, are taken in and
// are answered at once. The last `LEDGER_SIZE` entries are kept; per level, a
// summary that never drops (fetch count, latest fetch, latest answered
// fetch, latest out-of-band change) is kept beside them.

export type StoredNode = {
  rowKey: string;
  levelName: string;
  kind?: string;
  columns: Record<string, unknown>;
  children?: Record<string, StoredNode[]>;
};

export type StoreShape = {
  readonly rootLevel: string;
  /** Child level names per level (nested shapes). */
  readonly childLevels: Readonly<Record<string, readonly string[]>>;
  /** The parent-key column of each tree level. */
  readonly parentKeyField: Readonly<Record<string, string | undefined>>;
};

/** One ancestor of a level: the ancestor row's level and key. */
export type LevelLink = { levelName: string; rowKey: string };

/** What a ledger entry is: a call from the grid, or a change made out of band. */
export type LedgerKind = "fetch" | "write" | "insert" | "delete";

/**
 * How an entry ended. `pending` until answered. `stored`: the server applied
 * it (a fetch: answered with rows). `refused`: answered with an error;
 * `applied` says whether it was taken in first (the transport decides).
 * `dropped`: answered as saved without being applied. `no-row`: the row it
 * names, or for an insert the parent row it goes under, is not stored (a
 * write, insert or delete answered as done).
 */
export type LedgerOutcome = "pending" | "stored" | "refused" | "dropped" | "no-row";

export type LedgerEntry = {
  /** Which server instance (a remount builds a new one), from 1. */
  gen: number;
  /** The tick the call arrived at; unique per server, so it also names the entry. */
  arrival: number;
  /**
   * The clock's value when the store took the call in: after every arrival
   * and answer numbered up to this tick and before any later one. A fetch
   * read its rows then; a write, insert or delete was tried then (`outcome`
   * says what came of it, once answered). Null while not taken in. The
   * transport (rest.ts) decides when a call is taken in.
   */
  applied: number | null;
  /** The tick its answer was handed back at; null while pending. */
  answer: number | null;
  origin: "grid" | "outside";
  kind: LedgerKind;
  levelKey: string;
  /** The row written, inserted or deleted; null for a fetch. */
  rowKey: string | null;
  /** The column written; null for other kinds. */
  colId: string | null;
  /** A write: the value; an insert: the stored columns; a fetch: its query; a delete: null. */
  value: unknown;
  outcome: LedgerOutcome;
  /**
   * The injected faults that took effect on this call, in that order, as
   * named by the transport (rest.ts); empty when none did. A fault can be
   * noted while the call is still pending.
   */
  faults: string[];
  /** A fetch: the row keys it answered with, in order (null until answered). A delete: the keys removed. */
  keys: string[] | null;
};

export type LevelSummary = {
  /** Fetches of the level that arrived. */
  fetches: number;
  /**
   * The latest fetch to arrive: its arrival, answer and outcome, and
   * `whole`: it was answered with every row the level stores (no filter,
   * not cut to a page). Null before any fetch.
   */
  lastFetch: { arrival: number; answer: number | null; outcome: LedgerOutcome; whole: boolean } | null;
  /** The arrival tick of the latest fetch answered with rows; null before any. */
  lastAnsweredArrival: number | null;
  /** The tick of the latest out-of-band change to the level's rows; 0 when none. */
  lastOutside: number;
};

/**
 * A row named by tier and index, or by key. `{ under }` names a row by key
 * too, and only for an insert: the new row goes under it, not beside it.
 */
export type OutsideTarget = { tier: number; index: number } | { rowKey: string } | { under: string };

export type OutsideResult =
  | {
      ok: true;
      kind: LedgerKind;
      arrival: number;
      levelKey: string;
      rowKey: string;
      colId?: string;
      before?: unknown;
      value?: unknown;
      /** A delete: every key removed (the row, and a tree row's descendants). */
      removed?: string[];
    }
  | { ok: false; kind: LedgerKind; reason: string };

/**
 * A stored row as the server view hands it out. `parentKey`: on a tree
 * level, the row's parent-key column (null for a top row); null elsewhere.
 */
export type StoredRow = { rowKey: string; kind: string | null; parentKey: string | null; columns: Record<string, unknown> };

/**
 * How a call ended, handed to `answer`: the outcome, a fetch's answered
 * keys or a delete's removed keys, and for a fetch `whole` (answered with
 * every row the level stores: no filter, not cut to a page).
 */
export type Verdict = {
  outcome: LedgerOutcome;
  keys?: readonly string[] | null;
  whole?: boolean;
  /** A write: the value as stored, after the server's normalisation (`normalize`). */
  value?: unknown;
};

export const LEDGER_SIZE = 500;
/** The cell changes and inserts kept for lagging reads. */
export const JOURNAL_SIZE = 2000;

/**
 * How a store behaves beyond plain storage (server modes, README "Server
 * modes"): `normalize` stores strings trimmed with runs of blanks collapsed
 * and numbers rounded to integers, `derived` keeps each parent's `qty` equal
 * to the sum of its children's and answers each level's footer total (a
 * parent whose last child is gone keeps the value it last computed; a set of
 * the derived column is overridden).
 */
export type StoreOptions = { normalize?: boolean; derived?: boolean };

/** The column the `derived` mode computes, and the footer row's key. */
export const DERIVED_COLUMN = "qty";
export const FOOTER_KEY = "total";

/** One change a lagging read can leave out: a cell written, or a row inserted. */
export type Change = {
  /** The clock's value when the store took the change in. */
  tick: number;
  origin: "grid" | "outside";
  kind: "set" | "insert";
  levelKey: string;
  rowKey: string;
  colId: string | null;
  /** A set: the cell's value before and after. */
  before: unknown;
  after: unknown;
};

/**
 * A read that trails the store: it leaves out the changes taken in during
 * the last `ticks` ticks of the clock. With `own: "visible"` a grid's own
 * changes are never left out (a replica that has its writes: read-your-
 * writes, and reads never go back), otherwise they are, as any other.
 */
export type ReadLag = { ticks: number; own: "visible" | "hidden" };

/** A value as `normalize` stores it. */
export function normalized(value: unknown): unknown {
  if (typeof value === "string") return value.trim().replace(/\s+/g, " ");
  if (typeof value === "number" && isFinite(value)) return Math.round(value);
  return value;
}

/** The server's key for a level: its ancestors' `level:rowKey`, then its name, joined with "/". */
export function levelKeyOf(ancestors: readonly LevelLink[], levelName: string): string {
  return [...ancestors.map((a) => `${a.levelName}:${a.rowKey}`), levelName].join("/");
}

/**
 * Whether the level `key` lies below the level `ancestorKey` (a level of one
 * of its rows, at any depth); with `rowKey`, below that row of it. Like
 * `levelKeyOf`, it relies on row keys holding neither ":" nor "/" (the
 * fixture's never do).
 */
export function levelKeyBelow(key: string, ancestorKey: string, rowKey?: string): boolean {
  return key.startsWith(rowKey === undefined ? ancestorKey + ":" : ancestorKey + ":" + rowKey + "/");
}

/**
 * The level a level's parent row lives in, and that row's key; null for a
 * root level. Like `levelKeyBelow`, the one other place that reads a key.
 */
export function levelKeyAbove(key: string): { levelKey: string; rowKey: string } | null {
  const parts = key.split("/");
  if (parts.length < 2) return null;
  const parent = parts[parts.length - 2]!;
  const colon = parent.indexOf(":");
  return { levelKey: [...parts.slice(0, -2), parent.slice(0, colon)].join("/"), rowKey: parent.slice(colon + 1) };
}

type Placed = { node: StoredNode; list: StoredNode[]; levelKey: string; levelName: string; chain: LevelLink[]; tier: number };

function copy<T>(value: T): T {
  try {
    return value === undefined ? (null as T) : (JSON.parse(JSON.stringify(value)) as T);
  } catch {
    return null as T;
  }
}

function isJsonScalar(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && isFinite(value));
}

export function createServerStore(root: StoredNode[], shape: StoreShape, gen: number, options: StoreOptions = {}) {
  let tick = 0;
  let peerCount = 0;
  const journal: Change[] = [];
  const normalizing = options.normalize === true;
  const deriving = options.derived === true;

  /** Keeps a change for lagging reads. */
  function note(change: Omit<Change, "tick">): void {
    journal.push({ ...change, tick });
    if (journal.length > JOURNAL_SIZE) journal.shift();
  }

  const store = (value: unknown): unknown => (normalizing ? normalized(value) : value);

  /** The data rows of a list. */
  const dataRows = (list: readonly StoredNode[]): StoredNode[] => list.filter((n) => n.kind === undefined);

  const numberOf = (value: unknown): number => (typeof value === "number" && isFinite(value) ? value : 0);

  /**
   * `derived`: every row with child rows holds the sum of its children's
   * `DERIVED_COLUMN` there, children first. Run after every change.
   */
  function derive(): void {
    if (!deriving) return;
    const walk = (list: StoredNode[], levelName: string): void => {
      for (const node of list) {
        for (const childLevel of shape.childLevels[levelName] ?? []) {
          const children = node.children?.[childLevel] ?? [];
          walk(children, childLevel);
          const rows = dataRows(children);
          if (rows.length > 0) node.columns[DERIVED_COLUMN] = rows.reduce((sum, c) => sum + numberOf(c.columns[DERIVED_COLUMN]), 0);
        }
      }
    };
    walk(root, shape.rootLevel);
  }
  derive();
  let dropped = 0;
  let outsideCount = 0;
  const entries: LedgerEntry[] = [];
  const summaries = new Map<string, LevelSummary>();

  /** A level's summary, created when something is recorded for it. */
  function summary(levelKey: string): LevelSummary {
    let s = summaries.get(levelKey);
    if (!s) {
      s = { fetches: 0, lastFetch: null, lastAnsweredArrival: null, lastOutside: 0 };
      summaries.set(levelKey, s);
    }
    return s;
  }

  /** Records an arrival; returns the open entry. */
  function arrive(e: Omit<LedgerEntry, "gen" | "arrival" | "applied" | "answer" | "outcome" | "faults" | "keys">): LedgerEntry {
    const entry: LedgerEntry = { ...e, value: copy(e.value), gen, arrival: ++tick, applied: null, answer: null, outcome: "pending", faults: [], keys: null };
    entries.push(entry);
    if (entries.length > LEDGER_SIZE) {
      entries.shift();
      dropped++;
    }
    if (entry.kind === "fetch") {
      const s = summary(entry.levelKey);
      s.fetches++;
      s.lastFetch = { arrival: entry.arrival, answer: null, outcome: "pending", whole: false };
    }
    return entry;
  }

  /** Appends an injected fault to an entry, when it takes effect. */
  function noteFault(entry: LedgerEntry, fault: string): void {
    entry.faults.push(fault);
  }

  /** Closes an entry when its answer is handed back. */
  function answer(entry: LedgerEntry, verdict: Verdict): void {
    const outcome = verdict.outcome;
    entry.answer = ++tick;
    entry.outcome = outcome;
    entry.keys = verdict.keys ? verdict.keys.slice() : null;
    if (entry.kind === "fetch") {
      const s = summary(entry.levelKey);
      if (s.lastFetch && s.lastFetch.arrival === entry.arrival) {
        s.lastFetch = { arrival: entry.arrival, answer: entry.answer, outcome, whole: verdict.whole === true };
      }
      if (outcome === "stored" && (s.lastAnsweredArrival === null || entry.arrival > s.lastAnsweredArrival)) {
        s.lastAnsweredArrival = entry.arrival;
      }
    }
  }

  /**
   * The list a level's rows live in; null when the key names no level whose
   * ancestor rows are all stored. With `create`, a missing child list under
   * a stored row is attached (for an insert); without, it reads as empty.
   * Walks down only the rows whose key the target key starts with.
   */
  function listAt(levelKey: string, create: boolean): StoredNode[] | null {
    const walk = (list: StoredNode[], chain: LevelLink[], levelName: string): StoredNode[] | null => {
      if (levelKeyOf(chain, levelName) === levelKey) return list;
      for (const node of list) {
        for (const childLevel of shape.childLevels[levelName] ?? []) {
          const childChain = [...chain, { levelName, rowKey: node.rowKey }];
          const childKey = levelKeyOf(childChain, childLevel);
          if (levelKey !== childKey && !levelKeyBelow(levelKey, childKey)) continue;
          const childList = create ? ((node.children ??= {})[childLevel] ??= []) : (node.children?.[childLevel] ?? []);
          return walk(childList, childChain, childLevel);
        }
      }
      return null;
    };
    return walk(root, [], shape.rootLevel);
  }

  /** Every data row with its list, level and tier, in store order (parents first). */
  function placed(): Placed[] {
    const out: Placed[] = [];
    const walk = (list: StoredNode[], chain: LevelLink[], levelName: string, tierBase: number) => {
      const levelKey = levelKeyOf(chain, levelName);
      const parentField = shape.parentKeyField[levelName];
      const depth = new Map<string, number>();
      if (parentField) {
        const byKey = new Map(list.map((n) => [n.rowKey, n]));
        const depthOf = (n: StoredNode, guard: number): number => {
          const known = depth.get(n.rowKey);
          if (known !== undefined) return known;
          const parentKey = n.columns[parentField];
          const parent = typeof parentKey === "string" ? byKey.get(parentKey) : undefined;
          const d = parent && guard < list.length ? depthOf(parent, guard + 1) + 1 : 0;
          depth.set(n.rowKey, d);
          return d;
        };
        for (const n of list) depthOf(n, 0);
      }
      for (const node of list) {
        const tier = tierBase + (depth.get(node.rowKey) ?? 0);
        if (node.kind === undefined) out.push({ node, list, levelKey, levelName, chain, tier });
        for (const childLevel of shape.childLevels[levelName] ?? []) {
          walk(node.children?.[childLevel] ?? [], [...chain, { levelName, rowKey: node.rowKey }], childLevel, tier + 1);
        }
      }
    };
    walk(root, [], shape.rootLevel, 0);
    return out;
  }

  function resolve(target: OutsideTarget): Placed | string {
    if (!target || typeof target !== "object") return "no target";
    if ("under" in target) return "an under target only inserts";
    const all = placed();
    if ("rowKey" in target) {
      return all.find((p) => p.node.rowKey === String(target.rowKey)) ?? "no such row";
    }
    const tier = Math.trunc(Number(target.tier));
    const index = Math.trunc(Number(target.index));
    if (!isFinite(tier) || !isFinite(index) || tier < 0 || index < 0) return "bad target";
    const rows = all.filter((p) => p.tier === tier);
    if (rows.length === 0) return "no rows at tier " + tier;
    return rows[index % rows.length]!;
  }

  /** A tree row's descendants in its list (not the row itself). */
  function descendants(p: Placed): string[] {
    const field = shape.parentKeyField[p.levelName];
    if (!field) return [];
    const out: string[] = [];
    const frontier = [p.node.rowKey];
    while (frontier.length > 0) {
      const key = frontier.pop()!;
      for (const n of p.list) {
        if (n.columns[field] === key && out.indexOf(n.rowKey) < 0 && n.rowKey !== p.node.rowKey) {
          out.push(n.rowKey);
          frontier.push(n.rowKey);
        }
      }
    }
    return out;
  }

  function outside(kind: LedgerKind, levelKey: string, rowKey: string, colId: string | null, value: unknown, keys: string[] | null): LedgerEntry {
    const entry = arrive({ origin: "outside", kind, levelKey, rowKey, colId, value });
    entry.applied = tick;
    answer(entry, { outcome: "stored", keys });
    summary(levelKey).lastOutside = entry.answer!;
    return entry;
  }

  /** Stores an out-of-band row at `at` in `list`; its columns copy `template`, with `id` and `name` set. */
  function insertOutside(
    list: StoredNode[],
    at: number,
    levelName: string,
    levelKey: string,
    template: StoredNode | undefined,
    parentKey: string | null,
    named?: { rowKey: string; name: string },
  ): OutsideResult {
    const n = named ? 0 : ++outsideCount;
    const rowKey = named ? named.rowKey : `x-${n}`;
    const columns: Record<string, unknown> = { ...(template ? copy(template.columns) : {}), id: rowKey, name: named ? named.name : `outside row ${n}` };
    const field = shape.parentKeyField[levelName];
    if (field) columns[field] = parentKey;
    list.splice(at, 0, { rowKey, levelName, columns, children: {} });
    derive();
    const e = outside("insert", levelKey, rowKey, null, columns, null);
    note({ origin: "outside", kind: "insert", levelKey, rowKey, colId: null, before: null, after: null });
    return { ok: true, kind: "insert", arrival: e.arrival, levelKey, rowKey, value: copy(columns) };
  }

  /** Whether a row with this key is stored at any level. */
  const keyTaken = (rowKey: string): boolean => placed().some((p) => p.node.rowKey === rowKey);

  /** The key the second client's next insert takes: `d2-N`, the first N not stored. */
  function nextPeerKey(): string {
    let n = peerCount + 1;
    while (keyTaken(`d2-${n}`)) n++;
    return `d2-${n}`;
  }

  /** A top row of the root level at position `index` modulo (rows + 1). */
  function insertTop(index: number): OutsideResult {
    if (!isFinite(index) || index < 0) return { ok: false, kind: "insert", reason: "bad target" };
    const at = Math.trunc(index) % (root.length + 1);
    return insertOutside(root, at, shape.rootLevel, levelKeyOf([], shape.rootLevel), root.find((n) => n.kind === undefined), null);
  }

  /** Right after `p`, under the same parent. */
  function insertBeside(p: Placed): OutsideResult {
    const field = shape.parentKeyField[p.levelName];
    const parentKey = field && typeof p.node.columns[field] === "string" ? (p.node.columns[field] as string) : null;
    return insertOutside(p.list, p.list.indexOf(p.node) + 1, p.levelName, p.levelKey, p.node, parentKey);
  }

  /** The first child of `p`: right after it in a tree, else the first row of its first child level. */
  function insertUnder(p: Placed): OutsideResult {
    if (shape.parentKeyField[p.levelName]) {
      return insertOutside(p.list, p.list.indexOf(p.node) + 1, p.levelName, p.levelKey, p.node, p.node.rowKey);
    }
    const childLevel = (shape.childLevels[p.levelName] ?? [])[0];
    if (!childLevel) return { ok: false, kind: "insert", reason: "no child level under " + p.levelName };
    const list = ((p.node.children ??= {})[childLevel] ??= []);
    const template = list.find((n) => n.kind === undefined) ?? placed().find((q) => q.levelName === childLevel)?.node ?? p.node;
    return insertOutside(list, 0, childLevel, levelKeyOf([...p.chain, { levelName: p.levelName, rowKey: p.node.rowKey }], childLevel), template, null);
  }

  return {
    gen,
    root,
    arrive,
    answer,

    /** Records an injected fault when it takes effect on a call; the only writer of `faults`. */
    noteFault,

    // The grid's calls. Each takes the call into the store (stamping
    // `applied`) and returns its verdict; the transport closes the entry
    // with `answer` when it hands the answer back. The store changes in the
    // order calls are taken in; the transport (rest.ts) decides when.

    /** A fetch reads its level's rows (do not change them); empty when an ancestor row is not stored. */
    readLevel(entry: LedgerEntry, lag?: ReadLag): readonly StoredNode[] {
      entry.applied = tick;
      const list = listAt(entry.levelKey, false) ?? [];
      if (!lag) return list;
      // A trailing read: each cell takes the value of its latest change the
      // read can see (or its first known value), and rows inserted too
      // lately are left out. Deletes are not trailed.
      const since = tick - lag.ticks;
      const hidden = (c: Change): boolean => c.tick > since && (lag.own === "hidden" || c.origin === "outside");
      const cells = new Map<string, { colId: string; rowKey: string; value: unknown; trailing: boolean }>();
      const unseen = new Set<string>();
      for (const c of journal) {
        if (c.levelKey !== entry.levelKey) continue;
        if (c.kind === "insert") {
          if (hidden(c)) unseen.add(c.rowKey);
          continue;
        }
        const key = c.rowKey + "\n" + c.colId;
        const cell = cells.get(key) ?? { colId: c.colId!, rowKey: c.rowKey, value: c.before, trailing: false };
        if (hidden(c)) cell.trailing = true;
        else cell.value = c.after;
        cells.set(key, cell);
      }
      const byRow = new Map<string, Array<{ colId: string; value: unknown }>>();
      for (const cell of cells.values()) {
        if (!cell.trailing) continue;
        const list = byRow.get(cell.rowKey) ?? [];
        list.push({ colId: cell.colId, value: cell.value });
        byRow.set(cell.rowKey, list);
      }
      return list
        .filter((n) => !unseen.has(n.rowKey))
        .map((n) => {
          const back = byRow.get(n.rowKey);
          return back ? { ...n, columns: { ...n.columns, ...Object.fromEntries(back.map((b) => [b.colId, copy(b.value)])) } } : n;
        });
    },

    /**
     * Reads the footer total of a level (`derived`): the sum of its stored
     * data rows' `DERIVED_COLUMN`. Null when the level is not stored.
     */
    footer(levelKey: string): { rowKey: string; columns: Record<string, unknown> } | null {
      const list = listAt(levelKey, false);
      if (!list) return null;
      return { rowKey: FOOTER_KEY, columns: { name: FOOTER_KEY, [DERIVED_COLUMN]: dataRows(list).reduce((sum, n) => sum + numberOf(n.columns[DERIVED_COLUMN]), 0) } };
    },

    /**
     * The values a level's parent row holds for the derived column (what an
     * answer restates as `parentValues`); null for the root level, or when
     * the parent row is not stored.
     */
    parentValues(levelKey: string): Record<string, unknown> | null {
      const above = levelKeyAbove(levelKey);
      if (!above) return null;
      const parent = listAt(above.levelKey, false)?.find((n) => n.rowKey === above.rowKey);
      return parent ? { [DERIVED_COLUMN]: copy(parent.columns[DERIVED_COLUMN]) } : null;
    },

    /**
     * Applies a grid write: `no-row` when the row is not stored, `dropped`
     * when the transport names a fault that drops it (`droppedBy`, noted in
     * `faults`), else `stored`, with `value` the value as stored (after
     * `normalize`; with `derived`, the column's computed value). With
     * `recreate`, a row that is not stored is stored again with this one
     * cell set, the way a server that upserts on a set would (noted as the
     * fault `recreate`), and the row's other cells copy the level's first
     * data row; it is `no-row` when the level itself is not stored.
     */
    applyGridWrite(entry: LedgerEntry, value: unknown, droppedBy: string | null, recreate = false): Verdict {
      entry.applied = tick;
      const list = listAt(entry.levelKey, false);
      let node = list?.find((candidate) => candidate.rowKey === entry.rowKey);
      let recreated = false;
      if (!node && recreate && list) {
        const template = dataRows(list)[0];
        node = { rowKey: String(entry.rowKey), levelName: template?.levelName ?? shape.rootLevel, columns: { ...(template ? copy(template.columns) : {}), id: entry.rowKey }, children: {} };
        recreated = true;
      }
      if (!node) return { outcome: "no-row" };
      if (droppedBy !== null) {
        noteFault(entry, droppedBy);
        return { outcome: "dropped" };
      }
      const col = entry.colId!;
      const stored = store(value);
      const before = copy(node.columns[col]);
      node.columns[col] = stored;
      if (recreated) {
        list!.push(node);
        noteFault(entry, "recreate");
        note({ origin: "grid", kind: "insert", levelKey: entry.levelKey, rowKey: node.rowKey, colId: null, before: null, after: null });
      } else {
        note({ origin: "grid", kind: "set", levelKey: entry.levelKey, rowKey: node.rowKey, colId: col, before, after: copy(stored) });
      }
      derive();
      return { outcome: "stored", value: copy(node.columns[col]) };
    },

    /**
     * Applies a grid insert; `stored` is the row as stored (`id` set to its
     * key, src/dataset.ts). When an ancestor row is gone the row is not
     * stored and the verdict is `no-row`; the row is still returned, since
     * the server answers the insert as done. `dropped` when the transport
     * names a fault that drops it (`droppedBy`, noted in `faults`).
     */
    applyGridInsert(
      entry: LedgerEntry,
      levelName: string,
      node: { rowKey: string; columns: Record<string, unknown> },
      atIndex: number | undefined,
      droppedBy: string | null,
    ): { stored: StoredNode; verdict: Verdict } {
      entry.applied = tick;
      const columns: Record<string, unknown> = {};
      for (const [colId, value] of Object.entries(node.columns)) columns[colId] = store(value);
      const stored: StoredNode = { rowKey: node.rowKey, levelName, columns: { ...columns, id: node.rowKey }, children: {} };
      const list = listAt(entry.levelKey, true);
      if (!list) return { stored, verdict: { outcome: "no-row" } };
      if (droppedBy !== null) {
        noteFault(entry, droppedBy);
        return { stored, verdict: { outcome: "dropped" } };
      }
      const at = atIndex === undefined ? list.length : Math.max(0, Math.min(atIndex, list.length));
      list.splice(at, 0, stored);
      note({ origin: "grid", kind: "insert", levelKey: entry.levelKey, rowKey: stored.rowKey, colId: null, before: null, after: null });
      derive();
      entry.value = copy(stored.columns);
      return { stored, verdict: { outcome: "stored" } };
    },

    /**
     * Applies a grid delete. It removes the one row (with its child lists);
     * a tree row's descendants stay stored. That is today's choice for the
     * grid's own deletes, unlike `outsideDelete`.
     */
    applyGridDelete(entry: LedgerEntry): Verdict {
      entry.applied = tick;
      const list = listAt(entry.levelKey, false);
      const index = list ? list.findIndex((candidate) => candidate.rowKey === entry.rowKey) : -1;
      if (!list || index < 0) return { outcome: "no-row" };
      list.splice(index, 1);
      derive();
      return { outcome: "stored", keys: [String(entry.rowKey)] };
    },

    rows(levelKey: string): StoredRow[] | null {
      const list = listAt(levelKey, false);
      if (!list) return null;
      return list.map((n) => {
        const field = shape.parentKeyField[n.levelName];
        const parent = field ? n.columns[field] : null;
        return {
          rowKey: n.rowKey,
          kind: n.kind ?? null,
          parentKey: parent === null || parent === undefined ? null : String(parent),
          columns: copy(n.columns),
        };
      });
    },
    tick: () => tick,
    ledger(since: number): LedgerEntry[] {
      return entries.filter((e) => e.arrival > since || (e.answer !== null && e.answer > since)).map((e) => copy(e));
    },
    ledgerDropped: () => dropped,
    /** A level's summary; reading never records anything. */
    level(levelKey: string): LevelSummary {
      const s = summaries.get(levelKey);
      return s ? copy(s) : { fetches: 0, lastFetch: null, lastAnsweredArrival: null, lastOutside: 0 };
    },

    outsideWrite(target: OutsideTarget, colId: string, value: unknown): OutsideResult {
      const p = resolve(target);
      if (typeof p === "string") return { ok: false, kind: "write", reason: p };
      const col = String(colId);
      if (col === "id" || col === shape.parentKeyField[p.levelName] || !(col in p.node.columns)) {
        return { ok: false, kind: "write", reason: "not a writable column: " + col };
      }
      if (!isJsonScalar(value)) return { ok: false, kind: "write", reason: "value is not a JSON scalar" };
      const before = copy(p.node.columns[col]);
      p.node.columns[col] = value;
      derive();
      const e = outside("write", p.levelKey, p.node.rowKey, col, value, null);
      note({ origin: "outside", kind: "set", levelKey: p.levelKey, rowKey: p.node.rowKey, colId: col, before, after: copy(value) });
      return { ok: true, kind: "write", arrival: e.arrival, levelKey: p.levelKey, rowKey: p.node.rowKey, colId: col, before, value };
    },

    /**
     * Inserts a row `x-<n>`. `{ tier: 0, index }`: a top row of the root
     * level at position `index` modulo (rows + 1). `{ tier: k, index }`:
     * under the tier k-1 row picked by `index`. `{ rowKey }`: right after
     * that row, under the same parent. `{ under: rowKey }`: under that row.
     * Under a row means its first child: the first row of its first child
     * level, or a tree row right after it. Its columns copy a row of the
     * same level (or the parent's), with `id` and `name` set.
     */
    outsideInsert(target: OutsideTarget): OutsideResult {
      if (!target || typeof target !== "object") return { ok: false, kind: "insert", reason: "no target" };
      if ("rowKey" in target) {
        const p = resolve(target);
        return typeof p === "string" ? { ok: false, kind: "insert", reason: p } : insertBeside(p);
      }
      if ("under" in target) {
        const p = resolve({ rowKey: String(target.under) });
        return typeof p === "string" ? { ok: false, kind: "insert", reason: p } : insertUnder(p);
      }
      const tier = Number(target.tier);
      if (tier === 0) return insertTop(Number(target.index));
      if (!(tier > 0)) return { ok: false, kind: "insert", reason: "bad target" };
      const p = resolve({ tier: tier - 1, index: target.index });
      return typeof p === "string" ? { ok: false, kind: "insert", reason: p } : insertUnder(p);
    },

    /**
     * The second client saves a draft of its own (`clients=2`): a row
     * `d2-<n>` appended to the root level, stored out of band. Its keys
     * never repeat a stored key, and are in the namespace the second
     * client's draft keys come from, apart from the grid's own (src/draft-keys.ts).
     */
    peerInsert(): OutsideResult {
      const rowKey = nextPeerKey();
      peerCount = Number(rowKey.slice(3));
      return insertOutside(root, root.length, shape.rootLevel, levelKeyOf([], shape.rootLevel), root.find((n) => n.kind === undefined), null, {
        rowKey,
        name: `peer draft ${peerCount}`,
      });
    },

    /** The key `peerInsert` would take now. */
    peerNextKey: nextPeerKey,

    /** Deletes a row with everything under it (its child levels, or a tree row's descendants). */
    outsideDelete(target: OutsideTarget): OutsideResult {
      const p = resolve(target);
      if (typeof p === "string") return { ok: false, kind: "delete", reason: p };
      const removed = [p.node.rowKey, ...descendants(p)];
      for (const key of removed) {
        const i = p.list.findIndex((n) => n.rowKey === key);
        if (i >= 0) p.list.splice(i, 1);
      }
      derive();
      const e = outside("delete", p.levelKey, p.node.rowKey, null, null, removed);
      return { ok: true, kind: "delete", arrival: e.arrival, levelKey: p.levelKey, rowKey: p.node.rowKey, removed };
    },
  };
}

export type ServerStore = ReturnType<typeof createServerStore>;
