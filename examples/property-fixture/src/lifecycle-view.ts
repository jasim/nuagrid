// The shapes of the lifecycle log (`window.__nuagridFixtureLifecycle`,
// src/lifecycle.ts) and the forced faults (`window.__nuagridFixtureFaults`,
// src/source-faults.ts): types only and no imports, so the spec readers,
// actions and check scripts can import them without loading the page.

/** Who made a runtime: the page's first render, or the grid's hook under `strict=1`. */
export type RuntimeOwner = "page" | "useGridRuntimeEffect";

/** How a data source was built: by the page (no `strict=1`), or `strictSource`. */
export type SourceMode = "page" | "fresh" | "shared";

export type LifecycleRuntime = {
  /**
   * Unique for the page's lifetime and increasing in the order the runtimes
   * were made (a higher id is a newer runtime). The insert log stamps it on
   * each insert (`InsertRecord.runtime`, src/insert-log.ts).
   */
  id: number;
  /** The grid mount it was made for (a StrictMode trial makes two in one mount). */
  mount: number;
  owner: RuntimeOwner;
  /** The id of the data source it was handed (`LifecycleSource.id`). */
  source: number;
  /** Construction returned. */
  created: boolean;
  /** It is the page's mounted runtime now. */
  mounted: boolean;
  /** Its own `isDisposed()`. */
  disposed: boolean;
  /** `"page"` when the page's own cleanup disposed it; `null` otherwise (with `disposed`, the hook did). */
  disposedBy: "page" | null;
  /** Its reads threw "faulted" before it was disposed; kept once seen. */
  faulted: boolean;
};

export type LifecycleSource = {
  id: number;
  mode: SourceMode;
  /** The runtimes it was handed to. */
  runtimes: number[];
  disposeCount: number;
  /** Calls made on it after its first dispose. */
  callsAfterDispose: number;
  /** The last 10 of those: `rootSource`, `resolveChild <level>`, `canHaveChildRows <level>`, `dispose`. */
  lateCalls: string[];
};

export type FixtureLifecycle = {
  /** Whether the page runs React's development build, where StrictMode runs its trial effects. */
  reactDevelopment: boolean;
  /** The last 20 runtimes the page made. */
  runtimes(): LifecycleRuntime[];
  /** The last 20 data sources the page built. */
  sources(): LifecycleSource[];
};

export type FaultRecord = {
  seq: number;
  fault: "bad-insert-identity" | "notify-throw";
  /** The level the fault fired on; `null` for arming a bad insert identity. */
  path: string | null;
  result: string;
};

export type FixtureFaults = {
  /** "armed", or "already armed". */
  armBadInsertIdentity(): string;
  /** "published" (the duplicate is armed and the grid told), "no level", "not ready" (no fetch answered yet), "no rows" or "no subscriber" (the grid does not listen). */
  notifyThrow(path: string): string;
  /** Whether a bad insert identity is armed and not yet fired. */
  armed(): boolean;
  /** The last 20 records, oldest first. */
  log(): FaultRecord[];
};
