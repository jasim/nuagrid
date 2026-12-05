// Rules for lazily loaded child levels: which levels stay registered as
// rows come and go, what their status bands say, what a status event may
// name, what Retry does, and what a released or refused removal leaves.
// Race R14 from the registration side (the cursor's side is stream 3's).
// Every rule reads the `lazyTree` reader (extract/lazy-tree.ts).
//
// The design's "a removed parent leaves nothing below it" is carried by
// `lazyRegistrationFollowsRows` (no level registered under a row that is
// gone), `childLevelsOnScreen` (properties/tree.ts: no root or wrapper for
// it), `lazyNoBandForReleasedLevel` and `lazyRefusedRemovalKeepsChildLevels`.
// These rules leave to their own homes what `childLevelsOnScreen`,
// `childLeavesLoading`, `statusBand`, `focusReturnsToGrid` and the leak rules
// claim.
//
// Runs in Boa (plain ES2021, no DOM), apart from the cells it reads.
import { always, eventually, next, now, type Formula } from "@antithesishq/bombadil";
import { actionLog } from "../extract/core.ts";
import { ERROR_STATUSES, lazyTreeNow, type LazyChild } from "../extract/lazy-tree.ts";
import { replaceApplied } from "../extract/replace.ts";
import { serverTruth } from "../extract/server-truth.ts";
import { currentAction } from "../lib/formulas.ts";
import { live } from "../lib/host.ts";
import { whenQuiet } from "../lib/quiet.ts";
import { serverAnswerBoundMs } from "./interaction.ts";
import { failingRest, q, reached, slowRest, type Query } from "../lib/reach.ts";

function children(): LazyChild[] {
  return lazyTreeNow().children;
}

function registrationFollows(): boolean {
  return children().every((c) => c.parentRegistered && c.parentRowHeld);
}

/**
 * @rule Every registered nested table belongs to a row its parent table
 *   still holds, under a parent table that is itself registered.
 * @why A table left registered for a row that is gone keeps loading and
 *   holding state for nothing, and can answer for a row the user no longer
 *   sees (race R14, registration side).
 *
 * Every step, in this state or the next. For each registered child level,
 * read through the host API: its parent level is registered and the parent
 * row's key is among the top-level rows of the parent level's snapshot (the
 * registry's membership, so a row windowed out of the DOM still counts as
 * held). Holds after a removal, a replacement, a refetch, a filter and a
 * page turn alike.
 */
export const lazyRegistrationFollowsRows = always(now(registrationFollows).or(next(registrationFollows)));

/**
 * The band a level's status shows: "" for none. This restates the documented
 * meaning of the four status names (the types' doc comments and the runtime
 * README): a first load shows a loading band, a failed first load or a failed
 * refresh shows an error band, a ready or refreshing level (stale rows stay)
 * shows none.
 */
function bandFor(status: string): string {
  if (status === "initialLoading") return "loading";
  return ERROR_STATUSES.indexOf(status) >= 0 ? "error" : "";
}

function bandsMatch(): boolean {
  for (const c of children()) {
    if (c.band === "" && !c.hasRoot) continue;
    if (c.band !== bandFor(c.status)) return false;
    if (c.band === "error" && !c.bandText.endsWith(c.message)) return false;
  }
  return true;
}

/**
 * @rule A nested table on screen shows "loading" exactly while its first load
 *   runs, an error with the server's message exactly while its load or
 *   refresh has failed, and no band otherwise.
 * @why The band is the only place the user learns that a table is still
 *   coming or has failed, and why.
 *
 * Every step, in this state or the next. For each registered child level
 * with a band or a root in the DOM (whether it should be on screen is
 * `childLevelsOnScreen`'s): `initialLoading` shows the loading band;
 * `initialError` and `refreshError` show the error band, whose text ends
 * with the level's error message verbatim (backend text is shown
 * verbatim); `ready` and `refreshing` show no band.
 *
 * Consistency check: compares the grid's own level status with the band the
 * grid draws from it, so it catches a band that does not follow the status
 * (the `band-text` mutant: a reworded message), not a wrong status. No
 * independent oracle is practical: on `source=rest` the fake server's ledger
 * knows whether the last fetch is pending or failed, but the status changes
 * before and after the server's tick (a retry, a superseded fetch), so a band
 * judged against the ledger would be racy, and the in-memory source has no
 * ledger.
 */
