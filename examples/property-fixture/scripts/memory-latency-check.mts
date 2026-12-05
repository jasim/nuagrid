// Hand cases for the in-memory source's latency (`memoryLatency=1`,
// src/sources/memory.ts): what waits (the in-memory adapter's fetches and
// commits), what the level shows meanwhile, and what
// `window.__nuagridFixtureMemory` counts. The grid's level sources, over the
// wrapped adapter, are driven directly under a virtual clock. Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/memory-latency-check.mts
//
// memory.ts imports the grid's source, so it is loaded through Vite (the
// fixture's own config). Exits 1 if any case disagrees.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { GridSchema, SortDescriptor, TreeNode } from "@nuagrid/grid";
import type { Dataset } from "../src/dataset.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  // The quiet reader imports Bombadil's browser module, which only a
  // Bombadil run provides: the two names it uses, inert.
  plugins: [
    {
      name: "bombadil-browser-stub",
      enforce: "pre" as const,
      resolveId: (id: string) => (id === "@antithesishq/bombadil/browser" ? "\0bombadil-browser" : null),
      load: (id: string) =>
        id === "\0bombadil-browser" ? "export const extract = (f) => f; export const registerCustomAction = () => {};" : null,
    },
  ],
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const memory = (await vite.ssrLoadModule("/src/sources/memory.ts")) as typeof import("../src/sources/memory.ts");
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
const random = (await vite.ssrLoadModule("/src/random.ts")) as typeof import("../src/random.ts");
const quiet = (await vite.ssrLoadModule("/spec/extract/quiet.ts")) as typeof import("../spec/extract/quiet.ts");
const scenario = (await vite.ssrLoadModule("/shared/scenario.ts")) as typeof import("../shared/scenario.ts");
const grid = (await vite.ssrLoadModule(gridIndex)) as typeof import("@nuagrid/grid");
await vite.close();

// The virtual clock: memory.ts reads `setTimeout` when it waits, so these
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

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  compare: (a: unknown, b: unknown) => String(a ?? "").localeCompare(String(b ?? "")),
});
// Two levels: `items` (root) with `lines` under each row.
const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: { name: "items", rowHeaderColumn: "none", columns: [column("id"), column("name")], options: {}, childLevels: ["lines"] },
    lines: { name: "lines", rowHeaderColumn: "none", columns: [column("id"), column("name")], options: {}, childLevels: [] },
  },
};
const node = (levelName: string, rowKey: string, name: string, children?: Record<string, TreeNode[]>): TreeNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, name },
  ...(children ? { children } : {}),
});
const dataset: Dataset = {
  nodes: [
    node("items", "r-0", "beta", { lines: [node("lines", "r-0-0", "x")] }),
    node("items", "r-1", "alpha"),
    node("items", "r-2", "gamma"),
  ],
};


/** A fresh source for `query`, its root level source, its adapter and its memory view. */
function start(query: string) {
  now = 0;
  timers.clear();
  delete g.__nuagridFixtureMemory;
  const scenario = params.readScenario("?" + query);
  const adapter = memory.memoryAdapter(schema, dataset, scenario, () => {}, undefined);
  const source = grid.inMemoryGridDataSourceOver(adapter, schema);
  const root = source.rootSource();
  return {
    scenario,
    adapter,
    source,
    root,
    view: window.__nuagridFixtureMemory,
    keys: () => root.state().snapshot.nodes.map((n) => n.rowKey).join(),
    name: (rowKey: string) => root.state().snapshot.nodes.find((n) => n.rowKey === rowKey)?.columns.name,
    cell: (rowKey: string) => root.state().snapshot.cellWrites?.get(rowKey)?.get("name")?.kind,
  };
}
/** The root rows as stored, read through a fresh adapter level (its fetch waits too). */
async function stored(adapter: ReturnType<typeof start>["adapter"]): Promise<string> {
  const f = adapter.level(grid.rootPath("items")).fetch(new AbortController().signal);
  let keys = "";
  void Promise.resolve(f.answer).then((a) => (keys = a.nodes.map((n) => n.rowKey).join()));
  await runTo(now + 1000);
  return keys;
}
/** Follows a promise: when (virtual ms) it settled and how. */
function watch<T>(p: Promise<T>) {
  const out: { at: number | null; ok: boolean | null; value?: T; error?: unknown } = { at: null, ok: null };
  p.then(
    (value) => Object.assign(out, { at: now, ok: true, value }),
    (error) => Object.assign(out, { at: now, ok: false, error }),
  );
  return out;
}
const wait = (seed: number, kind: string, levelPath: string, n: number) =>
  random.jitteredLatency(seed, 100, "memory", kind, levelPath, n);
