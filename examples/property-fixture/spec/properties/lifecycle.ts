// Rules module (properties) for a grid torn down while work is in flight,
// used by spec/lifecycle.ts and spec/lifecycle-faults.ts; two of the rules
// are also in spec/drafts-dispose.ts. Reader: extract/lifecycle.ts (facts
// only), over the fixture's lifecycle log (src/lifecycle.ts). No action
// lives here; the disruptors are lib/lifecycle-actions.ts.
//
// Rules, one line each:
// - `noEventAfterDispose`: no listener outlives `dispose()`; a disposed
//   runtime emits nothing to the host.
// - `sourceNoCallAfterDispose`: once every runtime handed a data source has
//   released it, nothing calls it.
// - `lifeNotMountedAndDisposed`: the page never renders a runtime it or the
//   grid disposed.
// - `lifeStrictLive` (`strict=1`): each mount comes up live with its trial
//   runtime disposed.
// - `lifeDisposeSettles`: a dispose lets work finish, then releases the
//   source and settles the host promises.
// - `lifeFaultContained`, `lifeConsoleErrorsAfterFault`,
//   `lifeObserverErrorsAfterFault` (the last two: lifecycle-faults.ts
//   only): faults only when forced, then silence, "faulted" refusals and a
//   live next mount.
// - `reach*`: evidence that the disruptors landed (a StrictMode trial, a
//   shared source, a remount, the forced faults, a dispose while each
//   moment was open).
//
// What the lifecycle specs do and what they judge: what a runtime does once
// it is disposed, whoever disposed it (the mount toggle, the
// host's `dispose()`, StrictMode's trial, the error boundary), and once
// it faulted; read from the `lifecycle` reader, which
// reports facts only. And the reach evidence for the lifecycle fixture
// (src/lifecycle.ts): StrictMode's trial runtime (`strict=1`), a source
// shared across runtimes (`strictSource=shared`), remounts, the forced
// faults (`faults=1`, lib/lifecycle-actions.ts) and the disruptors landing
// while a moment is open.
//
// Two rules come from piece S2d (spec/drafts-dispose.ts) and are shared
// here: `noEventAfterDispose` and `sourceNoCallAfterDispose`.
//
// Time bounds come from one place, `lifeBoundMs`: the server's answer
// bound (`serverAnswerBoundMs`, properties/interaction.ts, the bound
// `writesSettle` uses) plus `SLACK_MS` for the runtime and React to act on
// the last answer.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { lifecycle, type Lifecycle } from "../extract/lifecycle.ts";
import { q, reached, slowSource, type Query } from "../lib/reach.ts";
import { serverAnswerBoundMs } from "./interaction.ts";

function lc(): Lifecycle | null {
  return (lifecycle.current as unknown as Lifecycle | undefined) ?? null;
}

/** After the last answer: the runtime releases, React commits, the reader sees it. */
const SLACK_MS = 2000;

/** The bound every timed lifecycle rule waits for (see the header). */
function lifeBoundMs(): number {
  return serverAnswerBoundMs(Number(q().latency || 0) || 0, lc()?.worstAnswerDelay ?? 0) + SLACK_MS;
}

/** Whenever `bad()` holds, it stops holding within `lifeBoundMs` (read when it first holds). */
function settlesInBound(bad: () => boolean): Formula {
  return always(() => {
    if (!bad()) return true;
    return eventually(() => !bad()).within(lifeBoundMs(), "milliseconds");
  });
}

function strict(x: Query): boolean {
  return x.strict === "1";
}

function faulting(x: Query): boolean {
  return x.faults === "1";
}

/**
 * With `strict=1`, StrictMode made a trial runtime and disposed it before
 * the one that stays, in one mount (`trials`). Fails on a page served with
 * a production React (an external `--url` server), where StrictMode runs no
 * trial.
 */
export function reachStrictTrial(): Formula {
  return reached(strict, () => (lc()?.trials ?? 0) > 0);
}

/**
 * With `strict=1&strictSource=shared`, one data source was handed to more
 * than one runtime: the StrictMode trial's and the one that stays, so this
 * too needs React's development build.
 */
