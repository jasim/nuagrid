// Mutation proofs for the lifecycle rules (properties/lifecycle.ts): each
// mutant breaks one piece of the grid's own code, the test page is built
// with it, the grid's source is put back at once, and the mutant's spec
// runs on the broken build. The rule named for the mutant must fail. This
// shows each rule catches a fault in the grid itself, not only a faked
// reading. A runtime the page keeps rendering after it was disposed, a
// remount that never comes up live and a page that keeps logging after a
// fault are shown by `break=dispose-remount` and `break=console-after-fault`
// in lifecycle-broken.ts.
//
// `bridge-error-on-dispose` patches the debug bridge
// (packages/grid/testing/debug-bridge.ts), not the runtime: it proves the
// bridge-error half of `bridgeReadsClean` against the bridge's real code.
//
// `events-after-dispose` removes the `emitter.clear()` of `dispose()`
// (runtime.ts); its older second edit, which unguarded a `cellReconciled`
// emit, is gone with 7beee983 (the emit is unguarded in the grid now).
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
// The unmutated pages are built again at the end whatever happened, so a
// later `--no-build` run never serves a mutant.
//
// `level-reads-after-fault` and `events-after-fault` fail their rule only
// when a read sees a faulted runtime still mounted
// (`reachFaultWhileMounted`, spec/reach/lifecycle-faults.ts); without that
// evidence a pass proves nothing.
//
//   node spec/scratch/lifecycle-mutants.mjs [--port 4790] [--time 4m] [name ...]
//   node spec/scratch/lifecycle-mutants.mjs --check
//
// `--check` only counts every mutant's anchors (mutants.mjs `checkAnchors`:
// each must match exactly once) and builds and runs nothing. Run it after
// any change to the grid's code the mutants patch.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAnchors, requireAnchor } from "./mutants.mjs";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const core = path.resolve(fixture, "../../packages/grid/src/core");
const runtime = path.join(core, "runtime/runtime.ts");
const levelRuntime = path.join(core, "runtime/grid-level-runtime.ts");
const hook = path.join(core, "react/use-committed-disposable-resource.ts");
const bridge = path.resolve(fixture, "../../packages/grid/testing/debug-bridge.ts");

const WRITES = "?drafts=1&source=rest&latency=500&failRate=0.2";
const STRICT = "?strict=1&strictSource=fresh&drafts=1&source=memory&memoryLatency=1&latency=300";
const FAULTS = "?faults=1&source=rest&latency=300&drafts=1";

// Every odd-numbered create is skipped at cleanup: under StrictMode each
// mount makes a trial (odd) and the runtime that stays (even).
const SKIP_TRIAL_DISPOSE = [
  [hook, "    const resource = create();\n", "    const resource = create();\n    const g = globalThis;\n    g.__mutantCreates = (g.__mutantCreates ?? 0) + 1;\n    const skipDispose = g.__mutantCreates % 2 === 1;\n"],
  [hook, "      resource.dispose();\n", "      if (!skipDispose) resource.dispose();\n"],
];

