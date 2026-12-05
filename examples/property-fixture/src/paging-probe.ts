// The paging probe: `window.__nuagridFixturePaging`, test-only page state for
// the paging rules (spec/extract/paging.ts). Present only when paging is on
// (`source=rest&pageSize=N`). It adds nothing to the grid or its DOM.
//
// It reports what the page's host side knows and the grid does not show:
// - `pager()`: the page the page buttons (or a boundary load) asked for, the
//   page size, and the last total the fake server returned;
// - `fetches`: the last root fetches the fake server answered, each with the
//   query it answered and the row keys it returned, in order;
// - `boundary`: the last `onLoadedRowsBoundary` calls (with `boundary=1`),
//   what the page did with each and how the load it handed the grid settled;
// - `turnsWaiting`: boundary turns the page deferred (`boundaryDelay`) whose
//   wait has not ended, across generations (a timer of a remounted grid still
//   runs out), which the quiet gate (spec/extract/quiet.ts) counts as pending;
// - `stored(rowKey)` and `storedKeys()`: the fake server's stored values for
//   a root row, and every root row key it holds.
//
// `generation` rises on every new runtime (a remount resets the fake server).
//
// The probe's shapes are in shared/paging-probe.ts (no imports), so spec
// readers import them instead of restating them.

import type { SourceLoadResult } from "@nuagrid/grid";
import type {
  BoundarySettled,
  PagerState,
  PagingBoundary,
  PagingFetch,
  PagingProbe,
} from "../shared/paging-probe";

/** Names a load's answer; a kind the grid adds fails to compile here. */
function settledOf(kind: SourceLoadResult["kind"]): BoundarySettled {
  switch (kind) {
    case "ready": return "landed";
    case "unchanged": return "unchanged";
    case "superseded": return "superseded";
    case "error": return "failed";
    case "disposed": return "disposed";
    default: {
      const unknownKind: never = kind;
      return unknownKind;
    }
  }
}

declare global {
  interface Window {
    __nuagridFixturePaging?: PagingProbe;
  }
}

const KEEP = 30;

type Ticket = { boundarySeq: number | null; start: number };
let seq = 0;

function probe(): PagingProbe {
  let p = window.__nuagridFixturePaging;
  if (!p) {
    p = {
      generation: 0,
      pager: () => null,
      fetches: [],
      fetchStarts: 0,
      fetchFailures: 0,
      lastFailedStart: 0,
      boundary: [],
      turnsWaiting: 0,
      stored: () => null,
      storedKeys: () => [],
    };
    window.__nuagridFixturePaging = p;
  }
  return p;
}

function push<T>(list: T[], item: T): void {
  list.push(item);
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
}

/** Starts a new generation (a new runtime and fake server) and returns its recorders. */
export function startPagingProbe(args: {
  pager: () => PagerState | null;
  stored: (rowKey: string) => Record<string, unknown> | null;
  storedKeys: () => string[];
}) {
  const p = probe();
  p.generation += 1;
  const generation = p.generation;
  p.pager = args.pager;
  p.stored = (rowKey) => {
    try {
      const v = args.stored(rowKey);
      return v ? (JSON.parse(JSON.stringify(v)) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  p.storedKeys = () => {
    try {
      return args.storedKeys().slice();
    } catch {
      return [];
    }
  };
  // The boundary call whose load is starting, if any.
  let boundarySeq: number | null = null;
  /** Runs `start` with the root fetches it starts tagged with boundary call `seq`. */
  function tagFetches<T>(seqOfCall: number, start: () => T): T {
    boundarySeq = seqOfCall;
    try {
      return start();
    } finally {
      boundarySeq = null;
    }
  }
  return {
    tagFetches,
    /**
     * Runs `start` and records how the load it returns settles on boundary
     * call `seq`. `start` tags the fetch it starts with `tagFetches`, at
     * once or later (`boundaryDelay`).
     */
    withBoundary(seqOfCall: number, start: () => Promise<SourceLoadResult> | false): Promise<SourceLoadResult> | false {
      const load = start();
      const call = p.boundary.find((b) => b.seq === seqOfCall);
      if (!load || !call) return load;
      call.settled = "pending";
      load.then(
        (result) => {
          call.settled = settledOf(result.kind);
        },
        (error: unknown) => {
          call.error = error instanceof Error ? error.message : String(error);
          call.settled = "failed";
        },
      );
      return load;
    },
    /** A boundary turn was deferred (`boundaryDelay`): the page has work queued. */
    turnQueued() {
      p.turnsWaiting += 1;
    },
    /** A deferred turn's wait ended, whether it turns the page or not. */
    turnDue() {
      p.turnsWaiting = Math.max(0, p.turnsWaiting - 1);
    },
    fetchStarted(): Ticket {
      if (p.generation === generation) p.fetchStarts += 1;
      return { boundarySeq, start: p.fetchStarts };
    },
    fetchFailed(ticket: unknown) {
      if (p.generation !== generation) return;
      p.fetchFailures += 1;
      p.lastFailedStart = Math.max(p.lastFailedStart, (ticket as Ticket).start);
    },
    fetched(ticket: unknown, entry: Omit<PagingFetch, "seq" | "generation" | "boundarySeq" | "start">) {
      if (p.generation !== generation) return;
      const t = ticket as Ticket;
      push(p.fetches, { ...entry, boundarySeq: t.boundarySeq, start: t.start, seq: ++seq, generation });
    },
    /** Records a boundary call; returns its `seq`. */
    boundary(entry: Omit<PagingBoundary, "seq" | "generation" | "settled" | "error">): number {
      const s = ++seq;
      if (p.generation === generation) push(p.boundary, { ...entry, seq: s, generation, settled: null, error: null });
      return s;
    },
  };
}

export type PagingRecorder = ReturnType<typeof startPagingProbe>;
