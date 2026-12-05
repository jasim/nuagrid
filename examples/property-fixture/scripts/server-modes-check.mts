// Hand cases for the fake server's modes (README "Server modes"): the
// default linearizable server, the sticky replica, the misbehaving faults
// (`lagRead`, `missingValues`, `normalize`, `failAfter`, `recreate`,
// `lateApply`; fetch answers out of order is `reorder`, checked in
// rest-faults-check.mts), the derived-values mode and the second client.
// The store's cases run on the store alone (src/sources/server-store.ts);
// the transport's under a virtual clock, as rest-faults-check.mts does.
// Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/server-modes-check.mts
//
// Exits 1 if any case disagrees.
import { createServer, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { GridSchema, TreeNode } from "@nuagrid/grid";
import type { Dataset } from "../src/dataset.ts";
import { createServerStore, levelKeyAbove, normalized, type StoredNode } from "../src/sources/server-store.ts";
import { makeDraftKeys } from "../src/draft-keys.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const SHIM = "\0server-modes-grid";
const shim: Plugin = {
  name: "server-modes-grid",
  enforce: "pre",
  resolveId(id, importer) {
    const grid = id === "@nuagrid/grid" || id === gridIndex;
    if (grid && importer && importer.endsWith(path.join("src", "sources", "rest.ts"))) return SHIM;
    return null;
  },
  load(id) {
    if (id !== SHIM) return null;
    return [
      `export * from ${JSON.stringify(gridIndex)};`,
      `export function restGridAdapter(opts) { globalThis.__modesEndpoints = opts.endpoints; return {}; }`,
    ].join("\n");
  },
};

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  plugins: [shim],
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const rest = (await vite.ssrLoadModule("/src/sources/rest.ts")) as typeof import("../src/sources/rest.ts");
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
await vite.close();

let bad = 0;
let cases = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  cases++;
  if (!ok) {
    bad++;
    console.log("FAIL", name, detail === undefined ? "" : JSON.stringify(detail));
  }
}

// ---------------------------------------------------------------- the store

const row = (levelName: string, rowKey: string, extra: Record<string, unknown> = {}, children?: Record<string, StoredNode[]>): StoredNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, name: "n " + rowKey, qty: 1, ...extra },
  ...(children ? { children } : {}),
});
const flat = () => createServerStore([row("items", "r-0"), row("items", "r-1")], { rootLevel: "items", childLevels: {}, parentKeyField: {} }, 1);
type Flat = ReturnType<typeof flat>;
const fetchOf = (s: Flat) => s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: {} });
const gridWrite = (s: Flat, rowKey: string, value: unknown) => {
  const e = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey, colId: "qty", value });
  const v = s.applyGridWrite(e, value, null);
  s.answer(e, v);
  return v;
};
const seen = (s: Flat, rowKey: string, lag?: { ticks: number; own: "visible" | "hidden" }) =>
  s.readLevel(fetchOf(s), lag).find((n) => n.rowKey === rowKey)?.columns.qty;
/** Moves the clock on by `n` ticks with changes to another cell. */
const advance = (s: Flat, n: number) => {
  for (let k = 0; k < n; k++) s.outsideWrite({ rowKey: "r-1" }, "name", "tick " + k);
};

// Linearizable (no lag): every read sees the latest change, so read-your-
// writes and monotonic reads hold per cell, exactly.
{
  const s = flat();
  let last = 0;
  let monotonic = true;
  let ryw = true;
  for (let version = 2; version < 12; version++) {
    if (version % 3 === 0) s.outsideWrite({ rowKey: "r-0" }, "qty", version);
    else gridWrite(s, "r-0", version);
    const read = Number(seen(s, "r-0"));
    ryw = ryw && read === version;
    monotonic = monotonic && read >= last;
    last = read;
  }
  check("linearizable: read-your-writes per cell", ryw);
  check("linearizable: monotonic reads per cell", monotonic && last === 11);
}

