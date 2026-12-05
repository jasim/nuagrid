// Scratch (grid mutants): mutation proofs for rules of the structure,
// interaction, edit-under-motion and draft modules (properties/structure.ts,
// interaction.ts, drafts.ts) that no break mode in a `scratch/*-broken.ts`
// spec covers with a real grid fault. Each mutant breaks one piece of the
// grid's own code, the test page is built with it, the grid's source is put
// back at once, and a runnable spec runs on the broken build. The rule named
// for the mutant must fail. This shows each rule catches a fault in the grid
// itself, not only a faked reading.
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
//
//   node spec/scratch/interaction-mutants.mjs [--port 4780] [--time 4m] [--check] [name ...]
//
// `--check` only verifies that every anchor matches exactly once in its
// file, builds nothing and runs nothing.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const core = path.resolve(fixture, "../../packages/grid/src/core");
const emptyLevel = path.join(core, "react/EmptyLevel.tsx");
// The REST source's level store holds its pending and rejected marks.
const levelStore = path.join(core, "data-sources/level-store.ts");
const draftsRuntime = path.join(core, "runtime/drafts.ts");
const lifecycle = path.join(core, "runtime/phantom-row-lifecycle.ts");
const withPhantoms = path.join(core, "pipeline/stages/with-phantoms.ts");

const FAILING_REST = "?shape=flat&rows=60&source=rest&latency=300&failRate=0.4";
const DRAFTS_REST = "?drafts=1&source=rest&latency=400&failRate=0.3";

const MUTANTS = [
  {
    // A level that has rows also shows its "empty" message.
    name: "empty-with-rows",
    rule: "emptyState",
    spec: "spec/navigate.ts",
    url: "?shape=flat&rows=20",
    edits: [[emptyLevel, "return hasLoaded(state) && displayedRowCount === 0;", "return hasLoaded(state);"]],
  },
  {
    // The "empty" message shows before the first load, beside the loading band.
    name: "loading-with-empty",
    rule: "statusBand",
    spec: "spec/navigate.ts",
    url: "?shape=flat&source=rest&latency=600",
    edits: [[emptyLevel, "return hasLoaded(state) && displayedRowCount === 0;", "return displayedRowCount === 0;"]],
  },
  {
    // A refused write leaves no rejected mark on its cell.
    name: "refusal-unmarked",
    rule: "rejectedWritesMarked",
    spec: "spec/edit.ts",
    url: FAILING_REST,
    edits: [[levelStore, 'perRow.set(edit.colId, Object.freeze({ kind: "rejected", reason }));', "void reason;"]],
  },
  {
    // A settled write is never taken off the pending list: its cell stays pending for good.
    name: "write-stays-pending",
    rule: "writesSettle",
    spec: "spec/edit.ts",
    url: FAILING_REST,
    edits: [[levelStore, "perRow.delete(edit.colId);", ""]],
  },
  {
    // A host write into a draft throws while its level refreshes (bug 23).
    name: "draft-set-cell-throws",
    rule: "draftHostWriteNeverThrows",
    spec: "spec/drafts.ts",
    url: DRAFTS_REST,
    edits: [[draftsRuntime, "return args.setDraftCells(path, [{ rowKey, colId, value }]);", "requireEligibility(path);\n    return args.setDraftCells(path, [{ rowKey, colId, value }]);"]],
  },
  {
    // The level's blank entry row is never reused: every visit adds another blank draft.
    name: "no-blank-reuse",
    rule: "draftsOneBlankPerLevel|draftsOneUntouchedPerLevel",
    spec: "spec/drafts.ts",
    url: "?drafts=1",
    edits: [[lifecycle, "    if (existing) return existing;", "    if (existing && false) return existing;"]],
  },
  {
    // A draft is never moved off the key of a row the level loads: it stays beside that row.
    name: "no-key-reconcile",
    rule: "draftNotBesideDataRow",
    spec: "spec/drafts-under-async.ts",
    url: "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&reorder=0.3",
    edits: [[lifecycle, "if (!deps.locateNode(path, rowKey)) continue;", "continue;"]],
  },
  {
    // Every level offers drafts, whatever the page asked: draft rows appear without `drafts=1`.
    name: "drafts-without-allow",
    rule: "draftsOnlyWhenEnabled",
    spec: "spec/drafts.ts",
    url: "?shape=empty",
    edits: [
      [lifecycle, "return deps.schemaAt(path).options.allowPhantoms === true;", "return true;"],
      [withPhantoms, "if (!options.allowPhantoms || phantoms.length === 0) return rows;", "if (phantoms.length === 0) return rows;"],
    ],
  },
];

const argv = process.argv.slice(2);
let port = "4780";
let time = "4m";
let check = false;
const only = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--port") port = argv[++i];
  else if (argv[i] === "--time") time = argv[++i];
  else if (argv[i] === "--check") check = true;
  else only.push(argv[i]);
}

if (check) {
  let bad = 0;
  for (const m of MUTANTS) {
    for (const [file, from] of m.edits) {
      const n = fs.readFileSync(file, "utf8").split(from).length - 1;
      if (n !== 1) {
        bad++;
        console.log(`${m.name}: anchor matches ${n} times in ${path.relative(fixture, file)}: ${from.slice(0, 60)}`);
      }
    }
  }
  console.log(bad ? `${bad} anchors broken` : "every anchor matches exactly once");
  process.exit(bad ? 1 : 0);
}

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
      const text = fs.readFileSync(file, "utf8");
      if (text.split(from).length !== 2) throw new Error(`${m.name}: "${from}" not found exactly once in ${file}`);
      fs.writeFileSync(file, text.replace(from, to));
    }
    execFileSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: fixture, stdio: "inherit" });
  } finally {
    restore();
    console.log("restored");
  }
  const name = `mutant-${m.name}`;
  const run = spawnSync("node", ["scripts/property.mjs", "test", m.spec, m.url, "--port", port, "--time-limit", time, "--keep-going", "--no-build", "--name", name], { cwd: fixture, stdio: "ignore" });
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
