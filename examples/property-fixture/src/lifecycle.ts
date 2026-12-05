// Test-only lifecycle log, for the lifecycle specs.
//
// The log is on `window.__nuagridFixtureLifecycle` (`FixtureLifecycle`, whose
// fields src/lifecycle-view.ts describes) for the page's lifetime, so a
// remount keeps it: `reactDevelopment`, every runtime the page made and
// every data source it built (the last 20 of each).
// - A runtime records its grid mount (a StrictMode trial makes a second
//   runtime in the same mount), its owner, its source, whether it is the
//   mounted one, `disposed` (its own `isDisposed()`), `disposedBy` (`"page"`
//   when the page's own cleanup disposed it through `disposeFromPage`; the
//   page holds no other dispose call, so `null` with `disposed` means the
//   grid's `useGridRuntimeEffect` did) and `faulted`. A runtime that is
//   `disposed` while still `mounted` is one the host disposed
//   (`FixtureHostApi.disposeRuntime`, whose grid the page no longer draws)
//   or one a cleanup disposed and the page kept rendering.
// - `faulted`: its reads threw the runtime's "faulted" refusal
//   (`runtimeFailureOf`, packages/grid/testing) before it was disposed,
//   checked on each read and each time the runtime reports an observer
//   error, which it does as it faults. Kept once seen: the page's error
//   boundary unmounts a faulted grid at once and its owner disposes it,
//   after which its reads say "disposed".
// - A data source (`trackedSource`, right on the page's source, so the
//   instance it counts is the one a runtime disposes; with
//   `strictSource=shared` two runtimes are handed the same one) records how
//   it was built, the runtimes it was handed to, how often it was disposed,
//   and the calls made on it after its first dispose. It forwards every call
//   as is.
//
// Grid events go to the debug bridge's event log
// (`window.__nuagridDebug.events()`), each tagged by the recorders with the
// runtime that emitted it and whether that runtime was disposed then
// (`listenersFor`).

import type { GridDataSource, GridRuntime } from "@nuagrid/grid";
import { runtimeFailureOf, type DebugGridListeners, type DebugRecorders } from "../../../packages/grid/testing";
import type {
  FixtureLifecycle,
  LifecycleSource,
  RuntimeOwner,
  SourceMode,
} from "./lifecycle-view";

declare global {
  interface Window {
    __nuagridFixtureLifecycle?: FixtureLifecycle;
  }
}

const KEEP = 20;
const LATE_CALL_NAMES = 10;

type RuntimeEntry = {
  id: number;
  mount: number;
  owner: RuntimeOwner;
  source: number;
  runtime: GridRuntime | null;
  disposedBy: "page" | null;
  faulted: boolean;
};

const runtimes: RuntimeEntry[] = [];
const sources: LifecycleSource[] = [];
let runtimeSeq = 0;
let sourceSeq = 0;
let mountSeq = 0;
let mountedRuntime: () => GridRuntime | null = () => null;

function keepLast<T>(list: T[], size: number): void {
  while (list.length > size) list.shift();
}

// Whether the entry's runtime faulted, kept once seen. A disposed runtime's
// reads say "disposed" instead, so it is checked only while live.
function faulted(entry: RuntimeEntry): boolean {
  const runtime = entry.runtime;
  if (entry.faulted || runtime === null || runtime.isDisposed()) return entry.faulted;
  try {
    runtime.registeredLevels();
  } catch (error) {
    entry.faulted = runtimeFailureOf(error) === "faulted";
  }
  return entry.faulted;
}

/** Sets `window.__nuagridFixtureLifecycle`; `mounted` names the runtime mounted now. */
export function installLifecycle(mounted: () => GridRuntime | null): void {
  mountedRuntime = mounted;
  window.__nuagridFixtureLifecycle = Object.freeze({
    reactDevelopment: import.meta.env.DEV,
    runtimes: () =>
      runtimes.map((entry) => {
        const { id, mount, owner, source, runtime, disposedBy } = entry;
        return {
          id,
          mount,
          owner,
          source,
          created: runtime !== null,
          mounted: runtime !== null && runtime === mountedRuntime(),
          disposed: runtime !== null && runtime.isDisposed(),
          disposedBy,
          faulted: faulted(entry),
        };
      }),
    sources: () => sources.map((s) => ({ ...s, runtimes: [...s.runtimes], lateCalls: [...s.lateCalls] })),
  });
}

