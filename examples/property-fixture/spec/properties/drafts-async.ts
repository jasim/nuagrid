// Rules for drafts under async (plan 13, races R4, R7 and R9): a draft row
// saved while its level is refetched, filtered, paged away or loses its
// parent row, on a slow and failing source (REST, or the in-memory source
// with `memoryLatency=1`). What the grid tells the host about each save
// matches what the data source did with it, and a saved row stays. Each
// rule's doc names the race it catches; spec/drafts-under-async.ts maps every
// race to all the rules, here and elsewhere, that it trips.
//
// The evidence, and how each event is paired with its save, is the
// `draftsAsync` reader (extract/drafts-async.ts); the dispose reach
// functions (piece S2d, spec/drafts-dispose.ts) read the `draftsDispose`
// reader (extract/drafts-dispose.ts). Run in Boa (plain ES2021, no DOM).
import { always, type Formula } from "@antithesishq/bombadil";
import { asyncTruth, type AsyncTruth } from "../extract/async-truth.ts";
import { draftsAsync, type DraftsAsync } from "../extract/drafts-async.ts";
import { draftsDispose, type DraftsDispose } from "../extract/drafts-dispose.ts";
import { serverTruth, type ServerTruth } from "../extract/server-truth.ts";
import { failingRest, paged, reached, slowMemory, slowRest, slowSource, type Query } from "../lib/reach.ts";
import { whenQuiet } from "../lib/quiet.ts";

function at(): DraftsAsync | null {
  return draftsAsync.current as unknown as DraftsAsync | null;
}

/**
 * @rule The grid tells the host a draft failed only when its insert was
 *   refused, and that it was saved only when its insert was saved.
 * @why A host told "failed" for a row the data source holds offers the user
 *   a retry that saves it twice, or shows it as lost; one told "saved" for
 *   a refused insert drops the user's entry.
 *
 * S, per `saved` or `failed` event on an insert, paired when it is emitted
 * with the save attempt it ends (the reader's header says how): a `failed`
 * marked `rejected` ends an attempt the insert log marks refused, one
 * marked "may have been saved" an attempt whose answer was lost, and a
 * `saved` an attempt it marks saved, or follows a `failed` for the same
 * attempt (EV5: a fetch then showed the row's key). Catches R7: a draft
 * whose level left while it saved (its parent row removed, collapsed, paged
 * away), where the grid reports the draft failed after the insert
 * succeeded.
 *
 * Changed with the build (audit summary, cause 7): it read
 * `phantomRowCommitted` and `phantomRowCreateFailed`, which `saved` and
 * `failed` replace, and it did not allow a `saved` after a `failed`.
 */
export const draftEventsMatchInsert = always(() => {
  const x = at();
  return !x || x.eventBadCount === 0;
});

/**
 * @rule A draft's save, once started, reaches the data source: the grid
 *   never refuses it itself, for a key its level already holds.
 * @why The user's entry shows as failed although nothing was wrong with it,
 *   and every retry fails the same way: the draft can never be saved.
 *
 * S, per `failed` event on an insert: its save attempt reached the data
 * source (the insert log has its record); and, the ledger witness, per
 * draft the grid shows as refused (`drafts.get()`, state `failed`): the
 * insert log holds a refused record of its key. Under the snapshot causal
 * design the grid's own refusals fire no event, so the events alone would
 * check nothing. Caught R9 (bug 30, fixed): with `draftKeys=default` a new
 * draft took `draft-N` from the drafts held then, so after `draft-1` was
 * saved under its own key the next draft was `draft-1` again. The draft
 * shown beside the saved row is `draftNotBesideDataRow`'s case; a host
 * commit of it on a ready level is `draftShowingValueNotBlank`'s too; this
 * rule adds the saves started by leaving the row or by Enter.
 *
 * Changed with the build (audit summary, cause 7): it read
 * `phantomRowCreateFailed` only; the witness from the drafts shown refused
 * is new.
 */
export const draftKeyUnique = always(() => {
  const x = at();
  return !x || x.beforeSourceCount === 0;
});

