#!/usr/bin/env node
// The Bombadil queue for a gate (README, "Running a gate"). Runs a list of
// property runs `concurrency` at a time (default 2), each with its own port
// (4901 up), against an
// already built fixture (`--no-build`), and appends one result line per run.
//
//   node run-queue.mjs <fixture dir> <queue.tsv> <results.tsv> [concurrency] [options]
//
// Options:
//   --limit <time>   override every run's time limit (e.g. 45s) for a quick
//                    sanity pass: every spec bundles, every extractor reads,
//                    every action runs, before the long gate.
//   --only <prefix>  run only queue lines whose name starts with <prefix>.
//   --verbose        also stream each run's own Bombadil output to stderr,
//                    prefixed with its name (the full log still goes to
//                    <fixture>/traces/<name>.log).
//
// Progress goes to stdout: one line when a run starts and one when it ends
// (exit code, violated rules, seconds), with a count and a rough ETA.
//
// queue.tsv: one run per line, tab separated:
//   name  spec  query  time-limit  [extra property.mjs options, space separated]
// Lines starting with # are skipped. Every run passes --keep-going so the
// result lists every rule that failed, not only the first.
//
// results.tsv gets: name, spec, query, start (UTC), seconds, exit, violated
// rules as rule×count@secs, where secs is the run time of the last action
// logged before the rule's first violation. Read a batch with digest.mjs.
import { spawn } from "node:child_process";
import { appendFileSync, createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const verbose = argv.includes("--verbose");
if (verbose) argv.splice(argv.indexOf("--verbose"), 1);
const limit = flag("--limit");
const only = flag("--only") ?? "";
const [fixture, queueFile, resultsFile, conc = "2"] = argv;
if (!fixture || !queueFile || !resultsFile) {
  console.error("usage: run-queue.mjs <fixture dir> <queue.tsv> <results.tsv> [concurrency] [--limit 45s] [--only prefix] [--verbose]");
  process.exit(1);
}
const jobs = readFileSync(queueFile, "utf8")
  .split("\n")
  .filter((l) => l.trim() && !l.startsWith("#"))
  .map((l) => {
    const [name, spec, query, time, extra = ""] = l.split("\t");
    return { name, spec, query, time: limit ?? time, extra: extra.split(" ").filter(Boolean) };
  })
  .filter((j) => j.name.startsWith(only));

const basePort = Number(process.env.QUEUE_PORT ?? 4901);
const ports = Array.from({ length: Number(conc) }, (_, i) => basePort + i);
const seconds = (t) => (t.endsWith("m") ? Number(t.slice(0, -1)) * 60 : t.endsWith("s") ? Number(t.slice(0, -1)) : Number(t));
const total = jobs.length;
const startAll = Date.now();
let finished = 0;
let failed = 0;
let remainingSecs = jobs.reduce((s, j) => s + seconds(j.time) + 20, 0);
const stamp = () => new Date().toISOString().slice(11, 19);
const eta = () => {
  const m = Math.round(remainingSecs / ports.length / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m` : `${m}m`;
};

function runOne(job, port, index) {
  return new Promise((resolve) => {
    mkdirSync(join(fixture, "traces"), { recursive: true });
    const logPath = join(fixture, "traces", job.name + ".log");
    const log = createWriteStream(logPath);
    const start = new Date();
    console.log(`${stamp()} [${index}/${total}] start ${job.name}  ${job.spec} ${job.query}  (${job.time}, port ${port})`);
    const args = ["scripts/property.mjs", "test", job.spec, job.query, "--no-build", "--port", String(port),
      "--time-limit", job.time, "--keep-going", "--name", job.name, ...job.extra];
    const child = spawn("node", args, { cwd: fixture });
    for (const stream of [child.stdout, child.stderr]) {
      stream.pipe(log, { end: false });
      if (verbose) {
        let rest = "";
        stream.on("data", (chunk) => {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop();
          for (const l of lines) process.stderr.write(`  ${job.name}| ${l}\n`);
        });
      }
    }
    child.on("exit", (code) => {
      log.end();
      setTimeout(() => {
        const text = readFileSync(logPath, "utf8");
        const counts = {};
        const first = {};
        let at = 0;
        for (const m of text.matchAll(/^(?:(\d+):(\d+\.\d+) |(\S+) was violated:)/gm)) {
          if (m[1] !== undefined) at = Number(m[1]) * 60 + Number(m[2]);
          else {
            counts[m[3]] = (counts[m[3]] ?? 0) + 1;
            first[m[3]] ??= Math.round(at);
          }
        }
        const rules = Object.entries(counts).map(([r, n]) => `${r}×${n}@${first[r]}`).join(" ") || "-";
        const secs = Math.round((Date.now() - start.getTime()) / 1000);
        appendFileSync(resultsFile, [job.name, job.spec, job.query, start.toISOString(), secs, code, rules].join("\t") + "\n");
        finished++;
        if (code !== 0) failed++;
        remainingSecs -= seconds(job.time) + 20;
        const verdict = code === 0 ? "pass" : code === 2 ? "VIOLATION" : "ERROR";
        console.log(`${stamp()} [${index}/${total}] ${verdict} ${job.name} exit=${code} ${secs}s  ${rules}   — ${finished}/${total} done, ${failed} failing, ~${eta()} left`);
        resolve();
      }, 500);
    });
  });
}

let next = 0;
async function worker(port) {
  while (next < jobs.length) {
    const index = next + 1;
    const job = jobs[next++];
    await runOne(job, port, index);
  }
}
console.log(`${stamp()} queue: ${total} runs on ports ${ports.join(", ")}${limit ? `, every run limited to ${limit}` : ""}; ~${eta()} at ${ports.length} at a time`);
await Promise.all(ports.map(worker));
console.log(`${stamp()} queue done: ${total} runs, ${failed} failing, ${Math.round((Date.now() - startAll) / 60000)} min; results in ${resultsFile}`);
