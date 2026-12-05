// Breaks the page on purpose, one way per run (`break=<mode>` in the URL),
// to show each rule spec/drafts-dispose.ts adds, or extends across a
// remount, can fail. Test code only: one custom action wraps a test-only
// page view (the lifecycle log and the insert log live for the page's
// lifetime; the debug bridge is wrapped again when a mount replaces it) so
// it misreports; the grid and its data sources are untouched. Each run
// should trip its rule well within 2 minutes:
//
//   node scripts/property.mjs test spec/scratch/drafts-dispose-broken.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=200&break=late-draft-event" --port 4795 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/drafts-dispose-broken.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=200&break=late-source-call" --port 4795 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/drafts-dispose-broken.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=200&strict=1&strictSource=shared&break=late-source-call" --port 4795 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/drafts-dispose-broken.ts "?shape=nested&drafts=1&source=rest&latency=200&apply=arrival&break=forgotten-refused" --port 4795 --time-limit 2m --keep-going
//
// Modes, and the rule each should trip. An unknown or missing mode is an
// action error (`noActionErrors`), never a clean run.
// - `late-draft-event` (a faked view: the grid cannot be made to emit after
//   its listeners are cleared from outside; the proof against the grid is
//   the mutant `events-after-dispose`, scratch/lifecycle-mutants.mjs): the
//   debug bridge's `events()` marks every
//   `saved` and `failed` event on an insert as emitted after its
//   runtime was disposed (`noEventAfterDispose`).
// - `late-source-call`: the lifecycle log's `sources()` reports one more
//   call after dispose at every read, on every source that each runtime it
//   was handed to has disposed, as a runtime that kept calling its source
//   after the release (`sourceNoCallAfterDispose`, after the first unmount:
//   a source handed to one runtime on the first URL, the shared source,
//   handed to StrictMode's trial and the runtime that stays, on the second).
// - `forgotten-refused`: the insert log's `all()` reports every saved
//   insert of a runtime other than the one made last as refused, so after
//   a remount the server the old runtime was made on (followed by
//   extract/async-truth.ts once replaced) holds rows reported refused
//   (`insertOutcomeMatchesServer`, on the replaced server).
//
// The mix: spec/drafts-dispose.ts's (draft saves, unmount while one saves,
// remount), plus the break.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { draftsDisposeActions } from "../drafts-dispose.ts";
import { customAction } from "../lib/custom.ts";
import { q } from "../lib/reach.ts";
import { newestRuntimeId } from "../extract/lifecycle.ts";
import type { InsertLog, InsertRecord } from "../../src/insert-log-view.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { insertOutcomeMatchesServer } from "../properties/async-truth.ts";
export { noEventAfterDispose, sourceNoCallAfterDispose } from "../properties/lifecycle.ts";

/** The wrapped view this run installed, per mode (a mount replaces the bridge, so it is wrapped again). */
const FLAG = "__nuagridDraftsDisposeBroken";
const MODES = ["late-draft-event", "late-source-call", "forgotten-refused"];
const GLOBAL: Record<string, string> = {
  "late-draft-event": "__nuagridDebug",
  "late-source-call": "__nuagridFixtureLifecycle",
  "forgotten-refused": "__nuagridFixtureInserts",
};

/* eslint-disable @typescript-eslint/no-explicit-any */
function wrap(view: Record<string, any>, overrides: Record<string, (...args: any[]) => unknown>): Record<string, any> {
  const wrapped: Record<string, any> = Object.create(null);
  for (const k of Object.keys(view)) {
    const v = view[k];
    wrapped[k] = typeof v === "function" ? (...args: unknown[]) => v(...args) : v;
  }
  return Object.assign(wrapped, overrides);
}

const install = customAction("break:drafts-dispose", (_document, window, mode: string) => {
  if (MODES.indexOf(mode) < 0) throw new Error("unknown break mode: " + JSON.stringify(mode));
  const w = window as unknown as Record<string, any>;
  const name = GLOBAL[mode]!;
  const view = w[name];
  if (!view) return false;
  if (view === w[FLAG]) return true;
  let wrapped: Record<string, any>;
  if (mode === "late-draft-event") {
    wrapped = wrap(view, {
      events: () => {
        const out: any[] = [];
        for (const e of view.events()) {
          const draft = (e.type === "saved" || e.type === "failed") && e.payload && e.payload.op && e.payload.op.kind === "insert";
          out.push(draft ? { ...e, afterDispose: true } : e);
        }
        return out;
      },
    });
  } else if (mode === "late-source-call") {
    let reads = 0;
    wrapped = wrap(view, {
      sources: () => {
        reads++;
        const out: any[] = [];
        for (const s of view.sources()) {
          const late = s.disposeCount > 0 && s.disposeCount >= s.runtimes.length;
          out.push(late ? { ...s, callsAfterDispose: s.callsAfterDispose + reads, lateCalls: [...s.lateCalls, "break"] } : s);
        }
        return out;
      },
    });
  } else {
    const log: InsertLog = view;
    const broken: InsertLog = {
      all: () => {
        const latest = newestRuntimeId(window);
        const out: InsertRecord[] = [];
        for (const r of log.all()) out.push(r.runtime !== latest && r.status === "saved" ? { ...r, status: "refused", savedKey: null } : r);
        return out;
      },
    };
    wrapped = broken;
  }
  w[name] = wrapped;
  w[FLAG] = wrapped;
  return true;
});
/* eslint-enable @typescript-eslint/no-explicit-any */

function mode(): string {
  return q().break ?? "";
}

export const brokenActions = weighted([
  [5, actions(() => [install(mode())])],
  [100, draftsDisposeActions],
]);