const ROOT = "items";

// The parameters.
{
  const r = (q: string) => params.readScenario("?" + q);
  check("params: off by default", r("latency=100").memoryLatency === false);
  check("params: on with latency", r("latency=100&memoryLatency=1").memoryLatency === true);
  check("params: off without latency", r("memoryLatency=1").memoryLatency === false);
  check("params: off with source=rest", r("source=rest&latency=100&memoryLatency=1").memoryLatency === false);
  check("params: draftKeys", r("").draftKeys === "fixture" && r("draftKeys=default").draftKeys === "default" && r("draftKeys=x").draftKeys === "fixture");
  check("params: refreshDelay is REST's", r("source=rest").refreshDelay === params.DEFAULT_REFRESH_DELAY && r("source=rest&refreshDelay=0").refreshDelay === 0 && r("refreshDelay=0").inert.includes("refreshDelay"));
}

// Off: the in-memory source as it is, ready at once, no view.
{
  const s = start("latency=100");
  check("off: ready at once, no view", s.root.state().status === "ready" && s.view === undefined);
}

// The first load: no rows until the wait ends; the view counts it.
{
  const s = start("latency=100&memoryLatency=1");
  const w = wait(1, "load", ROOT, 0);
  const first = s.root.state();
  check("load: initialLoading, no rows", first.status === "initialLoading" && first.snapshot.nodes.length === 0);
  check("load: same state across reads", s.root.state() === first);
  check("load: one call in flight", s.view!.inFlight() === 1 && s.view!.calls() === 1 && s.view!.gen() >= 1);
  let notified = 0;
  s.root.subscribe(() => notified++);
  await runTo(w - 1);
  check("load: still loading before its wait", s.root.state().status === "initialLoading");
  await runTo(w);
  check("load: ready after its wait", s.root.state().status === "ready" && s.keys() === "r-0,r-1,r-2" && notified === 1, notified);
  check("load: answered", s.view!.inFlight() === 0);
}

// A child level waits for its own first load.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const child = s.source.resolveChild(grid.rootPath("items"), "r-0", "lines");
  check("child: initialLoading", child.state().status === "initialLoading");
  await runTo(2000);
  check("child: ready", child.state().status === "ready" && child.state().snapshot.nodes.length === 1);
}

// A sort: the level refreshes with its rows as they were, `current()` gives
// the request at once, and the rows are sorted when the fetch's wait ends.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const sort: SortDescriptor[] = [{ colId: "name", direction: "asc" }];
  const p = watch(s.root.query!.sort!.set(sort));
  const w = wait(1, "load", ROOT, 1);
  check("sort: refreshing, rows unchanged", s.root.state().status === "refreshing" && s.keys() === "r-0,r-1,r-2", s.root.state().status);
  check("sort: current is the request", JSON.stringify(s.root.query!.sort!.current()) === JSON.stringify(sort));
  check("sort: in flight", s.view!.inFlight() === 1);
  await runTo(1000 + w);
  check("sort: applied and answered", s.root.state().status === "ready" && s.keys() === "r-1,r-0,r-2" && p.ok === true && p.at === 1000 + w, p);
  check("sort: answer names the shown state", p.value?.kind === "ready" && p.value.state === s.root.state());
  check("sort: answered", s.view!.inFlight() === 0);
}

// Supersession: a filter while a sort waits. The sort answers `superseded`
// at once (its fetch is aborted and counts as answered); the rows come from
// the filter's fetch, which carries both.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const a = watch(s.root.query!.sort!.set([{ colId: "name", direction: "desc" }]));
  await runTo(1001);
  const b = watch(s.root.query!.filter!.set("a"));
  await drain();
  check("supersede: first answered superseded at once", a.ok === true && a.value?.kind === "superseded" && s.view!.inFlight() === 1, { a, inFlight: s.view!.inFlight() });
  await runTo(1001 + wait(1, "load", ROOT, 2));
  // Names with "a": beta, alpha, gamma; descending: gamma, beta, alpha.
  check("supersede: both applied", s.keys() === "r-2,r-0,r-1" && b.ok === true && s.view!.inFlight() === 0, s.keys());
}

