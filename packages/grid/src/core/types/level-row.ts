// The universal row shape and the input nodes it comes from.
//
// Displayed-row derivation emits a uniform `LevelRow` regardless of source
// kind (data, rollup, bracket, footer, phantom). Consumers and renderers
// branch on `kind` for display; the grid's interaction layer branches only
// through `capabilitiesFor(kind)` — never on `kind` directly. This keeps the
// keyboard handler, selection logic, and edit-start checks from sprouting
// kind-specific conditionals.
//
// Adding a new `LevelRowKind` without updating `capabilitiesFor` is a
// compile-time type error (and a runtime throw if TS is bypassed).
//
// `DisplayedRows` is the full row-content read model. It provides O(1)
// lookup by RowId (`displayedRowById`, through rowIndexById) and by position
// because the keyboard handler, range selection, and scroll routing all need
// both.
//
// `DisplayedRowSequence` is deliberately thinner: body components need only
// the ordered row references required to mount row shells. Keeping sequence
// identity separate from row-object identity lets a cell edit wake only that
// row's subscriber instead of remapping the whole body.

import type { ColId, RowId, RowKey } from "./identity";
import type { GroupRowFacts } from "./group";

export type FooterRow = {
  // Stable key inside its scope — a level snapshot's footerRows array, or a
  // parent node's childFooterRows for that child level.
  readonly rowKey: RowKey;
  readonly columns: Readonly<Record<ColId, unknown>>;
};

export type PhantomRow = {
  readonly rowKey: RowKey;
  readonly columns: Readonly<Record<ColId, unknown>>;
  readonly state: PhantomRowState;
  // A key collision: a loaded row holds the key of this draft, which the
  // grid has not sent, and the draft hides it. Set by the data source in
  // `LevelSnapshot.drafts`; the grid moves the draft to a fresh key.
  readonly keyTaken?: true;
};

// Where a draft stands: unsaved (`editing`), its insert queued or in flight
// (`saving`), refused (`failed`), or its save's outcome unknown
// (`maybeSaved`, with the refusal of a second save when there was one).
export type PhantomRowState =
  | { readonly kind: "editing" }
  | { readonly kind: "saving" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "maybeSaved"; readonly reason?: string };

/**
 * Whether a draft in `state` takes edits. Every draft does: an edit to a
 * draft whose insert is out is a set queued behind the insert.
 */
export function draftAcceptsEdits(_state: PhantomRowState): boolean {
  return true;
}

