// Hand cases for the lifecycle log (src/lifecycle.ts) and the forced faults
// (src/source-faults.ts),
// on real runtimes over a small adapter of their own, read through the
// grid's kernel: a runtime's record from creation to disposal, a source
// shared by two runtimes counting the calls made after its dispose, events
// tagged with their runtime, a bad insert identity the grid reads as a lost
// answer, a notify-throw whose fetch the grid rejects until a later fetch
// lands, and the insert log's stamps (src/insert-log.ts) on the inserts of
// two runtimes, each with its own data source. Run from
// examples/property-fixture:
//
//   node --experimental-strip-types scripts/lifecycle-check.mts
//
// Both import the grid, so they are loaded through Vite (the fixture's own
// config). Exits 1 if any case disagrees.
import { createServer } from "vite";
import type { GridAdapter, GridDataSource, GridPath, GridRuntime, GridSchema, TreeNode } from "@nuagrid/grid";
import type { RuntimeOwner } from "../src/lifecycle-view.ts";
import type { TrackedSource } from "../src/lifecycle.ts";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
const lifecycle = (await vite.ssrLoadModule("/src/lifecycle.ts")) as typeof import("../src/lifecycle.ts");
const sourceFaults = (await vite.ssrLoadModule("/src/source-faults.ts")) as typeof import("../src/source-faults.ts");
const insertLog = (await vite.ssrLoadModule("/src/insert-log.ts")) as typeof import("../src/insert-log.ts");
const testing = (await vite.ssrLoadModule(
  path.resolve(fixture, "../../packages/grid/testing/index.ts"),
)) as typeof import("../../../packages/grid/testing/index.ts");
const grid = (await vite.ssrLoadModule(gridIndex)) as typeof import("@nuagrid/grid");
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

const column = (id: string) => ({ id, name: id, renderCell: ({ value }: { value: unknown }) => String(value ?? "") });
const schema: GridSchema = {
  rootLevel: "rows",
  levels: { rows: { name: "rows", rowHeaderColumn: "none", columns: [column("name")], options: {}, childLevels: [] } },
};

type Adapter = GridAdapter & { readonly rootPath: GridPath };

