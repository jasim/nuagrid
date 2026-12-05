// Mutation proofs for the lazy-tree rules (properties/lazy-tree.ts), and
// for the shared rules this spec depends on whose judgement changed in
// S4d: `childLeavesLoading` (properties/tree.ts, now per path), the leak
// balances (extract/leaks.ts `balanceKey`, now keyed also by the runtimes
// not yet released) and `leaksUnmountReleasesSources` (now waiting the
// server's answer bound). Each mutant breaks one piece of the grid's own code,
// the test page is built with it, the grid's source is put back at once,
// and `spec/lazy-tree.ts` runs on the broken build. The rule named for the
// mutant must fail. This shows each rule catches a fault in the grid
// itself, not only a faked reading. Retry that fetches nothing is shown by
// `break=retry-noop`, a band left for a released level by
// `break=stale-band`, and focus lost by `break=focus-escapes`, in
// lazy-tree-broken.ts.
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
//
//   node spec/scratch/lazy-tree-mutants.mjs [--port 4780] [--time 4m] [name ...]
//   node spec/scratch/lazy-tree-mutants.mjs --check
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
const band = path.join(core, "react/LevelStatusBand.tsx");
const roots = path.join(core, "react/internal/level-roots.ts");
const registry = path.join(core, "runtime/source-registry.ts");

const LOADS = "?shape=nested&rows=200&source=rest&latency=600&failRate=0.3&childLoadFail=0.4";
const REMOVES = "?shape=nested&rows=200&source=rest&latency=600&failRate=0.2&childLoadFail=0.3&removeFail=0.3";

const MUTANTS = [
  {
    // A row that left its level keeps its child levels registered.
    name: "no-release",
    rule: "lazyRegistrationFollowsRows",
    url: REMOVES,
    edits: [[runtime, "unregisterDescendantsOfRow(path, rowKey) || registryChanged;", "registryChanged;"]],
  },
  {
    // The initial error band rewords the backend's message.
    name: "band-text",
    rule: "lazyBandMatchesStatus",
    url: LOADS,
    edits: [[band, "text: `Failed to load ${levelName}: ${state.error.message}`,", "text: `Failed to load ${levelName}: ${String(state.error.message).toUpperCase()}`,"]],
  },
  {
    // The grid reports a status change for each level it unregisters.
    name: "status-on-release",
    rule: "lazyNoStatusAfterRelease",
    url: REMOVES,
    edits: [[
      runtime,
      "for (const path of descendants) unregisterLevel(path);",
      'for (const path of descendants) { unregisterLevel(path); emitter.emit("levelStatusChanged", { path, status: "ready" }); }',
    ]],
  },
  {
    // Retry focuses the nearest ancestor's root even when the retried level has one (a refreshError retry).
    name: "focus-ancestor",
    rule: "lazyRetryFocusLevel",
    url: LOADS,
    edits: [[roots, "stayingRoot(runtime, path, null) ??", "stayingRoot(runtime, null, null) ??"]],
  },
  {
    // removeRow releases the row's child levels before the server answers, so a refused delete has lost them.
    name: "release-before-remove",
    rule: "lazyRefusedRemovalKeepsChildLevels",
    url: REMOVES,
    edits: [[
      runtime,
      "    await write.removeNode(rowKey);",
      "    if (unregisterDescendantsOfRow(path, rowKey)) notifyRegistryChanged();\n    await write.removeNode(rowKey);",
    ]],
  },
  {
    // A failed first load of a child level shows the loading band for good:
    // that one path's load never ends on screen, whatever other paths do.
    name: "error-shows-loading",
    rule: "childLeavesLoading",
    url: LOADS,
    edits: [[band, '    case "initialError":\n      return {', '    case "initialError":\n      return { kind: "loading", text: `Loading ${levelName}…` };\n      return {']],
  },
  {
    // A released child level's source is never disposed: within one runtime,
    // a collapse leaves one more live source under the same levels. The leak
    // is inside one runtime, so the per-release balance key does not hide it.
    name: "keep-child-source",
    rule: "leaksSourceBalance",
    url: LOADS,
    edits: [[registry, "cleanupSafely(() => entry.source.dispose());", 'if (entry.path.indexOf(".") < 0) cleanupSafely(() => entry.source.dispose());']],
  },
  {
    // A child level's source subscription is never unsubscribed: within one
    // runtime, a collapse leaves one more live subscription under the same levels.
    name: "keep-child-subscription",
    rule: "leaksSubscriptionBalance",
    url: LOADS,
    edits: [[
      registry,
      "for (const cleanup of acquired) entry.registrationCleanup.add(cleanup);",
      'for (const cleanup of path.indexOf(".") < 0 ? acquired : acquired.slice(1)) entry.registrationCleanup.add(cleanup);',
    ]],
  },
  {
    // A disposed runtime releases its parent data source but never its level
    // sources or their subscriptions: after an unmount they stay live past
    // the server's answer bound. `dataSource.dispose()` still runs, so the
    // leak balances' key moves on as before and only the unmount rule fails.
    name: "unmount-keeps-sources",
    rule: "leaksUnmountReleasesSources",
    url: LOADS,
    edits: [[runtime, "    sourceRegistry.dispose();\n    phantomLifecycleSources.clear();", "    phantomLifecycleSources.clear();"]],
  },
];

const argv = process.argv.slice(2);
let port = "4780";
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

const results = [];
for (const m of MUTANTS) {
  if (only.length && !only.includes(m.name)) continue;
  console.log(`mutant: ${m.name}`);
  try {
    for (const [file, from, to] of m.edits) {
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, "utf8"));
      requireAnchor(m.name, file, from);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));
    }
    execFileSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: fixture, stdio: "inherit" });
  } finally {
    restore();
    console.log("restored");
  }
  const name = `mutant-${m.name}`;
  const run = spawnSync("node", ["scripts/property.mjs", "test", "spec/lazy-tree.ts", m.url, "--port", port, "--time-limit", time, "--keep-going", "--no-build", "--name", name], { cwd: fixture, stdio: "ignore" });
  const log = fs.readFileSync(path.join(fixture, "traces", name + ".log"), "utf8");
  const violated = [...new Set([...log.matchAll(/^(\w+) was violated/gm)].map((x) => x[1]))];
  const hit = m.rule.split("|").filter((r) => violated.includes(r));
  results.push({ mutant: m.name, exit: run.status, expected: m.rule, caughtBy: hit, allViolations: violated });
  console.log(JSON.stringify(results[results.length - 1]));
}
// Build the unmutated page again, so a later --no-build run does not serve a mutant.
execFileSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: fixture, stdio: "inherit" });
const missed = results.filter((r) => r.caughtBy.length === 0);
console.log(missed.length ? `MISSED: ${missed.map((r) => r.mutant).join(", ")}` : "every mutant caught");
process.exit(missed.length ? 1 : 0);
