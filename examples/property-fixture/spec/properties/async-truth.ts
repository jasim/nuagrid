// Rules (properties/) for a REST server that answers late and out of order:
// what the grid says about each save matches what the server did. Reader:
// extract/async-truth.ts (the server's ledger).
//
// - insertOutcomeMatchesServer: an insert the adapter reported refused was
//   not stored by the server.
// - serverOneRowPerKey: the server never holds one row key twice at a level.
// - reconcileMatchesLedger: a `saved` event on a set is one the server did
//   not refuse, and a `failed` event marked `rejected` one it refused.
// - reach* functions: evidence that race shapes R3, R4 and R5 came up, for
//   spec/reach/async-truth.ts.
//
// Rules for async truth (plan 13, races R3, R4 and R5): with a REST server
// that takes calls in on arrival and answers them out of order
// (`apply=arrival`, `reorder`), what the grid reports about a save matches
// what the server did with it. The settled comparisons themselves are the
// server-truth rules (properties/server-truth.ts), which the async-truth
// spec runs beside these:
// - R5 (a superseded write's late answer overwrites the later write):
//   `settledEqualsServer`;
// - R3, insert half (a fetch read before an insert, answered after it, drops
//   the inserted row): `settledShowsServerRows`;
// - R3, delete half (a fetch read before a delete, answered after it, brings
//   the deleted row back): `settledEqualsServer` ("not on server");
// - R4 (a fetch brings the new row before the insert's answer): under the
//   snapshot causal design the grid hides the fetched row until the
//   insert's answer, so no draft gives way and the insert is not refused.
//   A grid that refused it would be seen by `serverOneRowPerKey` on a retry
//   and by the draft rules, not by `insertOutcomeMatchesServer`.
//
// All three rules are strict (S): each judges records that are final once
// set, so no state needs slack. The evidence, and how each record is
// matched to the ledger, is the `asyncTruth` reader (extract/async-truth.ts).
//
// Hold trivially on `source=memory`. Run in Boa (plain ES2021, no DOM).
import { always, type Formula } from "@antithesishq/bombadil";
import { asyncTruth, type AsyncTruth } from "../extract/async-truth.ts";
import { serverTruth, type ServerTruth } from "../extract/server-truth.ts";
import { failingRest, reached, type Query } from "../lib/reach.ts";

function at(): AsyncTruth | null {
  return asyncTruth.current as unknown as AsyncTruth | null;
}

function st(): ServerTruth {
  return serverTruth.current as unknown as ServerTruth;
}

/**
 * @rule An insert the data source's adapter reports as refused is one the
 *   server did not store.
 * @why A row the grid is told failed, but that the server holds, is saved
 *   twice when the user tries again, or stays hidden as a failed draft.
 *
 * S, on each server against the inserts the page's adapters sent it (the
 * current server, and a server a remount replaced while the unmounted
 * grid's inserts were still in flight, until they are answered): every
 * insert the insert log (src/insert-log.ts) reports refused was not stored
 * by the server (its grid insert in the ledger did not end `stored`).
 * It reads what the adapter answered, not what the grid then did with the
 * answer: a refusal the grid makes itself (R4: a refetch brings the new row
 * first, and the grid refuses the insert's answer as a duplicate key) is not
 * seen here, only by `serverOneRowPerKey` on a retry and by the draft rules.
 *
 * Changed with the build (audit summary, cause 10): the insert log sits at
 * the adapter's commit, so a rejection the grid gives the host at closing
 * (`DataSourceClosedError`, an insert dropped unsent or one whose answer
 * comes after closing) is no record, and records pair with the ledger by
 * key: the k-th record of a key on a level is the k-th grid insert of that
 * key. An insert out when its grid closed still reaches the server, and
 * its record follows the adapter's answer.
 */
export const insertOutcomeMatchesServer = always(() => {
  const x = at();
  return !x || x.refusedStoredCount === 0;
});