// Sticky replica: outside changes show `ticks` late; the grid's own never do.
{
  const s = flat();
  const lag = { ticks: 6, own: "visible" } as const;
  s.outsideWrite({ rowKey: "r-0" }, "qty", 50);
  check("sticky: an outside change is not seen at once", seen(s, "r-0", lag) === 1, seen(s, "r-0", lag));
  gridWrite(s, "r-1", 70);
  check("sticky: read-your-writes (own write seen at once)", seen(s, "r-1", lag) === 70);
  // The own write to a cell with an outside change still lagging: the own one stands.
  gridWrite(s, "r-0", 60);
  check("sticky: own write over a lagging outside change stands", seen(s, "r-0", lag) === 60, seen(s, "r-0", lag));
  s.outsideWrite({ rowKey: "r-1" }, "qty", 71);
  let monotonic = true;
  let last = -1;
  const order = [1, 50, 60, 70, 71];
  for (let k = 0; k < 12; k++) {
    const v = Number(seen(s, "r-1", lag));
    const rank = order.indexOf(v);
    monotonic = monotonic && rank >= last && rank >= 0;
    last = rank;
    advance(s, 1);
  }
  check("sticky: monotonic reads per cell, and it catches up", monotonic && seen(s, "r-1", lag) === 71 && seen(s, "r-0", lag) === 60);
  const f = fetchOf(s);
  const before = s.rows("items")!.length;
  s.outsideInsert({ tier: 0, index: 0 });
  check("sticky: an outside insert is not seen at once", s.readLevel(f, lag).length === before, s.readLevel(f, lag).length);
  advance(s, 8);
  check("sticky: an outside insert is seen once the replica caught up", s.readLevel(f, lag).length === before + 1);
}

// Lagging reads (`lagRead`): the grid's own changes are left out too, so reads go back.
{
  const s = flat();
  const lag = { ticks: 6, own: "hidden" } as const;
  gridWrite(s, "r-0", 5);
  check("lagging read: read-your-writes fails", seen(s, "r-0", lag) === 1);
  check("lagging read, then a read that is not: reads go back", seen(s, "r-0") === 5 && seen(s, "r-0", lag) === 1);
  advance(s, 8);
  check("lagging read: it catches up", seen(s, "r-0", lag) === 5);
  const ins = s.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: "d-1", colId: null, value: {} });
  s.answer(ins, s.applyGridInsert(ins, "items", { rowKey: "d-1", columns: { name: "a" } }, undefined, null).verdict);
  check("lagging read: an inserted row is left out, and comes", !s.readLevel(fetchOf(s), lag).some((n) => n.rowKey === "d-1") && s.readLevel(fetchOf(s)).some((n) => n.rowKey === "d-1"));
}

// Normalised stored values.
{
  check("normalized: trims and collapses blanks, rounds numbers", normalized("  a   b ") === "a b" && normalized(5.6) === 6 && normalized(true) === true && normalized(null) === null);
  const s = createServerStore([row("items", "r-0")], { rootLevel: "items", childLevels: {}, parentKeyField: {} }, 1, { normalize: true });
  const e = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "name", value: "  x   y  " });
  const v = s.applyGridWrite(e, "  x   y  ", null);
  s.answer(e, v);
  check("normalize: the write is stored normalised and says so", s.rows("items")![0]!.columns.name === "x y" && v.value === "x y", v);
  const i = s.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: "d-1", colId: null, value: {} });
  const inserted = s.applyGridInsert(i, "items", { rowKey: "d-1", columns: { name: " a ", qty: 2.4 } }, undefined, null);
  check("normalize: an inserted row is stored normalised", inserted.stored.columns.name === "a" && inserted.stored.columns.qty === 2, inserted.stored);
}

// A server that recreates a row on a set.
{
  const s = flat();
  s.outsideDelete({ rowKey: "r-0" });
  const plain = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "qty", value: 9 });
  check("recreate off: a set of a missing row is no-row", s.applyGridWrite(plain, 9, null).outcome === "no-row" && s.rows("items")!.length === 1);
  const e = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "qty", value: 9 });
  const v = s.applyGridWrite(e, 9, null, true);
  s.answer(e, v);
  const back = s.rows("items")!.find((r) => r.rowKey === "r-0");
  check("recreate: the row is stored again with the cell set, and noted", v.outcome === "stored" && back?.columns.qty === 9 && back.columns.id === "r-0" && e.faults.join() === "recreate", { v, back, faults: e.faults });
  const live = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-1", colId: "qty", value: 3 });
  s.applyGridWrite(live, 3, null, true);
  check("recreate: a stored row is just written", live.faults.length === 0 && s.rows("items")!.length === 2);
}

