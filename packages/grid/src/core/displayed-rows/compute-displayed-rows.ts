import { buildDataRows, rowsOfNode } from "../pipeline/stages/build-data";
import { buildDisplayed } from "../pipeline/stages/build-displayed";
import { withFooters } from "../pipeline/stages/with-footers";
import { withGroups } from "../pipeline/stages/with-groups";
import { withPhantoms } from "../pipeline/stages/with-phantoms";
import { levelRowOf, withRowIds } from "../pipeline/stages/with-row-ids";
import {
  cellsChangeFrom,
  type NodesChange,
} from "../data-sources/nodes-change";
import {
  treeRowFactsEqual,
  treeStructureReads,
  treeStructuresEqual,
  withTree,
} from "../pipeline/stages/with-tree";
import { makeLevelRowId, type ColId } from "../types/identity";
import {
  treeFactsOf,
  type DisplayedRows,
  type DisplayedRowSequence,
  type FooterRow,
  type LevelRow,
} from "../types/level-row";
import { type TreeStructure } from "../types/tree";
import { groupRowFactsEqual } from "../types/group";
import type {
  DisplayedRowsInput,
  DisplayedRowsState,
  PatchedDisplayedRowsState,
} from "./types";
import {
  assertUniqueDisplayedRowIds,
  assertUniqueTreeNodeRowKeys,
} from "../row-identity";
import { displayedRowById } from "../types/level-row";

const EMPTY_FOOTERS: FooterRow[] = [];

// Pure `DisplayedRowsInput` -> displayed-row read models derivation.
//
// This is the single production place where source rows become body rows. The
// order matters because each stage answers a different domain question:
// source nodes become data, bracket and rollup rows (`rowsOfNode`),
// server footers join the body, local phantoms join only after real rows,
// and row ids are assigned last from the final path-relative order.
//
// A tree level (`LevelSchema.tree`) takes a different route:
// `buildDataRows → withTree → withFooters → withRowIds`. `withTree` places
// drafts itself, under the parent their parent-key field names, so in a tree
// level drafts come before footers.
//
// A grouped level (`LevelSnapshot.grouping`) takes a third:
// `withGroups → withFooters → drafts in no group → withRowIds`. `withGroups`
// places a draft inside the group its grouped values name; the rest, such as
// the blank new-entry row, follow the footers as in an ungrouped level.
//
// `previous` is only for identity preservation. It must never change the
// semantics of the output; it only lets subscribers avoid waking when the same
// logical rows survive a source or phantom refresh.
export function deriveDisplayedRowsState(
  input: DisplayedRowsInput,
  previous?: DisplayedRowsState,
): DisplayedRowsState {
  const { rows: identifiedRows, tree: derivedTree } =
    deriveIdentifiedRows(input);
  const tree =
    previous && treeStructuresEqual(previous.tree, derivedTree)
      ? previous.tree
      : derivedTree;
  const displayedRowSequence = reuseDisplayedRowSequenceIfUnchanged(
    identifiedRows,
    previous?.displayedRowSequence,
  );
  const rowIdentityStableRows = reuseUnchangedDisplayedRowObjects(
    identifiedRows,
    previous?.displayedRows,
  );
  const displayedRows = reuseDisplayedRowsSnapshotIfRowObjectsUnchanged(
    rowIdentityStableRows,
    previous?.displayedRows,
    previous !== undefined &&
      displayedRowSequence === previous.displayedRowSequence,
  );

  if (
    previous &&
    previous.displayedRows === displayedRows &&
    previous.displayedRowSequence === displayedRowSequence &&
    previous.tree === tree
  ) {
    return previous;
  }
  return { displayedRows, displayedRowSequence, tree };
}

