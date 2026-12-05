// The sync kernel's state: the clock, the log, the commit in flight, and
// one record per level path. This is the state the snapshot causal design
// names (packages/grid/src/core/sync/DESIGN.md, "The kernel"),
// and nothing else. Marks, `dirty`, the view and the unsaved-work answer are
// computed from it (`view.ts`, `relations.ts`).
//
// The kernel is pure: no promise, timer, subscriber or abort controller
// lives here or in the four files beside it. The driver (`driver.ts`) is the
// one place that touches the world.
//
// The state is immutable. `apply` returns a new state that shares what it
// didn't change, so `plan` can run its steps over the state it was given
// without copying it first. Fetched rows are frozen and shared.

import {
  decodeRowKeySegment,
  encodeRowKeySegment,
  type ColId,
  type GridPath,
  type RowKey,
} from "../types/identity";
import type { FooterRow, TreeNode } from "../types/level-row";
import type { SnapshotGrouping } from "../types/group";

export type Path = GridPath;
export type Clock = number;
export type Epoch = number;
export type OpId = number;

// ------------------------------------------------------------------- ops

// One write. `up`: in a tree level, the keys of the rows above the op's row
// at its own path, nearest first, recorded when the op is made. The rows
// above it in other levels are read from its path.
export type SyncOp =
  | {
      readonly kind: "set";
      readonly path: Path;
      readonly key: RowKey;
      readonly col: ColId;
      readonly value: unknown;
      // The row as the grid showed it when the set was made, with the new
      // value in it. Context for the endpoint only.
      readonly row: Readonly<Record<ColId, unknown>>;
      readonly up: readonly RowKey[];
    }
  | {
      readonly kind: "insert";
      readonly path: Path;
      readonly key: RowKey;
      // The draft's row: its key and the values the user sees.
      readonly node: TreeNode;
      // A placement hint, never a read.
      readonly atIndex?: number;
      // The columns the user wrote on the draft: its first values and every
      // edit since. `retire.resend-edit` sends these again.
      readonly written: readonly ColId[];
      // The host added the draft (`drafts.add`), so it is in the log from
      // the call, blank or not.
      readonly hostAdded?: boolean;
      readonly up: readonly RowKey[];
    }
  | {
      readonly kind: "remove";
      readonly path: Path;
      readonly key: RowKey;
      readonly up: readonly RowKey[];
    };

// What a fulfilled answer carried. For a set, the values the server holds
// for the row, when it reported any; for an insert, the saved row, under
// its saved key. Any answer may restate the level's footer and the parent
// row's values.
export type SyncAnswer = {
  readonly values?: Readonly<Record<ColId, unknown>>;
  readonly node?: TreeNode;
  readonly footerRows?: readonly FooterRow[];
  readonly parentValues?: Readonly<Record<ColId, unknown>>;
};

export type Outcome =
  | { readonly tag: "draft" }
  | { readonly tag: "queued" }
  | { readonly tag: "inFlight" }
  // `via`: the server's answer settled it, or a fetch confirmed an unknown
  // op or retired an insert as saved.
  | {
      readonly tag: "answered";
      readonly t: Clock;
      readonly answer: SyncAnswer;
      readonly via: "server" | "fetch";
    }
  // `refused`: on an insert saved again, the server refused the last
  // attempt while an earlier one is in doubt. The draft shows the refusal
  // beside "may have been saved".
  | {
      readonly tag: "unknown";
      readonly t: Clock;
      readonly reason: string;
      readonly refused?: string;
      // The host's resolveUnknown has the op ("out"), or answered that it
      // can't tell ("done"), and a fetch resolves it instead.
      readonly resolving?: "out" | "done";
    }
  | {
      readonly tag: "refused";
      readonly by: "server" | "local";
      readonly reason: string;
    };

export type LoggedOp = {
  readonly id: OpId;
  readonly op: SyncOp;
  // The level's epoch when the op was queued. Read only for inserts.
  readonly madeIn: Epoch;
  readonly outcome: Outcome;
  // Inserts only: the settledAt of the unknown insert this one took the
  // place of. Null when no earlier attempt is in doubt.
  readonly earlier: Clock | null;
};

// ---------------------------------------------------------------- levels

// What a fetch brought: the rows, and what describes them.
export type FetchedRows = {
  readonly nodes: readonly TreeNode[];
  // How `nodes` was made from the nodes of the fetch before, when only some
  // rows were replaced in place (keys kept at their positions).
  readonly change?: { readonly from: readonly TreeNode[]; readonly at: readonly number[] };
  // The rows' positions by key, when the reader of the rows made them.
  readonly positions?: ReadonlyMap<RowKey, number>;
  readonly footerRows?: readonly FooterRow[];
  readonly treeContextRowKeys?: readonly RowKey[];
  readonly grouping?: SnapshotGrouping;
  readonly totalCount?: number;
  // The sort the request carried.
  readonly sort?: readonly import("../pipeline/types").SortDescriptor[];
};

// A level's last fetch: the rows of the most recent fetch that landed, the
// epoch and request it was sent for, and when it was sent.
export type Fetch = {
  readonly rows: FetchedRows;
  readonly epoch: Epoch;
  readonly request: unknown;
  readonly sentAt: Clock;
  // The rows by key, for the kernel's lookups.
  readonly byKey: RowIndex;
};

// The rows of a fetch by key: made as the rows were read (`positions`),
// shared with the fetch before when only cells changed, or else built when
// first asked, so a cell write at a large level costs time in the rows
// written, not in the level.
export type RowIndex = {
  readonly get: (key: RowKey) => TreeNode | undefined;
  readonly has: (key: RowKey) => boolean;
  readonly positions: () => ReadonlyMap<RowKey, number>;
};

