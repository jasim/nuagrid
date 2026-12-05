#!/usr/bin/env node
// Compact digest of Bombadil runs for triage, one line per run instead of
// the logs.
//
//   node digest.mjs <traces dir> <results.tsv> <name prefix>
//
// Per run whose name starts with the prefix: name, exit, rule×count, and for
// each violated rule the first quoted line of its first violation (the
// reader's own message, when it prints one), cut to 200 characters. Exit 1
// with no violation names the driver's first error line instead.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [traces, resultsFile, prefix = ""] = process.argv.slice(2);
if (!traces || !resultsFile) {
  console.error("usage: digest.mjs <traces dir> <results.tsv> [name prefix]");
  process.exit(1);
}
const cut = (s) => (s.length > 200 ? s.slice(0, 200) + "…" : s);
for (const line of readFileSync(resultsFile, "utf8").split("\n")) {
  const [name, , query, , , exit, rules] = line.split("\t");
  if (!name || !name.startsWith(prefix)) continue;
  console.log(`${name}  exit=${exit}  ${rules}  ${query}`);
  const log = join(traces, name + ".log");
  if (!existsSync(log)) continue;
  const text = readFileSync(log, "utf8");
  if (exit === "1" && rules === "-") {
    const err = text.split("\n").find((l) => /^Error|error when/i.test(l));
    if (err) console.log("    driver: " + cut(err.trim()));
    continue;
  }
  const seen = new Set();
  for (const m of text.matchAll(/^(\S+) was violated:/gm)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const after = text.slice(m.index, m.index + 6000);
    const quoted = after.split("\n").find((l) => /^\s+- "/.test(l));
    const at = after.match(/however at ([0-9:.]+)/);
    console.log(`    ${m[1]}${at ? " @" + at[1] : ""}: ${quoted ? cut(quoted.trim().slice(2)) : "(no message line)"}`);
  }
}
