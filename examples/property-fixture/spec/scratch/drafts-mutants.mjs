// Mutation proofs for the draft rules (properties/drafts.ts): each mutant
// breaks one piece of the grid's own draft code, the test page is built
// with it, the grid's source is put back at once, and `spec/drafts.ts` runs
// on the broken build. The rule named for the mutant must fail (exit 2).
// This shows each rule catches a fault in the grid itself, not only a
// faked reading. Faults in the data source, and the URL fault that proves
// `draftsOnlyWhenEnabled`, are in drafts-broken.ts. (A mutant that turns
// drafts on inside the grid crashes it before any draft shows.)
//
// `keep-draft` (d114f0ae added a second `args.phantoms.remove(path, rowKey);`
// to drafts.ts) and `drop-failed` (the failed mark is written another way
// now) were re-anchored: before that, both threw "not found exactly once"
// and reported MISSED. `--check` shows such a break without a build.
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
//
//   node spec/scratch/drafts-mutants.mjs [--port 4720] [--time 60s] [name ...]
//   node spec/scratch/drafts-mutants.mjs --check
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
const lifecycle = path.join(core, "runtime/phantom-row-lifecycle.ts");
const draftsRuntime = path.join(core, "runtime/drafts.ts");
const levelRow = path.join(core, "types/level-row.ts");

const MUTANTS = [
  {
    name: "no-reuse",
    rule: "draftsOneUntouchedPerLevel",
    url: "?drafts=1&rows=20",
    edits: [[lifecycle, "if (existing) return existing;", "void existing;"]],
  },
  {
    name: "no-empty-draft",
    rule: "draftOnEmptyLevel",
    url: "?shape=empty&drafts=1",
    edits: [[lifecycle, "if (state.snapshot.nodes.length !== 0) return null;", "return null;"]],
  },
  {
    name: "no-saving-mark",
    rule: "draftMarkMatchesSource",
    url: "?drafts=1&rows=20&source=rest&latency=400",
    edits: [[draftsRuntime, 'args.phantoms.setState(path, rowKey, { kind: "saving" });', "void 0;"]],
  },
  {
    name: "wrong-value",
    rule: "draftCommitAddsOneRow",
    url: "?drafts=1&rows=20",
    edits: [[draftsRuntime, "columns: { ...phantom.columns },", 'columns: { ...phantom.columns, name: "mutant" },']],
  },
  {
    name: "keep-draft",
    rule: "draftCommitAddsOneRow",
    url: "?drafts=1&rows=20",
    // The success path of a draft commit (the one that follows `draftSaved`); `remove()`'s own call (d114f0ae) is the other occurrence of the removal.
    edits: [[draftsRuntime, "args.draftSaved(path, rowKey, result.node.rowKey);\n        args.phantoms.remove(path, rowKey);", "args.draftSaved(path, rowKey, result.node.rowKey);\n        void 0;"]],
  },
  {
    name: "no-save-on-leave",
    rule: "draftLeftWithValueIsSent",
    url: "?drafts=1&rows=20",
    edits: [[lifecycle, "deps.commitPhantomRow(previous.path, phantomKey);", "void phantomKey;"]],
  },
  {
    name: "save-blank",
    rule: "draftBlankNotSaved",
    url: "?drafts=1&rows=20",
    edits: [
      [lifecycle, "if (isBlankDraft(previous.path, current.columns)) {", "if (false) {"],
      [draftsRuntime, "if (args.isBlank(path, phantom.columns)) {", "if (false) {"],
    ],
  },
  {
    name: "edit-while-saving",
    rule: "draftSavingUnchanged|draftHostWriteAnswer",
    url: "?drafts=1&rows=20&source=rest&latency=400",
    edits: [[levelRow, 'return state.kind !== "saving";', "return true;"]],
  },
  {
    name: "drop-failed",
    rule: "draftFailedKept",
    url: "?drafts=1&rows=20&source=rest&latency=400&failRate=0.3&seed=12",
    // A refused insert removes its draft instead of marking it failed (the mark is written through `setState(path, rowKey, failed)`; the old anchor no longer matched).
    edits: [[draftsRuntime, "args.phantoms.setState(path, rowKey, failed);", "args.phantoms.remove(path, rowKey);"]],
  },
];

const argv = process.argv.slice(2);
let port = "4720";
let time = "60s";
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
  const run = spawnSync("node", ["scripts/property.mjs", "test", "spec/drafts.ts", m.url, "--port", port, "--time-limit", time, "--keep-going", "--no-build", "--name", name], { cwd: fixture, stdio: "ignore" });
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