// `previous` patched for a "cells" change of the source nodes
// (`nodes-change.ts`), with the ids of the rows it replaced; or undefined,
// to derive in full, when the change is not from the nodes `previous` was
// derived from, the input differs from `previousInput` in anything but its
// source snapshot, or a replaced node becomes rows of other kinds
// (`rowsOfNode`). A "cells" change of the source snapshot leaves the rest of
// it as it was (the source registry's `SourceRefresh.change`). Rows
// with the same keys in the same order and the same kinds keep every id in
// its position, so the row sequence and the id index carry over; only the
// replaced nodes' rows are built, through the same stage functions, and each
// one whose visible facts did not change keeps its previous object. The
// result is the one deriving in full gives.
//
// On a tree level, a change to a column the tree structure reads
// (`treeStructureReads`) derives in full. Any other change keeps the
// structure, and a replaced row keeps its tree facts; a row hidden under a
// collapsed ancestor has no displayed row to replace. A grouped level always
// derives in full: its groups, counts and aggregates change with the rows.
export function patchDisplayedRowsState(
  input: DisplayedRowsInput,
  previous: DisplayedRowsState,
  previousInput: DisplayedRowsInput,
  change: NodesChange,
): PatchedDisplayedRowsState | undefined {
  const { path, schema, sourceSnapshot } = input;
  const previousSnapshot = previousInput.sourceSnapshot;
  const cells = cellsChangeFrom(change, previousSnapshot.nodes);
  if (
    !cells ||
    sourceSnapshot.grouping ||
    !sameExcept(input, previousInput, "sourceSnapshot") ||
    (schema.tree && treeStructureReads(schema.tree.parentKeyField, cells.colIds))
  ) {
    return undefined;
  }

  const { rows, rowIndexById } = previous.displayedRows;
  const replacements: [index: number, row: LevelRow][] = [];
  for (const nodeIndex of cells.at) {
    const protos = rowsOfNode(sourceSnapshot.nodes[nodeIndex]);
    const priors = rowsOfNode(previousSnapshot.nodes[nodeIndex]);
    if (protos.length !== priors.length) return undefined;
    for (let i = 0; i < protos.length; i++) {
      const proto = protos[i];
      if (proto.kind !== priors[i].kind) return undefined;
      const id = makeLevelRowId(path, proto.kind, proto.rowKey);
      const index = rowIndexById.get(id);
      if (index === undefined) {
        if (previous.tree?.parentById.has(id)) continue;
        return undefined;
      }
      const prior = rows[index];
      const tree = treeFactsOf(prior);
      const row = levelRowOf(
        tree && proto.kind === "data" ? { ...proto, tree } : proto,
        path,
      );
      if (!canReuseDisplayedRowObject(prior, row)) {
        replacements.push([index, row]);
      }
    }
  }
  if (replacements.length === 0) return { state: previous, rowIds: [] };
  const nextRows = [...rows];
  for (const [index, row] of replacements) nextRows[index] = row;
  return {
    state: {
      displayedRows: { rows: nextRows, rowIndexById },
      displayedRowSequence: previous.displayedRowSequence,
      tree: previous.tree,
    },
    rowIds: replacements.map(([, row]) => row.id),
  };
}

// Whether `a` and `b` hold the same value, by identity, under every key but
// `except`.
function sameExcept<T extends object>(a: T, b: T, except: keyof T): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof T)[]);
  for (const key of keys) {
    if (key !== except && a[key] !== b[key]) return false;
  }
  return true;
}

function deriveIdentifiedRows(input: DisplayedRowsInput): {
  rows: LevelRow[];
  tree: TreeStructure | null;
} {
  const { path, schema, sourceSnapshot, phantomRows } = input;
  const footerRows = sourceSnapshot.footerRows ?? EMPTY_FOOTERS;
  assertUniqueTreeNodeRowKeys(
    sourceSnapshot.nodes,
    `Displayed rows at path "${path}"`,
  );
  if (sourceSnapshot.grouping) {
    // The snapshot is the source's contract: a source may publish groups for
    // a tree level even without a group capability.
    if (schema.tree) {
      throw new Error(
        `Tree level at path "${path}" received a grouped snapshot: a level is either a tree or grouped.`,
      );
    }
    const grouped = withGroups({
      path,
      nodes: sourceSnapshot.nodes,
      grouping: sourceSnapshot.grouping,
      columns: schema.columns,
      phantoms: phantomRows,
      options: schema.options,
      expansion: input.viewState.expansion,
    });
    const identified = withRowIds(
      [...withFooters(grouped.rows, footerRows), ...grouped.trailingDrafts],
      path,
    );
    assertUniqueDisplayedRowIds(identified, `Displayed rows at path "${path}"`);
    return { rows: identified, tree: grouped.structure };
  }
  const dataRows = buildDataRows(sourceSnapshot.nodes, schema.options);
  if (schema.tree) {
    const tree = withTree({
      path,
      rows: dataRows,
      phantoms: phantomRows,
      options: schema.options,
      parentKeyField: schema.tree.parentKeyField,
      expansion: input.viewState.expansion,
      contextRowKeys: sourceSnapshot.treeContextRowKeys,
    });
    const identified = withRowIds(withFooters(tree.rows, footerRows), path);
    assertUniqueDisplayedRowIds(identified, `Displayed rows at path "${path}"`);
    return { rows: identified, tree: tree.structure };
  }
  const rowsWithFooters = withFooters(dataRows, footerRows);
  const rowsWithPhantoms = withPhantoms(
    rowsWithFooters,
    phantomRows,
    schema.options,
  );
  const identified = withRowIds(rowsWithPhantoms, path);
  assertUniqueDisplayedRowIds(identified, `Displayed rows at path "${path}"`);
  return { rows: identified, tree: null };
}

