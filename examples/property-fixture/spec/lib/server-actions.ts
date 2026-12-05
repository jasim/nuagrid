// Out-of-band server changes (`source=rest`): another user changes, inserts
// or deletes rows on the fake server without the grid's involvement
// (`window.__nuagridFixtureServer.outsideWrite`, `outsideInsert`,
// `outsideDelete`, src/sources/server-store.ts). The grid learns of them
// only through a later fetch, so `serverRefetch` offers a refetch of every
// level that has not been told yet.
//
// Each action's arguments are fixed JSON. A target is one of:
// - `{ tier, index }`: the data row at `index` modulo the rows of that tier
//   (tier 0: the root level's top rows; tier k: rows k steps below, in a
//   child level for `nested`, deeper tree rows for the tree shapes);
// - `{ role: "editor" | "cursor" | "open-parent" | "saving-draft-parent" }`:
//   the row the open editor is on, the cursor's row, the first row with
//   open children, or the row above a saving draft, resolved when the
//   action runs by lib/host.ts `rowByRole` (`editor-row`, `cursor`,
//   `open-parent`, `saving-draft-parent`), as for the host actions. A role with no data
//   row behind it (no editor open, a draft row) is a "nothing to do"
//   answer, never an error.
//
// Every action records a `ServerActionRecord` (extract/server-truth.ts) in
// `window[SERVER_ACTION_LOG]` (the last 20): the server's JSON answer or
// `{ ok: false, reason }`, and for a delete whether the deleted row had open
// children. It counts as a miss (lib/custom.ts) unless the server applied
// it. Generators run in Boa; handlers in the page.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator, JSON } from "@antithesishq/bombadil";
import type { OutsideResult, OutsideTarget } from "../../src/sources/server-store.ts";
import {
  SERVER_ACTION_LOG,
  serverTruth,
  type ServerActionRecord,
  type ServerRole,
  type ServerTruth,
} from "../extract/server-truth.ts";
import { customAction } from "./custom.ts";
import { SERVER_DELETE, SERVER_INSERT, SERVER_INSERT_UNDER, SERVER_PEER_INSERT, SERVER_WRITE } from "./action-names.ts";
import { refetchLevel } from "./drafts.ts";
import { ctxOf, openRows, rowByRole } from "./host.ts";

type Gen = ActionGenerator<ActionTemplate>;

export type { ServerRole } from "../extract/server-truth.ts";
export type ServerTarget = ServerActionRecord["target"];

type ServerView = {
  levelKey(path: string): string;
  outsideWrite(target: OutsideTarget, colId: string, value: unknown): OutsideResult;
  outsideInsert(target: OutsideTarget): OutsideResult;
  outsideDelete(target: OutsideTarget): OutsideResult;
  peerInsert(): OutsideResult;
};
type Bridge = Parameters<typeof openRows>[0];
type Host = {
  runtime(): { level(path: string): { data: { state(): { snapshot: { nodes: ReadonlyArray<{ rowKey: unknown }> } } } } } | null;
  makeRowId(path: string, rowKey: string): string;
};

const LOG_SIZE = 20;

/** Tiers and indexes the index targets use. */
const TIERS = [0, 1, 2];
const INDEXES = [0, 3, 11];
/** Fixed out-of-band values per column (valid for each column's kind). */
export const OUTSIDE_VALUES: Array<[string, string | number | boolean]> = [
  ["name", "outside edit"],
  ["qty", 4242],
  ["price", 31415],
  ["due", "2026-12-31"],
  ["color", 4],
  ["done", true],
];

function st(): ServerTruth | null {
  return serverTruth.current as unknown as ServerTruth | null;
}

