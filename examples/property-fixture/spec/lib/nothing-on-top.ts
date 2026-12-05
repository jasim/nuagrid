// The per-level "nothing on top" gate of the settled server rules
// (extract/server-truth.ts, extract/paging.ts). Pure, so
// scripts/quiet-gate-check.mts runs it on the fake server's own store.
import { levelKeyBelow, type LedgerEntry, type LevelSummary } from "../../src/sources/server-store.ts";

/**
 * The gate of the settled rules that compare a level's rows with the server
 * (the model's `quiet`, model/sync-invariants.ts): true when no grid call
 * reaching the level is in flight, and the level's last fetch (stored)
 * arrived, that is was sent, after the answer of every grid write, insert and
 * remove that reaches it. An answered write stays on top of the fetched rows
 * until a fetch sent after its answer lands, so before then the grid may
 * rightly show a value the fetch did not read. A refusal the server never
 * took in changed nothing (the design's refused op is not settled); one it
 * took in first (the scratch fault `store-then-refuse`) did, and counts.
 *
 * Calls reach a level when they go to it, to a level below it (a child write
 * refetches the levels above; the fixture never sets `refetchOnChildWrite:
 * false`), or, for a remove, to the level the removed row is under
 * (`levelKeyBelow`, the store's one reader of a level key). The ledger's
 * `arrival` is the grid's send and its `answer` comes before the grid sees
 * the answer (src/sources/rest.ts header). `ledger` is the fake server's
 * ledger, `summary` the level's summary.
 */
export function nothingOnTop(ledger: readonly LedgerEntry[], levelKey: string, summary: LevelSummary): boolean {
  const fetch = summary.lastFetch;
  if (!fetch || fetch.outcome !== "stored") return false;
  for (const e of ledger) {
    if (e.origin !== "grid" || e.kind === "fetch") continue;
    if (e.outcome === "refused" && e.applied === null) continue;
    const reaches =
      e.levelKey === levelKey ||
      levelKeyBelow(e.levelKey, levelKey) ||
      (e.kind === "delete" && levelKeyBelow(levelKey, e.levelKey, String(e.rowKey)));
    if (!reaches) continue;
    if (e.answer === null || fetch.arrival < e.answer) return false;
  }
  return true;
}
