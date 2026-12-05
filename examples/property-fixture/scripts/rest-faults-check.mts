// Hand cases for the fake REST server's transport (src/sources/rest.ts):
// when a call is taken into the store, how long its answer waits, and the
// faults it injects, each recorded in the ledger. The endpoints are driven
// directly under a virtual clock. Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/rest-faults-check.mts
//
// rest.ts imports the grid's source, so it is loaded through Vite (the
// fixture's own config). `restGridAdapter` is replaced for rest.ts only,
// to hand the endpoint factories to this script; nothing else changes.
// Exits 1 if any case disagrees.
import { createServer, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { GridSchema, TreeNode } from "@nuagrid/grid";
import type { Dataset } from "../src/dataset.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const SHIM = "\0rest-faults-grid";
const shim: Plugin = {
  name: "rest-faults-grid",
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
      `export function restGridAdapter(opts) { globalThis.__restFaultsEndpoints = opts.endpoints; return {}; }`,
    ].join("\n");
  },
};

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  plugins: [shim],
  // Other modules read the grid's source too, as the page's build does.
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const rest = (await vite.ssrLoadModule("/src/sources/rest.ts")) as typeof import("../src/sources/rest.ts");
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
const random = (await vite.ssrLoadModule("/src/random.ts")) as typeof import("../src/random.ts");
await vite.close();

// The virtual clock: rest.ts reads `setTimeout` when it waits, so these
// replace the real ones from here on. `setImmediate` stays real and drains
// the microtasks between timers.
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
/** Runs every timer due up to `until` (ms), in time then creation order. */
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

let bad = 0;
let cases = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  cases++;
  if (!ok) {
    bad++;
    console.log("FAIL", name, detail === undefined ? "" : JSON.stringify(detail));
  }
}

// Two levels: `items` (root) with `lines` under each row.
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


/** A fresh server for `query`; its root endpoints, a `lines` endpoint factory and its view. */
function start(query: string) {
  now = 0;
  timers.clear();
  const scenario = params.readScenario("?source=rest&" + query);
  rest.restSource(schema, dataset, scenario, hooks);
  const endpoints = g.__restFaultsEndpoints as Record<string, (ctx: { ancestors: unknown[] }) => any>;
  const server = window.__nuagridFixtureServer!;
  return {
    scenario,
    server,
    root: endpoints.items!({ ancestors: [] }),
    lines: () => endpoints.lines!({ ancestors: [{ levelName: "items", rowKey: "r-0" }] }),
    entries: () => server.ledger(0),
    qty: (rowKey: string) => server.rows("items")!.find((r) => r.rowKey === rowKey)!.columns.qty,
  };
}
const req = { page: 0, pageSize: 1_000_000, sort: [], filter: null };
/** Follows a promise: when (virtual ms) it settled and how. */
function watch<T>(p: Promise<T>) {
  const out: { at: number | null; ok: boolean | null; value?: T } = { at: null, ok: null };
  p.then(
    (value) => Object.assign(out, { at: now, ok: true, value }),
    () => Object.assign(out, { at: now, ok: false }),
  );
  return out;
}
const write = (rowKey: string, value: number) => [{ kind: "set" as const, rowKey, colId: "qty", value, row: {} }];
/** A commit of one op, settled as that op is: the grid's view of an insert or a remove. */
const one = (commit: Promise<PromiseSettledResult<unknown>[]>) =>
  commit.then(([result]) => (result!.status === "fulfilled" ? result!.value : Promise.reject(result!.reason)));
const latency = (seed: number, ms: number, endpoint: string, levelKey: string, n: number) =>
  Math.round(ms * (0.5 + random.keyedDraw(seed, "latency", endpoint, levelKey, n)));

// Default (no new parameter): taken in just before the answer, after the
// seeded latency; no fault recorded.
{
  const s = start("latency=200");
  const f = watch(s.root.fetchPage(req));
  const w = watch(s.root.commit(write("r-0", 5)));
  await runTo(0);
  check("default: nothing taken in before the answer", s.qty("r-0") === 1 && s.entries().every((e) => e.applied === null));
  await runTo(10_000);
  check("default: fetch answered at its latency", f.at === latency(1, 200, "fetch", "items", 0) && f.ok === true, f.at);
  check("default: write answered at its latency", w.at === latency(1, 200, "patch", "items", 0) && s.qty("r-0") === 5, w.at);
  check("default: applied is answer - 1, no faults", s.entries().every((e) => e.applied === e.answer! - 1 && e.faults.length === 0 && e.outcome === "stored"), s.entries());
}

// `apply=arrival`: taken in when the call arrives; only the answer waits.
{
  const s = start("latency=200&apply=arrival");
  watch(s.root.commit([...write("r-0", 5), ...write("r-1", 6)]));
  await runTo(0);
  check("arrival: stored before the answer", s.qty("r-0") === 5 && s.qty("r-1") === 6);
  check("arrival: applied equals arrival, still pending", s.entries().every((e) => e.applied === e.arrival && e.outcome === "pending"), s.entries());
  await runTo(10_000);
  check("arrival: answered later", s.entries().every((e) => e.outcome === "stored" && e.answer! > e.arrival));
}