/** Whether a cell value is empty: `null`, `undefined` or `""`. */
export function isEmptyCellValue(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

export type PhantomRowsConfig =
  | false
  | {
      readonly isBlank?: (columns: Readonly<Record<ColId, unknown>>) => boolean;
      /**
       * The key of a draft the grid makes (the blank entry row, a
       * `tree.addChild` draft, a draft moved off a key a loaded row took).
       * It must be non-empty and not taken: held by no loaded row, no draft
       * (`existing`) and no save in flight of the level, which `isTaken`
       * answers. A taken key is refused when the draft is made, and the call
       * that made it throws. When the grid makes the draft while it handles
       * a source's snapshot (a draft moved off a key a fetch brought, or the
       * entry row of a level a fetch emptied), there is no such call: the
       * runtime faults.
       */
      readonly makeRowKey?: (context: {
        readonly path: import("./identity").GridPath;
        readonly existing: readonly PhantomRow[];
        readonly isTaken: (rowKey: RowKey) => boolean;
      }) => RowKey;
    };

export type LevelOptions = {
  readonly allowPhantoms?: boolean;
};

// Where a row sits in a tree level (`LevelSchema.tree`), or in a grouped
// level, whose group rows are the parents of the rows they hold. Counts
// describe the source snapshot plus drafts, not only the rows currently
// displayed: a collapsed parent still reports its children.
export type TreeRowFacts = {
  // 0 = top level.
  readonly depth: number;
  // `null` at top level, including rows whose parent is missing.
  readonly parentId: RowId | null;
  readonly childCount: number;
  // Always `false` for a row without children.
  readonly expanded: boolean;
  // 1-based position among the row's siblings.
  readonly positionInSet: number;
  readonly setSize: number;
  // Present only because a descendant matched the source's filter.
  readonly context: boolean;
};

export type TreeNode = {
  readonly rowKey: RowKey;
  readonly levelName: string;
  readonly columns: Readonly<Record<ColId, unknown>>;
  readonly rollup?: Readonly<Record<ColId, unknown>>;
  readonly children?: Readonly<Record<string, TreeNode | readonly TreeNode[]>>;
  readonly childFooterRows?: Readonly<Record<string, readonly FooterRow[]>>;
  readonly kind?: "opening" | "closing" | "subtotal";
};

export type LevelRowKind =
  | "data"
  | "rollup"
  | "opening"
  | "closing"
  | "subtotal"
  | "footer"
  | "phantom"
  | "group";

// Discriminated union: render and capability-checks branch on `kind`,
// the interaction layer branches only via capabilitiesFor(kind).
export type LevelRow =
  | {
      readonly kind: "data";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      readonly kind: "rollup";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
    }
  | {
      readonly kind: "opening";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
    }
  | {
      readonly kind: "closing";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
    }
  | {
      readonly kind: "subtotal";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
    }
  | {
      readonly kind: "footer";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: FooterRow;
    }
  | {
      readonly kind: "phantom";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly source: PhantomRow;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      // A group of a grouped level (`LevelSnapshot.grouping`), made by the grid
      // from the source's group. `columns` holds the group's aggregates.
      readonly kind: "group";
      readonly id: RowId;
      readonly rowSelectable: boolean;
      readonly columns: Readonly<Record<ColId, unknown>>;
      readonly group: GroupRowFacts;
      // Its depth (0 for a top group), expansion, and its inner groups or
      // rows as children.
      readonly tree: TreeRowFacts;
    };

export type LevelRowOfKind<Kind extends LevelRowKind> = Extract<
  LevelRow,
  { kind: Kind }
>;

export type TreeBackedLevelRow = Extract<
  LevelRow,
  { kind: "data" | "rollup" | "opening" | "closing" | "subtotal" }
>;

export type FooterLevelRow = Extract<LevelRow, { kind: "footer" }>;

export function isTreeBackedRow(row: LevelRow): row is TreeBackedLevelRow {
  switch (row.kind) {
    case "data":
    case "rollup":
    case "opening":
    case "closing":
    case "subtotal":
      return true;
    case "footer":
    case "phantom":
    case "group":
      return false;
  }
}

export function treeNodeForRow(row: LevelRow): TreeNode | null {
  return isTreeBackedRow(row) ? row.source : null;
}

export function isFooterRow(row: LevelRow): row is FooterLevelRow {
  return row.kind === "footer";
}

export function footerSourceForRow(row: LevelRow): FooterRow | null {
  return isFooterRow(row) ? row.source : null;
}

/**
 * The tree facts of a row in a tree level or a grouped level, `undefined` in
 * any other level.
 */
export function treeFactsOf(row: LevelRow): TreeRowFacts | undefined {
  return "tree" in row ? row.tree : undefined;
}

export type DisplayedRowRef = {
  readonly id: RowId;
  readonly kind: LevelRowKind;
};

export type DisplayedRowSequence = {
  readonly rows: readonly DisplayedRowRef[];
};

export type DisplayedRows = {
  readonly rows: readonly LevelRow[];
  readonly rowIndexById: ReadonlyMap<RowId, number>;
};

/** The displayed row with `rowId`, or undefined when none is displayed. */
export function displayedRowById(
  displayed: DisplayedRows,
  rowId: RowId,
): LevelRow | undefined {
  const index = displayed.rowIndexById.get(rowId);
  return index === undefined ? undefined : displayed.rows[index];
}
