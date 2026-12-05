// Rules (properties/) comparing the grid with the fake REST server once
// nothing is pending ("quiet": gate and 1 s grace in lib/quiet.ts). Reader:
// extract/server-truth.ts.
//
// - settledEqualsServer: every shown row is stored, with equal values.
// - settledShowsServerRows: a level fetched whole shows every stored row.
// - settledNoDuplicateRows: no level shows a row twice.
// - settledDerivedMatchesServer: with `derived=1`, footers and derived
//   columns equal the server's.
// - reach* functions: evidence for spec/reach/server-truth.ts and
//   spec/reach/async-truth.ts that the situations came up.
// Hold trivially on `source=memory`. The first two judge a well-behaved
// server only: with a sticky replica or any misbehaving mode (README "Server
// modes") they compare nothing, since the grid need not equal a server whose
// reads lag, whose answers drop or normalise values, or that applies a
// request late; `settledNoDuplicateRows` still judges those.
//
// Consistency check, not a correctness check, in one respect: the "quiet"
// gate rests partly on what the grid reports about itself, so a grid stuck
// reporting `refreshing` is never compared (and never fails). Which gates are
// independent and which are grid-reported: extract/quiet.ts header. No
// independent signal for "the grid has applied the last answer" exists.
//
// Rules for server truth (plan 13, A.5): once the grid is quiet, what it
// holds is what the fake REST server holds. Quiet-only (Q): checked through
// `whenQuiet` (lib/quiet.ts), never while a call, load, write or draft save
// is pending. A failure is reported once it has lasted the grace in quiet
// time (`valuesAge`, `twiceAge`, `missingAge`), however many quiet periods
// it spans.
//
// The evidence is the `serverTruth` reader (extract/server-truth.ts), which
// compares the grid's levels (the debug bridge's rows and raw values) with
// the server's store, level by level, and the server's ledger
// (src/sources/server-store.ts) of every call and out-of-band change.
//
// Documented behaviour the rules leave alone:
// - A change made out of band (another user) reaches the grid only through
//   a later fetch of that level. A level is compared only once it is
//   **told**: the latest fetch of it that reached the server arrived after
//   its latest out-of-band change and was answered with rows.
// - A write, insert or remove the grid made stays on top of the fetched
//   rows until a fetch sent after its answer lands (the design refreshes
//   5 to 30 s later; today's grid refetches at once). A level's values and
//   missing rows are compared only once it has **nothing on top**
//   (`nothingOnTop`, lib/nothing-on-top.ts: its last fetch was sent after
//   the answer of every grid write, insert and remove that reaches it). A
//   row shown twice is wrong whatever is on top, so `settledNoDuplicateRows`
//   does not wait for that.
// - A level that is not `ready` (a failed refetch keeps its last good rows
//   under an error band) is not compared, nor a child level whose parent row
//   the server no longer stores (the parent's level is compared instead).
// - Order is not judged here (sort-filter.ts and paging.ts do).
//
// These generalise `serverMatchesGrid` (properties/data.ts: the root level
// only, its own quiet test, no out-of-band changes) to every level, the
// quiet gate and the ledger. That rule stays as it was for the specs that
// already run it (`edit`, `all`), whose recorded baselines it belongs to;
// the phase 13 specs export these instead, and no spec should export both.
//
// Holds trivially on `source=memory` and without the debug bridge. Runs in
// Boa (plain ES2021, no DOM).
import type { Formula } from "@antithesishq/bombadil";
import { serverTruth, type ServerTruth } from "../extract/server-truth.ts";
import { quietState, whenQuiet } from "../lib/quiet.ts";
import { parentShape, reached, slowRest, type Query } from "../lib/reach.ts";

function st(): ServerTruth {
  return serverTruth.current as unknown as ServerTruth;
}

/**
 * @rule With a server, once the grid is quiet and a level was fetched after
 *   the answer of every save that reaches it, every row the level shows is
 *   one the server stores, with every value equal to the stored one.
 * @why An optimistic grid that drifts from the server shows data that is
 *   not saved; a deleted row that comes back shows data that is gone. Until
 *   such a fetch lands the grid rightly shows its answered saves on top of
 *   the rows it fetched before them.
 *
 * Q, per told, ready level with nothing on top (root and child levels):
 * every displayed data row is stored on the server, and each of its cells
 * equals the stored value. The server applies writes in the order it takes
 * them in (`applied`; src/sources/rest.ts, `apply`), so the stored value is
 * the cell's last write it took in (from the grid or out of band); a
 * mismatch names that write from the ledger. Catches a deleted row coming back, a
 * write the grid reports saved but the server does not hold, and two writes
 * to one cell the server took in one order and answered in the other (R5,
 * with `apply=arrival`).
 */