// A refused call is never taken in, in either mode.
for (const mode of ["answer", "arrival"]) {
  const s = start(`latency=50&failRate=1&apply=${mode}`);
  const w = watch(s.root.commit(write("r-0", 9)));
  await runTo(10_000);
  const [e] = s.entries();
  check(`refused (${mode}): not stored, not taken in`, s.qty("r-0") === 1 && e!.applied === null && e!.outcome === "refused" && e!.faults.join() === "failRate", e);
  check(`refused (${mode}): settled rejected`, (w.value as PromiseSettledResult<unknown>[])[0]!.status === "rejected");
}

/** A seed where the first patch reorders and the second does not, with the first faster or slower. */
function reorderSeed(ms: number, firstSlower: boolean): number {
  for (let k = 1; k < 10_000; k++) {
    const r0 = random.keyedDraw(k, "reorder", "patch", "items", 0) < 0.5;
    const r1 = random.keyedDraw(k, "reorder", "patch", "items", 1) < 0.5;
    const slower = latency(k, ms, "patch", "items", 0) > latency(k, ms, "patch", "items", 1);
    if (r0 && !r1 && slower === firstSlower) return k;
  }
  return 0;
}

// `reorder` with `apply=arrival`: two edits to one cell, the first answer
// held until the second's is given (R5's shape: the store holds the second).
{
  const seed = reorderSeed(100, false);
  const s = start(`latency=100&apply=arrival&reorder=0.5&seed=${seed}`);
  const a = watch(s.root.commit(write("r-0", 1001)));
  const b = watch(s.root.commit(write("r-0", 1002)));
  await runTo(10_000);
  const [ea, eb] = s.entries();
  check("reorder: later edit answered first", b.at === latency(seed, 100, "patch", "items", 1) && a.at === b.at && eb!.answer! < ea!.answer!, { seed, a: a.at, b: b.at });
  check("reorder: held one released by the later answer", ea!.faults.join() === "reorder" && eb!.faults.length === 0, [ea, eb]);
  check("reorder: store holds the later arrival", s.qty("r-0") === 1002);
}

// `reorder` with no later call: released after `REORDER_HOLD_MS`.
{
  const s = start("latency=100&reorder=1");
  const a = watch(s.root.commit(write("r-0", 7)));
  await runTo(10_000);
  check("reorder: timeout after REORDER_HOLD_MS", a.at === latency(1, 100, "patch", "items", 0) + 3000 && s.entries()[0]!.faults.join() === "reorder-timeout", a.at);
}

// `reorder` when a later call was already answered during the latency: no
// hold, recorded as `reorder`. Seed chosen so the first patch reorders and
// is slower, and the second does not reorder.
{
  const seed = reorderSeed(400, true);
  const s = start(`latency=400&reorder=0.5&seed=${seed}`);
  const a = watch(s.root.commit(write("r-0", 1)));
  const b = watch(s.root.commit(write("r-1", 2)));
  await runTo(10_000);
  const [ea] = s.entries();
  check("reorder already out of order: not held", a.at === latency(seed, 400, "patch", "items", 0) && b.at! < a.at!, { seed, a: a.at, b: b.at });
  check("reorder already out of order: recorded as reorder", ea!.faults.join() === "reorder", ea);
}

// `hang`: never answered at `hangMs=0`, noted while pending; answered after
// `hangMs` otherwise; the root's first fetch is exempt.
{
  const s = start("latency=50&hang=1");
  const f = watch(s.root.fetchPage(req));
  const w = watch(s.root.commit(write("r-0", 3)));
  await runTo(100_000);
  const write0 = s.entries().find((e) => e.kind === "write")!;
  check("hang: root first fetch answered", f.ok === true && f.at === latency(1, 50, "fetch", "items", 0), f);
  check("hang: never answered, noted, in flight", w.at === null && write0.outcome === "pending" && write0.faults.join() === "hang" && s.server.inFlight() === 1, write0);
  const s2 = start("latency=50&hang=1&hangMs=700");
  const w2 = watch(s2.root.commit(write("r-0", 3)));
  await runTo(10_000);
  check("hang: answered after hangMs", w2.at === 700 && s2.entries()[0]!.faults.join() === "hang", w2);
}