export const lazyBandMatchesStatus = always(now(bandsMatch).or(next(bandsMatch)));

/**
 * @rule Once a nested table is released, the grid reports no status change
 *   for it until it is registered again.
 * @why A late answer for a table whose row is gone must not reach the grid:
 *   it would show or count data for a row that no longer exists.
 *
 * Strict. Every `levelStatusChanged` event names a path the registry holds
 * when the event is emitted (the reader's `runtime.on` listener checks it
 * then). Aims at a child fetch answering after its parent row was removed,
 * refetched away, replaced, or turned off the page.
 */
export const lazyNoStatusAfterRelease = always(() => lazyTreeNow().late.length === 0);

/**
 * The time a Retry's load is given: the server answer bound the other
 * timed rules use (`serverAnswerBoundMs`, properties/interaction.ts), from
 * the latency and the server's own `worstAnswerDelay()`.
 */
function retryBoundMs(): number {
  return serverAnswerBoundMs(Number(q().latency || 0) || 0, lazyTreeNow().worstAnswerDelay);
}

/**
 * @rule Retry on a failed table starts a new load, which ends with the rows
 *   or with the error band again.
 * @why A Retry button that does nothing, or a load it starts that never
 *   ends, leaves the user stuck on a failed table.
 *
 * REST. After a click on a band's Retry while its level was in
 * `initialError` or `refreshError`, within the server's answer bound
 * (`retryBoundMs`) the fetch the Retry started (the latest fetch of the level
 * to arrive in the click's own task), or a later fetch of the level, was
 * answered, and the level is `ready` or in an error status again, or a newer
 * fetch of it is in flight (a refetch superseded the retry's). A Retry that
 * started no fetch is never closed, whatever fetches other actions start
 * afterwards (extract/lazy-tree.ts). A retry of a level that was released
 * meanwhile (its row left, the grid was unmounted) is owed nothing.
 * `break=retry-noop` (scratch/lazy-tree-broken.ts) swallows the click, so no
 * fetch follows, and shows the rule can fail.
 */
export const lazyRetryStartsLoad = always(() => {
  const fresh = lazyTreeNow().retryFresh;
  if (fresh.length === 0) return true;
  return eventually(() => {
    const open = lazyTreeNow().retryOpen;
    return fresh.every((seq) => open.indexOf(seq) < 0);
  }).within(retryBoundMs(), "milliseconds");
});

/**
 * @rule When Retry takes focus with it, focus lands on the retried table, or
 *   on its nearest table on screen when the retried one has none yet.
 * @why Focus in an unrelated table sends the next key somewhere the user did
 *   not look.
 *
 * Strict. After a Retry click that held focus, the first move of focus into
 * a level root before the next pointer or key press goes to the retried
 * level's root or, when that level has no root in the DOM, to the nearest
 * ancestor level's that has one (owner question 14a). That focus comes back
 * to a root at all is `focusReturnsToGrid`'s claim.
 */
export const lazyRetryFocusLevel = always(() => lazyTreeNow().focusBad.length === 0);

/**
 * @rule No status band stays on screen for a nested table that is no longer
 *   registered.
 * @why A band for a table that no longer exists is a ghost the user can
 *   click.
 *
 * Quiet only (`whenQuiet`). No status band in the DOM names a path the
 * registry does not hold.
 */
export const lazyNoBandForReleasedLevel = whenQuiet(() => lazyTreeNow().noBand.age);

/**
 * @rule When the server refuses a row's removal, the row comes back with the
 *   nested tables it had open, open again.
 * @why A refused delete that still closes the row's tables loses the user's
 *   place for nothing.
 *
 * Quiet only (`whenQuiet`), REST. The child levels registered under a row
 * before its grid delete, which the server refused, are registered again
 * while the row is held (among its level's rows) once more. The design
 * removes optimistically: the row and its levels leave at once and return
 * when the delete is refused, so the case is made by the ledger's outcome,
 * and the levels are remembered from the read before the delete was seen.
 * Not judged once the row is not held, or after two fetches of its level
 * between two reads (it may have left for another reason, and such a row
 * loses its expansion). Where the row never leaves, its levels never do
 * either.
 */
