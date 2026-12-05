import type { LevelSnapshot } from "../data-sources/types";
import type { GridPath, RowId } from "../types/identity";
import type {
  DisplayedRows,
  DisplayedRowSequence,
  PhantomRow,
} from "../types/level-row";
import type { LevelSchema } from "../types/schema";
import type { TreeStructure } from "../types/tree";
import type { ExpansionView } from "../types/expansion";

// Body-owned UI state that changes what rows exist or where they appear, but
// that is not source data and not transient interaction state. Keeping the
// type explicit makes the boundary visible: selection/focus/editing belong to
// the controller, while only row-shape inputs belong in `DisplayedRowsInput`.
export type DisplayedRowsViewState = {
  // Which parent rows are expanded: rows with children in a tree level, group
  // rows in a grouped level; other levels do not read it. Collapsing a row
  // removes the rows under it from the displayed rows. The view is explicit:
  // the runtime that holds it (`runtime/displayed-tree-expansion.ts`) owns the
  // level's default, and derivation reads no default of its own.
  readonly expansion: ExpansionView;
};

// The complete recipe for one path's renderable body rows.
//
// Think of this as the level's read model, not as a partial event payload:
// source data, schema rules, author-local phantom rows, and body view state
// are gathered before derivation starts. The deriver must not read from the
// runtime, the phantom channel, React, or a controller. That rule keeps
// invalidation simple: when any one of these ingredients changes, the runtime
// asks the store to re-read the whole recipe and derive a new `DisplayedRows`
// snapshot. When the recipe differs from the last one only by a "cells"
// change of the source nodes (`nodes-change.ts`), the store patches the last
// result instead, with the same outcome as deriving in full.
export type DisplayedRowsInput = {
  readonly path: GridPath;
  readonly schema: LevelSchema;
  readonly sourceSnapshot: LevelSnapshot;
  readonly phantomRows: readonly PhantomRow[];
  readonly viewState: DisplayedRowsViewState;
};

// One path's cached data-plane snapshots. The full row model and the
// row-sequence model are derived from the same identified row order, but their
// identities answer different questions: "did content change?" vs. "did the
// body need to remap row shells?"
export type DisplayedRowsState = {
  readonly displayedRows: DisplayedRows;
  readonly displayedRowSequence: DisplayedRowSequence;
  // Tree levels and grouped levels only: the whole tree, rows hidden by
  // collapse included. In a grouped level the group rows are the parents.
  readonly tree: TreeStructure | null;
};

// A patched `DisplayedRowsState`, with the ids of the rows the patch replaced.
export type PatchedDisplayedRowsState = {
  readonly state: DisplayedRowsState;
  readonly rowIds: readonly RowId[];
};