export function buildDisplayedRowSequence(
  rows: readonly LevelRow[],
): DisplayedRowSequence {
  return {
    rows: rows.map((row) => ({ id: row.id, kind: row.kind })),
  };
}

export function reuseDisplayedRowSequenceIfUnchanged(
  rows: readonly LevelRow[],
  previous?: DisplayedRowSequence,
): DisplayedRowSequence {
  if (!previous || previous.rows.length !== rows.length) {
    return buildDisplayedRowSequence(rows);
  }

  for (let i = 0; i < rows.length; i++) {
    const a = previous.rows[i];
    const b = rows[i];
    if (a.id !== b.id || a.kind !== b.kind) {
      return buildDisplayedRowSequence(rows);
    }
  }

  return previous;
}

// Context: the derivation pipeline rebuilds `LevelRow` objects per invalidation.
// Purpose: swap unchanged rows back to their previous object identities.
// Value: row subscribers wake only when that row's visible facts change.
function reuseUnchangedDisplayedRowObjects(
  rows: readonly LevelRow[],
  previous?: DisplayedRows,
): readonly LevelRow[] {
  if (!previous || previous.rows.length === 0) return rows;

  let changed = previous.rows.length !== rows.length;
  const next = rows.map((row, index) => {
    const prior = displayedRowById(previous, row.id);
    if (prior && canReuseDisplayedRowObject(prior, row)) {
      if (previous.rows[index] !== prior) changed = true;
      return prior;
    }
    changed = true;
    return row;
  });

  return changed ? next : previous.rows;
}

// Row object identity is the row-level subscription contract. A `GridRow`
// subscribed to one row should wake when that row's visible facts change, but
// not because a sibling moved, a phantom was appended, or the source emitted a
// fresh object graph with equal cell values. The checks here define "same
// visible row" for rendering purposes.
function canReuseDisplayedRowObject(
  previous: LevelRow,
  next: LevelRow,
): boolean {
  if (previous.id !== next.id) return false;
  if (previous.kind !== next.kind) return false;
  if (previous.rowSelectable !== next.rowSelectable) return false;
  // A group row has no source object: the source makes its group anew on
  // each read, so its facts decide.
  if (previous.kind === "group" || next.kind === "group") {
    if (previous.kind !== "group" || next.kind !== "group") return false;
    if (!groupRowFactsEqual(previous.group, next.group)) return false;
  } else if (previous.source !== next.source) {
    return false;
  }
  // A tree row wakes when its chevron, depth, position, or context flag
  // changes, and not when a sibling elsewhere in the tree does.
  if (!treeRowFactsEqual(treeFactsOf(previous), treeFactsOf(next))) {
    return false;
  }
  return (
    previous.columns === next.columns ||
    columnValuesEqual(previous.columns, next.columns)
  );
}

function columnValuesEqual(
  a: Readonly<Record<ColId, unknown>>,
  b: Readonly<Record<ColId, unknown>>,
): boolean {
  const aKeys = Object.keys(a) as ColId[];
  const bKeys = Object.keys(b) as ColId[];
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

// Context: `DisplayedRows` wraps rows with lookup maps for runtime callers.
// Purpose: reuse the wrapper when the ordered row object list is unchanged,
// and its index when the row sequence is (`sameOrder`): the same ids in the
// same places.
// Value: no-op invalidations keep stable maps and avoid waking broad readers,
// and the index's identity says what the sequence's does, that no row moved,
// came or left (the geometry skips its reorder scan on it).
function reuseDisplayedRowsSnapshotIfRowObjectsUnchanged(
  rows: readonly LevelRow[],
  previous: DisplayedRows | undefined,
  sameOrder: boolean,
): DisplayedRows {
  if (!previous) return buildDisplayed(rows);
  if (sameOrder) {
    for (let i = 0; i < rows.length; i++) {
      if (previous.rows[i] !== rows[i]) {
        return { rows, rowIndexById: previous.rowIndexById };
      }
    }
    return previous;
  }
  if (previous.rows.length !== rows.length) return buildDisplayed(rows);
  for (let i = 0; i < rows.length; i++) {
    if (previous.rows[i] !== rows[i]) return buildDisplayed(rows);
  }
  return previous;
}