// Derived values.
{
  const lines = (k: string, qtys: number[]) => qtys.map((q, i) => row("lines", `${k}-${i}`, { qty: q }));
  const s = createServerStore(
    [row("items", "r-0", { qty: 999 }, { lines: lines("r-0", [2, 3]) }), row("items", "r-1", { qty: 7 }, { lines: [] })],
    { rootLevel: "items", childLevels: { items: ["lines"] }, parentKeyField: {} },
    1,
    { derived: true },
  );
  const qtyOf = (k: string) => s.rows("items")!.find((r) => r.rowKey === k)!.columns.qty;
  check("derived: a parent starts as its children's sum, a childless row keeps its own", qtyOf("r-0") === 5 && qtyOf("r-1") === 7);
  check("derived: the footer is the level's sum", s.footer("items")!.columns.qty === 12 && s.footer("items:r-0/lines")!.columns.qty === 5 && s.footer("items")!.rowKey === "total");
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: "items:r-0/lines", rowKey: "r-0-0", colId: "qty", value: 10 });
  s.answer(w, s.applyGridWrite(w, 10, null));
  check("derived: a child write recomputes the parent, and its answer can restate it", qtyOf("r-0") === 13 && s.parentValues("items:r-0/lines")!.qty === 13 && s.footer("items:r-0/lines")!.columns.qty === 13);
  const p = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "qty", value: 1 });
  const pv = s.applyGridWrite(p, 1, null);
  check("derived: a set of the derived column is overridden by the server", qtyOf("r-0") === 13 && pv.value === 13, pv);
  const d = s.arrive({ origin: "grid", kind: "delete", levelKey: "items:r-0/lines", rowKey: "r-0-0", colId: null, value: null });
  s.applyGridDelete(d);
  check("derived: a delete recomputes the parent", qtyOf("r-0") === 3);
  s.outsideInsert({ under: "r-1" });
  // The new row copies a `lines` row's columns (r-0-1, qty 3).
  check("derived: an outside insert under a childless row makes it a parent", qtyOf("r-1") === 3 && s.parentValues("items:r-1/lines")!.qty === 3);
  check("derived: the root level has no parent values", s.parentValues("items") === null);
  check("levelKeyAbove reads a level key", levelKeyAbove("items:r-0/lines:r-0-1/notes")!.levelKey === "items:r-0/lines" && levelKeyAbove("items:r-0/lines")!.rowKey === "r-0" && levelKeyAbove("items") === null);
}

// The second client and draft keys.
{
  const s = flat();
  check("peer: its first key", s.peerNextKey() === "d2-1");
  const a = s.peerInsert();
  const b = s.peerInsert();
  check("peer: inserts rows d2-1, d2-2 at the end, out of band", a.ok && b.ok && a.rowKey === "d2-1" && b.rowKey === "d2-2" && s.rows("items")!.map((r) => r.rowKey).join() === "r-0,r-1,d2-1,d2-2" && s.ledger(0).every((e) => e.origin === "outside"));
  const grid = s.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: "d2-3", colId: null, value: {} });
  s.applyGridInsert(grid, "items", { rowKey: "d2-3", columns: {} }, undefined, null);
  check("peer: never repeats a stored key", s.peerNextKey() === "d2-4" && s.peerInsert().ok && s.rows("items")!.filter((r) => r.rowKey === "d2-3").length === 1);

  const taken = new Set<string>();
  const isTaken = (key: string) => taken.has(key);
  const one = makeDraftKeys("fixture", 1, () => null);
  check("draft keys: one client keeps d-N", one({ isTaken }) === "d-1" && one({ isTaken }) === "d-2");
  const two = makeDraftKeys("fixture", 2, () => "d2-1");
  const mine = [two({ isTaken }), two({ isTaken })];
  check("draft keys: two clients, the grid's own are d1-N, never the peer's d2-N", mine.join() === "d1-1,d1-2" && mine.every((k) => !k.startsWith("d2-")));
  check("concurrent drafts: both keys are saved, as different rows", (() => {
    const t = flat();
    const peer = t.peerInsert();
    const e = t.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: mine[0]!, colId: null, value: {} });
    const saved = t.applyGridInsert(e, "items", { rowKey: mine[0]!, columns: {} }, undefined, null).verdict.outcome === "stored";
    return saved && peer.ok && peer.rowKey !== mine[0] && t.rows("items")!.filter((r) => r.rowKey === mine[0] || r.rowKey === (peer as { rowKey: string }).rowKey).length === 2;
  })());
  const collide = makeDraftKeys("taken", 2, () => "d2-1");
  check("draft keys: taken mode asks for the peer's next key", collide({ isTaken }) === "d2-1");
  taken.add("d2-1");
  check("draft keys: taken mode never asks for a key the grid holds", collide({ isTaken }) === "d1-1");
  check("draft keys: taken mode without a server falls back to its own", makeDraftKeys("taken", 2, () => null)({ isTaken: () => false }) === "d1-1");
}

