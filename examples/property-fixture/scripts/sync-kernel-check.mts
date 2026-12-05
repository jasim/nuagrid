// The product's sync kernel (packages/grid/src/core/sync) against the
// reference model (model/sync-model.ts). For the model's scopes, the same
// events lead the kernel and the model to the same plan, step for step and
// rule for rule. fast-check picks the events, as in sync-model-check.mts;
// each one the grid handles is translated to a kernel input, and the
// kernel's plan, translated back to the model's paths and columns, is
// compared with the model's.
//
// The model imports nothing of the grid. This check imports both, and the
// kernel is loaded through Vite, since its files use the grid's
// extensionless imports.
//
// Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/sync-kernel-check.mts [--runs N] [--seed S] [scope...]
//
// It also runs the stories of sync-plan-check.mts against the kernel, and
// checks that every rule the kernel names is in the model's RULES, apart
// from the rules the model leaves out, and that the runs reach each of the
// model's.
import fc from "fast-check";
import * as model from "../model/sync-model.ts";
import type { Cells, Event, GridStep, Op, Scope, State } from "../model/sync-model.ts";
import { scopes } from "../model/sync-scopes.ts";
import { cellsText, describeEvent, describePlan } from "../model/sync-invariants.ts";
import {
  K,
  KR,
  KV,
  ROOT,
  cellsOf,
  footerOf,
  input,
  kernelInitial,
  mPath,
  kPath,
  restatedText,
  valText,
  vite,
  type SyncOp,
  type SyncState,
  type SyncStep,
  type TreeNode,
} from "./sync-bridge.mts";

// One step as text, in the model's terms.
const upText = (up: readonly string[] | undefined): string => (up && up.length ? ` up[${up.join(",")}]` : "");
function opText(op: Op | SyncOp): string {
  if ("col" in op || "node" in op || ("path" in op && (op as SyncOp).path?.startsWith?.(ROOT))) {
    const k = op as SyncOp;
    const p = mPath(k.path);
    if (k.kind === "remove") return `remove ${p}:${k.key}${upText(k.up)}`;
    if (k.kind === "set") return `set ${p}:${k.key}.${k.col}=${k.value}${upText(k.up)}`;
    const written = k.written.filter((c) => (model.COLS as string[]).includes(c));
    return `insert ${p}:${k.key}=${valText(cellsOf(k.node.columns))} wrote ${written.join(",")}${upText(k.up)}`;
  }
  const m = op as Op;
  if (m.kind === "remove") return `remove ${m.path}:${m.key}${upText(m.up)}`;
  if (m.kind === "set") return `set ${m.path}:${m.key}.${m.c}=${m.v}${upText(m.up)}`;
  return `insert ${m.path}:${m.key}=${valText(m.v)} wrote ${m.written.join(",")}${upText(m.up)}`;
}

function modelStepText(st: GridStep): string {
  const r = `[${st.rule}]`;
  switch (st.step) {
    case "make":
      return `make #${st.id} ${opText(st.op)} ${st.outcome} e${st.madeIn} ${r}`;
    case "editDraft":
      return `editDraft #${st.id} ${st.c} ${st.v} ${r}`;
    case "requeue":
      return `requeue #${st.id} #${st.newId} ${opText(st.op)} e${st.madeIn} earlier ${st.earlier} ${r}`;
    case "outcome": {
      const o = st.outcome;
      if (o.tag === "answered") {
        const re = o.restated ? ` restated ${o.restated.footer}${o.restated.parent === undefined ? "" : ` d=${o.restated.parent}`}` : "";
        return `outcome #${st.id} answered@${o.t} ${valText(o.value)} ${o.via}${re}${st.at ? ` @${st.at}` : ""} ${r}`;
      }
      if (o.tag === "unknown") return `outcome #${st.id} unknown@${o.t}${o.refused ? " refused" : ""}${o.resolving ? ` ${o.resolving}` : ""}${st.at ? ` @${st.at}` : ""} ${r}`;
      if (o.tag === "refused") return `outcome #${st.id} refused ${o.by}${st.at ? ` @${st.at}` : ""} ${r}`;
      return `outcome #${st.id} ${o.tag} ${r}`;
    }
    case "drop":
      return `drop #${st.id} ${st.reason} by ${st.by} ${r}`;
    case "send":
      return `send "${st.path}" [${st.ids.join(" ")}] @${st.at} ${r}`;
    case "received":
      return `received @${st.at} ${r}`;
    case "fetch":
      return `fetch "${st.path}" @${st.at} ${r}`;
    case "land":
      return `land "${st.path}" @${st.at} ${r}`;
    case "query":
      return `query "${st.path}" e${st.epoch} ${r}`;
    case "open":
      return `open "${st.path}" e${st.epoch} ${r}`;
    case "close":
      return `close "${st.path}" ${st.reopen} ${r}`;
    case "dispose":
      return `dispose ${r}`;
    case "fetchFailed":
      return `fetchFailed "${st.path}" @${st.at} ${r}`;
    case "rename":
      return `rename "${st.path}" ${st.from} ${st.to} ${r}`;
    case "editor":
      return `editor "${st.path}" ${st.open} ${r}`;
    case "resolve":
      return `resolve [${st.ids.join(" ")}] @${st.at} ${r}`;
    case "emit":
      return st.event === "saved"
        ? `emit saved #${st.id} ${opText(st.op)} ${st.value === null || typeof st.value === "number" ? st.value : valText(st.value)} ${r}`
        : `emit failed #${st.id} ${opText(st.op)} ${st.why} ${r}`;
    case "promise":
      return `promise #${st.id}${st.to === undefined ? "" : ` to #${st.to}`}${st.reason === undefined ? "" : ` ${st.reason}`} ${r}`;
  }
}

