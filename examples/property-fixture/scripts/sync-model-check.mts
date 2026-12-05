// Property tests of the sync design's reference model (model/sync-model.ts)
// against the design's promises (model/sync-invariants.ts), driven by
// fast-check's model-based testing. Each scope is a small world. fast-check
// picks sequences of the user's, grid's, server's and network's events, runs
// them through the model, checks every state, and shrinks a failure to a
// short trace.
//
// Two parts:
//   1. Every scope must hold, apart from the open design findings in KNOWN.
//      A run that reaches a known finding stops there and is counted.
//   2. Every mutant (a bug planted in a copy of the model, most of them bugs
//      that HEAD or an earlier revision of the design had) must be caught.
//
// Between the two it reports any rule of the model's planner that no run
// reached.
//
// Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/sync-model-check.mts [--runs N] [--seed S] [--no-mutants] [--mutant TEXT] [--rules] [scope...]
//
// --mutant runs only the mutants whose name contains TEXT.
//
// Exits 1 on a new violation or a mutant that survives. --rules prints how
// many steps each rule produced.
import fc from "fast-check";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Event, Scope, State } from "../model/sync-model.ts";
import { scopes } from "../model/sync-scopes.ts";

type ModelModule = typeof import("../model/sync-model.ts");
type InvariantsModule = typeof import("../model/sync-invariants.ts");
type Mods = { model: ModelModule; inv: InvariantsModule };

const here = path.dirname(fileURLToPath(import.meta.url));
const modelDir = path.resolve(here, "../model");

// ------------------------------------------------- open design findings

// A run that reaches one of these stops there. Each is a gap in the design
// doc, waiting for a ruling; the model encodes what the doc says today.
// Empty since rulings 5 and 9 closed the two the checker found; the
// doc's text for each is kept as a mutant below.
const KNOWN: Record<string, string> = {};

// ----------------------------------------------------------------- mutants

type Mutant = { name: string; file: string; from: string; to: string };