// A superseded request never shows: a no-match filter that a later sort
// replaces before its rows land never empties the level.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const seen: string[] = [];
  s.root.subscribe(() => seen.push(s.root.state().status + ":" + s.keys()));
  s.root.query!.filter!.set("zzqx-no-match");
  await runTo(1001);
  s.root.query!.filter!.set("a");
  await runTo(5000);
  check("supersede: the replaced request's rows never show", seen.every((x) => x !== "ready:") && seen.at(-1) === "ready:r-0,r-1,r-2", seen);
}

// A sort during the first load supersedes it; the level stays initialLoading.
{
  const s = start("latency=100&memoryLatency=1");
  const p = watch(s.root.query!.sort!.set([{ colId: "name", direction: "asc" }]));
  check("first-load supersede: still initialLoading", s.root.state().status === "initialLoading");
  await runTo(2000);
  check("first-load supersede: sorted rows", s.root.state().status === "ready" && s.keys() === "r-1,r-0,r-2" && p.ok === true);
}

// A cell write: shown at once and pending until its commit's wait ends;
// then the level fetches again (the in-memory refresh delay is 0), and that
// fetch waits too. A second write to the cell while the first is out waits
// its turn (one commit at a time) and stays pending until its own answer.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  s.root.write!.edit([{ rowKey: "r-0", colId: "name", value: "one" }]);
  check("write: shown at once, pending", s.name("r-0") === "one" && s.cell("r-0") === "pending");
  check("write: its commit in flight", s.view!.inFlight() === 1);
  const c0 = wait(1, "commit", ROOT, 0);
  await runTo(1001);
  s.root.write!.edit([{ rowKey: "r-0", colId: "name", value: "two" }]);
  check("write: the later write shown, pending", s.name("r-0") === "two" && s.cell("r-0") === "pending");
  check("write: the later write waits its turn", s.view!.inFlight() === 1);
  await runTo(1000 + c0);
  check("write: still pending after the first answer", s.cell("r-0") === "pending" && s.name("r-0") === "two", s.cell("r-0"));
  await runTo(5000);
  check("write: settled", s.root.state().snapshot.cellWrites === undefined && s.view!.inFlight() === 0 && s.root.state().status === "ready" && s.name("r-0") === "two");
  check("write: stored", (await stored(s.adapter)) === "r-0,r-1,r-2");
}

// The refresh after a write: the cell is no longer pending once its commit
// is answered, and the level fetches at once; nothing waits after that
// fetch lands.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  s.root.write!.edit([{ rowKey: "r-1", colId: "name", value: "zeta" }]);
  const c0 = wait(1, "commit", ROOT, 0);
  await runTo(1000 + c0);
  check("refresh: answered, not pending", s.cell("r-1") === undefined && s.name("r-1") === "zeta", s.cell("r-1"));
  check("refresh: the level's fetch is out", s.view!.inFlight() === 1);
  await runTo(1000 + c0 + wait(1, "load", ROOT, 1));
  check("refresh: landed", s.view!.inFlight() === 0 && s.name("r-1") === "zeta" && s.root.state().status === "ready");
}

// An insert: a draft saved shows as saving, and is a data row once its
// commit's wait ends.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const draft = node("items", "n-1", "new");
  s.root.write!.addDraft(draft, { atIndex: 3 });
  const p = watch(s.root.write!.saveDraft("n-1"));
  await drain();
  const drafts = () => s.root.state().snapshot.drafts ?? [];
  check("insert: saving", p.ok === null && drafts().some((d) => d.rowKey === "n-1" && d.state.kind === "saving") && !s.keys().includes("n-1") && s.view!.inFlight() === 1, drafts());
  await runTo(1000 + wait(1, "commit", ROOT, 0));
  check("insert: saved and answered", p.ok === true && s.keys().includes("n-1") && !drafts().some((d) => d.rowKey === "n-1"), { p, keys: s.keys() });
  await runTo(3000);
  check("insert: stored", (await stored(s.adapter)).split(",").includes("n-1") && s.view!.inFlight() === 0);
}