const answerCells = (a: { values?: Record<string, unknown>; node?: TreeNode }): Partial<Cells> | null => cellsOf(a.values ?? a.node?.columns);

function kernelStepText(st: SyncStep): string {
  const r = `[${st.rule}]`;
  switch (st.step) {
    case "make":
      return `make #${st.id} ${opText(st.op)} ${st.outcome} e${st.madeIn} ${r}`;
    case "editDraft":
      return `editDraft #${st.id} ${st.col} ${st.value} ${r}`;
    case "requeue":
      return `requeue #${st.id} #${st.newId} ${opText(st.op)} e${st.madeIn} earlier ${st.earlier} ${r}`;
    case "outcome": {
      const o = st.outcome;
      // The model's server answer carries a value only for `okValue`; the
      // kernel's insert answer always carries the saved row.
      if (o.tag === "answered") {
        const v = o.via === "server" ? cellsOf(o.answer.values) : answerCells(o.answer as never);
        return `outcome #${st.id} answered@${o.t} ${valText(v)} ${o.via}${restatedText(o.answer)}${st.at ? ` @${st.at}` : ""} ${r}`;
      }
      if (o.tag === "unknown") return `outcome #${st.id} unknown@${o.t}${o.refused !== undefined ? " refused" : ""}${o.resolving ? ` ${o.resolving}` : ""}${st.at ? ` @${st.at}` : ""} ${r}`;
      if (o.tag === "refused") return `outcome #${st.id} refused ${o.by}${st.at ? ` @${st.at}` : ""} ${r}`;
      return `outcome #${st.id} ${o.tag} ${r}`;
    }
    case "drop":
      return `drop #${st.id} ${st.reason} by ${st.by} ${r}`;
    case "send":
      return `send "${mPath(st.path)}" [${st.ids.join(" ")}] @${st.at} ${r}`;
    case "received":
      return `received @${st.at} ${r}`;
    case "fetch":
      return `fetch "${mPath(st.path)}" @${st.at} ${r}`;
    case "land":
      return `land "${mPath(st.path)}" @${st.at} ${r}`;
    case "query":
      return `query "${mPath(st.path)}" e${st.epoch} ${r}`;
    case "open":
      return `open "${mPath(st.path)}" e${st.epoch} ${r}`;
    case "close":
      return `close "${mPath(st.path)}" ${st.reopen} ${r}`;
    case "dispose":
      return `dispose ${r}`;
    case "fetchFailed":
      return `fetchFailed "${mPath(st.path)}" @${st.at} ${r}`;
    case "rename":
      return `rename "${mPath(st.path)}" ${st.from} ${st.to} ${r}`;
    case "editor":
      return `editor "${mPath(st.path)}" ${st.open} ${r}`;
    case "resolve":
      return `resolve [${st.ids.join(" ")}] @${st.at} ${r}`;
    case "promise":
      return `promise #${st.id}${st.to === undefined ? "" : ` to #${st.to}`}${st.reason === undefined ? "" : ` ${st.reason}`} ${r}`;
    case "emit": {
      if (st.event === "failed") return `emit failed #${st.id} ${opText(st.op)} ${st.why} ${r}`;
      // The model names an insert by its draft's key; the kernel's event
      // carries both.
      const named = st.op.kind === "insert" && st.draftKey !== undefined ? { ...st.op, key: st.draftKey } : st.op;
      const v =
        st.op.kind === "remove"
          ? null
          : st.op.kind === "set"
            ? (st.answer.values?.[st.op.col] ?? st.op.value)
            : valText(cellsOf({ ...(st.answer.node ?? st.op.node).columns, ...st.answer.values }));
      return `emit saved #${st.id} ${opText(named)} ${v} ${r}`;
    }
  }
}