/** The row a role names, by its key, or the reason there is none. */
function resolveRole(document: Document, window: Window, role: ServerRole): string | { rowKey: string } {
  const w = window as unknown as { __nuagridDebug?: Bridge; __nuagridHost?: Host };
  const bridge = w.__nuagridDebug;
  const host = w.__nuagridHost;
  const runtime = host ? host.runtime() : null;
  const c = ctxOf(document, window);
  if (!bridge || !host || !runtime || !c) return "no grid";
  try {
    const at = rowByRole(c, role === "editor" ? "editor-row" : role);
    if (!at) return "no " + role + " row";
    const nodes = runtime.level(at.path).data.state().snapshot.nodes;
    const node = nodes.find((n) => host.makeRowId(at.path, String(n.rowKey)) === at.rowId);
    return node ? { rowKey: String(node.rowKey) } : "the " + role + " row is not a data row";
  } catch (e) {
    // A level leaving as it is read: nothing to aim at this time.
    return "role " + role + " unreadable: " + String(e);
  }
}

/** Whether a stored row was one of the `openRows` when it was deleted. */
function hadOpenChildren(window: Window, server: ServerView, levelKey: string, rowKey: string): boolean {
  const w = window as unknown as { __nuagridDebug?: Bridge; __nuagridHost?: Host };
  if (!w.__nuagridDebug || !w.__nuagridHost) return false;
  const host = w.__nuagridHost;
  try {
    return openRows(w.__nuagridDebug).some((o) => server.levelKey(o.path) === levelKey && host.makeRowId(o.path, rowKey) === o.rowId);
  } catch {
    // A level leaving as it is read: not evidence.
    return false;
  }
}

/**
 * Runs one out-of-band change and logs it; true when the server applied it.
 * A role target reaches `call` as the role's `{ rowKey }`.
 */
function run(
  document: Document,
  window: Window,
  name: string,
  target: ServerTarget,
  call: (server: ServerView, t: { tier: number; index: number } | { rowKey: string }) => OutsideResult,
): boolean {
  const w = window as unknown as Record<string, unknown>;
  const log = (w[SERVER_ACTION_LOG] ??= []) as ServerActionRecord[];
  const server = w.__nuagridFixtureServer as ServerView | undefined;
  let result: ServerActionRecord["result"];
  if (!server || typeof server.outsideWrite !== "function") {
    result = { ok: false, reason: "no server" };
  } else if ("role" in target) {
    const resolved = resolveRole(document, window, target.role);
    result = typeof resolved === "string" ? { ok: false, reason: resolved } : call(server, resolved);
  } else {
    result = call(server, target);
  }
  const record: ServerActionRecord = { seq: (log.length > 0 ? log[log.length - 1].seq : 0) + 1, name, target, result };
  if (server && result.ok === true && result.kind === "delete") {
    record.openChildren = hadOpenChildren(window, server, String(result.levelKey), String(result.rowKey));
  }
  log.push(record);
  if (log.length > LOG_SIZE) log.shift();
  return result.ok === true;
}

const write = customAction(SERVER_WRITE, (document, window, target: ServerTarget, colId: string, value: string | number | boolean) =>
  run(document, window, SERVER_WRITE, target, (s, t) => s.outsideWrite(t, colId, value)),
);
const insert = customAction(SERVER_INSERT, (document, window, target: ServerTarget) =>
  run(document, window, SERVER_INSERT, target, (s, t) => s.outsideInsert(t)),
);
const insertUnder = customAction(SERVER_INSERT_UNDER, (document, window, role: ServerRole) =>
  run(document, window, SERVER_INSERT_UNDER, { role }, (s, t) =>
    "rowKey" in t ? s.outsideInsert({ under: t.rowKey }) : { ok: false, kind: "insert", reason: "not a role target" },
  ),
);
export const serverDeleteAction = customAction(SERVER_DELETE, (document, window, target: ServerTarget) =>
  run(document, window, SERVER_DELETE, target, (s, t) => s.outsideDelete(t)),
);

// The target of the second client's insert is the end of the root level; it
// takes none, and the log records `{ tier: 0, index: 0 }` for it.
const peerInsertAction = customAction(SERVER_PEER_INSERT, (document, window) =>
  run(document, window, SERVER_PEER_INSERT, { tier: 0, index: 0 }, (s) => s.peerInsert()),
);

/**
 * `server:peer-insert`: the second client saves a draft of its own, a row
 * `d2-N` at the end of the root level (`clients=2` only; nothing without).
 * The grid learns of it through a later fetch, as of any out-of-band row.
 */