export function rowIndex(
  nodes: readonly TreeNode[],
  shared?: () => ReadonlyMap<RowKey, number>,
): RowIndex {
  let map: ReadonlyMap<RowKey, number> | null = null;
  const positions = (): ReadonlyMap<RowKey, number> => {
    if (map === null) map = shared ? shared() : new Map(nodes.map((n, i) => [n.rowKey, i]));
    return map;
  };
  return {
    get: (key) => {
      const i = positions().get(key);
      return i === undefined ? undefined : nodes[i];
    },
    has: (key) => positions().has(key),
    positions,
  };
}

// The fetch that is out: only it can land (Latest request wins).
export type FetchOut = {
  readonly sentAt: Clock;
  readonly epoch: Epoch;
  // A load the user waits on: the level shows loading or refreshing until
  // it lands. A refresh after writes or a resolving fetch shows neither.
  readonly load: boolean;
};

export type LoadPhase =
  | { readonly tag: "initialLoading" }
  | { readonly tag: "ready" }
  | { readonly tag: "refreshing" }
  | { readonly tag: "initialError"; readonly error: Error }
  | { readonly tag: "refreshError"; readonly error: Error };

// How a level's rows relate to each other, which the kernel needs for the
// rows above a row in a tree level. Given when the level is opened.
export type LevelShape = {
  // A tree level's parent-key column (`LevelSchema.tree`).
  readonly parentKeyField?: ColId;
  // A write below this level dirties it (default true).
  readonly refetchOnChildWrite: boolean;
};

export type LevelRecord = {
  readonly live: boolean;
  readonly epoch: Epoch;
  readonly last: Fetch | null;
  readonly out: FetchOut | null;
  readonly phase: LoadPhase;
  // The grid's own remove took the master row from view while the level was
  // open, so it opens again if the row comes back.
  readonly reopen: boolean;
  // An editor is open at the level: it holds the level's refresh.
  readonly editing: boolean;
  readonly shape: LevelShape;
};

// -------------------------------------------------------------- the state

export type CommitInFlight = {
  readonly path: Path;
  readonly ids: readonly OpId[];
  readonly sentAt: Clock;
};

export type SyncState = {
  readonly clock: Clock;
  readonly log: readonly LoggedOp[];
  readonly levels: Readonly<Record<string, LevelRecord>>;
  readonly commit: CommitInFlight | null;
  readonly nextOp: OpId;
  readonly nextEpoch: Epoch;
  // The data source is disposed: nothing is shown or sent from here on.
  readonly closed: boolean;
  // The ops the host holds an unsettled promise for (`saveDraft`, `remove`).
  // The plan says when each settles; the driver keeps the promises.
  readonly promises: readonly OpId[];
};

export function initialSyncState(): SyncState {
  return Object.freeze({
    clock: 1,
    log: Object.freeze([]),
    levels: Object.freeze({}),
    commit: null,
    nextOp: 1,
    nextEpoch: 1,
    closed: false,
    promises: Object.freeze([]),
  });
}

export const DEFAULT_SHAPE: LevelShape = Object.freeze({
  refetchOnChildWrite: true,
});

// ------------------------------------------------------------ identities

// A row in the log: `(path, key)`, with the rows above it at its own path.
export type RowRef = {
  readonly path: Path;
  readonly key: RowKey;
  readonly up?: readonly RowKey[];
};

export const rowOf = (op: SyncOp): RowRef => op;

export const sameRow = (a: RowRef, b: RowRef): boolean =>
  a.path === b.path && a.key === b.key;

// The prefix every path below the row `(path, key)` starts with: the
// detail levels under it, at any depth.
export function belowPrefix(path: Path, key: RowKey): string {
  return `${path}.${encodeRowKeySegment(key)}.`;
}

// A level path is under the row `(path, key)`: it is one of its detail
// levels, or a level below one of them.
export function pathUnderRow(q: string, path: Path, key: RowKey): boolean {
  return q.startsWith(belowPrefix(path, key));
}

// The master row of a detail level, or null for the root.
export function masterOf(path: Path): { path: Path; key: RowKey } | null {
  const raw = path as string;
  const last = raw.lastIndexOf(".");
  if (last < 0) return null;
  const prev = raw.lastIndexOf(".", last - 1);
  return {
    path: raw.slice(0, prev) as Path,
    key: decodeRowKeySegment(raw.slice(prev + 1, last)),
  };
}

// `a` is `b` or a row below it: below it in the tree at its path, or in a
// detail level under it, at any depth.
export function atOrBelow(a: RowRef, b: RowRef): boolean {
  if (sameRow(a, b)) return true;
  if (a.path === b.path) return (a.up ?? []).includes(b.key);
  return pathUnderRow(a.path, b.path, b.key);
}

// The rows above a row: up its tree at its own path, nearest first, then
// the master rows of the levels it sits in.
export function rowsAbove(r: RowRef): RowRef[] {
  const up = r.up ?? [];
  const out: RowRef[] = up.map((key, i) => ({
    path: r.path,
    key,
    up: up.slice(i + 1),
  }));
  for (let m = masterOf(r.path); m; m = masterOf(m.path)) out.push(m);
  return out;
}

export function settledAt(o: LoggedOp): Clock | null {
  return o.outcome.tag === "answered" || o.outcome.tag === "unknown"
    ? o.outcome.t
    : null;
}

export function reasonText(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (reason === null || reason === undefined) return "";
  return String(reason);
}