const MUTANTS: Mutant[] = [
  {
    name: "view drops an unknown insert once a fetch includes it (the failed new row that vanished)",
    file: "sync-model.ts",
    from: "? !includedIn(o, f) || isUnknownInsert(o)",
    to: "? !includedIn(o, f)",
  },
  {
    name: "includedIn counts every settled write as in any later-landing fetch (HEAD's R3)",
    file: "sync-model.ts",
    from: "return t !== null && t < f.sentAt;",
    to: "return t !== null;",
  },
  {
    name: "a timed-out commit counts as refused (HEAD's outbox)",
    file: "sync-model.ts",
    from: `rule: "answer.unknown", id: o.id, outcome: { tag: "unknown", t } });`,
    to: `rule: "answer.unknown", id: o.id, outcome: { tag: "refused", by: "server" } });`,
  },
  {
    name: "ops on a draft whose insert is unknown are not held",
    file: "sync-model.ts",
    from: "export function held(s: State, o: LoggedOp): boolean {\n  return ",
    to: "export function held(s: State, o: LoggedOp): boolean {\n  return false && ",
  },
  {
    name: "an answered op leaves the log at once",
    file: "sync-model.ts",
    from: `if (o.outcome.tag !== "answered") return true;\n  const t = o.outcome.t;`,
    to: `if (o.outcome.tag !== "answered") return true;\n  if (o) return false;\n  const t = o.outcome.t;`,
  },
  {
    name: "conflicting ops share a commit (no takeCommit row rule)",
    file: "sync-model.ts",
    from: `if (waits) waiting.push(o);`,
    to: `if (waits && false) waiting.push(o);`,
  },
  {
    name: "the row rule compares keys only, so a row and a row above it in a tree share a commit (the doc before ruling 12)",
    file: "sync-model.ts",
    from: `  if (atOrBelow(ro, ra)) return changesRows(a.op);\n  if (atOrBelow(ra, ro)) return o.op.kind === "remove";\n`,
    to: ``,
  },
  {
    name: "a delete of several rows is made parent first (HEAD's childFirst)",
    file: "sync-model.ts",
    from: `.sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));`,
    to: `.sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));`,
  },
  {
    name: "a later set doesn't retire an unknown set to its cell (two verdicts per cell)",
    file: "sync-model.ts",
    from: `if (x.outcome.tag === "unknown") return x.op.kind === "set"`,
    to: `if (x.outcome.tag === "unknown") return false && x.op.kind === "set"`,
  },
  {
    name: "a remove of a draft whose insert is in flight discards it (the doc before ruling 5)",
    file: "sync-model.ts",
    from: `if (!mayHaveLanded(ins)) {`,
    to: `if (true) {`,
  },
  {
    name: "a refused re-save forgets that an earlier attempt is unknown (the doc before ruling 9)",
    file: "sync-model.ts",
    from: `if (o.op.kind === "insert" && o.earlier !== null)\n          emit({ step: "outcome", rule: "insert.refused-again", id: o.id, outcome: { tag: "unknown", t, refused: true } });\n        else if (o.op.kind`,
    to: `if (o.op.kind`,
  },
  {
    name: "saving a draft again sends the insert's old values (the doc before ruling 11)",
    file: "sync-model.ts",
    from: `v: seen !== undefined ? seen : draft.v, written };`,
    to: `v: draft.v, written };`,
  },
  {
    name: "the next commit isn't sent when a fetch lands, so ops a fetch frees from an unknown draft wait for the next edit (ruling 13)",
    file: "sync-model.ts",
    from: `  planSchedule(c);\n  planNotify(c, s, steps);`,
    to: `  if (ev.e !== "land") planSchedule(c);\n  planNotify(c, s, steps);`,
  },
  {
    name: "closing the grid sends the ops still queued (HEAD's outbox drains after dispose)",
    file: "sync-model.ts",
    from: `for (const o of [...w.log]) emit({ step: "drop", rule: "close",`,
    to: `for (const o of [...w.log]) if (o.outcome.tag !== "queued") emit({ step: "drop", rule: "close",`,
  },
  {
    name: "the unsaved-work answer leaves out the ops the server refused",
    file: "sync-model.ts",
    from: `    if (tag === "answered") return false;\n    if (tag === "queued"`,
    to: `    if (tag === "answered" || tag === "refused") return false;\n    if (tag === "queued"`,
  },
  {
    name: "the unsaved-work answer is that the log holds an op that isn't answered (the doc before ruling 14)",
    file: "sync-model.ts",
    from: `    if (tag === "queued" || tag === "inFlight") return true;\n    const { path, key }`,
    to: `    if (tag !== "answered") return true;\n    const { path, key }`,
  },
  {
    name: "a row brought back by a refused or unconfirmed remove comes back collapsed (the model before ruling 15)",
    file: "sync-model.ts",
    from: `rule: "level.closes", path: p, reopen: byGrid });`,
    to: `rule: "level.closes", path: p, reopen: false && byGrid });`,
  },
  {
    name: "a fetch showing a refused insert's key leaves the rejected draft over the row (the model before ruling 16)",
    file: "sync-model.ts",
    from: `    if (!found) return false;`,
    to: `    if (true) return false;`,
  },
  {
    name: "a fetch that retires a draft as saved keeps the fetched value over the user's edit of the rejected draft (ruling 11's dropped step)",
    file: "sync-model.ts",
    from: `    if (v === fetched[col]) continue;`,
    to: `    continue;`,
  },
  {
    name: "the host is told failed again on every input while a mark stands (the rule ruling 17 turned down)",
    file: "sync-model.ts",
    from: `if (was && asks(before, was) !== null) continue;`,
    to: `if (false) continue;`,
  },
  {
    name: "a fetch that confirms a write, or shows a draft's key, tells the host nothing",
    file: "sync-model.ts",
    from: `if (st.step !== "outcome" || st.outcome.tag !== "answered") continue;`,
    to: `if (st.step !== "outcome" || st.outcome.tag !== "answered" || st.outcome.via !== "server") continue;`,
  },
  {
    name: "the host isn't told of a rejected draft",
    file: "sync-model.ts",
    from: `      if (out.tag === "refused") return "rejected";\n      if (out.tag !== "unknown") return null;`,
    to: `      if (out.tag !== "unknown") return null;`,
  },
  {
    name: "an open editor doesn't hold the refresh (ruling 19)",
    file: "sync-model.ts",
    from: `      if (!l.live || l.editing) return;
      const last = Math.max(0, ...dirtying(w, ev.path)`,
    to: `      if (!l.live) return;
      const last = Math.max(0, ...dirtying(w, ev.path)`,
  },
  {
    name: "resolveUnknown's no for an insert leaves the ops on its draft queued (the model before ruling 20)",
    file: "sync-model.ts",
    from: `              if (d.outcome.tag === "queued") emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local" } });
          }
        } else if (r === "notApplied")`,
    to: `              if (false) emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local" } });
          }
        } else if (r === "notApplied")`,
  },
  {
    name: "an insert answered under another key doesn't rename the draft (no rule before ruling 21)",
    file: "sync-model.ts",
    from: `          if (o.op.kind === "insert" && req.savedKey !== undefined && req.savedKey !== o.op.key)`,
    to: `          if (false)`,
  },
  {
    name: "a new set to a cell takes the place of a queued set to another cell of its row (coalescing by row, the model before ruling 22)",
    file: "sync-model.ts",
    from: `o.outcome.tag === "queued" && sameRow(rowOf(o.op), rowOf(op)) && o.op.c === col)`,
    to: `o.outcome.tag === "queued" && sameRow(rowOf(o.op), rowOf(op)))`,
  },
  {
    name: "a set's answer restates the row over the user's own writes to its other cells (the kernel before ruling 22)",
    file: "sync-model.ts",
    from: `if (out.value[c] !== undefined && !onTop.some((x) => wrote(x, c)))`,
    to: `if (out.value[c] !== undefined)`,
  },
  {
    name: "a fetch that retires a draft as saved sends again every cell of the draft, not the ones the user wrote (ruling 22)",
    file: "sync-model.ts",
    from: `  for (const col of ins.written) {`,
    to: `  for (const col of COLS) {`,
  },
  {
    name: "an answer's restated footer isn't shown until the refresh (ruling 23)",
    file: "sync-model.ts",
    from: `if (o.op.path === path && o.outcome.tag === "answered" && o.outcome.restated) v = o.outcome.restated.footer;`,
    to: `if (false) v = 0;`,
  },
  {
    name: "an answer's restated parent values aren't shown on the master row until its level's fetch (ruling 23)",
    file: "sync-model.ts",
    from: `      : o.outcome.tag === "answered" &&
        o.outcome.restated?.parent !== undefined &&`,
    to: `      : false &&
        o.outcome.restated?.parent !== undefined &&`,
  },
  {
    name: "a promise settles as dropped when its op leaves the log in the plan that saved it (the driver before ruling 24)",
    file: "sync-model.ts",
    from: `if (!live.has(st.id) || answered.has(st.id)) break;`,
    to: `if (!live.has(st.id)) break;`,
  },
  {
    name: "a remove's promise doesn't follow the remove of a row above that takes its op's place (ruling 24)",
    file: "sync-model.ts",
    from: `if (by && st.by !== null && sameWork(op, by)) {`,
    to: `if (by && st.by !== null && sameWork(op, by) && sameRow(rowOf(op), rowOf(by))) {`,
  },
  {
    name: "a promise doesn't follow its draft's insert when the user saves it again (ruling 24)",
    file: "sync-model.ts",
    from: `        if (!live.has(st.id)) break;
        emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.newId });`,
    to: `        if (true) break;
        emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.newId });`,
  },
];

