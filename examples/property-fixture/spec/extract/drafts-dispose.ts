// Reader for the drafts-dispose spec (spec/drafts-dispose.ts, piece S2d):
// one cell, `draftsDispose`, which says whether the grid is unmounted (for
// the remount action) and follows the draft saves a dispose cut off, for the
// reach rules (properties/drafts-async.ts). It judges no rule itself: the
// rules the spec runs across a dispose read the lifecycle reader (extract/lifecycle.ts) and
// the async-truth reader (extract/async-truth.ts, which keeps following a
// server a remount replaced).
//
// What it reads:
// - `unmounted`: the mount toggle (`data-testid="fixture-mount-toggle"`)
//   reads "Mount grid" (lib/dom.ts `mountToggleState`), which src/App.tsx
//   shows exactly while its own `mounted` state is false. Not the runtime: under `strict=1` the runtime
//   comes one commit after the toggle, so a remount offered while no runtime
//   is live would click the toggle again and unmount.
// - Forgotten saves: an insert-log record (`window.__nuagridFixtureInserts`,
//   src/insert-log.ts) still `pending` while its runtime (the record's
//   `runtime` stamp) is not the current one (`currentRuntimeId`,
//   extract/lifecycle.ts). A save starts only on a live runtime (runtime.ts
//   `runOperation`), so its runtime was disposed while the draft saved: the
//   dispose landed while the insert was pending. `savingAtDispose` counts
//   them, once each; `forgottenRuntime` is the runtime of the latest, and on
//   REST `forgottenServerGen` the server it went to (the record's
//   `serverGen` stamp, `__nuagridFixtureServer.gen()`).
// - The next mount: after a forgotten save, a read in which a later
//   runtime is live, its root level is `ready` and the page is quiet
//   (`quietNow`, extract/quiet.ts: the state the settled rules compare)
//   counts once in `nextMountReady`.
//
// What the in-memory source keeps across a remount: nothing. src/App.tsx
// builds the source (src/sources/memory.ts) in the runtime's create, from
// the generated dataset, so the next mount starts from it; a disposed
// runtime's level source still applies its waiting insert when the wait
// ends, to the old source, which nothing reads again. So on
// `source=memory` the next mount has no store of its own to compare
// against, beyond the rules that compare every state (`displayMatchesStored`)
// and `savedInsertHeld` for the next mount's own saves.
//
// Never throws (errors go to the action log). Plain loops only.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { mountToggleState } from "../lib/dom.ts";
import { currentRuntimeId } from "./lifecycle.ts";
import { readableRuntime } from "./debug.ts";
import { quietNow } from "./quiet.ts";

const KEY = "__nuagridSpecDraftsDispose";

export type DraftsDispose = {
  unmounted: boolean;
  savingAtDispose: number;
  forgottenRuntime: number;
  forgottenServerGen: number;
  nextMountReady: number;
};

const EMPTY: DraftsDispose = { unmounted: false, savingAtDispose: 0, forgottenRuntime: 0, forgottenServerGen: 0, nextMountReady: 0 };

type Runtime = { root:{ data: { state(): { status: string } } } };

type Mem = {
  /** Seqs of the forgotten saves counted. */
  counted: Record<number, true>;
  savingAtDispose: number;
  forgottenRuntime: number;
  forgottenServerGen: number;
  /** The forgotten runtime the last `nextMountReady` count was for. */
  readyFor: number;
  nextMountReady: number;
};

export const draftsDispose = extract((state: State): JSON => {
  try {
    return compute(state.window) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor draftsDispose: " + String(e));
    } catch {
      // nothing left to do
    }
    return EMPTY as unknown as JSON;
  }
});

function compute(window: Window): DraftsDispose {
  const w = window as unknown as Record<string, unknown>;
  const mem = (w[KEY] ??= {
    counted: {}, savingAtDispose: 0, forgottenRuntime: 0, forgottenServerGen: 0, readyFor: 0, nextMountReady: 0,
  }) as Mem;
  const unmounted = mountToggleState(window.document) === false;

  const inserts = window.__nuagridFixtureInserts;
  const current = currentRuntimeId(window);

  if (inserts) {
    for (const r of inserts.all()) {
      if (r.status !== "pending" || r.runtime === current || mem.counted[r.seq]) continue;
      mem.counted[r.seq] = true;
      mem.savingAtDispose++;
      if (r.runtime >= mem.forgottenRuntime) {
        mem.forgottenRuntime = r.runtime;
        mem.forgottenServerGen = r.serverGen ?? 0;
      }
    }
  }

  // A later runtime is current and readable (not faulted, `readableRuntime`).
  const runtime = readableRuntime<Runtime>(window).runtime;
  if (mem.forgottenRuntime > mem.readyFor && current > mem.forgottenRuntime && runtime) {
    if (runtime.root.data.state().status === "ready" && quietNow(window).quiet) {
      mem.readyFor = mem.forgottenRuntime;
      mem.nextMountReady++;
    }
  }

  return {
    unmounted,
    savingAtDispose: mem.savingAtDispose,
    forgottenRuntime: mem.forgottenRuntime,
    forgottenServerGen: mem.forgottenServerGen,
    nextMountReady: mem.nextMountReady,
  };
}
