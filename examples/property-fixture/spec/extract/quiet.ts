// Reader for the quiet gate: one cell, `quiet`, saying whether the grid has
// nothing pending. Quiet-only (Q) rules are not judged on this cell: their
// readers decide in their own read with `quietNow` and time their failures
// with `failureAge` (below), and `whenQuiet` (lib/quiet.ts) applies the
// grace to that time. The cell is for reach rules and actions.
//
// Which gates are independent of the grid. A gate is INDEPENDENT when the
// fixture reports it from its own side, and GRID-REPORTED when it rests on
// what the grid says about itself. A grid stuck reporting `refreshing`, or a
// write pending that never settles, keeps every Q rule from judging and never
// fails them; `reachQuietOpen` / `reachQuietClosed` show the gate opens in a
// run, not per level.
// - independent: the fake server's and the memory source's in-flight counts,
//   and the paging probe's `turnsWaiting`;
// - grid-reported: the level status (`initialLoading` / `refreshing`), the
//   level snapshot's pending cell writes and its `updating` mark, a draft
//   that is `saving`, and the runtime's own faulted / disposed state.
//
// Quiet means all of:
// - a live runtime is mounted (`readableRuntime`, extract/debug.ts): "no
//   grid" without one or when it is disposed, "grid faulted" when the
//   runtime refuses reads because it faulted;
// - with `source=rest`, the fake server has no call in flight on any level
//   (`window.__nuagridFixtureServer.inFlight()`), so a hung call is never
//   quiet;
// - with `memoryLatency=1`, the in-memory source has no call waiting
//   (`window.__nuagridFixtureMemory.inFlight()`);
// - with `boundaryDelay`, the page has no boundary turn waiting to start
//   (`window.__nuagridFixturePaging.turnsWaiting`; the root stays `ready`
//   meanwhile, so nothing below sees it);
// - no registered level, root or child, is `initialLoading` or
//   `refreshing` (a page turn and a loaded-boundary load are root refetches,
//   so they count here and in `inFlight`);
// - no cell write is pending on any level (the level snapshot's
//   `cellWrites`, what `data-cell-write="pending"` shows);
// - no level shows `updating` (the snapshot's `updating`: a write settled
//   and the level has not fetched since, so its footer, group headers, the
//   order of its rows and the master rows above it may be out of date). The
//   grid fetches such a level `refreshDelay` after its writes go quiet
//   (REST; src/params.ts), or once an open editor at the level closes;
// - no draft is `saving` on any level (a `failed` draft is settled).
//
// It reads the grid's public API through the host handle and the server
// and memory views, not the DOM and not the debug bridge's `levels()` (which copies
// every row): a few calls per registered level, cheap enough for every state.
// Out of scope: the lookup columns' label loads (`columns=extended`), which
// hold no row data.
//
// `quietNow` is also called by other readers that must decide in the same
// read (extract/server-truth.ts), so the rule lives here once.
//
// Quiet time. A Q rule's failure is timed in quiet time, not wall time:
// `failureAge` adds the time between two consecutive quiet reads with the
// same stamp (no server or memory call started in between) to every item
// failing in both. A busy read pauses the clock and keeps the ages, since
// nothing was compared; a quiet read where an item no longer fails drops
// it. So a failure that stays is timed across any number of short quiet
// periods, while a busy grid is never charged.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { readableRuntime } from "./debug.ts";
import { newestRuntimeId } from "./lifecycle.ts";
import type { PagingProbe } from "../../shared/paging-probe.ts";

export type Quiet = {
  quiet: boolean;
  /** Why not: the first pending thing found ("" when quiet). */
  why: string;
  /**
   * Changes when a new runtime is made (`newestRuntimeId`) or a server call (or, with
   * `memoryLatency=1`, an in-memory call) starts: a
   * quiet state with another stamp is a different quiet period.
   */
  stamp: string;
};

type LevelLike = {
  path: string;
  data: {
    state(): {
      status: string;
      snapshot: {
        cellWrites?: ReadonlyMap<unknown, ReadonlyMap<unknown, { kind: string }>>;
        updating?: { level: boolean; rows: readonly unknown[] };
      };
    };
  };
  drafts: { get(): ReadonlyArray<{ state: { kind: string } }> };
};
type RuntimeLike = { registeredLevels(): readonly LevelLike[] };
type ServerLike = { inFlight(): number; calls(): number; gen(): number };
type MemoryLike = { inFlight(): number; calls(): number; gen(): number };