export function reachSharedSource(): Formula {
  return reached(
    (x) => strict(x) && x.strictSource === "shared",
    () => (lc()?.sources ?? []).some((s) => s.mode === "shared" && s.runtimes.length > 1),
  );
}

/** On any page: a runtime was disposed and a later one is mounted (a remount). */
export function reachRemount(): Formula {
  return reached(
    () => true,
    () => {
      const c = lc();
      if (!c || c.mounted === null) return false;
      return c.runtimes.some((r) => r.disposed && r.id < c.mounted!);
    },
  );
}

/**
 * With `faults=1&drafts=1`: a bad insert identity fired (a fault record on a
 * level, not the arming); a notify-throw landed on the root level, and
 * (with `shape=nested`, the shape with child levels) on a child level.
 * A bad insert identity no longer faults the runtime (the grid reads an
 * insert's answer without a key as a lost answer), so the reach no longer
 * asks for a faulted runtime.
 */
export function reachForcedFaults(): Formula {
  const applied = (key: string) => () => (lc()?.applied[key] ?? 0) > 0;
  const badInsertFired = () => {
    const c = lc();
    if (!c || !c.faults) return false;
    return c.faults.fresh.some((f) => f.fault === "bad-insert-identity" && f.path !== null);
  };
  return reached((x) => faulting(x) && x.drafts === "1", badInsertFired)
    .and(reached(faulting, applied("fault:notify-throw:root")))
    .and(reached((x) => faulting(x) && x.shape === "nested", applied("fault:notify-throw:child")));
}

// ---------------------------------------------------------------------------
// Rules

// `noEventAfterDispose` and `sourceNoCallAfterDispose` (piece S2d) are the
// one home of those two claims for every spec that disposes a runtime
// (drafts-dispose.ts, lifecycle.ts, lifecycle-faults.ts), whatever
// disposed it: the mount toggle, `life:dispose`, StrictMode's trial or the
// error boundary. A source shared by StrictMode's trial and the runtime that
// stays (`strictSource=shared`) is host misuse under the runtime README
// ("Disposal": the runtime disposes the `GridDataSource` it was handed),
// and `sourceNoCallAfterDispose` judges it only from the state in which
// every runtime has disposed it, the documented consequence before that
// being no grid fault. Owner question: should `RuntimeArgs.dataSource` say
// so, or the runtime refuse a disposed source loudly?

/**
 * @rule Once a runtime is disposed, no listener of the host outlives it: the
 *   grid emits no event from a disposed runtime.
 * @why The host has torn the grid down; a late event (a draft "saved" or
 *   "failed", a selection change) reaches handlers that act on a grid that
 *   is gone.
 *
 * S, from the debug bridge's event log through the lifecycle reader
 * (`afterDisposeCount`: events a runtime emitted while its `isDisposed()`
 * said so). Narrow by construction: the runtime clears its listeners in
 * `dispose()` right after it marks itself disposed (runtime.ts `dispose`,
 * `emitter.clear()`), and the level disposers it runs in between only
 * unsubscribe, so an event emitted after that reaches no listener, the
 * bridge's tagger included. The rule therefore judges one thing: that the
 * listeners really are gone. It fails on an event emitted while dispose
 * runs, or on a listener that outlives dispose (the draft event of a save
 * that settles after the dispose, runtime/drafts.ts, then reaches it); the mutant
 * `events-after-dispose` (scratch/lifecycle-mutants.mjs) removes the clear
 * and shows it. It cannot see a missing `isDisposed()` guard in
 * runtime/drafts.ts: with the emitter cleared, an event the guard would
 * have stopped reaches no listener either way. There is no independent
 * ledger of events the grid emitted and nobody heard.
 */
export const noEventAfterDispose = always(() => {
  const c = lc();
  return !c || c.afterDisposeCount === 0;
});

