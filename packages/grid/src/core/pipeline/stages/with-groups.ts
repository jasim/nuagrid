import type { GridPath, RowId, RowKey } from "../../types/identity";
import { kindOfRowId, makeLevelRowId } from "../../types/identity";
import type {
  LevelOptions,
  PhantomRow,
  TreeNode,
  TreeRowFacts,
} from "../../types/level-row";
import { isEmptyCellValue } from "../../types/level-row";
import type { ColumnSchema } from "../../types/schema";
import type { TreeStructure } from "../../types/tree";
import {
  groupKeyOf,
  groupRowKey,
  type SnapshotGroup,
  type SnapshotGrouping,
} from "../../types/group";
import { isRowExpanded, type ExpansionView } from "../../types/expansion";
import type { ProtoRow } from "../types";
import { rowsOfNode } from "./build-data";

// A grouped level (`LevelSnapshot.grouping`) shows each of the source's groups
// as a group row above the rows it holds. The source has already decided the
// groups, their order, labels, counts and aggregates, and put each group's
// rows together in `nodes`. This stage only lays them out:
//
//   - a group row for each group, depth-first, its id made from the chain of
//     group keys from the top group down (`groupRowKey`), so the same group
//     keeps its id across refreshes, sorts, filters and edits;
//   - under each innermost group, its rows in the source's order, then the
//     drafts whose grouped values name that group;
//   - `TreeRowFacts` on every group, data and draft row: a grouped level is
//     shown as a tree whose inner rows are the group rows;
//   - the rows under a collapsed group omitted.
//
// A draft is placed in a group only when it has a value in a grouped column
// and every grouped value names an existing group (blank values name the
// blank group). Other drafts, such as the level's blank new-entry row, come
// back in `trailingDrafts`, to follow the footers as they do in a level that
// is not grouped. A row the groups do not list (a source bug) is shown at
// top level after the groups rather than dropped.

export type WithGroupsArgs = {
  readonly path: GridPath;
  readonly nodes: readonly TreeNode[];
  readonly grouping: SnapshotGrouping;
  readonly columns: readonly ColumnSchema[];
  readonly phantoms: readonly PhantomRow[];
  readonly options: LevelOptions;
  readonly expansion: ExpansionView;
};

export type WithGroupsResult = {
  /** Group rows and the rows inside groups, in display order. */
  readonly rows: ProtoRow[];
  /** Drafts that belong to no group, with top-level tree facts. */
  readonly trailingDrafts: ProtoRow[];
  /** Every row of the level, hidden ones included, with its group parent. */
  readonly structure: TreeStructure;
};

type Child = { readonly id: RowId; readonly rows: readonly ProtoRow[] };

