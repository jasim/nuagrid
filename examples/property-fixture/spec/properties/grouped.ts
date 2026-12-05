// Rules (properties/): row grouping, for the `grouped` runnable spec
// (spec/grouped.ts) and every spec that re-exports them (`all.ts`,
// `re-anchoring.ts`, `edit-under-motion.ts`).
//
// Every rule reads the `grouped` reader (extract/grouped.ts), which measures
// the root level on screen: its group rows' labels and counts, the data rows
// and their cell text, `aria-rowindex`, and the grouped column's
// `aria-sort`. Only the grouping the level was asked for (`groupBy`) comes
// from the grid's model, as input; the two rules that compare the screen with
// it allow the screen one state to catch up (as `treeBridgeAgreement` does),
// since a regroup changes the model before the rows are drawn. Each rule
// passes on a page without the debug bridge or on a level that cannot group.
//
// - groupedRowsUnderTheirGroups: each data row sits one level below the
//   groups, and the groups above it name its values, one per grouped column
//   (in this state or the next).
// - groupCountsMatchRows: a group's count equals the data rows shown under
//   it (in full while the group and the groups inside it are expanded and all
//   its rows are on screen; otherwise the rows shown do not outnumber it).
// - groupsInColumnOrder: sibling groups follow the column's order (stated by
//   the column's declared kind in the reader), descending when the column's
//   header says descending, the blank group last.
// - noGroupRowsWhenUngrouped: no group rows when the level is not grouped
//   (in this state or the next).
// - groupedReaderHealthy: the reader never failed.
//
// Reach rules (`reach*` functions, run by spec/reach/grouped.ts) show that
// each rule judged something: a count in full, a sibling order, an order with
// the blank group in it, a row's labels compared under two grouped columns.
//
// The cursor and copy-and-paste-back rules that also hold on a grouped level
// are `cursorRowDisplayed` and `roundTripUnchanged` (properties/
// interaction.ts); spec/grouped.ts runs them beside these.
import { always, next, now, type Formula } from "@antithesishq/bombadil";
import { grouped, type GroupedCell } from "../extract/grouped.ts";
import { reached } from "../lib/reach.ts";

function cell(): NonNullable<GroupedCell> | null {
  return grouped.current as GroupedCell;
}

/**
 * @rule Every displayed data row sits under exactly the groups its values
 *   name, one per grouped column, outermost first.
 * @why A row under the wrong group misleads the reader about its value and
 *   puts it in the wrong count and total.
 *
 * In this state or the next: the grouping asked for (`groupBy`, the grid's
 * model) changes before the rows are drawn by it.
 */
function placed(): boolean {
  const x = cell();
  return x === null || x.misplaced.length === 0;
}

export const groupedRowsUnderTheirGroups = always(now(placed).or(next(placed)));

/**
 * @rule A group row's count equals the rows it holds.
 * @why The count is how a reader sizes a group without opening it.
 */
export const groupCountsMatchRows = always(() => {
  const x = cell();
  return x === null || x.miscounted.length === 0;
});

/**
 * @rule Sibling groups follow their column's order, descending when the
 *   level's sort holds the column descending, with the blank group last.
 * @why Groups in a stable, documented order are where the reader looks for
 *   them.
 */
export const groupsInColumnOrder = always(() => {
  const x = cell();
  return x === null || x.misordered.length === 0;
});

/**
 * @rule A level that is not grouped shows no group rows.
 * @why Ungrouping must put every row back in the plain list.
 *
 * In this state or the next, as for `groupedRowsUnderTheirGroups`.
 */
function noStray(): boolean {
  const x = cell();
  return x === null || x.stray.length === 0;
}

export const noGroupRowsWhenUngrouped = always(now(noStray).or(next(noStray)));

/** The reader itself never failed. */
export const groupedReaderHealthy = always(() => {
  const x = cell();
  return x === null || x.errors.length === 0;
});

// ---------------------------------------------------------------------------
// Reach evidence (spec/reach/grouped.ts; see lib/reach.ts)

function onGroupedShape(x: Record<string, string>): boolean {
  return x.shape === "grouped";
}

/** `groupCountsMatchRows` compared a group's count with the rows under it (a group fully expanded and mounted). */
export function reachGroupCountJudged(): Formula {
  return reached(onGroupedShape, () => (cell()?.judged.counted ?? 0) > 0);
}

/** `groupsInColumnOrder` compared two sibling groups. */
export function reachGroupOrderJudged(): Formula {
  return reached(onGroupedShape, () => (cell()?.judged.ordered ?? 0) > 0);
}

/** `groupedRowsUnderTheirGroups` compared a row's values with the labels of two or more groups above it (a nested grouping). */
export function reachNestedGroupingJudged(): Formula {
  return reached(onGroupedShape, () => (cell()?.judged.nested ?? 0) > 0);
}

/** `groupsInColumnOrder` compared the blank group with a sibling (a grouped value was cleared). */
export function reachBlankGroupOrdered(): Formula {
  return reached(onGroupedShape, () => (cell()?.judged.blank ?? 0) > 0);
}
