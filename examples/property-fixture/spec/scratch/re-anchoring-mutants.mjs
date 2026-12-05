// Kind of module: scratch mutation script (run by hand or by the orchestrator;
// not a spec). Mutation proofs for the re-anchoring rules
// (properties/re-anchoring.ts) that no page-side break can reach: each mutant
// breaks one piece of the grid's own code, the test page is built with it,
// the grid's source is put back at once, and the mutant's spec runs on the
// broken build. The rule named for the mutant must fail. The break modes in
// re-anchoring-broken.ts cover the other rules.
//
// - `no-prune-selection`: the runtime stops pruning the stored row selection
//   when the displayed rows change (`cursorManager.pruneRowSelection`), so a
//   selected row that left stays stored. `selectionWithinDisplayed` must fail.
//   Every public route to the stored selection normalizes it at the write, so
//   only a change to the pruning can leave a stray row.
// - `boundary-load-never-settles`: the REST level source publishes a
//   fetched page as `ready` but never settles the load's promise
//   (`settleAwaitedLoad(result)` after a fetch lands, in
//   rest-level-source.ts), so the boundary load the page handed the grid
//   (the root's `refetch()`, src/App.tsx `turnPage`) stays pending while the
//   server is idle and the level is ready, until a later refetch supersedes
//   it. The "pending" half of `boundaryNeverLeftPending` must fail. Other
//   rules may fail too (every awaited refetch hangs the same way).
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
// The unmutated page is built again at the end whatever happened, so a later
// `--no-build` run never serves a mutant.
//
// `--check` only counts every mutant's anchors (mutants.mjs `checkAnchors`:
// each must match exactly once) and builds and runs nothing. Run it after
// any change to the grid's code the mutants patch.
//
//   node spec/scratch/re-anchoring-mutants.mjs [--port 4790] [--time 4m] [--check] [name ...]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAnchors, requireAnchor } from "./mutants.mjs";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const core = path.resolve(fixture, "../../packages/grid/src/core");
const runtime = path.join(core, "runtime/runtime.ts");
const restLevelSource = path.join(core, "data-sources/rest/rest-level-source.ts");

const SELECTION = "?interaction=ROW_MULTISELECT_LIST&shape=tree-deep&memoryLatency=1&latency=200&replace=1";
const BOUNDARY = "?source=rest&pageSize=20&rows=200&boundary=1&latency=400";

const MUTANTS = [
  {
    // The selection is no longer pruned when the displayed rows change.
    name: "no-prune-selection",
    rule: "selectionWithinDisplayed",
    spec: "spec/re-anchoring.ts",
    url: SELECTION,
    edits: [[runtime, "      cursorManager.pruneRowSelection(path);\n      closeEditorsOffDisplay();", "      closeEditorsOffDisplay();"]],
  },
  {
    // A fetched page is published as ready but its load's promise never settles.
    name: "boundary-load-never-settles",
    rule: "boundaryNeverLeftPending",
    spec: "spec/re-anchoring.ts",
    url: BOUNDARY,
    edits: [[restLevelSource, "        settleAwaitedLoad(result);\n", ""]],
  },
];

const argv = process.argv.slice(2);
let port = "4790";
let time = "4m";
let check = false;
const only = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--port") port = argv[++i];
  else if (argv[i] === "--time") time = argv[++i];
  else if (argv[i] === "--check") check = true;
  else only.push(argv[i]);
}
for (const n of only) if (!MUTANTS.some((m) => m.name === n)) throw new Error(`unknown mutant "${n}"`);

if (check) checkAnchors(MUTANTS, fixture);

const originals = new Map();
function restore() {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  originals.clear();
}
process.on("SIGINT", () => { restore(); process.exit(130); });
process.on("SIGTERM", () => { restore(); process.exit(143); });

function build() {
  execFileSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: fixture, stdio: "inherit" });
}

/** Builds and runs one mutant; returns its result line. Throws only on a bad edit or build. */
function runMutant(m) {
  console.log(`mutant: ${m.name}`);
  try {
    for (const [file, from, to] of m.edits) {
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, "utf8"));
      requireAnchor(m.name, file, from);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));
    }
    build();
  } finally {
    restore();
    console.log("restored");
  }
  const name = `mutant-${m.name}`;
  const run = spawnSync("node", ["scripts/property.mjs", "test", m.spec, m.url, "--port", port, "--time-limit", time, "--keep-going", "--no-build", "--name", name], { cwd: fixture, stdio: "ignore" });
  const logPath = path.join(fixture, "traces", name + ".log");
  if (!fs.existsSync(logPath)) return { mutant: m.name, exit: run.status, expected: m.rule, caughtBy: [], allViolations: [], note: "no result: no trace log" };
  const log = fs.readFileSync(logPath, "utf8");
  const violated = [...new Set([...log.matchAll(/^(\w+) was violated/gm)].map((x) => x[1]))];
  const hit = m.rule.split("|").filter((r) => violated.includes(r));
  return { mutant: m.name, exit: run.status, expected: m.rule, caughtBy: hit, allViolations: violated };
}

const results = [];
try {
  for (const m of MUTANTS) {
    if (only.length && !only.includes(m.name)) continue;
    let result;
    try {
      result = runMutant(m);
    } catch (e) {
      result = { mutant: m.name, expected: m.rule, caughtBy: [], allViolations: [], note: "no result: " + String(e) };
    }
    results.push(result);
    console.log(JSON.stringify(result));
  }
} finally {
  restore();
  build();
}
const missed = results.filter((r) => r.caughtBy.length === 0);
console.log(missed.length ? `MISSED: ${missed.map((r) => r.mutant).join(", ")}` : "every mutant caught");
process.exit(missed.length ? 1 : 0);