async function load(dir: string): Promise<Mods> {
  const model = (await import(pathToFileURL(path.join(dir, "sync-model.ts")).href)) as ModelModule;
  const inv = (await import(pathToFileURL(path.join(dir, "sync-invariants.ts")).href)) as InvariantsModule;
  return { model, inv };
}

async function loadMutant(m: Mutant): Promise<Mods> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-mutant-"));
  for (const f of fs.readdirSync(modelDir)) if (f.endsWith(".ts")) fs.copyFileSync(path.join(modelDir, f), path.join(dir, f));
  const file = path.join(dir, m.file);
  const src = fs.readFileSync(file, "utf8");
  if (src.split(m.from).length !== 2) throw new Error(`mutant "${m.name}": its text must occur exactly once in ${m.file}`);
  fs.writeFileSync(file, src.replace(m.from, m.to));
  return load(dir);
}

// ------------------------------------------------------------ the property

type Run = { s: State; trace: Event[]; stopped: string | null };
type Seen = Map<string, { message: string; trace: Event[]; from?: number }>;
// How often each of the planner's rules produced a step, over a check.
type Fired = Map<string, number>;

const KINDS: Event["e"][] = [
  "edit", "remove", "removeBranch", "newDraft", "save", "discard", "retry", "keep", "query", "expand", "collapse",
  "close", "fetch", "serve", "land", "deliver", "answer", "lose", "other", "failFetch", "due", "editor", "resolved",
];

