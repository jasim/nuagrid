// Rules for paging and loaded boundaries: the root level of a paged
// `source=rest` page (`?source=rest&pageSize=N`), turned by the page buttons
// (`fixture-page-prev`, `fixture-page-next`) and, with `boundary=1`, by a key
// that leaves the first or last row of a page (the grid's
// `onLoadedRowsBoundary`, answered by the test page).
//
// Each rule compares the screen (the DOM the grid renders) with the server
// side (what the fake server answered and holds, recorded by the fixture's
// paging probe), or the screen with itself across states. None recomputes
// what the grid or the server should do: no slice arithmetic, no sort order,
// no cursor-landing model. The one predicate used is the spec-local filter
// oracle `matcherFor` (extract/sort-filter.ts), to say which stored rows a
// filtered walk must show; it is deliberately not the fixture's predicate,
// which the fake server filters with. The reader is extract/paging.ts.
//
// - Once loaded, the screen shows exactly the rows the server returned.
// - Walking the pages: a page comes back the same, no row is on two pages,
//   and the pages show every row the server holds once.
// - A page turn keeps the cursor on the new page in its column, a boundary
//   load lands where `onLoadedRowsBoundary` promises, a turn leaves no range
//   cells, and selects no row that was not selected.
// - A key past a page's last (first) row asks for the next (previous) page.
// - A failed page fetch shows the error band, and Retry loads again.
// - Cells agree with the server's stored values, so an edit made on one page
//   is there when the user comes back.
//
// Every rule passes when the reader is `null` (no paging, or the root is not
// on screen).
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { epoch, focus } from "../extract/core.ts";
import { paging, type PagingDigest } from "../extract/paging.ts";
import { currentAction } from "../lib/formulas.ts";
import { paged, reached } from "../lib/reach.ts";

function digest(): PagingDigest | null {
  const d = paging.current as unknown as PagingDigest | null;
  return d && typeof d.page === "number" ? d : null;
}

/** Holds when the reader is absent or `check` holds. */
function holds(check: (d: PagingDigest) => boolean): () => boolean {
  return () => {
    const d = digest();
    return d === null || check(d);
  };
}

/**
 * @rule Once a page has loaded, fetched after every save that reaches it was
 *   answered, the screen shows exactly the rows the server returned for it,
 *   in the order returned.
 * @why After a page change, a sort or a filter, a grid that shows rows of
 *   another page, too many or too few, a row twice, or rows in another order
 *   shows the user the wrong data.
 *
 * Settled states (root not refreshing, no status band, no pending write, the
 * latest root fetch started has been answered) where the root has nothing
 * on top (`nothingOnTop`, lib/nothing-on-top.ts: its last fetch was sent
 * after the answer of every grid write, insert and remove that reaches it;
 * until then the grid may rightly show an answered write the fetch did not
 * read): the data rows on screen, by `data-row-id` in DOM order, equal the
 * row keys of that fetch's answer,
 * leaving out on both sides the rows a draft save added (the grid shows a
 * saved row until a fetch holds it, and drops none for it). The
 * answer comes from the fake server (`src/paging-probe.ts`); the rule does
 * not compute which rows a page should hold, so the server's slicing,
 * sorting and filtering are the fixture's, not under test here.
 */
export const pageShowsFetchedRows = always(holds((d) => d.rows === null));

/**
 * @rule Walking the pages under one sort and filter shows every row exactly
 *   once, and a page shows the same rows each time it comes back.
 * @why Paging must not lose a row, show one twice, or change a page under a
 *   user who walks forward and back to it.
 *
 * Screen against screen, and against the rows the server holds. Per sort,
 * filter and write count, the rows each settled page shows (pages fetched
 * after the last write only): a page seen again shows the same rows in the
 * same order; no row shows on two pages; once every page from 0 to the last
 * has shown, they hold the server's total in distinct rows, all of them
 * rows the server holds, and every stored row that should show: with no
 * filter all of them; under a filter exactly the stored rows the spec-local
 * filter contract (`matcherFor`, extract/sort-filter.ts) matches, read from
 * the server's stored values. The fake server filters with the grid's
 * `filterTreeSourceNodes` over the fixture's own predicate (shared/filter.ts),
 * so its total alone would only check that predicate against itself.
 */
export const pageWalkShowsEveryRowOnce = always(holds((d) => d.walk === null));

/**
 * @rule After a page turn the cursor is on a row of the new page, in the
 *   column it was in; after a boundary load it is on the new page's first
 *   row (moving down) or last row (moving up), in the column the move
 *   started from.
 * @why The user keeps their place: a page change must not lose the cursor,
 *   leave it on a row that left, or move it to another column.
 *
 * On screen (`data-cell-status`), on the first state whose rows share none
 * with the previous state's (same sort, filter and write count), when a
 * cursor was on the root and the state's action could not move it (Wait, a
 * page button, Retry, or the key that made the boundary call). Which row of
 * the page a plain turn picks is not judged here (owner question 3 and open
 * question P4 in the plan). The boundary landing is the `onLoadedRowsBoundary`
 * contract (runtime README, "Loaded boundaries"); the column is the origin's,
 * from the boundary call, since keys may move the cursor while it loads.
 */
export const pageTurnCursor = always(holds((d) => d.turnCursor === null));

