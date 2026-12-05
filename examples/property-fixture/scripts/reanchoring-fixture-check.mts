// Hand cases for the re-anchoring fixture parameters: `clickActivation`
// (src/params.ts, src/schema.ts), `boundaryDelay` (src/params.ts), the
// paging probe's fetch tagging for a load that starts its fetch later
// (src/paging-probe.ts `tagFetches`, `withBoundary`), the waiting count of a
// deferred turn (src/App.tsx `deferredTurn`, with no runtime mounted) and
// which boundary call is current (shared/paging-probe.ts
// `currentBoundaryCall`). Without either parameter the scenario and the
// schema are as before. Run from
// examples/property-fixture:
//
//   node --experimental-strip-types scripts/reanchoring-fixture-check.mts
//
// The modules import the grid, so they are loaded through Vite (the
// fixture's own config). Exits 1 if any case disagrees.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { CellActivationContext, GridSchema, SourceLoadResult } from "@nuagrid/grid";
import type { PagingProbe } from "../shared/paging-probe.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");
const presetIndex = path.resolve(fixture, "../../packages/grid/src/column-preset/index.ts");
const lookupIndex = path.resolve(fixture, "../../packages/grid/src/lookup/index.ts");

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  resolve: {
    alias: [
      { find: /^@nuagrid\/grid$/, replacement: gridIndex },
      { find: /^@nuagrid\/grid\/column-preset$/, replacement: presetIndex },
      { find: /^@nuagrid\/grid\/lookup$/, replacement: lookupIndex },
    ],
  },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
const schemaModule = (await vite.ssrLoadModule("/src/schema.ts")) as typeof import("../src/schema.ts");
const probeModule = (await vite.ssrLoadModule("/src/paging-probe.ts")) as typeof import("../src/paging-probe.ts");
const appModule = (await vite.ssrLoadModule("/src/App.tsx")) as typeof import("../src/App.tsx");
const sharedProbe = (await vite.ssrLoadModule("/shared/paging-probe.ts")) as typeof import("../shared/paging-probe.ts");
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

const read = (q: string) => params.readScenario(q);

// --- clickActivation
{
  const off = read("?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60");
  check("clickActivation absent: off", off.clickActivation === false && off.inert.length === 0, off);
  const on = read("?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60&clickActivation=1");
  check("clickActivation=1 under a cell preset: on", on.clickActivation === true && on.inert.length === 0, on);
  const dflt = read("?clickActivation=1");
  check("clickActivation=1 under the default preset: on", dflt.clickActivation === true && dflt.inert.length === 0, dflt);
  const list = read("?interaction=ROW_MULTISELECT_LIST&clickActivation=1");
  check("clickActivation=1 under a row list: on (the grid decides what it does)", list.clickActivation === true && list.inert.length === 0, list);
  const other = read("?clickActivation=yes");
  check("clickActivation=yes: off, not inert", other.clickActivation === false && other.inert.length === 0, other);
}

// --- the schema with and without clickActivation
const recorders = { recordRowRender: () => {}, recordCellRender: () => {} };
const schemaOf = (q: string) => schemaModule.buildSchema(params.readScenario(q), recorders);
const startsOn = (s: GridSchema, level: string, col: string) => {
  const c = s.levels[level]!.columns.find((x) => x.id === col);
  return c && c.activation ? c.activation.startsOn.slice() : null;
};
{
  const off = schemaOf("?shape=flat");
  for (const c of off.levels.items!.columns) {
    check("no clickActivation: column " + c.id + " has no activation", c.activation === undefined, c.activation);
  }
  const on = schemaOf("?shape=flat&clickActivation=1");
  check("clickActivation: items.id starts on click", JSON.stringify(startsOn(on, "items", "id")) === '["click"]', startsOn(on, "items", "id"));
  const others = on.levels.items!.columns.filter((c) => c.id !== "id" && c.activation !== undefined).map((c) => c.id);
  check("clickActivation: no other column gets one", others.length === 0, others);
  const idCol = on.levels.items!.columns.find((c) => c.id === "id")!;
  check("clickActivation: run does nothing", idCol.activation!.run({} as CellActivationContext) === undefined);
  const nested = schemaOf("?shape=nested&clickActivation=1");
  for (const level of ["items", "lines", "notes"]) {
    check("nested clickActivation: " + level + ".id starts on click", JSON.stringify(startsOn(nested, level, "id")) === '["click"]', startsOn(nested, level, "id"));
  }
  const nestedOff = schemaOf("?shape=nested");
  const nestedOn = schemaOf("?shape=nested&clickActivation=1");
  check(
    "nested: the expansion column keeps its own activation",
    JSON.stringify(startsOn(nestedOff, "items", "name")) === JSON.stringify(startsOn(nestedOn, "items", "name")),
    [startsOn(nestedOff, "items", "name"), startsOn(nestedOn, "items", "name")],
  );
  const tree = schemaOf("?shape=tree-mixed&clickActivation=1");
  check("tree clickActivation: items.id starts on click", JSON.stringify(startsOn(tree, "items", "id")) === '["click"]', startsOn(tree, "items", "id"));
}

