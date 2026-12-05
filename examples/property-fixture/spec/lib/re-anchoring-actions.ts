// Kind of module: actions (generators and gates; runs in Bombadil's Boa
// engine, the handlers are the existing ones). Actions for the re-anchoring
// spec (spec/re-anchoring.ts): the gates that offer disruptors while a
// stateful moment is open, read from the `reAnchor` reader
// (extract/re-anchoring.ts, the page's state, never the URL query), and the
// moves aimed at a pending boundary load.
//
// - `whileHolding(gen)`: `gen` while a cursor, a cell range, a stored row
//   selection or a pending boundary load is open; on the grid.
// - `whileBoundaryPending(gen)`: `gen` while a boundary load is pending.
// - `shiftClickAfterCursor`: Shift-click on a sampled data cell of the grid
//   while a cell cursor exists under a preset with ranges.
// - `shiftClickOnClickActivation`: the same, aimed at a column whose own
//   activation starts on a click.
// - `boundaryUserMoves`: ArrowUp, ArrowDown and host cursor commands while a
//   load is pending (R10); `boundaryOtherWrites`: host writes on other root
//   rows (R11); `boundaryRefetch`: a root refetch (R12).
//
// The moments: a cursor, a cell range, a stored row selection, and a
// boundary load the page handed the grid that has not settled. Generators
// run in Bombadil's Boa engine; the actions are the existing ones, imported.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { reAnchor, type ReAnchor } from "../extract/re-anchoring.ts";
import { cellShiftClick, modifiedCellClicks } from "./actions.ts";
import { hostCursorAction, hostRefetchAction, hostWriteAction } from "./host.ts";
import { press } from "./keys.ts";

type Gen = ActionGenerator<ActionTemplate>;

function ra(): ReAnchor | null {
  const r = reAnchor.current as unknown as ReAnchor | null;
  return r && r.ready ? r : null;
}

/** A cursor, a cell range, a stored row selection or a pending boundary load is open. */
export function momentOpen(): boolean {
  const r = ra();
  if (!r) return false;
  const m = r.moment;
  return m.cursor || m.range || m.selection || m.boundaryPending;
}

/** `gen`, offered only while a moment is open. */
export function whileHolding(gen: Gen): Gen {
  return gen.when(momentOpen);
}

/** A boundary load is pending. */
export function boundaryPending(): boolean {
  const r = ra();
  return !!r && r.moment.boundaryPending;
}

/** `gen`, offered only while a boundary load is pending. */
export function whileBoundaryPending(gen: Gen): Gen {
  return gen.when(boundaryPending);
}

/** A cell cursor exists under a preset with ranges: a Shift-click can extend from it. */
function cellCursorWithRanges(): boolean {
  const r = ra();
  return !!r && r.mode === "cell" && r.ranges && r.cursor !== null;
}

/**
 * Shift-click on the sampled data cells (`click:shift-cell`), offered while
 * a cell cursor exists under a preset with ranges, so it follows the plain
 * click or key that placed the cursor.
 */
export const shiftClickAfterCursor: Gen = cellShiftClick.when(cellCursorWithRanges);

/**
 * The same Shift-click, aimed only at cells of a column whose own activation
 * starts on a click (the reader's `clickColumns`; with `clickActivation=1`
 * one fixture column has one). Spread over every column, too few Shift-clicks
 * land there for the case to come up in a run.
 */
export const shiftClickOnClickActivation: Gen = modifiedCellClicks(["shift"], (c) => {
  const r = ra();
  const cols = r ? r.clickColumns[c.path] : undefined;
  return !!cols && c.colId !== null && cols.indexOf(c.colId) >= 0;
}).when(cellCursorWithRanges);

/**
 * R10: the user moves the cursor while the load is pending: Up and Down,
 * and the host's cursor commands on the previous and first rows.
 */
export const boundaryUserMoves: Gen = actions(() => [
  press("ArrowUp"), press("ArrowDown"),
  hostCursorAction("prev", "same"), hostCursorAction("first", "same"),
]);

/** R11: a host write on the root elsewhere, whose answer reaches the root while the load is pending. */
export const boundaryOtherWrites: Gen = actions(() => [
  hostWriteAction("next", "name", 0), hostWriteAction("first", "qty", 1), hostWriteAction("cursor", "price", 0),
]);

/** R12: a root refetch that supersedes the load (sorts and filters come from their own generators). */
export const boundaryRefetch: Gen = actions(() => [hostRefetchAction("root")]);
