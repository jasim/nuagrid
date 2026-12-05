#!/usr/bin/env node
// Builds gate.tsv (README, "Running a gate"): baseline.tsv's runs at their own
// limits (renamed gate-bl-*), then every documented URL of every spec/*.ts
// (5m) and spec/reach/*.ts (the first whole minute past the reach bound,
// shared/reach.json), read from the `pnpm property:test <spec>` (or
// `property.mjs test <spec>`) "<query>" lines of each spec's header.
// Duplicate URLs of one spec, and URLs the baseline already runs, run once.
//
//   node make-gate.mjs <fixture dir> > gate.tsv
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const fixture = process.argv[2] ?? new URL("../..", import.meta.url).pathname;
const here = new URL(".", import.meta.url).pathname;
const out = [];
const baseline = new Set();
for (const line of readFileSync(join(here, "baseline.tsv"), "utf8").split("\n")) {
  if (!line.trim() || line.startsWith("#")) continue;
  out.push("gate-" + line);
  const [, spec, query] = line.split("\t");
  baseline.add(spec + " " + query);
}
const { reachSeconds } = JSON.parse(readFileSync(join(fixture, "shared/reach.json"), "utf8"));
const reachLimit = `${Math.floor(reachSeconds / 60) + 1}m`;
for (const [dir, prefix, time] of [["spec", "gate-", "5m"], ["spec/reach", "gate-reach-", reachLimit]]) {
  for (const file of readdirSync(join(fixture, dir)).filter((f) => f.endsWith(".ts")).sort()) {
    const spec = `${dir}/${file}`;
    const text = readFileSync(join(fixture, spec), "utf8");
    const re = new RegExp(`(?:property:test|property\\.mjs test)\\s+${spec.replace(/[.]/g, "\\.")}\\s+"([^"]*)"`, "g");
    const seen = new Set();
    for (const m of text.matchAll(re)) if (!baseline.has(spec + " " + m[1])) seen.add(m[1]);
    let n = 0;
    for (const query of seen) out.push([`${prefix}${file.slice(0, -3)}-${++n}`, spec, query, time].join("\t"));
  }
}
process.stdout.write(out.join("\n") + "\n");