/**
 * @rule A page turn leaves no range on screen.
 * @why A range whose ends left with the old page would select cells the user
 *   cannot see.
 *
 * On the first state of a turn (as in `pageTurnCursor`), no root cell is
 * `in-selection`. Not judged after a Shift boundary move, which extends from
 * the landing cell (open question P2 in the plan).
 */
export const pageTurnDropsRange = always(holds((d) => d.turnRange === null));

/**
 * @rule A page turn selects no row that was not selected.
 * @why Changing page must never add rows to the user's selection, which
 *   actions such as delete act on.
 *
 * On the first state of a turn (as in `pageTurnCursor`): every row shown
 * `aria-selected` was also selected the last time it was on screen. Holds
 * whether or not a selection survives a page change (open question P1).
 */
export const pageTurnSelectsNothingNew = always(holds((d) => d.turnSelection === null));

/**
 * @rule With boundary loads on, Down on the last row of a page that has a
 *   next page, or Up on the first row of a page after the first, asks the
 *   page to load the adjacent page.
 * @why Keyboard users move through every row without reaching for the page
 *   buttons.
 *
 * Transition, `boundary=1`: before, a settled root, focus on it, the cursor
 * on screen on its last (first) data row of a page with a later (earlier)
 * page; the action a plain ArrowDown (ArrowUp). The next state has a new
 * `onLoadedRowsBoundary` call in that direction from that page.
 */
export const boundaryKeyRequestsLoad = always(() => {
  const b = digest();
  const e0 = epoch.current;
  const f = focus.current as { kind?: string; path?: string | null } | null;
  if (!b || !b.boundaryMode || !b.settled || b.cursorIndex < 0) return true;
  if (!f || f.kind !== "grid" || f.path !== "items") return true;
  const down = b.cursorIndex === b.n - 1 && b.page < b.lastPage;
  const up = b.cursorIndex === 0 && b.page > 0;
  if (!down && !up) return true;
  return next(() => {
    const a = digest();
    const act = currentAction();
    if (!a || epoch.current !== e0 || act.kind !== "PressKey") return true;
    const dir = act.code === 40 && down ? "after" : act.code === 38 && up ? "before" : null;
    if (dir === null) return true;
    // A newer call than before (by `seq`: the probe keeps only the last few).
    const newer = !!a.lastBoundary && (!b.lastBoundary || a.lastBoundary.seq > b.lastBoundary.seq);
    return newer && a.lastBoundary!.direction === dir && a.lastBoundary!.fromPage === b.page;
  });
});

/**
 * @rule A failed page fetch shows the error band.
 * @why A page change that fails silently leaves the user on the old rows
 *   believing they moved.
 *
 * Windowed: whenever the latest root fetch started has failed at the fake
 * server and the root is not refreshing, the root's status band reads
 * `error` on screen within 500 ms.
 */
export const pageFailureShown = always(() => {
  const d = digest();
  if (!d || !d.failureUnshown) return true;
  return eventually(holds((x) => !x.failureUnshown)).within(500, "milliseconds");
});

/**
 * @rule After a failed page fetch, Retry starts a new load and the page
 *   recovers.
 * @why The error band's Retry is the user's only way back to working data.
 *
 * Transition, then windowed: when a Retry click lands while the root shows
 * the error band, the next state has started a new root fetch, and within
 * five seconds the root is settled showing the fetched rows, or the server
 * records another failure (`failRate` can fail the retry too).
 */
export const pageRetryRecovers: Formula = always(() => {
  const b = digest();
  const e0 = epoch.current;
  if (!b || b.band !== "error") return true;
  return next(() => {
    const a = digest();
    const act = currentAction();
    if (!a || epoch.current !== e0 || act.kind !== "Click" || act.testId !== "retry") return true;
    if (a.fetchStarts <= b.fetchStarts) return false;
    const failures = a.fetchFailures;
    return eventually(() => {
      const x = digest();
      if (!x || epoch.current !== e0) return true;
      return (x.settled && x.rows === null) || x.fetchFailures > failures;
    }).within(5, "seconds");
  });
});

/**
 * @rule Every cell agrees with the value the server stored.
 * @why An edit made on page 2 must still be there when the user leaves the
 *   page and comes back, and must be what the server holds.
 *
 * Settled states that follow a settled state with the same rows, cells
 * without a write mark: the text on screen equals the stored value for the
 * columns shown as stored (`id`, `name`, `due`); the grid's value (debug
 * bridge) equals it for the formatted columns (`qty`, `price`, `color`,
 * `done`), whose screen text the rule does not try to reproduce.
 */
export const pageValuesMatchServer = always(holds((d) => d.values === null));

/**
 * @rule The paging reader reports no error.
 * @why A broken reader would make the rules above pass without checking.
 *
 * Also the rule in this file that cannot fail on a healthy page.
 */
export const pagingExtractorOk = always(() => {
  const d = paging.current as unknown as { errors?: string[] } | null;
  return d === null || !d.errors || d.errors.length === 0;
});

// ---------------------------------------------------------------------------
// Evidence (spec/reach/paging.ts; see lib/reach.ts)

/**
 * `pageWalkShowsEveryRowOnce` completed a walk of every page under a filter,
 * so its filtered branch compared the pages with the filter rule.
 */
export function reachFilteredWalk(): Formula {
  return reached(
    paged,
    () => {
      const d = digest();
      return !!d && !!d.stats && (d.stats.filteredWalksCompleted ?? 0) > 0;
    },
  );
}
