// Scratch (grid mutants): mutation proofs for the tree, grouped, row
// selection and row activation rules (properties/tree.ts, grouped.ts,
// row-selection.ts, row-activated.ts) whose only honest break is a fault in
// the grid's own code, because no public API can put the grid in the state
// the rule forbids. Each mutant breaks one piece of the grid's source, the
// test page is built with it, the grid's source is put back at once, and the
// mutant's spec runs on the broken build. The rule named for the mutant must
// fail. This shows each rule catches a fault in the grid itself, not a faked
// reading or a DOM edit.
//
// Mutants, the rule each must fail, and the spec and URL it runs on:
//
// - `group-desc-ignored`        groupsInColumnOrder           spec/grouped.ts
//   groups ignore a descending sort of their column;
// - `group-blank-first`         groupsInColumnOrder           spec/grouped.ts
//   the blank group sorts first, not last (needs a grouped value cleared by
//   an edit, since the data has no blank one; reach/grouped.ts
//   `reachBlankGroupOrdered` shows a run reached it);
// - `group-count-off`           groupCountsMatchRows          spec/grouped.ts
//   a group's count is one more than its rows;
// - `group-misplaced`           groupedRowsUnderTheirGroups   spec/grouped.ts
//   rows whose color value is 1 are put in the group of 2;
// - `tree-single-child-leaf`    treeCollapsedHidesChildren    spec/tree.ts
//   a tree row with exactly one child shows it but is drawn as a leaf (no
//   `aria-expanded`, no chevron): a leaf followed by a deeper row, which
//   `treeChevronAgreement` (attributes derived from one fact) cannot see;
// - `tree-setsize-off`          treeSiblingNumbering          spec/tree.ts
//   rows at depth 1 report a set size one too large: the recount from
//   indentation disagrees;
// - `activation-unconfigured`   activationOnlyWhenConfigured  spec/row-activated.ts
//   a configuration with an active row and no `activation` activates on a
//   plain click anyway;
// - `selection-without-config`  noSelectionWithoutConfig      spec/row-selection.ts
//   a preset without row selection derives its selection from the active row;
// - `single-selects-two`        singleSelectionAtMostOne      spec/row-selection.ts
//   a single-row selection keeps the rows it had and drops its one-row
//   limit, so two ticks leave two rows marked.
//
// The grid's source is changed only between "mutant:" and "restored" in the
// output, and is restored even when the build fails or the script is
// interrupted (check `git status packages/grid` after an interrupted run).
// An anchor must match exactly once in its file or the mutant is refused;
// `--check` only counts the anchors and exits.
//
//   node spec/scratch/tree-grouped-mutants.mjs [--port 4790] [--time 4m] [--check] [name ...]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const core = path.resolve(fixture, "../../packages/grid/src/core");
const grouping = path.join(core, "data-sources/grouping.ts");
const withTree = path.join(core, "pipeline/stages/with-tree.ts");
const keyHandling = path.join(core, "interaction/key-handling.ts");
const rowSelection = path.join(core, "types/row-selection.ts");

const GROUPED = "?shape=grouped&rows=60";
const TREE = "?shape=tree-mixed";
const ACTIVE_ROW = "?interaction=CELL_GRID_WITH_ACTIVE_ROW&shape=flat&rows=60";
const NO_SELECTION = "?shape=tree-mixed&interaction=CELL_GRID_WITH_ACTIVE_ROW";
const SINGLE = "?shape=flat&rows=60&interaction=CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW";

const MUTANTS = [
  {
    name: "group-desc-ignored",
    rule: "groupsInColumnOrder",
    spec: "spec/grouped.ts",
    url: GROUPED,
    edits: [[grouping, "const sign = descending ? -1 : 1;", "const sign = 1;"]],
  },
  {
    name: "group-blank-first",
    rule: "groupsInColumnOrder",
    spec: "spec/grouped.ts",
    url: GROUPED,
    edits: [[grouping, "return aBlank === bBlank ? 0 : aBlank ? 1 : -1;", "return aBlank === bBlank ? 0 : aBlank ? -1 : 1;"]],
  },
  {
    name: "group-count-off",
    rule: "groupCountsMatchRows",
    spec: "spec/grouped.ts",
    url: GROUPED,
    edits: [[grouping, "count: dataRows.length,", "count: dataRows.length + 1,"]],
  },
  {
    name: "group-misplaced",
    rule: "groupedRowsUnderTheirGroups",
    spec: "spec/grouped.ts",
    url: GROUPED,
    edits: [[
      grouping,
      "const key = groupKeyOf(column, node.columns[colId]);",
      "const key = groupKeyOf(column, node.columns[colId] === 1 ? 2 : node.columns[colId]);",
    ]],
  },
  {
    name: "tree-single-child-leaf",
    rule: "treeCollapsedHidesChildren",
    spec: "spec/tree.ts",
    url: TREE,
    edits: [[
      withTree,
      "const childCount = childrenById.get(id)?.length ?? 0;",
      "const childCount = (childrenById.get(id)?.length ?? 0) > 1 ? childrenById.get(id)!.length : 0;",
    ]],
  },
  {
    name: "tree-setsize-off",
    rule: "treeSiblingNumbering",
    spec: "spec/tree.ts",
    url: TREE,
    edits: [[withTree, "setSize: position.size,", "setSize: position.size + (depth === 1 ? 1 : 0),"]],
  },
  {
    name: "activation-unconfigured",
    rule: "activationOnlyWhenConfigured",
    spec: "spec/row-activated.ts",
    url: ACTIVE_ROW,
    edits: [[keyHandling, "(config.activeRow.activation?.startsOn.includes(gesture) ?? false)", "(config.activeRow.activation?.startsOn.includes(gesture) ?? true)"]],
  },
  {
    name: "selection-without-config",
    rule: "noSelectionWithoutConfig",
    spec: "spec/row-selection.ts",
    url: NO_SELECTION,
    edits: [[
      rowSelection,
      'if (config.selectedRows.kind === "none") return null;',
      'if (config.selectedRows.kind === "none") return activeRow ? new Set([activeRow.rowId]) : null;',
    ]],
  },
  {
    name: "single-selects-two",
    rule: "singleSelectionAtMostOne",
    spec: "spec/row-selection.ts",
    url: SINGLE,
    edits: [
      [rowSelection, 'return new Set(mode === "multi" && selection ? selection : []);', "return new Set(selection ?? []);"],
      [rowSelection, 'const kept = mode === "single" ? valid.slice(0, 1) : valid;', "const kept = valid;"],
    ],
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

const originals = new Map();
function restore() {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  originals.clear();
}
process.on("SIGINT", () => { restore(); process.exit(130); });
process.on("SIGTERM", () => { restore(); process.exit(143); });

if (check) {
  let bad = 0;
  for (const m of MUTANTS) {
    for (const [file, from] of m.edits) {
      const n = fs.readFileSync(file, "utf8").split(from).length - 1;
      console.log(`${m.name}: ${n} match${n === 1 ? "" : "es"} in ${path.relative(fixture, file)}`);
      if (n !== 1) bad += 1;
    }
  }
  process.exit(bad ? 1 : 0);
}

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
