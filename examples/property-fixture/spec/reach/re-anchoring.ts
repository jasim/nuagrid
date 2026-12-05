// Kind of module: reach spec. It exports everything the runnable spec
// `re-anchoring` does (its mix, and its health and re-anchoring rules, console,
// HTTP and unhandled-rejection rules included) plus the reach rules that show
// each rule's case came up on the URLs where it should (lib/reach.ts). A
// failing reach rule means a green run of the runnable spec proved nothing
// for that rule on that URL. Run it on the spec's queries:
//
//   pnpm property:test spec/reach/re-anchoring.ts "?shape=tree-mixed&rows=80&replace=1" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&replace=1" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?shape=grouped&interaction=CELL_GRID_WITH_ACTIVE_ROW" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60&clickActivation=1" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?interaction=ROW_MULTISELECT_LIST&shape=tree-deep&memoryLatency=1&latency=200&replace=1" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400&boundaryDelay=2000" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400&hang=0.3&hangMs=3000" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/re-anchoring.ts "?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&memoryLatency=1&latency=200&replace=1" --port 4790 --time-limit 5m
//
// - `replace=1`: a cursor whose row left was judged (`reachCursorRowRemoved`),
//   a range with an end on a row that left under a cell preset
//   (`reachRangeEndRemoved`), and a selected row stopped being displayed
//   under a preset that stores a selection (`reachSelectedRowRemoved`).
// - Tree and grouped shapes: a cursor on a hidden row (`reachCursorRowHidden`)
//   and, under a cell preset, a range end on one (`reachRangeEndHidden`).
// - `shape=nested&replace=1`: a child-level cursor whose parent row left
//   (R14, `reachParentRemovedWithChildCursor`).
// - `boundary=1`: the user moved the cursor while a boundary load was pending
//   (R10, `reachMoveDuringBoundary`; the landing still goes to the edge), the root's snapshot changed while the
//   same load stayed pending (R11's setup, `reachReadyDuringBoundary`; on
//   REST without `boundaryDelay` that snapshot is always `refreshing`), and
//   a load was superseded (R12, `reachBoundarySuperseded`).
// - `boundaryDelay`: an unrelated `ready` reached the root while a boundary
//   load was pending (R11, `reachUnrelatedReadyDuringBoundary`).
// - The click-activation preset with `clickActivation=1`: a judgeable
//   Shift-click on a cell whose column's own activation starts on a click
//   (`reachShiftClickWithClickIntent`).
// - `shape=grouped`: a regroup with the cursor on a row (`reachRegroupWithCursor`).
// - Every URL: `cursorKeptWhenRowSurvives` judged a disruptor step with the
//   cursor's row still on screen (`reachCursorKeptJudged`), and
//   `cursorMovesOnlyForCause` judged a Wait step with it on screen
//   (`reachWaitCursorStayed`); with `memoryLatency=1`, a Wait step in which
//   the row left and the cursor moved (`reachWaitCursorRowLeft`, the excuse
//   the rule bounds; rows leave in a Wait step only when a change lands
//   after its wait).
// - Row-selection presets: a row selection was stored while
//   `selectionWithinDisplayed` held (`reachSelectionStored`).
// - `boundary=1`: the quiet-time check of `boundaryNeverLeftPending` ran with
//   a boundary call current (`reachQuietBoundaryChecked`); on the slow-server
//   URL (`hang`) that is the quiet path judged under a busy server.
// - The click-activation preset: a second Shift-click, on a level that
//   already had a range, was judged (`reachSecondShiftClick`).
export * from "../re-anchoring.ts";
import * as rules from "../properties/re-anchoring.ts";

export const reachCursorRowRemoved = rules.reachCursorRowRemoved();
export const reachCursorRowHidden = rules.reachCursorRowHidden();
export const reachParentRemovedWithChildCursor = rules.reachParentRemovedWithChildCursor();
export const reachRangeEndRemoved = rules.reachRangeEndRemoved();
export const reachRangeEndHidden = rules.reachRangeEndHidden();
export const reachSelectedRowRemoved = rules.reachSelectedRowRemoved();
export const reachMoveDuringBoundary = rules.reachMoveDuringBoundary();
export const reachReadyDuringBoundary = rules.reachReadyDuringBoundary();
export const reachBoundarySuperseded = rules.reachBoundarySuperseded();
export const reachUnrelatedReadyDuringBoundary = rules.reachUnrelatedReadyDuringBoundary();
export const reachShiftClickWithClickIntent = rules.reachShiftClickWithClickIntent();
export const reachRegroupWithCursor = rules.reachRegroupWithCursor();
export const reachCursorKeptJudged = rules.reachCursorKeptJudged();
export const reachWaitCursorStayed = rules.reachWaitCursorStayed();
export const reachWaitCursorRowLeft = rules.reachWaitCursorRowLeft();
export const reachSelectionStored = rules.reachSelectionStored();
export const reachQuietBoundaryChecked = rules.reachQuietBoundaryChecked();
export const reachSecondShiftClick = rules.reachSecondShiftClick();