/**
 * @rule The server never stores two rows with one key at a level.
 * @why Two records under one key are a corrupt table: the grid cannot show
 *   both, and an edit of one may land on the other.
 *
 * S, on every level the grid called on the current server (and on a server
 * a remount replaced, until its last grid insert is answered): its stored rows
 * hold no row key twice. The fake server stores what it is sent, as a
 * server without a unique key would, so this catches the grid sending one
 * key twice: the retry of a draft whose insert the server stored but the
 * grid reported refused (R4).
 */
export const serverOneRowPerKey = always(() => {
  const x = at();
  return !x || x.duplicateKeys.length === 0;
});

/**
 * @rule The grid tells the host a cell's save was rejected exactly when the
 *   server refused it.
 * @why A host that shows "saved" for a refused value, or offers a retry of
 *   a stored one, misleads its user about their data.
 *
 * S, per `saved` or `failed` event on a set, matched when it is emitted to
 * the grid write whose answer the grid is handling: a `saved` event is for
 * a write the server did not refuse, and a `failed` event marked `rejected`
 * for one it answered with an error. An event that matches no answered
 * grid write fails too.
 *
 * Changed with the build (audit summary, cause 7): it read
 * `cellReconciled`, whose `rejected` kind the `failed` event's `rejected`
 * mark replaces. The grid's own refusals (a set under a refused insert)
 * fire nothing, so they are not judged.
 */
export const reconcileMatchesLedger = always(() => {
  const x = at();
  return !x || x.reconcileBadCount === 0;
});

// ---------------------------------------------------------------------------
// Reach (lib/reach.ts): functions, run by spec/reach/async-truth.ts.

function rest(x: Query): boolean {
  return x.source === "rest";
}

/** The server takes calls in on arrival, so answers can overtake the store's order. */
function arrival(x: Query): boolean {
  return rest(x) && x.apply === "arrival";
}

/** On arrival, with answers held back (`reorder`). */
function reordered(x: Query): boolean {
  return arrival(x) && Number(x.reorder || 0) > 0;
}

/** Two grid writes to one cell were in flight at the server at once. */
export function reachOverlappingCellWrites(): Formula {
  return reached(arrival, () => (at()?.overlaps ?? 0) > 0);
}

/** Two stored grid writes to one cell were answered in the reverse of the order the server took them in (R5's shape). */
export function reachReversedWrites(): Formula {
  return reached(reordered, () => st().reversedWrites > 0);
}

/** A fetch the server read before an insert to its level was answered after the insert was (R3's insert shape). */
export function reachFetchReadBeforeInsertAnsweredAfter(): Formula {
  return reached(reordered, () => (at()?.r3 ?? 0) > 0);
}

/** A fetch the server read before a delete on its level was answered, with the deleted row, after the delete was (R3's delete shape). */
export function reachFetchReadBeforeDeleteAnsweredAfter(): Formula {
  return reached(reordered, () => (at()?.r3Delete ?? 0) > 0);
}

/** A fetch was answered with the key of an insert to its level the server had not answered yet (R4's shape). */
export function reachFetchHasKeyBeforeInsertAnswer(): Formula {
  return reached(reordered, () => (at()?.r4 ?? 0) > 0);
}

/**
 * After one of the race shapes above was seen on a level, the settled rules
 * compared that level in a quiet state: a level among the latest raced
 * (`racedLevels`) is among those compared (`comparedLevels`).
 */
export function reachQuietCompared(): Formula {
  return reached(reordered, () => {
    const x = at();
    const s = st();
    return !!x && s.checked && x.racedLevels.some((levelKey) => s.comparedLevels.indexOf(levelKey) >= 0);
  });
}

/** `insertOutcomeMatchesServer` judged a refused insert against the ledger. */
export function reachRefusedInsertJudged(): Formula {
  return reached(failingRest, () => (at()?.refusedChecked ?? 0) > 0);
}

/** `reconcileMatchesLedger` matched a reconcile event to its write. */
export function reachReconcileMatched(): Formula {
  return reached(rest, () => (at()?.reconcileMatched ?? 0) > 0);
}