/** A new id for one mount of the grid component. */
export function nextMount(): number {
  return ++mountSeq;
}

/** A data source wrapped by `trackedSource`, with its record. */
export type TrackedSource = { readonly source: GridDataSource; readonly record: LifecycleSource };

/**
 * Starts the record of a runtime about to be made from `tracked` and
 * returns its `id` (the insert log stamps it on the runtime's inserts), the
 * `on` listeners (the recorders' event log, tagged with this
 * runtime) and the `onObserverError` (checks whether the runtime faulted,
 * then records the error) to make it with. Call `created` with the runtime
 * once construction returns.
 */
export function startRuntime(
  mount: number,
  owner: RuntimeOwner,
  tracked: TrackedSource,
  recorders: DebugRecorders,
): {
  /** The runtime's id in the log (`LifecycleRuntime.id`). */
  id: number;
  on: DebugGridListeners;
  onObserverError(error: unknown): void;
  created(runtime: GridRuntime): void;
} {
  const entry: RuntimeEntry = {
    id: ++runtimeSeq,
    mount,
    owner,
    source: tracked.record.id,
    runtime: null,
    disposedBy: null,
    faulted: false,
  };
  runtimes.push(entry);
  keepLast(runtimes, KEEP);
  tracked.record.runtimes.push(entry.id);
  return {
    id: entry.id,
    on: recorders.listenersFor(entry.id, () => entry.runtime !== null && entry.runtime.isDisposed()),
    onObserverError(error) {
      faulted(entry);
      recorders.recordObserverError(error);
    },
    created(runtime) {
      entry.runtime = runtime;
    },
  };
}

/** The page's own disposal of a runtime it owns: recorded as `disposedBy: "page"`, then done. */
export function disposeFromPage(runtime: GridRuntime): void {
  const entry = runtimes.find((e) => e.runtime === runtime);
  if (entry) entry.disposedBy = "page";
  runtime.dispose();
}

/**
 * Wraps the page's data source so the log counts its disposals and the calls
 * made on it after them.
 */
export function trackedSource(source: GridDataSource, mode: SourceMode): TrackedSource {
  const record: LifecycleSource = {
    id: ++sourceSeq,
    mode,
    runtimes: [],
    disposeCount: 0,
    callsAfterDispose: 0,
    lateCalls: [],
  };
  sources.push(record);
  keepLast(sources, KEEP);
  const call = (name: string) => {
    if (record.disposeCount === 0) return;
    record.callsAfterDispose++;
    record.lateCalls.push(name);
    keepLast(record.lateCalls, LATE_CALL_NAMES);
  };
  return {
    record,
    source: {
      rootSource() {
        call("rootSource");
        return source.rootSource();
      },
      resolveChild(parentPath, parentRowKey, childLevelName) {
        call("resolveChild " + childLevelName);
        return source.resolveChild(parentPath, parentRowKey, childLevelName);
      },
      canHaveChildRows(parentPath, node, childLevelName) {
        call("canHaveChildRows " + childLevelName);
        return source.canHaveChildRows(parentPath, node, childLevelName);
      },
      // The grid's host events, renames and unsaved-work answer pass
      // through uncounted: they are the data source telling the grid, not
      // the grid asking it.
      ...(source.hasUnsavedWork ? { hasUnsavedWork: () => source.hasUnsavedWork!() } : {}),
      ...(source.onWrite ? { onWrite: (fn) => source.onWrite!(fn) } : {}),
      ...(source.onRename ? { onRename: (fn) => source.onRename!(fn) } : {}),
      dispose() {
        call("dispose");
        record.disposeCount++;
        source.dispose();
      },
    },
  };
}