export const serverPeerInserts: Gen = actions(() => {
  const s = st();
  return s && s.rest && s.peer ? [peerInsertAction()] : [];
});

function indexTargets(): ServerTarget[] {
  const out: ServerTarget[] = [];
  for (const tier of TIERS) for (const index of INDEXES) out.push({ tier, index });
  return out;
}

function onRest(make: () => ActionTemplate[]): Gen {
  return actions(() => {
    const s = st();
    return s && s.rest ? make() : [];
  });
}

/** `server:write` of each fixed value on rows picked by tier and index. */
export const serverWrites: Gen = onRest(() => {
  const out: ActionTemplate[] = [];
  for (const t of indexTargets()) for (const [colId, value] of OUTSIDE_VALUES) out.push(write(t as unknown as JSON & ServerTarget, colId, value));
  return out;
});

/** `server:insert` at each tier and index. */
export const serverInserts: Gen = onRest(() => indexTargets().map((t) => insert(t as unknown as JSON & ServerTarget)));

/** `server:delete` of rows picked by tier and index. */
export const serverDeletes: Gen = onRest(() => indexTargets().map((t) => serverDeleteAction(t as unknown as JSON & ServerTarget)));

/**
 * Changes aimed at what the user is working on: for the editor's row, the
 * cursor's row and a row with open children, a write to it, an insert
 * beside it, an insert under it (`server:insert-under`: the first row of
 * its child level, or its first tree child) and a delete of it (with its
 * child lists and descendants).
 */
export const serverRoleChanges: Gen = onRest(() => {
  const out: ActionTemplate[] = [];
  for (const role of ["editor", "cursor", "open-parent"] as ServerRole[]) {
    out.push(write({ role } as unknown as JSON & ServerTarget, "name", "outside edit"));
    out.push(write({ role } as unknown as JSON & ServerTarget, "qty", 4242));
    out.push(insert({ role } as unknown as JSON & ServerTarget));
    out.push(insertUnder(role));
    out.push(serverDeleteAction({ role } as unknown as JSON & ServerTarget));
  }
  return out;
});

/** `server:delete` of the first row with open children (with its child lists), alone, for specs that aim at it. */
export const serverDeleteOpenParent: Gen = onRest(() => [serverDeleteAction({ role: "open-parent" } as unknown as JSON & ServerTarget)]);

/**
 * Changes aimed at the open editor's row only: a write to its `name` and
 * `qty`, and a delete of it (with what is under it). A miss without an
 * editor. For the edit-under-motion spec, which offers them while an editor
 * is open and lets `serverRefetch` bring them to the grid.
 */
export const serverEditorRowChanges: Gen = onRest(() => [
  write({ role: "editor" } as unknown as JSON & ServerTarget, "name", "outside edit"),
  write({ role: "editor" } as unknown as JSON & ServerTarget, "qty", 4242),
  serverDeleteAction({ role: "editor" } as unknown as JSON & ServerTarget),
  serverDeleteAction({ role: "editor" } as unknown as JSON & ServerTarget),
]);

/**
 * `level:refetch` of every registered level an out-of-band change has not
 * reached yet, once the level's latest fetch has been answered (the
 * reader's `fetching`). A refetch supersedes the grid's fetch in flight and
 * a level stays untold until a fetch is answered, so offering it while one
 * is pending would keep the level loading for as long as the refetches come.
 */
export const serverRefetch: Gen = actions(() => {
  const s = st();
  return s && s.rest ? s.untold.filter((path) => !s.fetching.includes(path)).map((path) => refetchLevel(path)) : [];
});

/** The out-of-band changes of `serverActions` (below), at its weights, without its refetches. */
export const serverChanges: Gen = weighted([
  [30, serverWrites],
  [10, serverInserts],
  [10, serverDeletes],
  [20, serverRoleChanges],
]);

/** All of the above; the refetches weigh most, so changes reach the grid. */
export const serverActions: Gen = weighted([
  [30, serverWrites],
  [10, serverInserts],
  [10, serverDeletes],
  [20, serverRoleChanges],
  [40, serverRefetch],
]);