// One command: do the n-th enabled event of a kind, or the n-th of all
// enabled events when none of that kind is possible.
class Act implements fc.Command<Run, object> {
  kind: Event["e"];
  n: number;
  mods: Mods;
  scope: Scope;
  known: Seen;
  failOn: string | null;
  fired: Fired | null;
  constructor(kind: Event["e"], n: number, mods: Mods, scope: Scope, known: Seen, failOn: string | null, fired: Fired | null) {
    this.kind = kind;
    this.n = n;
    this.mods = mods;
    this.scope = scope;
    this.known = known;
    this.failOn = failOn;
    this.fired = fired;
  }
  options(m: Readonly<Run>): Event[] {
    const all = this.mods.model.enabled(m.s, this.scope);
    const mine = all.filter((e) => e.e === this.kind);
    return mine.length > 0 ? mine : all;
  }
  check(m: Readonly<Run>): boolean {
    return m.stopped === null && this.options(m).length > 0;
  }
  run(m: Run): void {
    const options = this.options(m);
    const ev = options[this.n % options.length];
    m.trace.push(ev);
    let bad: string | null;
    try {
      const r = this.mods.model.step(m.s, ev, this.scope);
      m.s = r.s;
      if (this.fired) for (const st of r.plan) if (st.step !== "ghost") this.fired.set(st.rule, (this.fired.get(st.rule) ?? 0) + 1);
      bad = r.violations[0] ?? this.mods.inv.checkState(r.s);
    } catch (e) {
      bad = `step-total: ${(e as Error).message}`;
    }
    if (!bad) return;
    const code = this.mods.inv.codeOf(bad);
    if (KNOWN[code] !== undefined && code !== this.failOn) {
      const prev = this.known.get(code);
      if (!prev || prev.trace.length > m.trace.length) this.known.set(code, { message: bad, trace: [...m.trace] });
      m.stopped = code;
      return;
    }
    throw new Error(`${bad}\n\n${this.mods.inv.replay(this.scope, m.trace)}`);
  }
  toString(): string {
    return `${this.kind}#${this.n}`;
  }
}

type Outcome = { failed: false; known: Seen } | { failed: true; message: string; seed: number; known: Seen };

// `failOn` makes one known finding fail the property, so fast-check shrinks
// its trace.
function check(
  mods: Mods,
  scope: Scope,
  numRuns: number,
  seed: number | undefined,
  failOn: string | null = null,
  fired: Fired | null = null,
): Outcome {
  const known: Seen = new Map();
  const commands = KINDS.map((k) => fc.nat({ max: 63 }).map((n) => new Act(k, n, mods, scope, known, failOn, fired)));
  const property = fc.property(fc.commands(commands, { maxCommands: 60, size: "max" }), (cmds) => {
    const run: Run = { s: mods.model.initial(scope), trace: [], stopped: null };
    fc.modelRun(() => ({ model: run, real: {} }), cmds);
    if (run.stopped !== null) return;
    // Recoverable: from where the run ended, the server cooperates.
    const rec = mods.inv.recover(run.s, scope);
    if (rec.message === null) return;
    const code = mods.inv.codeOf(rec.message);
    if (KNOWN[code] !== undefined && code !== failOn) {
      const prev = known.get(code);
      const trace = [...run.trace, ...rec.trace];
      if (!prev || prev.trace.length > trace.length) known.set(code, { message: rec.message, trace, from: run.trace.length });
      return;
    }
    throw new Error(`${rec.message}\n\n${mods.inv.replay(scope, [...run.trace, ...rec.trace], run.trace.length)}`);
  });
  const out = fc.check(property, { numRuns, ...(seed === undefined ? {} : { seed }) });
  if (!out.failed) return { failed: false, known };
  const err = out.errorInstance;
  return { failed: true, message: err instanceof Error ? err.message : String(err), seed: out.seed, known };
}

