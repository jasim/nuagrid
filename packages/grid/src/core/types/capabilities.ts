// Capabilities replace kind-checking in the interaction layer.
//
// Instead of scattering `row.kind === "footer" ? ... : ...` across the
// keyboard handler, selection logic, and edit-start code, every check
// goes through `capabilitiesFor(kind)`. Navigation skips non-focusable
// rows; edit-start blocks on a row with nowhere to write; cell range
// selection uses `selectable`; row operation selection uses `rowSelectable`. Which kinds can
// expand into child levels is `rowCanExpand` below; whether a given row does
// is the runtime's `rowExpandsIntoChildLevels`, which also asks the data
// source. (Tree levels decide their chevron from `row.tree.childCount`
// instead.) There is no other branching on `kind` in the interaction layer.
//
// `selectable` and `rowSelectable` are intentionally separate. A subtotal can
// participate in a visual cell range but should not be a target for row
// operations such as delete/export. DisplayedRows copies `rowSelectable` onto
// each row so row-selection helpers consume one stable fact instead of
// re-deriving capabilities later. `rowSelectable` also says which rows a row
// activation (`rowActivated`) can fire on, in either interaction mode: a
// handler opens the row's record, and a row that is not row-selectable has
// none (the runtime's `activateRow`).
//
// `rowCursor` says whether the row cursor of a row list can land on the row.
// It is `rowSelectable` for every kind but a group row, which the cursor
// visits so the keyboard can expand and collapse it, but which cannot join a
// row selection or be the target of a row operation.
//
// `togglesExpansion` says that Space and Enter on any cell of the row expand
// or collapse it (a group row).
//
// `cellValues` says what the row's cells hold: the row's own values of each
// column (`"own"`), or totals of other rows (`"summary"`; each case below says
// why). A summary cell has no column action (`cellActivationOf` in schema.ts),
// and the preset's range sum leaves it out (`selectionSumForColumn`).
//
// `writeTo` is where a write to the row's cells goes: the data source
// (`"source"`, by the row's key), the new-entry draft (`"draft"`), or nowhere
// (`null`: the row is output the source computes or supplies).
//
// Adding a new LevelRow kind without updating this map is a compile-time
// type error (and a runtime throw if TS is bypassed).

import type { LevelRow, LevelRowKind } from "./level-row";

export type RowCapabilities = {
  writeTo: "source" | "draft" | null;
  focusable: boolean;
  selectable: boolean;
  rowSelectable: boolean;
  rowCursor: boolean;
  togglesExpansion: boolean;
  cellValues: "own" | "summary";
};

// Exhaustive switch with throwing default. Adding a new LevelRow kind without
// extending this map is a type error at compile time and a runtime throw if
// we are wrong.
export function capabilitiesFor(kind: LevelRowKind): RowCapabilities {
  switch (kind) {
    case "data":
      return {
        writeTo: "source",
        focusable: true,
        selectable: true,
        rowSelectable: true,
        rowCursor: true,
        togglesExpansion: false,
        cellValues: "own",
      };
    case "rollup":
      // A rollup row holds totals the source computes for its data row
      // (typically over the row's child rows), not values of its own: there
      // is no cell to write, and its cells are summaries.
      return {
        writeTo: null,
        focusable: true,
        selectable: true,
        rowSelectable: true,
        rowCursor: true,
        togglesExpansion: false,
        cellValues: "summary",
      };
    case "opening":
    case "closing":
      return {
        writeTo: null,
        focusable: true,
        selectable: false,
        rowSelectable: false,
        rowCursor: false,
        togglesExpansion: false,
        cellValues: "own",
      };
    case "subtotal":
      // A subtotal totals the rows above it, so its cells are summaries.
      return {
        writeTo: null,
        focusable: true,
        selectable: true,
        rowSelectable: false,
        rowCursor: false,
        togglesExpansion: false,
        cellValues: "summary",
      };
    case "footer":
      return {
        writeTo: null,
        focusable: false,
        selectable: false,
        rowSelectable: false,
        rowCursor: false,
        togglesExpansion: false,
        cellValues: "own",
      };
    case "phantom":
      return {
        writeTo: "draft",
        focusable: true,
        selectable: true,
        rowSelectable: true,
        rowCursor: true,
        togglesExpansion: false,
        cellValues: "own",
      };
    case "group":
      // A group row holds its rows' aggregates, so there is no cell to
      // write, and its cells are summaries. It takes the cell cursor and
      // joins cell ranges, so it copies, like a subtotal. Selecting it to
      // select its rows is not supported.
      return {
        writeTo: null,
        focusable: true,
        selectable: true,
        rowSelectable: false,
        rowCursor: true,
        togglesExpansion: true,
        cellValues: "summary",
      };
    default: {
      const _exhaustive: never = kind;
      throw new Error(`capabilitiesFor: unhandled kind ${_exhaustive}`);
    }
  }
}

export function capabilitiesOf(row: LevelRow): RowCapabilities {
  return capabilitiesFor(row.kind);
}

/**
 * Whether `row` is of a kind that can expand into child levels. Only data
 * rows can; the guard also narrows to them, so the caller can read the row's
 * source node.
 */
export function rowCanExpand(
  row: LevelRow,
): row is Extract<LevelRow, { kind: "data" }> {
  return row.kind === "data";
}