// ------------------------------------------------------------ the transport

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
let now = 0;
let seq = 0;
const timers = new Map<number, { at: number; fn: () => void }>();
g.setTimeout = (fn: () => void, ms = 0) => {
  timers.set(++seq, { at: now + Math.max(0, ms), fn });
  return seq;
};
g.clearTimeout = (id: number) => void timers.delete(id);
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
async function runTo(until: number): Promise<void> {
  await drain();
  for (;;) {
    let next: [number, { at: number; fn: () => void }] | null = null;
    for (const t of timers) if (t[1].at <= until && (!next || t[1].at < next[1].at)) next = t;
    if (!next) break;
    timers.delete(next[0]);
    now = next[1].at;
    next[1].fn();
    await drain();
  }
  now = Math.max(now, until);
}

const qty = { id: "qty", name: "qty", renderCell: ({ value }: { value: unknown }) => String(value ?? "") };
const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: { name: "items", rowHeaderColumn: "none", columns: [qty], options: {}, childLevels: ["lines"] },
    lines: { name: "lines", rowHeaderColumn: "none", columns: [qty], options: {}, childLevels: [] },
  },
};
const node = (levelName: string, rowKey: string, children?: Record<string, TreeNode[]>): TreeNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, qty: 1 },
  ...(children ? { children } : {}),
});
const dataset: Dataset = {
  nodes: ["r-0", "r-1", "r-2"].map((k) => node("items", k, { lines: [node("lines", k + "-0")] })),
};
const hooks = { onRootQuery() {}, onRootTotal() {}, onObserverError() {} };
const req = { page: 0, pageSize: 1_000_000, sort: [], filter: null };

function start(query: string) {
  now = 0;
  timers.clear();
  const scenario = params.readScenario("?source=rest&shape=nested&" + query);
  rest.restSource(schema, dataset, scenario, hooks);
  const endpoints = g.__modesEndpoints as Record<string, (ctx: { ancestors: unknown[] }) => any>;
  const server = window.__nuagridFixtureServer!;
  return {
    server,
    root: endpoints.items!({ ancestors: [] }),
    lines: endpoints.lines!({ ancestors: [{ levelName: "items", rowKey: "r-0" }] }),
    entries: () => server.ledger(0),
    qty: (rowKey: string) => server.rows("items")!.find((r) => r.rowKey === rowKey)?.columns.qty,
  };
}
type Started = ReturnType<typeof start>;
const set = (rowKey: string, value: unknown) => [{ kind: "set" as const, rowKey, colId: "qty", value, row: {} }];
const shown = async (s: Started, rowKey: string) => {
  const p = s.root.fetchPage(req);
  await runTo(now + 10_000);
  return ((await p) as { nodes: TreeNode[] }).nodes.find((n) => n.rowKey === rowKey)?.columns.qty;
};
const commit = async (s: Started, ops: unknown[]) => {
  const p = s.root.commit(ops);
  await runTo(now + 10_000);
  return (await p) as Array<{ status: string; value?: any }>;
};