// --- boundaryDelay
{
  const plain = read("?source=rest&pageSize=20&rows=200&boundary=1&latency=400");
  check("boundaryDelay absent: 0", plain.boundaryDelay === 0 && plain.inert.length === 0, plain);
  const on = read("?source=rest&pageSize=20&rows=200&boundary=1&latency=400&boundaryDelay=2000");
  check("boundaryDelay=2000 with boundary: 2000", on.boundaryDelay === 2000 && on.inert.length === 0, on);
  const clamped = read("?source=rest&pageSize=20&boundary=1&boundaryDelay=999999");
  check("boundaryDelay clamped to 60000", clamped.boundaryDelay === 60000, clamped);
  const malformed = read("?source=rest&pageSize=20&boundary=1&boundaryDelay=soon");
  check("boundaryDelay malformed: 0", malformed.boundaryDelay === 0 && malformed.inert.length === 0, malformed);
  const noBoundary = read("?source=rest&pageSize=20&boundaryDelay=2000");
  check("boundaryDelay without boundary: inert", noBoundary.boundaryDelay === 0 && noBoundary.inert.indexOf("boundaryDelay") >= 0, noBoundary);
  const noPaging = read("?boundary=1&boundaryDelay=2000");
  check(
    "boundaryDelay without paging: inert with boundary",
    noPaging.boundaryDelay === 0 && noPaging.inert.indexOf("boundaryDelay") >= 0 && noPaging.inert.indexOf("boundary") >= 0,
    noPaging,
  );
}

// --- the probe: a fetch started later is still tagged with its call
{
  const rec = probeModule.startPagingProbe({ pager: () => null, stored: () => null, storedKeys: () => [] });
  const probe = window.__nuagridFixturePaging!;
  const entry: Parameters<typeof rec.boundary>[0] = { kind: "cell", direction: "after", extend: false, originRowId: "r", originColId: "c", colPolicy: "preserve", fromPage: 0, toPage: 1 };
  // The probe reads only a load answer's `kind`.
  const ready: SourceLoadResult = { kind: "ready", state: { status: "ready", snapshot: { nodes: [], epoch: 1 } } };
  const fetchEntry = { page: 1, pageSize: 20, sort: [], filter: null, totalCount: 40, keys: [] };

  // At once: the fetch started inside `start` carries the call.
  const now = rec.boundary(entry);
  const nowLoad = rec.withBoundary(now, () => rec.tagFetches(now, () => {
    rec.fetched(rec.fetchStarted(), fetchEntry);
    return Promise.resolve(ready);
  }));
  check("at once: pending", probe.boundary.find((b) => b.seq === now)!.settled === "pending");
  check("at once: fetch tagged", probe.fetches[probe.fetches.length - 1]!.boundarySeq === now, probe.fetches);
  await nowLoad;
  check("at once: landed", probe.boundary.find((b) => b.seq === now)!.settled === "landed");

  // Later: nothing starts inside `start`; the fetch started later carries the call.
  const later = rec.boundary(entry);
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const laterLoad = rec.withBoundary(later, () =>
    gate.then(() =>
      rec.tagFetches(later, () => {
        rec.fetched(rec.fetchStarted(), fetchEntry);
        return Promise.resolve(ready);
      }),
    ),
  );
  check("later: pending before the fetch", probe.boundary.find((b) => b.seq === later)!.settled === "pending");
  rec.fetched(rec.fetchStarted(), fetchEntry);
  check("later: a fetch outside the call is untagged", probe.fetches[probe.fetches.length - 1]!.boundarySeq === null, probe.fetches);
  release();
  await laterLoad;
  check("later: its fetch tagged", probe.fetches[probe.fetches.length - 1]!.boundarySeq === later, probe.fetches);
  check("later: landed", probe.boundary.find((b) => b.seq === later)!.settled === "landed");

  // A deferred turn with no runtime mounted (none is here) turns nothing,
  // settles `disposed`, and is counted as waiting only until its wait ends.
  const gone = rec.boundary(entry);
  let turned = false;
  const goneLoad = rec.withBoundary(gone, () =>
    appModule.deferredTurn(20, rec, () => {
      turned = true;
      return Promise.resolve(ready);
    }),
  );
  check("deferred: waiting while it waits", probe.turnsWaiting === 1, probe.turnsWaiting);
  await goneLoad;
  check("deferred: no runtime, no turn", turned === false);
  check("deferred: no runtime, disposed", probe.boundary.find((b) => b.seq === gone)!.settled === "disposed");
  check("deferred: not waiting after its wait", probe.turnsWaiting === 0, probe.turnsWaiting);

  // The current call: the latest of this generation handed a load.
  const current = (p: PagingProbe) => sharedProbe.currentBoundaryCall(p)?.seq ?? null;
  const handed = rec.boundary(entry);
  rec.withBoundary(handed, () => new Promise(() => {}));
  const declined = rec.boundary(entry);
  check("current: the latest handed call, not a later declined one", current(probe) === handed && declined > handed, current(probe));
  check("current: none in another generation", current({ ...probe, generation: probe.generation + 1 }) === null);
}

console.log(bad === 0 ? `re-anchoring fixture: all ${cases} cases agree` : `re-anchoring fixture: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
