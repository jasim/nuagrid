// The bridge between the reference model (model/sync-model.ts) and the
// product's sync kernel (packages/grid/src/core/sync), shared by the checks
// that hold the kernel and the driver to the model: the kernel's files,
// loaded through Vite since they use the grid's extensionless imports, and
// the translation of the model's paths, rows, events and answers into the
// kernel's.
//
// The model imports nothing of the grid; only the checks import both.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import * as model from "../model/sync-model.ts";
import type { Cells, Event, Key, Path as MPath, Result, Rows, Scope, State } from "../model/sync-model.ts";
import { cellsText } from "../model/sync-invariants.ts";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const fixture = path.resolve(here, "..");
export const syncDir = path.resolve(fixture, "../../packages/grid/src/core/sync");

export const vite = await createServer({
  root: fixture,
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
type PlanMod = typeof import("../../../packages/grid/src/core/sync/plan.ts");
type StateMod = typeof import("../../../packages/grid/src/core/sync/state.ts");
type RulesMod = typeof import("../../../packages/grid/src/core/sync/rules.ts");
type ApplyMod = typeof import("../../../packages/grid/src/core/sync/apply.ts");
type ViewMod = typeof import("../../../packages/grid/src/core/sync/view.ts");
export const K = (await vite.ssrLoadModule(path.join(syncDir, "plan.ts"))) as PlanMod;
export const KS = (await vite.ssrLoadModule(path.join(syncDir, "state.ts"))) as StateMod;
export const KR = (await vite.ssrLoadModule(path.join(syncDir, "rules.ts"))) as RulesMod;
export const KV = (await vite.ssrLoadModule(path.join(syncDir, "view.ts"))) as ViewMod;
export type SyncState = import("../../../packages/grid/src/core/sync/state.ts").SyncState;
export type SyncInput = import("../../../packages/grid/src/core/sync/plan.ts").SyncInput;
export type SyncStep = import("../../../packages/grid/src/core/sync/apply.ts").SyncStep;
export type SyncOp = import("../../../packages/grid/src/core/sync/state.ts").SyncOp;
export type TreeNode = { rowKey: string; levelName: string; columns: Record<string, unknown> };
void (null as unknown as ApplyMod);

// --------------------------------------------------------------- translation

export const ROOT = "root";
export const kPath = (p: MPath): string => (p === "" ? ROOT : `${ROOT}.${p}.detail`);
export const mPath = (p: string): MPath => {
  if (p === ROOT) return "";
  const m = /^root\.(.+)\.detail$/.exec(p);
  if (!m) throw new Error(`kernel path "${p}" has no model path`);
  return m[1];
};

export function nodeOf(scope: Scope, p: MPath, key: Key, cells: Partial<Cells>): TreeNode {
  const parent = scope.tree[p]?.[key];
  return { rowKey: key, levelName: p === "" ? "root" : "detail", columns: { ...cells, ...(scope.tree[p] ? { parent: parent ?? null } : {}) } };
}

// The model's columns of a kernel row's values, or null for none.
export function cellsOf(columns: Readonly<Record<string, unknown>> | undefined): Partial<Cells> | null {
  if (!columns) return null;
  const out: Partial<Cells> = {};
  for (const c of model.ALL_COLS) if (columns[c] !== undefined) out[c] = columns[c] as number;
  return Object.keys(out).length ? out : null;
}
export const valText = (v: Partial<Cells> | null): string => (v === null ? "null" : cellsText(v));

export function shapeOf(scope: Scope, p: MPath) {
  const refetchOnChildWrite = !(scope.optOut ?? []).includes(p);
  return scope.tree[p] ? { parentKeyField: "parent", refetchOnChildWrite } : { refetchOnChildWrite };
}

// A level's footer is one row, `total`, whose `x` is the model's footer.
export const footerRowsOf = (footer: number | undefined) => (footer === undefined ? {} : { footerRows: [{ rowKey: "total", columns: { x: footer } }] });
export const footerOf = (rows: readonly { columns: Readonly<Record<string, unknown>> }[] | undefined): unknown => rows?.[0]?.columns.x;

export function rowsOf(scope: Scope, p: MPath, rows: Rows, footer?: number) {
  return { nodes: Object.entries(rows).map(([k, v]) => nodeOf(scope, p, k, v)), ...footerRowsOf(footer) };
}

// What a kernel answer restates beside the row, as the model writes it.
export function restatedText(a: { footerRows?: readonly { columns: Readonly<Record<string, unknown>> }[]; parentValues?: Readonly<Record<string, unknown>> }): string {
  if (!a.footerRows) return "";
  return ` restated ${footerOf(a.footerRows)}${a.parentValues ? ` d=${a.parentValues.d}` : ""}`;
}

// The kernel's state as the model starts: the live levels hold a fetch sent
// at clock 0 and landed under epoch 1.
export function kernelInitial(scope: Scope, s: State): SyncState {
  const levels: Record<string, unknown> = {};
  for (const [p, l] of Object.entries(s.levels)) {
    const rows = l.last ? rowsOf(scope, p, l.last.rows, l.last.footer) : null;
    levels[kPath(p)] = {
      live: l.live,
      epoch: l.epoch,
      last: rows ? { rows, epoch: l.last!.epoch, request: null, sentAt: l.last!.sentAt, byKey: KS.rowIndex(rows.nodes) } : null,
      out: null,
      phase: { tag: l.live ? "ready" : "initialLoading" },
      reopen: false,
      editing: l.editing,
      shape: shapeOf(scope, p),
    };
  }
  return { ...KS.initialSyncState(), clock: s.clock, levels: levels as SyncState["levels"], nextEpoch: s.nextEpoch, nextOp: s.nextOp };
}

// The kernel's result for the `i`th op of the commit out, as the model's
// server answers it.
export function resultOf(scope: Scope, s: State, i: number, r: Result): KernelResult {
  const saved = s.commit![i].savedKey;
  const stored = { ...s.commit![i].stored };
  const re = r === "okValue" ? s.commit![i].restated : undefined;
  const restated = re ? { ...footerRowsOf(re.footer), ...(re.parent === undefined ? {} : { parentValues: { d: re.parent } }) } : {};
  if ((r === "ok" || r === "okValue") && saved !== undefined) {
    const op = s.commit![i].op;
    const node = { ...nodeOf(scope, op.path, saved, op.kind === "insert" ? op.v : {}) };
    return { tag: "fulfilled", answer: { node, ...(r === "okValue" ? { values: stored, ...restated } : {}) } };
  }
  if (r === "ok") return { tag: "fulfilled", answer: {} };
  if (r === "okValue") return { tag: "fulfilled", answer: { values: stored, ...restated } };
  if (r === "unknown") return { tag: "unknown", reason: "lost" };
  return { tag: "rejected", reason: "no" };
}
export type KernelResult =
  | { tag: "fulfilled"; answer: { node?: TreeNode; values?: Record<string, unknown>; footerRows?: unknown; parentValues?: Record<string, unknown> } }
  | { tag: "unknown"; reason: string }
  | { tag: "rejected"; reason: string };

// The kernel's input for a model event, read against the model's state
// before the event. Null for the world's own events.
export function input(scope: Scope, s: State, k: SyncState, ev: Event): SyncInput | null {
  switch (ev.e) {
    case "edit":
      return { e: "edit", path: kPath(ev.path) as never, edits: [{ key: ev.key, col: ev.c ?? "x", value: ev.v }] };
    case "remove":
      return { e: "remove", path: kPath(ev.path) as never, keys: [ev.key], ...(ev.promise ? { promise: true } : {}) };
    case "removeBranch": {
      const rows = model.displayed(s, ev.path) ?? {};
      const keys = Object.keys(rows).filter((key) => key === ev.key || model.upOf(s, ev.path, key).includes(ev.key));
      return { e: "remove", path: kPath(ev.path) as never, keys, ...(ev.promise ? { promise: true } : {}) };
    }
    case "newDraft":
      return { e: "newDraft", path: kPath(ev.path) as never, node: nodeOf(scope, ev.path, ev.key, { x: scope.values[0] }) as never };
    case "save":
      return { e: "save", path: kPath(ev.path) as never, key: ev.key, ...(ev.promise ? { promise: true } : {}) };
    case "discard":
      return { e: "discard", path: kPath(ev.path) as never, key: ev.key };
    case "retry":
      return { e: "retry", id: ev.opId };
    case "keep":
      return { e: "keep", id: ev.opId };
    case "query":
      return { e: "query", path: kPath(ev.path) as never };
    case "expand":
      return { e: "open", path: kPath(ev.path) as never, shape: shapeOf(scope, ev.path) };
    case "collapse":
      return { e: "close", path: kPath(ev.path) as never };
    case "close":
      return { e: "dispose" };
    case "fetch":
      return { e: "refetch", path: kPath(ev.path) as never };
    case "land": {
      const out = s.levels[ev.path].out!;
      const kl = k.levels[kPath(ev.path)];
      return { e: "landed", path: kPath(ev.path) as never, sentAt: kl.out!.sentAt, request: null, rows: rowsOf(scope, ev.path, out.served!.rows, out.served!.footer) as never };
    }
    case "answer":
      return { e: "answered", results: ev.results.map((r, i) => resultOf(scope, s, i, r)) as never };
    case "failFetch": {
      const kl = k.levels[kPath(ev.path)];
      return { e: "fetchFailed", path: kPath(ev.path) as never, sentAt: kl.out!.sentAt, error: new Error("down") };
    }
    case "due":
      return { e: "due", path: kPath(ev.path) as never, why: ev.why };
    case "editor":
      return { e: "editor", path: kPath(ev.path) as never, open: ev.open };
    case "resolved":
      return {
        e: "resolved",
        results: new Map(
          ev.results.map(({ opId, r }) => [
            opId,
            r === "applied" ? { tag: "applied", answer: {} } : r === "notApplied" ? { tag: "notApplied", reason: "no" } : { tag: "stillUnknown" },
          ]),
        ) as never,
      };
    case "serve":
    case "deliver":
    case "lose":
    case "other":
      return null;
  }
}

// A kernel module beside the ones above, such as the driver.
export const load = (file: string): Promise<Record<string, unknown>> => vite.ssrLoadModule(path.join(syncDir, file));