{
  const s = start("");
  check("modes: the default server is well behaved", s.server.modes().wellBehaved && s.server.modes().replica === "none" && s.server.modes().clients === 1);
  check("modes: no second client without clients=2", s.server.peerNextKey() === null && s.server.peerInsert().ok === false);
  check("modes: no footer without derived", s.server.footer("items") === null);
  const [r] = await commit(s, set("r-0", 5));
  check("default: a set answers its values", r!.status === "fulfilled" && r!.value.values.qty === 5 && r!.value.footerRows === undefined);
  check("default: a fetch right after sees the write", (await shown(s, "r-0")) === 5);
}
for (const q of ["replica=sticky", "lagRead=0.5", "missingValues=1", "normalize=1", "failAfter=0.2", "recreate=1", "lateApply=1"]) {
  check(`modes: ${q} is not well behaved`, !start(q).server.modes().wellBehaved, q);
}

// Sticky replica over the transport.
{
  const s = start("replica=sticky&readLag=6");
  await commit(s, set("r-0", 5));
  check("sticky: a fetch sees the grid's own write", (await shown(s, "r-0")) === 5);
  s.server.outsideWrite({ rowKey: "r-1" }, "qty", 9);
  check("sticky: and not an outside write yet", (await shown(s, "r-1")) === 1);
  let reads = 0;
  while ((await shown(s, "r-1")) !== 9 && reads < 10) reads++;
  check("sticky: it shows the outside write once the replica caught up", reads > 0 && reads < 10 && s.qty("r-1") === 9, reads);
}

// Lagging reads over the transport.
{
  const s = start("lagRead=1&readLag=6");
  await commit(s, set("r-0", 5));
  check("lagRead: a fetch right after a write shows the old value", (await shown(s, "r-0")) === 1);
  check("lagRead: noted on the fetch", s.entries().filter((e) => e.kind === "fetch").every((e) => e.faults.join() === "lagRead"));
  let reads = 0;
  while ((await shown(s, "r-0")) !== 5 && reads < 10) reads++;
  check("lagRead: and shows it later", reads < 10 && s.qty("r-0") === 5, reads);
}

// Answers missing values, with normalised stored values.
{
  const s = start("normalize=1");
  const [r] = await commit(s, set("r-0", 5.6));
  check("normalize: the answer restates the normalised value", r!.value.values.qty === 6 && s.qty("r-0") === 6, r);
  const t = start("normalize=1&missingValues=1");
  const [q] = await commit(t, set("r-0", 5.6));
  check("missingValues: the answer carries no values", q!.status === "fulfilled" && q!.value.values === undefined && t.entries()[0]!.faults.join() === "missingValues", q);
  check("missingValues: the next fetch shows the normalised value", (await shown(t, "r-0")) === 6);
}

// Commits failing before and after the server applied them.
for (const kind of ["set", "insert", "remove"]) {
  const s = start("failAfter=1");
  const op = kind === "set" ? set("r-0", 5)[0] : kind === "insert" ? { kind: "insert", node: node("items", "d-1") } : { kind: "remove", rowKey: "r-0" };
  const [r] = await commit(s, [op]);
  const [e] = s.entries();
  const applied = kind === "set" ? s.qty("r-0") === 5 : kind === "insert" ? s.server.rows("items")!.some((x) => x.rowKey === "d-1") : !s.server.rows("items")!.some((x) => x.rowKey === "r-0");
  check(`failAfter (${kind}): refused after the server applied it, noted`, r!.status === "rejected" && applied && e!.outcome === "refused" && e!.applied !== null && e!.faults.join() === "failAfter", { r, e });
  const b = start(kind === "remove" ? "removeFail=1" : "failRate=1");
  await commit(b, [op]);
  check(`failRate (${kind}): refused before, not applied`, b.entries()[0]!.applied === null && b.qty("r-0") === 1 && b.server.rows("items")!.length === 3);
}

// A server recreating a row on a set.
{
  const s = start("recreate=1");
  await commit(s, [{ kind: "remove", rowKey: "r-1" }]);
  check("recreate: the remove took", !s.server.rows("items")!.some((x) => x.rowKey === "r-1"));
  const [r] = await commit(s, set("r-1", 7));
  check("recreate: a set brings the row back, noted", r!.status === "fulfilled" && s.qty("r-1") === 7 && s.entries().at(-1)!.faults.join() === "recreate", s.entries().at(-1));
}