// -------------------------------------------------------------------- main

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const numRuns = Number(flag("--runs") ?? 20000);
const seedArg = flag("--seed");
const seed = seedArg === undefined ? undefined : Number(seedArg);
const onlyMutant = flag("--mutant");
const noMutants = args.includes("--no-mutants");
const wanted = args.filter((a) => !a.startsWith("--"));
const chosen = scopes.filter((s) => wanted.length === 0 || wanted.includes(s.name));

let failed = false;
const mods = await load(modelDir);
const knownSeen: Seen = new Map();
const fired: Fired = new Map();
for (const scope of chosen) {
  const started = Date.now();
  const out = check(mods, scope, numRuns, seed, null, fired);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  for (const [code, k] of out.known) {
    const prev = knownSeen.get(code);
    if (!prev || prev.trace.length > k.trace.length) knownSeen.set(code, { ...k, message: `${k.message}  [${scope.name}]` });
  }
  if (out.failed) {
    failed = true;
    console.log(`${scope.name}: FAILED after ${secs}s (seed ${out.seed})\n\n  ${out.message}\n`);
  } else {
    console.log(`${scope.name}: ${numRuns} runs passed in ${secs}s${out.known.size ? `, apart from ${[...out.known.keys()].join(", ")}` : ""}`);
  }
}

if (knownSeen.size > 0) {
  console.log("\nOpen design findings reached (shrunk trace for each):");
  for (const [code, k] of knownSeen) {
    const scope = chosen.find((s) => k.message.endsWith(`[${s.name}]`))!;
    const shrunk = check(mods, scope, numRuns, seed, code);
    console.log(`\n  ${code}: ${KNOWN[code]}  [${scope.name}]\n`);
    console.log(shrunk.failed ? `  ${shrunk.message}` : mods.inv.replay(scope, k.trace, k.from));
  }
}

// A rule that produced no step is a rule these runs couldn't judge. It is
// reported and doesn't fail the run: a few rules are reached a handful of
// times in 20000 runs, so a random seed can miss one. The stories in
// sync-plan-check.mts reach every rule on every run.
const unreached = Object.keys(mods.model.RULES).filter((rule) => !fired.has(rule));
if (wanted.length === 0) {
  console.log(
    unreached.length === 0
      ? `\nRules: all ${Object.keys(mods.model.RULES).length} produced a step.`
      : `\nRules no run reached:\n${unreached.map((rule) => `  ${rule}`).join("\n")}`,
  );
}
if (args.includes("--rules")) {
  console.log("\nSteps per rule:");
  for (const rule of Object.keys(mods.model.RULES)) console.log(`  ${String(fired.get(rule) ?? 0).padStart(9)}  ${rule}`);
}

if (!noMutants) {
  console.log("\nMutants (each must be caught):");
  for (const m of MUTANTS.filter((x) => onlyMutant === undefined || x.name.includes(onlyMutant))) {
    const mutated = await loadMutant(m);
    let caught: string | null = null;
    for (const scope of scopes) {
      const out = check(mutated, scope, numRuns, seed);
      if (out.failed) {
        caught = `${mutated.inv.codeOf(out.message)} in ${scope.name}`;
        break;
      }
    }
    if (!caught) failed = true;
    console.log(`  ${caught ? "caught" : "SURVIVED"}: ${m.name}${caught ? ` (${caught})` : ""}`);
  }
}

process.exit(failed ? 1 : 0);