// ------------------------------------------------------------------ the run

type Run = { s: State; k: SyncState; trace: Event[] };
const fired = new Map<string, number>();

function stepBoth(scope: Scope, run: Run, ev: Event): void {
  const kin = run.s.closed ? null : input(scope, run.s, run.k, ev);
  const r = model.step(run.s, ev, scope);
  if (kin) {
    const kp = K.plan(run.k, kin, { resolver: run.s.resolver });
    const expected = r.plan.filter(model.isGridStep).map(modelStepText);
    const got = kp.steps.map(kernelStepText);
    for (const st of kp.steps) fired.set(st.rule, (fired.get(st.rule) ?? 0) + 1);
    if (JSON.stringify(expected) !== JSON.stringify(got)) {
      throw new Error(
        `the kernel's plan differs from the model's for: ${describeEvent(ev)}\n  model:\n${expected.map((l) => `    ${l}`).join("\n")}\n  kernel:\n${got.map((l) => `    ${l}`).join("\n")}\n\n  model's plan:\n${describePlan(r.plan).map((l) => `    ${l}`).join("\n")}\n\n  trace:\n${[...run.trace, ev].map((e) => `    ${describeEvent(e)}`).join("\n")}`,
      );
    }
    run.k = kp.state;
  }
  run.s = r.s;
  run.trace.push(ev);
  const bad = compareViews(run.s, run.k);
  if (bad) throw new Error(`${bad}\n\n  trace:\n${run.trace.map((e) => `    ${describeEvent(e)}`).join("\n")}`);
}

// What each live level shows, every mark, updating and the unsaved-work
// answer, in the model and in the kernel.
function compareViews(s: State, k: SyncState): string | null {
  if (s.closed) return null;
  for (const p of Object.keys(s.levels)) {
    const mv = model.view(s, p);
    const kv = KV.view(k, kPath(p) as never);
    if ((mv === null) !== (kv === null)) return `level "${p}" is ${mv ? "" : "not "}live in the model and ${kv ? "" : "not "}in the kernel`;
    if (!mv || !kv) continue;
    const mRows = Object.entries(mv).map(([key, r]) => `${key}=${cellsText(r.cells)}:${r.kind}`).sort();
    const kRows = [...kv.byKey.values()].map((r) => `${r.key}=${valText(cellsOf(r.node.columns))}:${r.kind}`).sort();
    if (JSON.stringify(mRows) !== JSON.stringify(kRows)) return `level "${p}" shows ${mRows.join(" ")} in the model and ${kRows.join(" ")} in the kernel`;
    for (const key of Object.keys(mv)) {
      for (const c of model.COLS) {
        const mc = model.cellMark(s, p, key, c);
        const kc = KV.cellMark(k, kPath(p) as never, key, c);
        const mct = mc ? `${mc.kind} ${mc.v} #${mc.opId}` : "none";
        const kct = kc ? `${kc.kind} ${kc.value} #${kc.opId}` : "none";
        if (mct !== kct) return `cell ${p}:${key}.${c} is marked ${mct} in the model and ${kct} in the kernel`;
      }
      const mr = model.rowMark(s, p, key);
      const kr = KV.rowMark(k, kPath(p) as never, key);
      if ((mr ? `${mr.kind} #${mr.opId}` : "none") !== (kr ? `${kr.kind} #${kr.opId}` : "none"))
        return `row ${p}:${key} is marked ${mr?.kind ?? "none"} in the model and ${kr?.kind ?? "none"} in the kernel`;
    }
    if (model.footer(s, p) !== footerOf(kv.footerRows)) return `level "${p}" shows footer ${model.footer(s, p)} in the model and ${footerOf(kv.footerRows)} in the kernel`;
    if (model.dirty(s, p) !== KV.dirty(k, kPath(p) as never)) return `level "${p}" is ${model.dirty(s, p) ? "" : "not "}dirty in the model, and the kernel disagrees`;
  }
  if (model.unsaved(s) !== KV.hasUnsavedWork(k)) return `the model says unsaved work is ${model.unsaved(s)}, the kernel ${KV.hasUnsavedWork(k)}`;
  return null;
}

