// The forced faults (`faults=1`, `window.__nuagridFixtureFaults`, whose rule
// is src/source-faults.ts's header):
// - `fault:bad-insert-identity`: arms the fault, so the next row insert a
//   level answers comes back with an empty row key. The grid reads it as a
//   lost answer: the draft may have been saved until the level's fetch,
//   sent at once, shows the stored key (the adapter's obligations; the
//   runtime no longer faults on it). It lands when a draft commit or a host
//   `createRow` saves a row afterwards (the reader's `faults.fresh` names
//   it); offered only while nothing is armed;
// - `fault:notify-throw(role)`: the adapter says the rows of the root level
//   (`root`, `runtime.root`) or of a child level (`child`, the last
//   registered level other than the root) changed, and answers the fetch
//   that follows with a repeated row key, which the grid rejects: the
//   level's fetch fails (`refreshError`).
//
// A fault that landed counts once in `window[FAULTS_APPLIED]` under
// `<name>:<role>` (read by spec/extract/lifecycle.ts): arming counts as
// `fault:bad-insert-identity:armed`, and a notify-throw when the level's
// state afterwards is an error, or `refreshing` (the faulted fetch is out:
// with a server or `memoryLatency=1` its answer comes later). Anything else
// is a miss (lib/custom.ts). Without `faults=1` nothing is offered.
//
// The lifecycle disruptors (spec/lifecycle.ts, spec/lifecycle-faults.ts):
// - the mount toggle (`fixture:focus-click-mount-toggle`, lib/actions.ts):
//   unmounts the grid, whatever is in flight;
// - `life:dispose`: `window.__nuagridHost.disposeRuntime()` on the mounted
//   runtime: the host disposes it (public API) and the page stops drawing
//   its grid in the same act, keeping the grid's component and the disposed
//   runtime until the mount toggle (src/host.ts). The runtime's
//   lifecycle-log id is recorded in `window[LIFE_DISPOSED]`
//   before the call (the last 20), and `returned` counts the calls that
//   returned; a throw is an action error (lib/custom.ts). Offered while a
//   runtime is live, and to recover from a faulted one;
// - `lifeRecover`: what is offered (beside `Wait`) while the page needs it
//   to go on (`lifeNeedsRecovery`: the grid unmounted, the error boundary
//   shown, or the mounted runtime one the host disposed or one that
//   faulted): the mount toggle, and `life:dispose` on a faulted runtime.
//   `lifeUsable` holds every other generator back then.
// Host draft commits come from lib/host.ts (`host:draft-commit`); their
// promises are in the host log (lib/host-log.ts `promises`). StrictMode
// comes from the URL (`strict=1`), not an action.
//
// `lifeMomentOpen` says whether a stateful moment is open (the reader's
// `moments`); the specs weight the disruptors by it. Generators run in
// Boa; handlers in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import type { FixtureFaults, FixtureLifecycle } from "../../src/lifecycle-view.ts";
import { FAULTS_APPLIED, LIFE_DISPOSED, lifecycle, type LifeDisposed, type Lifecycle } from "../extract/lifecycle.ts";
import { readableRuntime } from "../extract/debug.ts";
import { focusAndClickMountToggleAction } from "./actions.ts";
import { customAction } from "./custom.ts";
import { live } from "./host.ts";

type Gen = ActionGenerator<ActionTemplate>;

type LevelLike = { path: string; data: { state(): { status: string } } };
type HostLike = { runtime(): { root: LevelLike; registeredLevels(): readonly LevelLike[] } | null };

function count(window: Window, key: string): void {
  const w = window as unknown as Record<string, unknown>;
  const applied = (w[FAULTS_APPLIED] ??= {}) as Record<string, number>;
  applied[key] = (applied[key] ?? 0) + 1;
}

function faultsOf(window: Window): FixtureFaults | null {
  return ((window as unknown as Record<string, unknown>).__nuagridFixtureFaults as FixtureFaults | undefined) ?? null;
}

