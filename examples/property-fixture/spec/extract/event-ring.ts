// The debug bridge's event log (`window.__nuagridDebug.events()`) is a ring:
// each entry has a `seq` increasing for the page's lifetime, and
// `eventsDropped()` counts the entries it lost from the front. A reader that
// reports the events since its previous read keeps the last `seq` it read
// and the dropped count then (on `window`, beside its other memory) and
// calls `unreadEvents`. Plain loops only (see core.ts).

/** One entry of the bridge's event log (packages/grid/testing `DebugEvent`). */
export type RingEvent = {
  seq?: number;
  type: string;
  payload: unknown;
  runtime?: number;
  afterDispose?: boolean;
};

/** What a reader remembers between reads. */
export type RingSeen = { seq: number; dropped: number };

/**
 * The entries of `log` the reader has not read yet, oldest first, and
 * `lost`: the ring dropped entries since the previous read and the oldest
 * one left is past the next one the reader expected. Advances `seen`.
 */
export function unreadEvents(log: RingEvent[], dropped: number, seen: RingSeen): { fresh: RingEvent[]; lost: boolean } {
  const fresh: RingEvent[] = [];
  let maxSeq = seen.seq;
  for (const e of log) {
    const seq = typeof e.seq === "number" ? e.seq : 0;
    if (seq <= seen.seq) continue;
    if (seq > maxSeq) maxSeq = seq;
    fresh.push(e);
  }
  const oldest = log.length > 0 && typeof log[0]!.seq === "number" ? log[0]!.seq : 0;
  const lost = dropped > seen.dropped && oldest > seen.seq + 1;
  seen.seq = maxSeq;
  seen.dropped = dropped;
  return { fresh, lost };
}