const NOT_QUIET: Quiet = { quiet: false, why: "reader failed", stamp: "" };

/** Whether the page is quiet now (see the header). Never throws. */
export function quietNow(window: Window): Quiet {
  try {
    const w = window as unknown as {
      __nuagridFixtureServer?: ServerLike; __nuagridFixtureMemory?: MemoryLike;
      __nuagridFixturePaging?: PagingProbe;
    };
    const server = w.__nuagridFixtureServer;
    const memory = w.__nuagridFixtureMemory;
    const paging = w.__nuagridFixturePaging;
    const calls = server ? server.gen() + ":" + server.calls() : memory ? "memory:" + memory.gen() + ":" + memory.calls() : "memory";
    const stamp = String(newestRuntimeId(window)) + ":" + calls;
    const { runtime, state: runtimeState } = readableRuntime<RuntimeLike>(window);
    if (runtimeState === "faulted") return { quiet: false, why: "grid faulted", stamp };
    if (!runtime) return { quiet: false, why: "no grid", stamp };
    if (server && server.inFlight() > 0) return { quiet: false, why: "server call in flight", stamp };
    if (memory && memory.inFlight() > 0) return { quiet: false, why: "memory call waiting", stamp };
    if (paging && paging.turnsWaiting > 0) return { quiet: false, why: "boundary turn waiting", stamp };
    for (const level of runtime.registeredLevels()) {
      let state: ReturnType<LevelLike["data"]["state"]>;
      let drafts: ReturnType<LevelLike["drafts"]["get"]>;
      try {
        state = level.data.state();
        drafts = level.drafts.get();
      } catch {
        // A level leaving as it is read: something is changing.
        return { quiet: false, why: "level " + level.path + " unreadable", stamp };
      }
      if (levelBusy(state.status)) {
        return { quiet: false, why: "level " + level.path + " " + state.status, stamp };
      }
      const writes = state.snapshot.cellWrites;
      if (writes) {
        for (const cols of writes.values()) {
          for (const write of cols.values()) {
            if (write.kind === "pending") return { quiet: false, why: "cell write pending in " + level.path, stamp };
          }
        }
      }
      for (const draft of drafts) {
        if (draft.state.kind === "saving") return { quiet: false, why: "draft saving in " + level.path, stamp };
      }
      const updating = state.snapshot.updating;
      if (updating && (updating.level || updating.rows.length > 0)) {
        return { quiet: false, why: "level " + level.path + " updating", stamp };
      }
    }
    return { quiet: true, why: "", stamp };
  } catch (e) {
    return { ...NOT_QUIET, why: "reader failed: " + String(e) };
  }
}

export const quiet = extract((state: State): JSON => {
  const q = quietNow(state.window);
  if (q.why.indexOf("reader failed") === 0) {
    try {
      pageActionLog(state.window).errors.push("extractor quiet: " + q.why);
    } catch {
      // nothing left to do
    }
  }
  return q as unknown as JSON;
});

/** Per failing item (a key the reader chooses), the quiet time it has failed for. One per rule category, in the reader's page memory. */
export type FailureClock = { at: number | null; stamp: string; ages: Record<string, number> };

export function newFailureClock(): FailureClock {
  return { at: null, stamp: "", ages: {} };
}

/**
 * Records one read: `checked` (the reader compared, so the page was quiet),
 * its quiet `stamp`, the time `now` (ms) and the keys of the items failing.
 * Returns the oldest failing item's quiet age in ms (0 when none, or when
 * not checked). See "Quiet time" in the header.
 */
export function failureAge(clock: FailureClock, checked: boolean, stamp: string, now: number, failing: readonly string[]): number {
  if (!checked) {
    clock.at = null;
    return 0;
  }
  const step = clock.at !== null && clock.stamp === stamp ? now - clock.at : 0;
  const ages: Record<string, number> = {};
  let oldest = 0;
  for (const key of failing) {
    const age = key in clock.ages ? clock.ages[key]! + step : 0;
    ages[key] = age;
    if (age > oldest) oldest = age;
  }
  clock.ages = ages;
  clock.at = now;
  clock.stamp = stamp;
  return oldest;
}

/**
 * A level is busy while its source status is `initialLoading` or
 * `refreshing` (the grid's `LevelSourceState`): it has a load in flight and
 * its rows can still change. The one statement of that rule for the readers.
 */
export function levelBusy(status: unknown): boolean {
  return status === "initialLoading" || status === "refreshing";
}
