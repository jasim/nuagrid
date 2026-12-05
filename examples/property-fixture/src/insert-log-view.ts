// The shape of the insert log (`window.__nuagridFixtureInserts`,
// src/insert-log.ts, which records it) and of its fault switch
// (`window.__nuagridSourceFault`): types only and no imports, so the spec
// readers, scratch specs and check scripts can read the log typed without
// loading the page (src/insert-log.ts imports `@nuagrid/grid`, which the
// spec project does not resolve).

export type InsertRecord = {
  /** 1-based, increasing for the page's lifetime. */
  seq: number;
  /** The lifecycle id of the runtime the insert came from (`LifecycleRuntime.id`, src/lifecycle.ts). */
  runtime: number;
  /** The `gen()` of the fake REST server the insert went to; null on the in-memory source. */
  serverGen: number | null;
  path: string;
  rowKey: string;
  /** The columns the grid sent, as JSON. */
  columns: Record<string, unknown>;
  /** `unknown`: the source's answer was lost (the commit threw or rejected, or answered the op `unknown`). */
  status: "pending" | "saved" | "refused" | "unknown";
  /** The key the source saved the row under; null until saved. */
  savedKey: string | null;
};

export type InsertLog = {
  /** Every insert so far, oldest first (at most the last 200). */
  all(): InsertRecord[];
};

declare global {
  interface Window {
    __nuagridFixtureInserts?: InsertLog;
    __nuagridSourceFault?: string;
  }
}