/**
 * @rule Once every runtime handed a data source has disposed it, the grid
 *   never calls that source again.
 * @why A disposed source has closed its connections and dropped its
 *   subscribers: a later call reads from, or reopens, something the
 *   application has already let go, for a grid nobody sees.
 *
 * S, from the lifecycle log's `sources()` (`callsAfterDispose`: calls of
 * `rootSource`, `resolveChild`, `canHaveChildRows` or `dispose` after its
 * first `dispose`). Each runtime disposes its source once, when it releases
 * it, which runtime.ts defers while an operation is in flight (a draft
 * saving when it is unmounted), so `disposeCount` reaching the number of
 * runtimes it was handed to means every one of them has released it.
 * - A source handed to one runtime: never a call after its dispose (a call
 *   made, or a second dispose, once the deferred release ran).
 * - A source handed to more than one (`strictSource=shared`: StrictMode's
 *   trial runtime disposes it and the runtime that stays goes on using it,
 *   by the fixture's design, the hazard the lifecycle specs judge): from a
 *   state in which every runtime has disposed it, its count does not grow
 *   by the next state. The calls in the step of the last dispose (that
 *   dispose among them) are not judged. Both runtimes are made in one
 *   synchronous flush (StrictMode's mount, cleanup and mount again), so no
 *   state is read between the trial's dispose and the second runtime being
 *   handed the source.
 */
export const sourceNoCallAfterDispose = always(() => {
  const c = lc();
  if (!c || !c.present) return true;
  const frozen: Record<number, number> = {};
  for (const s of c.sources) {
    if (s.runtimes.length <= 1) {
      if (s.callsAfterDispose > 0) return false;
    } else if (s.disposeCount >= s.runtimes.length) {
      frozen[s.id] = s.callsAfterDispose;
    }
  }
  return next(() => {
    const after = lc();
    if (!after || !after.present) return true;
    for (const s of after.sources) {
      if (s.id in frozen && s.callsAfterDispose !== frozen[s.id]) return false;
    }
    return true;
  });
});

/**
 * @rule The page never renders a grid whose runtime the page or the grid
 *   itself has disposed.
 * @why A rendered grid over a disposed runtime looks alive and throws on
 *   the next key or click.
 *
 * Strict. The mounted runtime in the lifecycle log is not `disposed`,
 * unless the host disposed it itself (`life:dispose`, the reader's
 * `mountedHostDisposed`): the page keeps that one, its grid no longer
 * drawn, until the mix's mount toggle takes it away. A runtime the page's
 * cleanup or the grid's `useGridRuntimeEffect` disposed (a StrictMode trial
 * included) must already be unmounted.
 */
export const lifeNotMountedAndDisposed = always(() => {
  const c = lc();
  if (!c || c.mountedHostDisposed) return true;
  for (const r of c.runtimes) if (r.mounted && r.disposed) return false;
  return true;
});

/**
 * The page's grid component is mounted and nothing explains a grid that is
 * not live: no error boundary, and the mounted runtime is neither one the
 * host disposed nor one that faulted (a fault fails `lifeFaultContained`
 * on its own without `faults=1`).
 */
function mountShouldBeLive(c: Lifecycle): boolean {
  return c.componentMounted && !c.boundaryShown && !c.mountedHostDisposed && !c.mountedFaulted;
}

/**
 * @rule Under React StrictMode the grid comes up live after every mount:
 *   the runtime StrictMode's trial made is disposed and the one that stays
 *   shows its rows.
 * @why StrictMode mounts, unmounts and mounts again; a grid left on the
 *   trial runtime, or with none, is dead on screen, and a trial left alive
 *   holds its data source for nothing.
 *
 * With `strict=1`, within `lifeBoundMs`, whenever the mounted grid should
 * be live (`mountShouldBeLive`), the latest mount's last runtime is the
 * mounted one, live and not faulted, its root level loaded (`ready`,
 * `refreshing` or `refreshError`), and every earlier runtime of that mount
 * is disposed (the reader's `latestMountLive`).
 */
export const lifeStrictLive = settlesInBound(() => {
  const c = lc();
  return q().strict === "1" && !!c && mountShouldBeLive(c) && !c.latestMountLive;
});

/**
 * @rule Disposing a grid with work in flight lets that work finish and then
 *   releases the grid's data source.
 * @why An unmount in the middle of a save must neither leave the host's
 *   promises hanging nor keep the data source alive.
 *
 * For each disposal the reader saw (a mounted runtime then disposed, by the
 * page or the host), once `lifeBoundMs` has passed since the read that saw
 * it: the data source handed to that runtime has been disposed (at least
 * once; a second dispose is `sourceNoCallAfterDispose`'s), and every host
 * promise pending at that read (lib/host-log.ts `promises`: draft commits,
 * refetches, `removeRow`) has settled. A disposal whose source the log no
 * longer lists is not judged. A bound, not the quiet gate: after a dispose
 * the page may stay unmounted. The server answering its calls is the
 * fixture's own timing and not judged here. Unhandled rejections are
 * Bombadil's `noUnhandledPromiseRejections`.
 */
