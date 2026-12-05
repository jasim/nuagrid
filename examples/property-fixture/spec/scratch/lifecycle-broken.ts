// Scratch spec for the lifecycle rules (properties/lifecycle.ts): the
// lifecycle spec (its rules and mix) plus one break per run, chosen by
// `break=<mode>` in the URL (the test page ignores the parameter). An
// idempotent page-side setup (the `breaker` reader) installs it once per
// document; `breakInstalled` fails when it could not be installed or
// `break` names no mode below, so such a run cannot pass as if the rule had
// missed the break. Each break acts on the page from outside the grid; the
// faults in the grid itself are the mutants in lifecycle-mutants.mjs.
// lifecycle-faults-broken.ts runs the same breaks over the lifecycle-faults
// spec.
//
//   node scripts/property.mjs test spec/scratch/lifecycle-broken.ts "?shape=nested&strict=1&strictSource=fresh&source=rest&latency=300&break=<mode>" --port 4790 --time-limit 4m --keep-going
//   node scripts/property.mjs test spec/scratch/lifecycle-faults-broken.ts "?faults=1&source=rest&latency=300&drafts=1&break=<mode>" --port 4790 --time-limit 4m --keep-going
//
// | `break`              | What it does                                                         | Rule expected to fail |
// | `none` (default)     | nothing                                                              | none |
// | `dispose-remount`    | every runtime the page mounts after its first mount is disposed by a | lifeNotMountedAndDisposed; lifeStrictLive (`strict=1`); lifeFaultContained (lifecycle-faults, the mount after a fault) |
// |                      | page timer, not through `life:dispose`, while the page renders it    | |
// | `console-after-fault`| once a forced fault fired, the page logs a console error every 500 ms | lifeConsoleErrorsAfterFault (lifecycle-faults only; nothing fires without `faults=1`) |
// | `bridge-read-error`  | the page's debug bridge is replaced by a copy whose `levels()` throws: a failing read on a live runtime (this fakes the bridge, which is what `bridgeReadsClean` judges; readers and actions that call `levels()` then record errors, so `noActionErrors` fails beside it; the bridge's own error half is the mutant `bridge-error-on-dispose`) | bridgeReadsClean (lifecycle and lifecycle-faults) |
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import type { FixtureFaults, FixtureLifecycle } from "../../src/lifecycle-view.ts";

export * from "../lifecycle.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const MODES = ["none", "dispose-remount", "console-after-fault", "bridge-read-error"];

function install(window: Window): string {
  const w = window as any;
  let kind = "none";
  for (const [k, v] of new URLSearchParams(window.location.search)) if (k === "break") kind = v;
  if (MODES.indexOf(kind) < 0) return "unknown break " + kind;
  if (w.__nuagridLifecycleBroken || kind === "none" || !w.__nuagridHost || !w.__nuagridFixtureLifecycle) return kind;
  w.__nuagridLifecycleBroken = kind;
  const log = w.__nuagridFixtureLifecycle as FixtureLifecycle;
  if (kind === "dispose-remount") {
    let firstMount: number | null = null;
    window.setInterval(() => {
      let mounted: { mount: number } | null = null;
      for (const r of log.runtimes()) if (r.mounted) mounted = r;
      if (!mounted) return;
      if (firstMount === null) firstMount = mounted.mount;
      const rt = w.__nuagridHost.runtime();
      if (mounted.mount > firstMount && rt && !rt.isDisposed()) rt.dispose();
    }, 200);
  }
  if (kind === "bridge-read-error") {
    const bridge = w.__nuagridDebug;
    w.__nuagridDebug = {
      ...bridge,
      levels() {
        throw new Error("lifecycle-broken: bridge read");
      },
    };
  }
  if (kind === "console-after-fault") {
    window.setInterval(() => {
      const faults = w.__nuagridFixtureFaults as FixtureFaults | undefined;
      if (!faults) return;
      for (const f of faults.log()) {
        if (f.path === null) continue;
        w.console.error("lifecycle-broken: noise after a forced fault");
        return;
      }
    }, 500);
  }
  return kind;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Installs the break once per document (idempotent); reports which, or why not. */
const breaker = extract((state) => {
  try {
    return install(state.window);
  } catch (e) {
    return "install failed: " + String(e);
  }
});

/** The break named by the URL is a known mode and was installed (and keeps the extractor in the run). */
export const breakInstalled = always(() => MODES.indexOf(String(breaker.current)) >= 0);