// `worstAnswerDelay`: the jittered latency at its longest, plus the reorder
// hold, or a finite hang when that is longer; null when a call can hang for
// ever. A held answer comes within it.
{
  const worst = (query: string) => start(query).server.worstAnswerDelay();
  check("worst delay: no latency", worst("") === 0, worst(""));
  check("worst delay: the latency's jitter", worst("latency=200") === 300, worst("latency=200"));
  check("worst delay: reorder adds the hold", worst("latency=500&reorder=0.5") === 750 + 3000, worst("latency=500&reorder=0.5"));
  check("worst delay: a finite hang", worst("latency=200&hang=0.1&hangMs=5000") === 5000, worst("latency=200&hang=0.1&hangMs=5000"));
  check("worst delay: a hang shorter than the latency", worst("latency=200&hang=0.1&hangMs=100") === 300, worst("latency=200&hang=0.1&hangMs=100"));
  check("worst delay: a hang for ever", worst("latency=200&hang=0.1") === null, worst("latency=200&hang=0.1"));
  const s = start("latency=100&reorder=1");
  const bound = s.server.worstAnswerDelay()!;
  const w = watch(s.root.commit(write("r-0", 4)));
  await runTo(100_000);
  check("worst delay: a held write answered within it", w.at !== null && w.at <= bound && s.entries()[0]!.faults.join() === "reorder-timeout", { at: w.at, bound });
}

// `whole`: a fetch answered with every stored row of its level, unfiltered
// and on one page, says so in the level summary; a filtered one does not.
{
  const s = start("latency=10");
  const level = s.server.level;
  watch(s.root.fetchPage(req));
  await runTo(1000);
  check("whole: an unfiltered fetch of every row", level("items").lastFetch?.whole === true, level("items"));
  watch(s.root.fetchPage({ ...req, filter: "zzz" }));
  await runTo(2000);
  check("whole: a filtered fetch is not", level("items").lastFetch?.whole === false, level("items"));
}

// `rootLoadFail`: the root's first fetch fails; the next one is a refetch.
{
  const s = start("rootLoadFail=1");
  const f1 = watch(s.root.fetchPage(req));
  await runTo(1000);
  const f2 = watch(s.root.fetchPage(req));
  await runTo(2000);
  const [e1] = s.entries();
  check("rootLoadFail: first fetch refused", f1.ok === false && e1!.faults.join() === "rootLoadFail" && e1!.applied === null, e1);
  check("rootLoadFail: retry answered", f2.ok === true);
}

// `childLoadFail`: each child level source's first fetch draws; a source
// built again for the same key (after its parent row came back) draws again.
{
  const s = start("childLoadFail=1");
  const first = s.lines();
  const a = watch(first.fetchPage(req));
  await runTo(1000);
  const b = watch(first.fetchPage(req));
  await runTo(2000);
  const again = watch(s.lines().fetchPage(req));
  await runTo(3000);
  check("childLoadFail: first load refused, refetch answered", a.ok === false && b.ok === true);
  check("childLoadFail: a new source draws again", again.ok === false && s.entries()[2]!.faults.join() === "childLoadFail");
}

// `removeFail`: a remove refused, the row kept.
{
  const s = start("removeFail=1");
  const r = watch(one(s.root.commit([{ kind: "remove", rowKey: "r-2" }])));
  await runTo(1000);
  check("removeFail: refused, row kept", r.ok === false && s.server.rows("items")!.length === 3 && s.entries()[0]!.faults.join() === "removeFail");
}

// `drop-writes` (scratch flag): answered as saved, not stored, noted by the store.
{
  const s = start("latency=10");
  s.server.setFault("drop-writes");
  watch(s.root.commit(write("r-0", 4)));
  await runTo(1000);
  const [e] = s.entries();
  check("drop-writes: dropped and noted", s.qty("r-0") === 1 && e!.outcome === "dropped" && e!.faults.join() === "drop-writes", e);
}

// `drop-inserts` (scratch flag): answered with the row, not stored, noted.
{
  const s = start("latency=10");
  s.server.setFault("drop-inserts");
  const i = watch(one(s.root.commit([{ kind: "insert", node: node("items", "d-1") }])));
  await runTo(1000);
  const [e] = s.entries();
  check("drop-inserts: answered with the row", i.ok === true && (i.value as { rowKey: string }).rowKey === "d-1", i);
  check("drop-inserts: dropped, not stored, noted", s.server.rows("items")!.length === 3 && e!.outcome === "dropped" && e!.faults.join() === "drop-inserts", e);
}

// `store-then-refuse` (scratch flag): stored, then answered with an error,
// in either apply mode.
for (const mode of ["answer", "arrival"]) {
  const s = start(`latency=10&apply=${mode}`);
  s.server.setFault("store-then-refuse");
  const i = watch(one(s.root.commit([{ kind: "insert", node: node("items", "d-1") }])));
  await runTo(1000);
  const [e] = s.entries();
  check(`store-then-refuse (${mode}): rejected`, i.ok === false, i);
  check(`store-then-refuse (${mode}): stored, refused, taken in, noted`, s.server.rows("items")!.some((r) => r.rowKey === "d-1") && e!.outcome === "refused" && e!.applied !== null && e!.faults.join() === "store-then-refuse", e);
}

console.log(bad === 0 ? `rest faults: all ${cases} cases agree` : `rest faults: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
