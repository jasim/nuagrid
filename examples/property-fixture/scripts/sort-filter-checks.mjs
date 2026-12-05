// Prints how often each sort and filter check ran in a recorded run, so a
// green run can be told apart from one where the checks never fired (with
// `source=rest`, order and filter matches are judged only in settled
// states).
//
//   node scripts/sort-filter-checks.mjs traces/NAME.bin
//
// It reads the trace through `property.mjs trace --json` and the `checks`
// counters of the `sortFilter` snapshot (spec/extract/sort-filter.ts). The
// counters live on the page's `window`, so a Reload or navigation starts
// them again from zero; the totals add up every document's last values.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const trace = process.argv[2];
if (!trace) {
  console.error("usage: node scripts/sort-filter-checks.mjs traces/NAME.bin");
  process.exit(2);
}

const script = join(dirname(fileURLToPath(import.meta.url)), "property.mjs");
const child = spawn(process.execPath, [script, "trace", trace, "--json"], { stdio: ["ignore", "pipe", "inherit"] });

const totals = {};
let current = {};
let states = 0;
let withDigest = 0;

function flush() {
  for (const [k, v] of Object.entries(current)) totals[k] = (totals[k] ?? 0) + v;
  current = {};
}

const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
  if (!line.startsWith("{")) return;
  let state;
  try {
    state = JSON.parse(line);
  } catch {
    return;
  }
  states++;
  const snapshots = Object.values(state?.metadata?.snapshots ?? {});
  const digest = snapshots.find((s) => s && s.name === "sortFilter")?.value;
  if (!digest || !digest.checks) return;
  withDigest++;
  const checks = digest.checks;
  // A counter that went down means a new document: bank the old values.
  if (Object.keys(current).some((k) => (checks[k] ?? 0) < current[k])) flush();
  current = { ...checks };
});

child.on("close", (code) => {
  flush();
  console.log(`${trace}: ${states} states, ${withDigest} with a sortFilter digest`);
  const names = Object.keys(totals).sort();
  if (names.length === 0) console.log("  no sort or filter check ran");
  for (const name of names) console.log(`  ${name.padEnd(16)} ${totals[name]}`);
  process.exit(code ?? 0);
});
