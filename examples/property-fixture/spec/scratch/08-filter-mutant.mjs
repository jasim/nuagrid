// Mutation proof for `filterIsSound` (properties/sort-filter.ts) and, run
// with `--spec spec/paging.ts "?source=rest&pageSize=20&rows=200"`, for
// `pageWalkShowsEveryRowOnce` (properties/paging.ts; its expected rows come
// from the spec-local `matcherFor`, not from the fake server's filter): the test
// page's filter predicate (shared/filter.ts, which both the in-memory source
// and the fake server hand to the grid) is loosened to match on the
// filter's first letter only, the page is built with it, the file is put
// back at once, and spec/sort-filter.ts runs on the broken build. The rule
// must fail (exit 2): it judges rows with its own substring rule, not with
// the predicate the page gives the grid, so a fault in that predicate is not
// copied into the check. Expected failing rules: filterIsSound with the
// default spec; filterIsSound and pageWalkShowsEveryRowOnce with spec/paging.ts.
// The run keeps going past the first violation and prints every violated rule.
//
// The fixture's source is changed only between "mutant:" and "restored" in
// the output, and is restored even when the build fails or the script is
// interrupted (check `git status examples/property-fixture/shared` after an
// interrupted run). Rebuild before other runs: the broken page stays in dist/.
//
//   node spec/scratch/08-filter-mutant.mjs [--port 4871] [--time 90s] [--spec spec/sort-filter.ts] ["?shape=flat"]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const filterFile = path.join(fixture, "shared/filter.ts");
const FROM = "value.toLowerCase().includes(needle)";
const TO = "value.toLowerCase().includes(needle.slice(0, 1))";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv.splice(i, 2)[1] : fallback;
};
const port = opt("--port", "4871");
const spec = opt("--spec", "spec/sort-filter.ts");
const time = opt("--time", "90s");
const query = argv[0] ?? "?shape=flat";

const original = fs.readFileSync(filterFile, "utf8");
if (original.split(FROM).length - 1 !== 1) {
  console.error("08-filter-mutant: shared/filter.ts must hold exactly one " + FROM);
  process.exit(1);
}
const restore = () => fs.writeFileSync(filterFile, original);
process.on("SIGINT", () => {
  restore();
  process.exit(130);
});

console.log("mutant: filter matches on the first letter only");
fs.writeFileSync(filterFile, original.replace(FROM, TO));
let build;
try {
  build = spawnSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: fixture, stdio: "inherit" });
} finally {
  restore();
  console.log("restored");
}
if (build.status !== 0) process.exit(1);
// `--keep-going`: the spec may export several rules the mutant breaks (with
// spec/paging.ts, `filterIsSound` fails on the first filtered state, long
// before a filtered walk completes and `pageWalkShowsEveryRowOnce` is judged).
const run = spawnSync(
  process.execPath,
  [path.join(fixture, "scripts/property.mjs"), "test", spec, query, "--port", port, "--no-build",
    "--time-limit", time, "--keep-going", "--name", "08-filter-mutant"],
  { cwd: fixture, stdio: "inherit" },
);
let violated = [];
try {
  const log = fs.readFileSync(path.join(fixture, "traces", "08-filter-mutant.log"), "utf8");
  violated = [...new Set([...log.matchAll(/^(\w+) was violated/gm)].map((x) => x[1]))];
} catch {
  // no log: the run did not start
}
console.log("08-filter-mutant: exit " + run.status + "; violated: " + (violated.length ? violated.join(", ") : "none"));
process.exit(run.status ?? 1);