/**
 * @rule A row saved from a draft stays in its level until something removes
 *   it.
 * @why A saved entry that vanishes looks lost to the user, who enters it
 *   again and makes a duplicate.
 *
 * Q (quiet only, through `whenQuiet`), on `source=memory` only: the
 * in-memory counterpart of `settledShowsServerRows` (properties/server-truth.ts),
 * which judges the same on REST against the server. The in-memory source
 * has no view of what it stores, so the insert log is the truth: every
 * insert it marks saved, for the mounted runtime, is held as a data row
 * with the saved key by its level while that level is registered, ready,
 * unfiltered and not grouped. Exempt: an insert whose row, or a row its
 * level hangs under, a `host:remove-row` removed after it was made (the
 * host log names the key). Held twice is `draftNoDuplicateRows`'s case. Catches R3's
 * shape on the in-memory source: a load or refetch answered after an
 * insert drops the saved row.
 */
export const savedInsertHeld = whenQuiet(() => {
  const x = at();
  return x ? x.heldAge : 0;
});

// ---------------------------------------------------------------------------
// Reach (lib/reach.ts): functions, run by spec/reach/drafts-under-async.ts
// and (the dispose ones) spec/reach/drafts-dispose.ts.

/** Drafts on a source whose saves stay pending across states. */
function slowDrafts(x: Query): boolean {
  return x.drafts === "1" && slowSource(x);
}

function nested(x: Query): boolean {
  return slowDrafts(x) && x.shape === "nested";
}

/** A refresh of a draft's own level started while its insert was pending. */
export function reachDraftSavingRefetched(): Formula {
  return reached((x) => x.drafts === "1" && slowRest(x), () => (at()?.savingRefreshed ?? 0) > 0);
}

/** A draft's level left (host remove-row or server delete of its parent) while its insert was pending. */
export function reachDraftSavingParentRemoved(): Formula {
  return reached(nested, () => (at()?.savingLeftByRemoval ?? 0) > 0);
}

/** The page turned while a root draft's insert was pending. */
export function reachDraftSavingPageTurn(): Formula {
  return reached((x) => x.drafts === "1" && slowRest(x) && paged(x), () => (at()?.savingPageTurned ?? 0) > 0);
}

/** The root filter changed while a draft's insert was pending. */
export function reachDraftSavingFiltered(): Formula {
  return reached(slowDrafts, () => (at()?.savingFiltered ?? 0) > 0);
}

/** A draft was saved again (its commit ended) after a failed save. */
export function reachDraftRetryAfterFailure(): Formula {
  return reached((x) => x.drafts === "1" && failingRest(x), () => (at()?.retries ?? 0) > 0);
}

/** `draftEventsMatchInsert` paired a committed event with a saved insert and a failed event with a refused one. */
export function reachDraftEventMatched(): Formula {
  return reached((x) => x.drafts === "1" && failingRest(x), () => {
    const x = at();
    return !!x && x.committedMatched > 0 && x.failedMatched > 0;
  });
}

/** `savedInsertHeld` judged a saved insert in a quiet state (on the in-memory source, its only ground). */
export function reachSavedInsertJudged(): Formula {
  return reached((x) => x.drafts === "1" && slowMemory(x), () => (at()?.heldChecked ?? 0) > 0);
}

function dd(): DraftsDispose | null {
  return draftsDispose.current as unknown as DraftsDispose | null;
}

/** A draft's insert was still pending after its runtime was disposed (the mount toggle; under `strict=1`, the grid's hook). */
export function reachDraftSavingDisposed(): Formula {
  return reached(slowDrafts, () => (dd()?.savingAtDispose ?? 0) > 0);
}

/**
 * After a dispose cut a save off, the next mount was ready and compared: on
 * REST the settled server-truth rules compared it against a later server
 * than the one the forgotten save went to; on the in-memory source its root
 * level was ready in a quiet state (where `displayMatchesStored` and
 * `savedInsertHeld` judge; extract/drafts-dispose.ts says why there is no
 * other store to compare).
 */
export function reachNextMountComparedAfterDispose(): Formula {
  return reached((x) => x.drafts === "1" && slowRest(x), () => {
    const x = dd();
    const s = serverTruth.current as unknown as ServerTruth | null;
    return !!x && !!s && x.forgottenServerGen > 0 && s.checked && s.gen > x.forgottenServerGen;
  }).and(reached((x) => x.drafts === "1" && slowMemory(x), () => (dd()?.nextMountReady ?? 0) > 0));
}

/** `insertOutcomeMatchesServer` judged a refused insert whose runtime was no longer live, against its own server's ledger. */
export function reachForgottenInsertJudged(): Formula {
  return reached((x) => x.drafts === "1" && failingRest(x), () => {
    const x = asyncTruth.current as unknown as AsyncTruth | null;
    return !!x && x.forgottenChecked > 0;
  });
}