const badInsertIdentity = customAction("fault:bad-insert-identity", (_document, window) => {
  const faults = faultsOf(window);
  if (!faults || faults.armBadInsertIdentity() !== "armed") return false;
  count(window, "fault:bad-insert-identity:armed");
  return true;
});

const notifyThrow = customAction("fault:notify-throw", (_document, window, role: string) => {
  const faults = faultsOf(window);
  // Only a live runtime: it can be disposed between this action being
  // offered and its handler running.
  const runtime = readableRuntime<ReturnType<HostLike["runtime"]>>(window).runtime;
  if (!faults || !runtime) return false;
  let level: LevelLike | null = role === "root" ? runtime.root : null;
  if (role === "child") {
    for (const registered of runtime.registeredLevels()) {
      if (registered.path !== runtime.root.path) level = registered;
    }
  }
  if (!level) return false;
  if (faults.notifyThrow(level.path) !== "published") return false;
  const status = level.data.state().status;
  if (status !== "refreshError" && status !== "initialError" && status !== "refreshing") return false;
  count(window, "fault:notify-throw:" + role);
  return true;
});

function cell(): Lifecycle | null {
  return (lifecycle.current as unknown as Lifecycle | undefined) ?? null;
}

/** The forced faults, while a runtime is live and the page has them (`faults=1`). */
export const forcedFaults: Gen = actions(() => {
  const c = cell();
  if (!c || !c.faults || !live()) return [];
  return [...(c.faults.armed ? [] : [badInsertIdentity()]), notifyThrow("root"), notifyThrow("child")];
});

// ---------------------------------------------------------------------------
// Lifecycle disruptors

type RuntimeLike = { isDisposed(): boolean };
type HostRuntimeLike = { runtime(): RuntimeLike | null; disposeRuntime(): void };

const KEEP_DISPOSED = 20;

/** `life:dispose`: disposes the mounted runtime the way a host can. */
const lifeDisposeAction = customAction("life:dispose", (_document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const host = w.__nuagridHost as HostRuntimeLike | undefined;
  const rt = host ? host.runtime() : null;
  const log = w.__nuagridFixtureLifecycle as FixtureLifecycle | undefined;
  let id: number | null = null;
  for (const r of log ? log.runtimes() : []) if (r.mounted) id = r.id;
  if (!host || !rt || rt.isDisposed() || id === null) return false;
  const rec = (w[LIFE_DISPOSED] ??= { ids: [], returned: 0 }) as LifeDisposed;
  rec.ids.push(id);
  if (rec.ids.length > KEEP_DISPOSED) rec.ids.shift();
  host.disposeRuntime();
  rec.returned++;
  return true;
});

/** A stateful moment is open (the reader's `moments`). */
export function lifeMomentOpen(): boolean {
  const c = cell();
  return !!c && c.moments.length > 0;
}

/** With `faults=1`: a forced fault fired within the reader's fault moment. */
export function lifeFaultMoment(): boolean {
  const c = cell();
  return !!c && c.moments.indexOf("fault") >= 0;
}

/**
 * The page needs the mount toggle to go on: the grid component unmounted,
 * the error boundary shown, or the mounted runtime one the host disposed or
 * one that faulted.
 */
export function lifeNeedsRecovery(): boolean {
  const c = cell();
  if (!c || !c.present) return false;
  return !c.componentMounted || c.boundaryShown || c.mountedHostDisposed || c.mountedFaulted;
}

/** Offers `gen` only while the page does not need recovering. */
export function lifeUsable(gen: Gen): Gen {
  return gen.when(() => !lifeNeedsRecovery());
}

/** While the page needs recovering: the mount toggle, and `life:dispose` on a faulted runtime. */
export const lifeRecover: Gen = actions(() => {
  if (!lifeNeedsRecovery()) return [];
  const c = cell();
  return c && c.mountedFaulted ? [focusAndClickMountToggleAction(), lifeDisposeAction()] : [focusAndClickMountToggleAction()];
});

/** Unmount and `life:dispose`, while a runtime is live (specs wrap it in `lifeUsable`). */
export const lifecycleDisruptors: Gen = actions(() => (live() ? [focusAndClickMountToggleAction(), lifeDisposeAction()] : []));