// A removal: the row leaves the view at once, and the remove settles when
// its commit's wait ends.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const p = watch(s.root.write!.remove(["r-1"]));
  await drain();
  check("remove: gone at once, pending", p.ok === null && !s.keys().includes("r-1") && s.view!.inFlight() === 1, s.keys());
  await runTo(3000);
  check("remove: answered", p.ok === true && p.value?.[0]?.outcome === "removed" && !s.keys().includes("r-1") && s.view!.inFlight() === 0, p);
}

// Dispose with a load waiting: answered `disposed`, nothing left in flight.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const p = watch(s.root.query!.sort!.set([{ colId: "name", direction: "asc" }]));
  s.source.dispose();
  await runTo(2000);
  check("dispose: load answered disposed", p.ok === true && p.value?.kind === "disposed" && s.view!.inFlight() === 0, p);
}

// Dispose with a commit out and a write queued behind it: the commit out is
// still applied when its wait ends, as a server would; the queued write is
// dropped unsent; both callers' promises reject at once with the closed
// reason.
{
  const s = start("latency=100&memoryLatency=1");
  await runTo(1000);
  const rem = watch(s.root.write!.remove(["r-2"]));
  s.root.write!.addDraft(node("items", "n-1", "new"), { atIndex: 0 });
  const ins = watch(s.root.write!.saveDraft("n-1"));
  await drain();
  check("dispose: one commit out, one queued", s.view!.inFlight() === 1);
  s.source.dispose();
  await drain();
  check("dispose: both promises reject at once, closed", rem.ok === false && ins.ok === false && rem.error instanceof grid.DataSourceClosedError && ins.error instanceof grid.DataSourceClosedError, { rem, ins });
  await runTo(5000);
  check("dispose: the commit out landed, the queued insert never sent", (await stored(s.adapter)) === "r-0,r-1" && s.view!.inFlight() === 0);
}

// The quiet reader counts a waiting in-memory call, which shows nowhere in
// the grid's levels (a removal, a write on a disposed level).
{
  const fake = (inFlight: number) => ({
    __nuagridDebug: { runtime: () => "live" },
    __nuagridHost: {
      runtime: () => ({
        registeredLevels: () => [{ path: ROOT, data: { state: () => ({ status: "ready", snapshot: {} }) }, drafts: { get: () => [] } }],
      }),
    },
    __nuagridFixtureMemory: { gen: () => 1, calls: () => 3, inFlight: () => inFlight },
  }) as unknown as Window;
  const waiting = quiet.quietNow(fake(1));
  check("quiet: an in-memory call waiting", waiting.quiet === false && waiting.why === "memory call waiting" && waiting.stamp === "0:memory:1:3", waiting);
  check("quiet: none waiting", quiet.quietNow(fake(0)).quiet === true);
}

// The shared gate and what it makes of when calls answer.
{
  const q = (s: string) => new URLSearchParams(s);
  check("scenario: gate", scenario.memoryLatencyOn(q("latency=100&memoryLatency=1")) && !scenario.memoryLatencyOn(q("latency=0&memoryLatency=1")) && !scenario.memoryLatencyOn(q("latency=1.5&memoryLatency=1")) && !scenario.memoryLatencyOn(q("source=rest&latency=100&memoryLatency=1")));
  check("scenario: calls answer at once", scenario.callsAnswerAtOnce(q("")) && scenario.callsAnswerAtOnce(q("latency=100")) && !scenario.callsAnswerAtOnce(q("latency=100&memoryLatency=1")) && !scenario.callsAnswerAtOnce(q("source=rest")));
}

// The jitter is the REST source's: same rule, other keys.
check(
  "jitter: half to one and a half times latency",
  [0, 1, 2, 3, 4].every((n) => {
    const ms = wait(7, "load", ROOT, n);
    return ms >= 50 && ms <= 150;
  }) && random.jitteredLatency(1, 0, "x") === 0,
);

console.log(bad === 0 ? `memory latency: all ${cases} cases agree` : `memory latency: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