// A request given up on arriving after a later write.
{
  const s = start("lateApply=1&lateMs=300&latency=100&seed=3");
  const p = s.root.commit(set("r-0", 5));
  p.catch(() => {});
  await runTo(100 + 100);
  const [answered] = await p;
  const e = s.entries()[0]!;
  check("lateApply: answered with an error, not applied yet", answered.status === "rejected" && e.outcome === "refused" && e.applied === null && s.qty("r-0") === 1, e);
  s.server.outsideWrite({ rowKey: "r-0" }, "qty", 7);
  check("lateApply: a later write goes in first", s.qty("r-0") === 7);
  await runTo(now + 1000);
  const late = s.entries().find((x) => x.arrival === e.arrival)!;
  check("lateApply: the given-up write then lands over it", s.qty("r-0") === 5 && late.applied !== null && late.applied > late.answer! && late.faults.join() === "lateApply", late);
}

// Derived values over the transport.
{
  const s = start("derived=1");
  const first = (await (async () => {
    const p = s.root.fetchPage(req);
    await runTo(now + 1000);
    return p;
  })()) as { footerRows?: Array<{ rowKey: string; columns: Record<string, unknown> }> };
  check("derived: a fetch answers the level's footer", first.footerRows?.[0]?.rowKey === "total" && first.footerRows[0].columns.qty === 3, first.footerRows);
  const p = s.lines.commit([{ kind: "set", rowKey: "r-0-0", colId: "qty", value: 10, row: {} }]);
  await runTo(now + 1000);
  const [r] = (await p) as Array<{ status: string; value: any }>;
  check("derived: a child set restates the parent and the footer", r!.value.values.qty === 10 && r!.value.parentValues.qty === 10 && r!.value.footerRows[0].columns.qty === 10, r);
  check("derived: the parent's stored value follows", s.qty("r-0") === 10 && s.server.footer("items")!.columns.qty === 12);
  const del = s.lines.commit([{ kind: "remove", rowKey: "r-0-0" }]);
  await runTo(now + 1000);
  const [d] = (await del) as Array<{ status: string; value: any }>;
  // A parent whose last child is gone keeps the value it last computed.
  check("derived: a remove restates too", d!.value.footerRows[0].columns.qty === 0 && d!.value.parentValues.qty === 10, d);
}

// Two clients.
{
  const s = start("clients=2");
  check("clients: the mode is reported", s.server.modes().clients === 2 && s.server.modes().wellBehaved);
  const r = s.server.peerInsert();
  check("clients: the second client's insert is out of band at d2-1", r.ok && r.rowKey === "d2-1" && s.server.peerNextKey() === "d2-2" && s.entries().some((e) => e.origin === "outside" && e.kind === "insert"));
}

// URLs: what only takes effect with something else is inert.
{
  const inert = (q: string) => params.readScenario(q).inert;
  check("url: a mode without source=rest is inert", ["replica", "lagRead", "failAfter", "clients", "normalize"].every((n) => inert(`?source=memory&${n}=1`).includes(n)));
  check("url: derived needs the nested shape", inert("?source=rest&derived=1").includes("derived") && !inert("?source=rest&shape=nested&derived=1").includes("derived"));
  check("url: draftKeys=taken needs clients=2 and drafts=1", inert("?source=rest&draftKeys=taken").includes("draftKeys") && !inert("?source=rest&drafts=1&clients=2&draftKeys=taken").includes("draftKeys"));
  const sc = params.readScenario("?source=rest&replica=sticky&readLag=9&lagRead=0.3&missingValues=0.5&failAfter=0.1&recreate=0.2&lateApply=0.4&lateMs=250&normalize=1&clients=2");
  check("url: every mode is read", sc.replica === "sticky" && sc.readLag === 9 && sc.lagRead === 0.3 && sc.missingValues === 0.5 && sc.failAfter === 0.1 && sc.recreate === 0.2 && sc.lateApply === 0.4 && sc.lateMs === 250 && sc.normalize && sc.clients === 2, sc);
}

console.log(bad === 0 ? `server modes: all ${cases} cases agree` : `server modes: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