export const lifeDisposeSettles = always(() => {
  const c = lc();
  if (!c) return true;
  const bound = lifeBoundMs();
  for (const d of c.disposals) {
    if (d.ageMs <= bound) continue;
    if (d.sourceDisposeCount === 0 || d.hostPromisesPending > 0) return false;
  }
  return true;
});

/**
 * @rule A runtime faults only when a fault is forced, and then stops
 *   cleanly: it reports no more events, refuses host reads with its
 *   "faulted" error, and the next mount brings up a live grid.
 * @why A runtime that keeps working after a fault acts on state it has
 *   declared invalid; one the page cannot replace leaves the user stuck;
 *   and a fault nobody forced is a grid that died on its own.
 *
 * Without `faults=1`: strict, no runtime in the lifecycle log is
 * `faulted` (the log's flag, set by the runtime's own refusal as
 * packages/grid/testing `runtimeFailureOf` classifies it, so it is the
 * runtime reporting itself faulted). With `faults=1`: strict, no event
 * from a runtime after the read that first saw it faulted
 * (`eventsAfterFault`), and while the mounted runtime is faulted and not
 * disposed, `root.data.state()` and `root.drafts.get()` throw the
 * "faulted" refusal (`refusalWrong`); within `lifeBoundMs`, a mount after
 * the last faulted runtime's mount is live (`latestMountLive`, whenever
 * `mountShouldBeLive`). The page logging render errors for ever is
 * `lifeConsoleErrorsAfterFault`'s.
 *
 * "Faulted" is classified by `runtimeFailureOf`
 * (packages/grid/testing/bridge-contract.ts), the classifier the fixture's
 * lifecycle log uses too: a shared contract with the grid's refusal
 * messages, not copied logic. If a message were renamed, faults would
 * vanish from both sides at once, which `reachFaultWhileMounted` would
 * show by failing.
 */
export const lifeFaultContained = always(() => {
  const c = lc();
  if (!c) return true;
  if (q().faults !== "1") {
    for (const r of c.runtimes) if (r.faulted) return false;
    return true;
  }
  return c.eventsAfterFault.length === 0 && c.refusalWrong.length === 0;
}).and(settlesInBound(() => {
  const c = lc();
  return q().faults === "1" && !!c && c.faultedMount > 0 && c.latestMount > c.faultedMount && mountShouldBeLive(c) && !c.latestMountLive;
}));

/** A forced fault fired within `lifeBoundMs` (the reader's `sinceFaultMs`). */
function afterFault(): boolean {
  const since = lc()?.sinceFaultMs;
  return since !== null && since !== undefined && since <= lifeBoundMs();
}

/**
 * @rule The page logs console errors only right after a forced fault, and
 *   stops within a bound.
 * @why A fault is reported once; errors that keep coming are a grid stuck
 *   re-rendering a crash (runtime.ts ~589-593).
 *
 * `lifecycle-faults.ts` only, in place of `noConsoleErrors`: a state with a
 * console error is within `lifeBoundMs` of a forced fault firing (a fired
 * fault record, or a runtime newly faulted).
 *
 * Loose by design: `lifeBoundMs` is at least 4 s (the answer bound of 2 s
 * plus `SLACK_MS`), and every new fault restarts the clock
 * (extract/lifecycle.ts `sinceFaultMs`), so a page that logs for ever fails
 * only in a fault-free gap longer than the bound. It cannot be tighter
 * without a rule for how long React keeps logging after a render fault,
 * which the grid does not document. Proofs: `console-after-fault`
 * (scratch/lifecycle-broken.ts) and, for the observer rule, the mutant
 * `observer-on-refresh`.
 */
export const lifeConsoleErrorsAfterFault = always(() => (lc()?.consoleErrors ?? 0) === 0 || afterFault());