export function withGroups(args: WithGroupsArgs): WithGroupsResult {
  const { path, expansion } = args;
  const rowsByKey = new Map<RowKey, ProtoRow[]>();
  for (const node of args.nodes) rowsByKey.set(node.rowKey, rowsOfNode(node));

  // The columns the level is grouped by, outermost first.
  const groupColumns = args.grouping.by.map((colId) => {
    const column = args.columns.find((candidate) => candidate.id === colId);
    if (!column) {
      throw new Error(
        `Grouped level at path "${path}": group column "${colId}" is not a column of the level.`,
      );
    }
    return column;
  });

  // Drafts by the group they name.
  const draftsByGroup = new Map<RowKey, PhantomRow[]>();
  const loose: PhantomRow[] = [];
  if (args.options.allowPhantoms) {
    for (const draft of args.phantoms) {
      const values = groupColumns.map((column) => draft.columns[column.id]);
      if (values.length === 0 || values.every(isEmptyCellValue)) {
        loose.push(draft);
        continue;
      }
      const key = groupRowKey(
        groupColumns.map((column, i) => groupKeyOf(column, values[i])),
      );
      const list = draftsByGroup.get(key);
      if (list) list.push(draft);
      else draftsByGroup.set(key, [draft]);
    }
  }

  const rows: ProtoRow[] = [];
  const order: RowId[] = [];
  const parentById = new Map<RowId, RowId | null>();
  const childrenById = new Map<RowId, readonly RowId[]>();
  const placedRowKeys = new Set<RowKey>();
  const placedDraftGroups = new Set<RowKey>();

  // Records a row's place in the whole tree; `shown` says whether it is
  // displayed, that is, no group above it is collapsed.
  function record(id: RowId, parent: RowId | null, row: ProtoRow, shown: boolean) {
    order.push(id);
    parentById.set(id, parent);
    if (shown) rows.push(row);
  }

  function leafChildren(group: SnapshotGroup, groupKey: RowKey): Child[] {
    const children: Child[] = [];
    for (const rowKey of group.rowKeys ?? []) {
      const protos = rowsByKey.get(rowKey);
      if (!protos || placedRowKeys.has(rowKey)) continue;
      placedRowKeys.add(rowKey);
      children.push({ id: makeLevelRowId(path, protos[0].kind, rowKey), rows: protos });
    }
    const drafts = draftsByGroup.get(groupKey);
    if (drafts) {
      placedDraftGroups.add(groupKey);
      for (const draft of drafts) {
        children.push({
          id: makeLevelRowId(path, "phantom", draft.rowKey),
          rows: [draftRow(draft)],
        });
      }
    }
    return children;
  }

  function placeRows(
    children: readonly Child[],
    parent: RowId | null,
    depth: number,
    shown: boolean,
  ): void {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const facts: TreeRowFacts = {
        depth,
        parentId: parent,
        childCount: 0,
        expanded: false,
        positionInSet: i + 1,
        setSize: children.length,
        context: false,
      };
      // A data row's rollup follows it, and shares its parent.
      for (let r = 0; r < child.rows.length; r++) {
        const row = child.rows[r];
        const id =
          r === 0 ? child.id : makeLevelRowId(path, row.kind, row.rowKey);
        record(id, parent, r === 0 ? withTreeFacts(row, facts) : row, shown);
      }
    }
  }

  function placeGroups(
    groups: readonly SnapshotGroup[],
    chain: readonly unknown[],
    parent: RowId | null,
    depth: number,
    shown: boolean,
  ): RowId[] {
    const ids: RowId[] = [];
    if (groups.length > 0 && depth >= groupColumns.length) {
      throw new Error(
        `Grouped level at path "${path}": groups nest deeper than the ${groupColumns.length} grouped column(s).`,
      );
    }
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      const keys = [...chain, group.key];
      const rowKey = groupRowKey(keys);
      const id = makeLevelRowId(path, "group", rowKey);
      ids.push(id);
      const leaf = group.groups === undefined;
      const children = leaf ? leafChildren(group, rowKey) : null;
      const childCount = leaf ? children!.length : group.groups!.length;
      const expanded = childCount > 0 && isRowExpanded(expansion, id);
      record(
        id,
        parent,
        {
          kind: "group",
          rowKey,
          columns: group.aggregates,
          group: {
            colId: groupColumns[depth].id,
            key: group.key,
            label: group.label,
            count: group.count,
          },
          tree: {
            depth,
            parentId: parent,
            childCount,
            expanded,
            positionInSet: i + 1,
            setSize: groups.length,
            context: false,
          },
        },
        shown,
      );
      if (leaf) {
        placeRows(children!, id, depth + 1, shown && expanded);
        childrenById.set(
          id,
          children!.map((child) => child.id),
        );
      } else {
        childrenById.set(
          id,
          placeGroups(group.groups!, keys, id, depth + 1, shown && expanded),
        );
      }
    }
    return ids;
  }

  placeGroups(args.grouping.groups, [], null, 0, true);

  // Rows no group listed, and drafts that name no group, at top level.
  const unlisted: Child[] = [];
  for (const node of args.nodes) {
    if (placedRowKeys.has(node.rowKey)) continue;
    const protos = rowsByKey.get(node.rowKey)!;
    unlisted.push({
      id: makeLevelRowId(path, protos[0].kind, node.rowKey),
      rows: protos,
    });
  }
  placeRows(unlisted, null, 0, true);

  for (const [groupKey, drafts] of draftsByGroup) {
    if (!placedDraftGroups.has(groupKey)) loose.push(...drafts);
  }
  const looseIds = new Set(loose.map((draft) => draft.rowKey));
  const trailing = args.phantoms.filter((draft) => looseIds.has(draft.rowKey));
  const trailingDrafts: ProtoRow[] = [];
  for (let i = 0; i < trailing.length; i++) {
    const draft = trailing[i];
    const id = makeLevelRowId(path, "phantom", draft.rowKey);
    order.push(id);
    parentById.set(id, null);
    trailingDrafts.push(
      withTreeFacts(draftRow(draft), {
        depth: 0,
        parentId: null,
        childCount: 0,
        expanded: false,
        positionInSet: i + 1,
        setSize: trailing.length,
        context: false,
      }),
    );
  }

  return {
    rows,
    trailingDrafts,
    structure: { order, parentById, childrenById, loopRowIds: [] },
  };
}

function draftRow(draft: PhantomRow): ProtoRow {
  return {
    kind: "phantom",
    rowKey: draft.rowKey,
    columns: draft.columns,
    source: draft,
  };
}

// Only data and draft rows carry tree facts; a rollup or bracket row a node
// becomes is left as it is.
function withTreeFacts(row: ProtoRow, tree: TreeRowFacts): ProtoRow {
  if (row.kind === "data") return { ...row, tree };
  if (row.kind === "phantom") return { ...row, tree };
  return row;
}

/**
 * The data rows inside a group of a grouped level's tree, in display order,
 * hidden ones included.
 */
export function dataRowsInGroup(
  structure: TreeStructure,
  groupRowId: RowId,
): RowId[] {
  const out: RowId[] = [];
  const stack = [...(structure.childrenById.get(groupRowId) ?? [])].reverse();
  while (stack.length > 0) {
    const id = stack.pop()!;
    const children = structure.childrenById.get(id);
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    } else if (kindOfRowId(id) === "data") {
      out.push(id);
    }
  }
  return out;
}