export const lazyRefusedRemovalKeepsChildLevels = whenQuiet(() => lazyTreeNow().keep.age);

// ---------------------------------------------------------------------------
// Reach evidence

function seen(key: string): boolean {
  return (lazyTreeNow().evidence[key] ?? 0) > 0;
}

function rest(x: Query): boolean {
  return x.source === "rest";
}

function busy(c: LazyChild): boolean {
  return c.status === "initialLoading" || c.status === "refreshing";
}

/** A child level on its first load under a shown row, whose row is collapsed in the next state. */
export function reachCollapseDuringChildLoad(): Formula {
  return reached(slowRest, () => {
    const loading = children().filter((c) => c.status === "initialLoading" && c.shown).map((c) => c.path);
    if (loading.length === 0) return false;
    return next(() => children().some((c) => loading.indexOf(c.path) >= 0 && !c.shown));
  });
}

/** A child level loading or refreshing is released in the next state, with the grid still mounted. */
export function reachReleaseDuringChildFetch(): Formula {
  return reached(slowRest, () => {
    const fetching = children().filter(busy).map((c) => c.path);
    if (fetching.length === 0) return false;
    return next(() => {
      if (!live()) return false;
      const now = children().map((c) => c.path);
      return fetching.some((p) => now.indexOf(p) < 0);
    });
  });
}

/** A root filter, a sort or a page turn is the next action while a child level loads or refreshes. */
export function reachLoadDisruptedByRootChange(): Formula {
  return reached(slowRest, () => {
    if (!children().some(busy)) return false;
    return next(() => {
      const a = currentAction();
      if (a.kind === "Custom") return a.name === "filter";
      if (a.kind !== "Click" || a.testId === null) return false;
      return a.testId.indexOf("header:") === 0 || a.testId === "fixture-page-prev" || a.testId === "fixture-page-next";
    });
  });
}

/** Retry was clicked on a child level's error band. */
export function reachRetryOnChildError(): Formula {
  return reached((x) => rest(x) && Number(x.childLoadFail || 0) > 0, () => seen("retryOnChildError"));
}

/** A Retry that held focus had its focus move judged. */
export function reachRetryFocusJudged(): Formula {
  return reached((x) => rest(x) && Number(x.childLoadFail || 0) > 0, () => seen("retryFocusJudged"));
}

/** A child level was seen in `refreshError`. */
export function reachRefreshErrorChild(): Formula {
  return reached(failingRest, () => children().some((c) => c.status === "refreshError"));
}

/** A grid delete of a row with a registered child level was stored, or a server delete of a row with open children was applied. */
export function reachRemoveParentWithChildLevel(): Formula {
  return reached(rest, () => {
    const s = serverTruth.current as unknown as { openChildDeleted?: number } | null;
    return seen("removeParentResolved") || (!!s && (s.openChildDeleted ?? 0) > 0);
  });
}

/** The server refused a grid delete of a row that had registered child levels before the delete. */
export function reachRefusedRemovalWithChildLevels(): Formula {
  return reached((x) => rest(x) && Number(x.removeFail || 0) > 0, () => seen("removeParentRefused"));
}

/** A row whose grid delete was in flight was expanded (lib/lazy-tree-actions.ts `lazy:expand-removing`). */
export function reachExpandDuringRemove(): Formula {
  return reached(slowRest, () => {
    const log = actionLog.current as unknown as { hits?: Record<string, number> } | null;
    return ((log && log.hits && log.hits["lazy:expand-removing"]) ?? 0) > 0;
  });
}

/** `replace=1`: a replacement dropped the cursor row's ancestor two or more steps up (lib/replace-actions.ts). */
export function reachDeepReplaceDropsCursorLevel(): Formula {
  return reached((x) => x.replace === "1" && x.source !== "rest", () => {
    const counts = (replaceApplied.current as unknown as Record<string, number> | null) || {};
    return ["memory:replace-drop:2", "memory:replace-drop:3", "memory:replace-drop:top"].some((k) => (counts[k] ?? 0) > 0);
  });
}