/**
 * @rule The grid reports observer errors only right after a forced fault,
 *   and stops within a bound.
 * @why As for console errors: a fault is reported, then the grid is quiet.
 *
 * `lifecycle-faults.ts` only, in place of `noObserverErrors`: a state that
 * adds an observer error to the bridge's log is within `lifeBoundMs` of a
 * forced fault firing. Loose in the same way as
 * `lifeConsoleErrorsAfterFault` (see there).
 */
export const lifeObserverErrorsAfterFault = always(() => (lc()?.newObserverErrors.length ?? 0) === 0 || afterFault());

// ---------------------------------------------------------------------------
// Reach: the disruptors land while a moment is open (the reader's
// `disposedWhile`, from the moments of the read before the dispose).

function disposedWhile(key: string): () => boolean {
  return () => (lc()?.disposedWhile[key] ?? 0) > 0;
}

/** With `drafts=1` on a slow source: a runtime was disposed while a draft saved. */
export function reachDisposeWhileDraftSaving(): Formula {
  return reached((x) => x.drafts === "1" && slowSource(x), disposedWhile("draftSaving"));
}

/** On a slow source: a runtime was disposed while a cell write was pending. */
export function reachDisposeWhileWritePending(): Formula {
  return reached(slowSource, disposedWhile("writePending"));
}

/** On a slow REST source: a runtime was disposed while a grid delete was unanswered. */
export function reachDisposeWhileRemovalPending(): Formula {
  return reached((x) => x.source === "rest" && Number(x.latency || 0) > 0, disposedWhile("removing"));
}

/**
 * On a slow source: a runtime was disposed while an operation that keeps a
 * disposed runtime alive was in flight (runtime.ts `runOperation`: a grid
 * delete, a draft commit, or a refetch, sort, filter or group, the
 * `refreshing` moment, which also counts a source's own refresh): the
 * moment of bug 36. Cell writes and first loads do not keep it alive.
 *
 * An over-approximation, kept: the `refreshing` arm counts a refresh the
 * grid made no operation of (extract/lifecycle.ts `MOMENTS`). The moments
 * are per key, so no "a real call is in flight now" conjunction is
 * available without a second fake-server ledger read per disposal. A run of
 * this evidence therefore shows a dispose while a level refreshed, not
 * proof that an operation held the runtime alive; `removing` and
 * `draftSaving` are exact.
 */
export function reachDisposeWithOperationInFlight(): Formula {
  const removing = disposedWhile("removing");
  const saving = disposedWhile("draftSaving");
  const refreshing = disposedWhile("refreshing");
  return reached(slowSource, () => removing() || saving() || refreshing());
}

/** The page's component went away (the toggle, or the hook under `strict=1`) while an editor was open. */
export function reachUnmountWhileEditorOpen(): Formula {
  return reached(() => true, disposedWhile("unmount:editor"));
}

/** With `shape=nested` on a slow source: the page's component went away while a child level loaded. */
export function reachUnmountWhileChildLoading(): Formula {
  return reached((x) => x.shape === "nested" && slowSource(x), disposedWhile("unmount:childLoading"));
}

/** With `boundary=1` on a slow source: a runtime was disposed while a loaded-boundary load was pending. */
export function reachDisposeWhileBoundaryPending(): Formula {
  return reached((x) => x.boundary === "1" && slowSource(x), disposedWhile("boundaryPending"));
}

/** On any page: the host disposed a mounted runtime (`life:dispose` returned). */
export function reachHostDispose(): Formula {
  return reached(() => true, () => (lc()?.hostDisposes ?? 0) > 0);
}

/**
 * With `faults=1&drafts=1`: a read saw the mounted runtime faulted and not
 * disposed, so `lifeFaultContained`'s refusal probe ran. Fails when every
 * runtime fault is replaced by the error boundary before a read sees it,
 * which would show the refusal clause is never exercised.
 */
export function reachFaultWhileMounted(): Formula {
  return reached((x) => faulting(x) && x.drafts === "1", () => (lc()?.faultProbeReads ?? 0) > 0);
}

/** With `faults=1&drafts=1`: a disruptor disposed a runtime the read before saw mounted and faulted. */
export function reachDisposeAfterFault(): Formula {
  return reached((x) => faulting(x) && x.drafts === "1", disposedWhile("runtimeFaulted"));
}