export const settledEqualsServer = whenQuiet(() => st().valuesAge);

/**
 * @rule With a server, once the grid is quiet and a level was fetched after
 *   the answer of every save that reaches it, a level that shows all its
 *   rows shows every row the server stores for it.
 * @why A saved row the grid lost (an insert dropped by a refetch that
 *   crossed it, R3) is data the user cannot see.
 *
 * Q, per told, ready level with nothing on top whose latest fetch the
 * server answered with every stored row (`whole`: no filter, not cut to a
 * page): every stored data row is displayed, except a tree row whose parent
 * is not displayed and expanded.
 */
export const settledShowsServerRows = whenQuiet(() => st().missingAge);

/**
 * @rule With a server, once the grid is quiet, no level shows a row twice.
 * @why A row shown twice (an insert that landed while a refetch brought the
 *   same row, R4) invites a second save of the same record.
 *
 * Q, per told, ready level, whether or not it has anything on top: no data
 * row id appears twice in the level's displayed rows.
 */
export const settledNoDuplicateRows = whenQuiet(() => st().twiceAge);

/**
 * @rule With `derived=1` and a well-behaved server, once the grid is quiet
 *   and a level was fetched after the answer of every save that reaches it,
 *   every displayed footer shows the server's total for its level, and
 *   every displayed row's derived column is the one the server computed
 *   from the row's children.
 * @why A parent's total or a footer that lags its children is a wrong
 *   number on screen: the level must show `updating` until the refresh
 *   that restates it lands, and nothing may be left marked once it has
 *   (the quiet gate waits for no `updating` mark).
 *
 * Q, per told, ready level with nothing on top, in the nested shape with
 * the server computing each parent's `qty` from its children
 * (`derived=1`): a displayed footer row's `qty` equals the sum of the
 * level's stored data rows' `qty`, and a displayed data row's `qty` equals
 * the stored one. Holds at once without `derived=1`, and when another mode
 * makes the server not well behaved (`ServerModes.wellBehaved`).
 */
export const settledDerivedMatchesServer = whenQuiet(() => st().derivedAge);

// ---------------------------------------------------------------------------
// Reach (lib/reach.ts): functions, run by spec/reach/server-truth.ts.

function rest(x: Query): boolean {
  return x.source === "rest";
}

/** REST on a shape whose rows can have open children (a flat grid has none). */
function restWithParents(x: Query): boolean {
  return rest(x) && parentShape(x);
}

/** An out-of-band change was seen missing from the grid and later reached it (a refetch carried it). */
export function reachOutsideLanded(): Formula {
  return reached(rest, () => st().landed > 0);
}

/** An out-of-band change aimed at the open editor's row was applied by the server (so an editor was open). */
export function reachRoleEditorApplied(): Formula {
  return reached(rest, () => st().roleEditor > 0);
}

/** An out-of-band change aimed at the cursor's row was applied by the server. */
export function reachRoleCursorApplied(): Formula {
  return reached(rest, () => st().roleCursor > 0);
}

/** An out-of-band change aimed at a row with open children (a shown child level or an expanded tree row) was applied. */
export function reachRoleOpenParentApplied(): Formula {
  return reached(restWithParents, () => st().roleOpenParent > 0);
}

/** A row was deleted out of band, with its child list or descendants, while its children were open in the grid. */
export function reachOpenParentDeleted(): Formula {
  return reached(restWithParents, () => st().openChildDeleted > 0);
}

/** A level that had an out-of-band change was compared in a quiet state. */
export function reachComparedAfterOutside(): Formula {
  return reached(rest, () => st().comparedAfterOutside > 0);
}

/** With `derived=1`, a displayed footer was compared with the server's total in a quiet state. */
export function reachDerivedFooterCompared(): Formula {
  return reached((x) => rest(x) && x.derived === "1" && x.shape === "nested", () => st().footersCompared > 0);
}

/** With `clients=2`, the second client's insert was applied by the server and brought to the grid by a refetch. */
export function reachPeerInsertLanded(): Formula {
  return reached((x) => rest(x) && x.clients === "2", () => st().peer && st().landed > 0);
}

/** On a slow server the gate opens: some state is quiet. */
export function reachQuietOpen(): Formula {
  return reached(slowRest, () => quietState().quiet);
}

/** On a slow server the gate closes while a grid is mounted: some state has work pending. */
export function reachQuietClosed(): Formula {
  return reached(slowRest, () => {
    const x = quietState();
    return !x.quiet && x.why !== "no grid";
  });
}