const KINDS: Event["e"][] = [
  "edit", "remove", "removeBranch", "newDraft", "save", "discard", "retry", "keep", "query", "expand", "collapse",
  "close", "fetch", "serve", "land", "deliver", "answer", "lose", "other", "failFetch", "due", "editor", "resolved",
];

class Act implements fc.Command<Run, object> {
  kind: Event["e"];
  n: number;
  scope: Scope;
  constructor(kind: Event["e"], n: number, scope: Scope) {
    this.kind = kind;
    this.n = n;
    this.scope = scope;
  }
  options(m: Readonly<Run>): Event[] {
    const all = model.enabled(m.s, this.scope);
    const mine = all.filter((e) => e.e === this.kind);
    return mine.length > 0 ? mine : all;
  }
  check(m: Readonly<Run>): boolean {
    return this.options(m).length > 0;
  }
  run(m: Run): void {
    const options = this.options(m);
    stepBoth(this.scope, m, options[this.n % options.length]);
  }
  toString(): string {
    return `${this.kind}#${this.n}`;
  }
}

function check(scope: Scope, numRuns: number, seed: number | undefined): string | null {
  const commands = KINDS.map((k) => fc.nat({ max: 63 }).map((n) => new Act(k, n, scope)));
  const property = fc.property(fc.commands(commands, { maxCommands: 60, size: "max" }), (cmds) => {
    const s = model.initial(scope);
    const run: Run = { s, k: kernelInitial(scope, s), trace: [] };
    fc.modelRun(() => ({ model: run, real: {} }), cmds);
  });
  const out = fc.check(property, { numRuns, ...(seed === undefined ? {} : { seed }) });
  if (!out.failed) return null;
  const err = out.errorInstance;
  return `${err instanceof Error ? err.message : String(err)}\n  (seed ${out.seed})`;
}

// -------------------------------------------------------------------- main

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const numRuns = Number(flag("--runs") ?? 3000);
const seedArg = flag("--seed");
const seed = seedArg === undefined ? undefined : Number(seedArg);
const wanted = args.filter((a) => !a.startsWith("--"));
let failed = false;
for (const scope of scopes.filter((s) => wanted.length === 0 || wanted.includes(s.name))) {
  const started = Date.now();
  const bad = check(scope, numRuns, seed);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (bad) {
    failed = true;
    console.log(`${scope.name}: FAILED after ${secs}s\n\n${bad}\n`);
  } else console.log(`${scope.name}: ${numRuns} runs agree in ${secs}s`);
}

// The stories of sync-plan-check.mts, against the kernel.
const { stories } = await import("./sync-plan-check.mts");
let storiesFailed = 0;
for (const st of stories) {
  const s = model.initial(st.scope);
  const run: Run = { s, k: kernelInitial(st.scope, s), trace: [] };
  try {
    for (const ev of st.events) stepBoth(st.scope, run, ev);
  } catch (e) {
    storiesFailed++;
    console.log(`story "${st.name}": ${(e as Error).message}\n`);
  }
}
if (storiesFailed > 0) failed = true;
console.log(`\nStories: ${stories.length - storiesFailed} of ${stories.length} agree.`);

// The kernel's rules are the model's, apart from the ones the model leaves
// out.
const modelRules = new Set(Object.keys(model.RULES));
const notInModel = Object.keys(KR.RULES).filter((r) => !modelRules.has(r));
const missing = [...modelRules].filter((r) => !(r in KR.RULES));
console.log(`\nKernel rules the model doesn't have: ${notInModel.join(", ") || "none"}`);
if (missing.length > 0) {
  failed = true;
  console.log(`Model rules the kernel doesn't have: ${missing.join(", ")}`);
}
if (wanted.length === 0) {
  const unreached = [...modelRules].filter((r) => !fired.has(r));
  console.log(unreached.length ? `Model rules no run reached in the kernel: ${unreached.join(", ")}` : "Every model rule was reached in the kernel.");
}

await vite.close();
process.exit(failed ? 1 : 0);