// A writable flat adapter that answers at once, stores rows under their own
// key, and tells the grid when `publish` says its rows changed.
function rowsAdapter(): { adapter: Adapter; publish(): void } {
  let nodes: TreeNode[] = ["a", "b", "c"].map((k) => ({ rowKey: k, levelName: "rows", columns: { name: k } }));
  let notify: ((path: GridPath) => void) | null = null;
  const root = grid.rootPath("rows");
  const adapter: Adapter = {
    rootPath: root,
    level: () => ({
      fetch: () => ({ request: null, answer: { nodes } }),
      commit: (ops) =>
        ops.map((op) => {
          if (op.kind === "insert") {
            nodes = [...nodes, op.node];
            return { status: "fulfilled", value: op.node };
          }
          if (op.kind === "remove") nodes = nodes.filter((n) => n.rowKey !== op.rowKey);
          else nodes = nodes.map((n) => (n.rowKey === op.rowKey ? { ...n, columns: { ...n.columns, [op.colId]: op.value } } : n));
          return { status: "fulfilled", value: {} };
        }),
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
    onRowsChanged(fn) {
      notify = fn;
      return () => {
        notify = null;
      };
    },
  };
  return {
    adapter,
    publish: () => notify?.(root),
  };
}

/** The kernel over `adapter`. */
function sourceOver(adapter: Adapter): GridDataSource {
  return grid.syncGridDataSource(adapter);
}

/** The kernel over a fresh `rowsAdapter`. */
function rowsSource(): { source: GridDataSource; publish(): void } {
  const made = rowsAdapter();
  return { source: sourceOver(made.adapter), publish: made.publish };
}

let mounted: GridRuntime | null = null;
lifecycle.installLifecycle(() => mounted);
const lc = () => window.__nuagridFixtureLifecycle!;
const recorders = testing.createDebugRecorders();
const events = () => recorders.read.events();

function make(tracked: TrackedSource, mount: number, owner: RuntimeOwner) {
  const start = lifecycle.startRuntime(mount, owner, tracked, recorders);
  const runtime = grid.createGridRuntime({ schema, dataSource: tracked.source, on: start.on, onObserverError: start.onObserverError });
  start.created(runtime);
  return runtime;
}

// A runtime's record, from creation to disposal by the page.
{
  const tracked = lifecycle.trackedSource(rowsSource().source, "page");
  const runtime = make(tracked, lifecycle.nextMount(), "page");
  mounted = runtime;
  const record = () => lc().runtimes().at(-1)!;
  check("created runtime is recorded", record().created === true && record().owner === "page" && record().source === tracked.record.id, record());
  check("mounted runtime is named", record().mounted === true, record());
  check("live runtime is not disposed or faulted", record().disposed === false && record().disposedBy === null && record().faulted === false, record());
  mounted = null;
  lifecycle.disposeFromPage(runtime);
  check("the page's disposal is named", record().disposed === true && record().disposedBy === "page", record());
  const source = lc().sources().find((s) => s.id === tracked.record.id)!;
  check("the runtime disposed its source once", source.disposeCount === 1 && source.callsAfterDispose === 0, source);
  check("faults are not installed without faults=1", g.__nuagridFixtureFaults === undefined);
}

// One source handed to two runtimes, disposed by something other than the
// page: the second's calls come after the first disposed it.
{
  const tracked = lifecycle.trackedSource(rowsSource().source, "shared");
  const mount = lifecycle.nextMount();
  const first = make(tracked, mount, "useGridRuntimeEffect");
  first.dispose();
  check("another disposal is not the page's", lc().runtimes().at(-1)!.disposed === true && lc().runtimes().at(-1)!.disposedBy === null);
  const second = make(tracked, mount, "useGridRuntimeEffect");
  const source = lc().sources().find((s) => s.id === tracked.record.id)!;
  const ids = lc().runtimes().slice(-2).map((r) => r.id);
  check("shared source lists both runtimes", JSON.stringify(source.runtimes) === JSON.stringify(ids), { source, ids });
  check("calls after dispose are counted and named", source.callsAfterDispose > 0 && source.lateCalls[0] === "rootSource", source);
  second.dispose();
  check("a second dispose is a late call", source.disposeCount === 1 && lc().sources().find((s) => s.id === tracked.record.id)!.disposeCount === 2);
  const runtimes = lc().runtimes().slice(-2);
  check("both share one mount", runtimes[0]!.mount === runtimes[1]!.mount, runtimes);
}

// Events reach the recorders' log, tagged with their runtime.
{
  const tracked = lifecycle.trackedSource(rowsSource().source, "page");
  const runtime = make(tracked, lifecycle.nextMount(), "page");
  const id = lc().runtimes().at(-1)!.id;
  await runtime.root.createRow({ rowKey: "x", levelName: "rows", columns: { name: "x" } });
  const tagged = events().filter((e) => e.runtime === id);
  check("events are tagged with their runtime", tagged.some((e) => e.type === "saved" && e.afterDispose === false), tagged);
  runtime.dispose();
}

// Forced faults: a bad insert identity. The grid reads an answer without the
// saved row's key as a lost answer: the draft may have been saved, the
// level fetches at once, and the fetch shows the stored key, so the row is
// saved. The runtime does not fault.
{
  const tracked = lifecycle.trackedSource(sourceOver(sourceFaults.faultingAdapter(rowsAdapter().adapter)), "page");
  const runtime = make(tracked, lifecycle.nextMount(), "page");
  const faults = window.__nuagridFixtureFaults!;
  check("faults are installed with faulting sources", faults !== undefined);
  check("arming answers armed", faults.armBadInsertIdentity() === "armed" && faults.armed());
  check("arming twice answers already armed", faults.armBadInsertIdentity() === "already armed");
  await runtime.root.createRow({ rowKey: "y", levelName: "rows", columns: { name: "y" } }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  const last = faults.log().at(-1)!;
  check("the armed fault fires once, on a level", !faults.armed() && last.result === "answered y as an empty key" && last.path !== null, faults.log());
  const keys = runtime.root.data.state().snapshot.nodes.map((n) => n.rowKey);
  check("the fetch that follows shows the stored row", keys.includes("y"), keys);
  check("the runtime did not fault", lc().runtimes().at(-1)!.faulted === false);
  runtime.dispose();
}

// Forced faults: a notify-throw. The fetch it leads to answers a duplicate
// row key, which the grid rejects: the level is in `refreshError` with its
// last rows, until the next fetch lands.
{
  const made = rowsAdapter();
  const tracked = lifecycle.trackedSource(sourceOver(sourceFaults.faultingAdapter(made.adapter)), "page");
  const runtime = make(tracked, lifecycle.nextMount(), "page");
  const faults = window.__nuagridFixtureFaults!;
  const root = grid.rootPath("rows");
  check("an unknown path has no level", faults.notifyThrow("nowhere") === "no level");
  check("notify-throw publishes", faults.notifyThrow(root) === "published");
  const status = runtime.root.data.state().status;
  check("the grid rejects the answer", status === "refreshError", status);
  check("the level keeps its last snapshot", runtime.root.data.state().snapshot.nodes.length === 3);
  made.publish();
  check("the next publish is read again", runtime.root.data.state().status === "ready", runtime.root.data.state().status);
  check("the runtime did not fault", lc().runtimes().at(-1)!.faulted === false);
  runtime.dispose();
  check("a disposed level has no subscriber", faults.notifyThrow(root) === "no level");
}

// The insert log stamps each insert with the lifecycle id of the newest
// runtime made with its data source and the server it went to. A data
// source serves one grid: each runtime here has its own, and the older one
// inserts after the newer one was made.
{
  const all = () => window.__nuagridFixtureInserts?.all() ?? [];
  const mount = lifecycle.nextMount();
  const madeWith = (serverGen: number | null) => {
    const stamps = { runtime: 0, serverGen };
    const tracked = lifecycle.trackedSource(sourceOver(insertLog.insertLoggedAdapter(rowsAdapter().adapter, stamps)), "fresh");
    const start = lifecycle.startRuntime(mount, "useGridRuntimeEffect", tracked, recorders);
    stamps.runtime = start.id;
    const runtime = grid.createGridRuntime({ schema, dataSource: tracked.source, on: start.on, onObserverError: start.onObserverError });
    start.created(runtime);
    return { runtime, id: start.id, stamps };
  };
  const first = madeWith(7);
  const second = madeWith(7);
  // The first runtime inserts after the second was made.
  await first.runtime.root.createRow({ rowKey: "s1", levelName: "rows", columns: { name: "s1" } });
  await second.runtime.root.createRow({ rowKey: "s2", levelName: "rows", columns: { name: "s2" } });
  const s1 = all().find((r) => r.rowKey === "s1");
  const s2 = all().find((r) => r.rowKey === "s2");
  check("an insert is stamped with its own runtime's lifecycle id", s1?.runtime === first.id && s2?.runtime === second.id && first.id !== second.id, { s1, s2, first: first.id, second: second.id });
  check("an insert is stamped with its server", s1?.serverGen === 7 && s2?.serverGen === 7, { s1, s2 });
  check("an insert is logged as saved under its key", s1?.status === "saved" && s1?.savedKey === "s1", s1);
  check("the lifecycle log knows both ids", lc().runtimes().some((r) => r.id === first.id) && lc().runtimes().some((r) => r.id === second.id));
  // A runtime made again with the same data source: its inserts carry its id.
  const again = lifecycle.startRuntime(mount, "useGridRuntimeEffect", lifecycle.trackedSource(rowsSource().source, "shared"), recorders);
  first.stamps.runtime = again.id;
  await first.runtime.root.createRow({ rowKey: "s4", levelName: "rows", columns: { name: "s4" } });
  check("the stamps follow the newest runtime made with the source", all().find((r) => r.rowKey === "s4")?.runtime === again.id);
  const memory = madeWith(null);
  await memory.runtime.root.createRow({ rowKey: "s3", levelName: "rows", columns: { name: "s3" } });
  check("an in-memory insert has no server", all().find((r) => r.rowKey === "s3")?.serverGen === null);
  first.runtime.dispose();
  second.runtime.dispose();
  memory.runtime.dispose();
}

console.log(bad === 0 ? `lifecycle check: all ${cases} cases agree` : `lifecycle check: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