const MUTANTS = [
  {
    // A disposed runtime keeps its host listeners: the draft event of a save that settles after the dispose reaches the host. (The runtime's own `isDisposed()` guards stop only the draft's state, not its event: `emitter.clear()` in `dispose()` is what stops that.)
    name: "events-after-dispose",
    rule: "noEventAfterDispose",
    spec: "spec/lifecycle.ts",
    url: WRITES,
    edits: [[runtime, "    emitter.clear();\n    registryListeners.clear();", "    registryListeners.clear();"]],
  },
  {
    // dispose() releases at once, with operations in flight, and again when the last one settles: the data source is disposed twice.
    name: "release-twice",
    rule: "sourceNoCallAfterDispose",
    spec: "spec/lifecycle.ts",
    url: WRITES,
    edits: [
      [runtime, "    if (retainedResourcesReleased) return;\n", ""],
      [runtime, "    if (inFlightOperations === 0) releaseRetainedResources();", "    releaseRetainedResources();"],
    ],
  },
  {
    // A runtime disposed with an operation in flight never releases its sources once that operation settles.
    name: "never-release",
    rule: "lifeDisposeSettles",
    spec: "spec/lifecycle.ts",
    url: WRITES,
    edits: [[runtime, "        if (shutdownRequested && inFlightOperations === 0)\n          releaseRetainedResources();\n      });", "      });"]],
  },
  {
    // useGridRuntimeEffect keeps the first runtime made for a dependency list: under StrictMode, the trial one it disposed.
    name: "keep-trial",
    rule: "lifeNotMountedAndDisposed",
    spec: "spec/lifecycle.ts",
    url: STRICT,
    edits: [[
      hook,
      "    setEntry({ deps: [...deps], resource });",
      "    setEntry((prev) => (prev && dependencyListsMatch(prev.deps, deps) ? prev : { deps: [...deps], resource }));",
    ]],
  },
  {
    // useGridRuntimeEffect never disposes StrictMode's trial runtime: the one that stays is shown, the trial lives on.
    name: "trial-undisposed",
    rule: "lifeStrictLive",
    spec: "spec/lifecycle.ts",
    url: STRICT,
    edits: SKIP_TRIAL_DISPOSE,
  },
  {
    // A faulted runtime keeps its host listeners, so events it emits after the fault reach the host.
    name: "events-after-fault",
    rule: "lifeFaultContained",
    spec: "spec/lifecycle-faults.ts",
    url: FAULTS,
    edits: [[runtime, "    if (!runtimeFault) runtimeFault = errorOf(error);\n    emitter.clear();\n", "    if (!runtimeFault) runtimeFault = errorOf(error);\n"]],
  },
  {
    // A faulted runtime's level commands (`drafts.get` among them) go on answering instead of refusing; its own registeredLevels() still refuses, so the log still sees the fault.
    name: "level-reads-after-fault",
    rule: "lifeFaultContained",
    spec: "spec/lifecycle-faults.ts",
    url: FAULTS,
    edits: [[
      levelRuntime,
      "    return (...values) => {\n      args.assertLive();\n      return run(...values);\n    };",
      "    return (...values) => {\n      try {\n        args.assertLive();\n      } catch (e) {\n        if (!String(e).includes(\"faulted\")) throw e;\n      }\n      return run(...values);\n    };",
    ]],
  },
  {
    // Every source snapshot reports an observer error, fault or not.
    name: "observer-on-refresh",
    rule: "lifeObserverErrorsAfterFault",
    spec: "spec/lifecycle-faults.ts",
    url: FAULTS,
    edits: [[
      runtime,
      "      try {\n        onSourceSnapshotChanged(refresh);",
      "      try {\n        reportObserverError(new Error(\"mutant\"), args.onObserverError);\n        onSourceSnapshotChanged(refresh);",
    ]],
  },
  {
    // The debug bridge records a read refused by a disposed or faulted runtime as a bridge error instead of as the runtime's state: `bridgeErrors()` fills after the first `life:dispose`.
    name: "bridge-error-on-dispose",
    rule: "bridgeReadsClean",
    spec: "spec/lifecycle.ts",
    url: WRITES,
    edits: [[bridge, "    if (state) {\n      lastFailure = { state, message: messageOf(error) };", "    if (false) {\n      lastFailure = { state, message: messageOf(error) };"]],
  },
];

const argv = process.argv.slice(2);
let port = "4790";
let time = "4m";
const only = [];
let check = false;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--port") port = argv[++i];
  else if (argv[i] === "--time") time = argv[++i];
  else if (argv[i] === "--check") check = true;
  else only.push(argv[i]);
}

if (check) checkAnchors(MUTANTS, fixture);

const originals = new Map();
function restore() {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  originals.clear();
}
process.on("SIGINT", () => { restore(); process.exit(130); });
process.on("SIGTERM", () => { restore(); process.exit(143); });

// property.mjs (`startServer`) builds React's development build into
// dist-react-dev/ for a `strict=1` query; a `--no-build` run serves what is
// there, so the strict mutant's page is built the same way here.
function build(url) {
  const reactDev = /[?&]strict=1(&|$)/.test(url);
  const args = ["exec", "vite", "build", "--logLevel", "warn", ...(reactDev ? ["--outDir", "dist-react-dev"] : [])];
  const env = reactDev ? { ...process.env, NODE_ENV: "development" } : process.env;
  execFileSync("pnpm", args, { cwd: fixture, stdio: "inherit", env });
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
    build(m.url);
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
  // Build the unmutated pages again, so a later --no-build run does not serve a mutant.
  restore();
  build("");
  build("?strict=1");
}
const missed = results.filter((r) => r.caughtBy.length === 0);
console.log(missed.length ? `MISSED: ${missed.map((r) => r.mutant).join(", ")}` : "every mutant caught");
process.exit(missed.length ? 1 : 0);
