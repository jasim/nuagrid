// The idle-time exact width pass (FC-1, lane f4).
//
// Above `EXACT_WIDTH_ROWS` rows a content width comes from a sample of rows
// (content-width.ts), so a wide value in a row outside the sample that
// nobody wrote can clip. Once the sampled widths are applied, this pass
// reads every value of each content-sized column while the browser is idle,
// in chunks of a few milliseconds, and builds the sample the whole column
// would give (`createSampleBuilder`: the same texts `sampleColumn` picks
// from all rows). The model (grid-geometry.ts) widens a column once if that
// exact width is wider than the one it shows; it never shrinks one.
//
// The pass reads a snapshot of the level's rows. When the level's rows
// change before it finishes (a sort, a filter, a load), it starts again
// from the new rows, so a result never lands from rows that are gone, and a
// sort never changes a width through it.

import type { ColId } from "../types/identity";
import {
  createSampleBuilder,
  type ContentSample,
  type SampleBuilder,
} from "./content-width";
import type { GeometryRow } from "./types";

/** What an idle callback gets: how long the browser expects to stay idle. */
export type IdleDeadlineLike = { timeRemaining(): number };

/** Runs work while the browser is idle. */
export type IdleScheduler = {
  /** Runs `work` once, at the next idle period. Returns a cancel. */
  request(work: (deadline: IdleDeadlineLike) => void): () => void;
  /** Cancels everything requested and ignores later requests. */
  dispose(): void;
};

/** At most this long per idle chunk, however idle the browser is. */
export const EXACT_PASS_CHUNK_MS = 4;
// Without `requestIdleCallback` (Safari): a chunk every this many ms.
const FALLBACK_DELAY_MS = 20;
// Values read between two clock checks.
const VALUES_PER_STEP = 2048;

const now = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

/**
 * `requestIdleCallback`, or a `setTimeout` fallback that gives each chunk
 * `EXACT_PASS_CHUNK_MS`.
 */
export function browserIdleScheduler(): IdleScheduler {
  const pending = new Set<() => void>();
  let disposed = false;
  const ric =
    typeof requestIdleCallback === "function" ? requestIdleCallback : null;
  return {
    request(work) {
      if (disposed) return () => {};
      let cancel: () => void;
      if (ric) {
        const id = ric((deadline) => {
          pending.delete(cancel);
          work(deadline);
        });
        cancel = () => {
          cancelIdleCallback(id);
          pending.delete(cancel);
        };
      } else {
        const id = setTimeout(() => {
          pending.delete(cancel);
          const start = now();
          work({
            timeRemaining: () =>
              Math.max(0, EXACT_PASS_CHUNK_MS - (now() - start)),
          });
        }, FALLBACK_DELAY_MS);
        cancel = () => {
          clearTimeout(id);
          pending.delete(cancel);
        };
      }
      pending.add(cancel);
      return cancel;
    },
    dispose() {
      disposed = true;
      for (const cancel of Array.from(pending)) cancel();
    },
  };
}

export type ExactPassColumn = {
  readonly colId: ColId;
  readonly format: (value: unknown) => string;
};

/**
 * Reads every value of `columns` in `rows`, in idle chunks, then calls
 * `done` with each column's exact sample. Before each chunk, `current()`
 * says whether `rows` is still the level's rows; when it is not, the pass
 * stops and calls `stale` (the caller starts another). Returns a cancel.
 */
export function startExactWidthPass(args: {
  rows: readonly GeometryRow[];
  columns: readonly ExactPassColumn[];
  idle: IdleScheduler;
  current: () => boolean;
  done: (samples: ReadonlyMap<ColId, ContentSample>) => void;
  stale: () => void;
}): () => void {
  const { rows, columns, idle } = args;
  const builders: SampleBuilder[] = columns.map(() => createSampleBuilder());
  const rowsPerStep = Math.max(1, Math.floor(VALUES_PER_STEP / Math.max(1, columns.length)));
  let next = 0;
  let cancelled = false;
  let cancelRequest = idle.request(chunk);

  function chunk(deadline: IdleDeadlineLike): void {
    if (cancelled) return;
    if (!args.current()) {
      cancelled = true;
      args.stale();
      return;
    }
    const start = now();
    // At least one step per chunk, so the pass always progresses.
    do {
      const end = Math.min(rows.length, next + rowsPerStep);
      for (let c = 0; c < columns.length; c++) {
        const { colId, format } = columns[c];
        const builder = builders[c];
        for (let i = next; i < end; i++) builder.add(format(rows[i].columns?.[colId]));
      }
      next = end;
    } while (
      next < rows.length &&
      now() - start < EXACT_PASS_CHUNK_MS &&
      deadline.timeRemaining() > 0
    );
    if (next < rows.length) {
      cancelRequest = idle.request(chunk);
      return;
    }
    cancelled = true;
    const samples = new Map<ColId, ContentSample>();
    columns.forEach((column, c) => samples.set(column.colId, builders[c].result()));
    args.done(samples);
  }

  return () => {
    cancelled = true;
    cancelRequest();
  };
}
