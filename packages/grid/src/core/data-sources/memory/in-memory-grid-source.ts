// In-memory `GridDataSource`. The host hands a single nested-children blob
// (`tree`) plus per-level opts; we wrap each parent's `children[childLevelName]`
// slice in a fresh `inMemoryLevelSource` on demand.
//
// `levels` is static opts per level, not a factory of `(ancestors) => opts`
// like `restGridDataSource`. REST needs the factory because parent IDs bake
// into URLs (`/orders/${orderId}/lines`); in-memory locates a child slice by
// tree walk, so nothing in a level's config varies per parent. Hosts that
// genuinely need per-parent in-memory variation write a custom `GridDataSource`.
//
// Lifecycle: the runtime owns caching, each returned level source, and the
// double-resolve guard (see `GridDataSource` contract). Disposing the grid
// source never disposes level sources.
//
// Every level's rows live in one tree, kept here: the root rows, and under
// each row its child levels' rows in its `children`. A level source is a view
// of the rows at its path: it reads them from the tree and writes them into
// it. So every edit, insert, removal and bulk replacement, at any depth, is
// in the tree, and a level source resolved again for a path, after the
// runtime released the one before, starts from the rows as last written.
// Removing a row removes its child levels' rows with it, and a row inserted
// again starts from its own `children`. The input `tree` is seed data only.
//
// Each level is an in-memory adapter level (`inMemoryLevelAdapter`) over
// the rows at its path, and the grid reads them all through one kernel
// (`../../sync`). A write is answered at once, and the levels it reaches
// fetch again at once (the refresh delay is 0). A bulk replacement
// (`replaceNodes`) is the rows changing outside the grid: every open level
// whose rows it changed fetches again.

import { childPath, decomposePath, rootPath } from "../../types/identity";
import type { GridPath, PathEdge, RowKey } from "../../types/identity";
import type { FooterRow, TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import {
  inMemoryLevelAdapter,
  type InMemoryAdapterLevel,
  type InMemoryLevelSourceOpts,
  type InMemoryRows,
} from "./in-memory-level-source";
import { syncGridDataSource } from "../../sync/level";
import {
  createStructuralSnapshotCache,
  snapshotTreeNodes,
} from "../immutable-snapshot";
import { patchNodes } from "../nodes-change";
import type { GridAdapter, GridDataSource } from "../types";
import type { InMemoryLevelSource } from "./in-memory-level-source";
import type { TreeMatchContext } from "../query-shaping";

export type InMemoryLevelOpts<F = unknown> = Omit<
  InMemoryLevelSourceOpts<F>,
  "initialNodes" | "columns" | "options" | "tree"
> & {
  readonly?: boolean;
  // For a tree level (`LevelSchema.tree`): what a client filter keeps
  // besides matches. Default "ancestors-and-descendants".
  treeMatchContext?: TreeMatchContext;
};

export type InMemoryGridDataSourceOpts<F = unknown> = {
  schema: GridSchema;
  tree: readonly TreeNode[];
  levels: { [levelName: string]: InMemoryLevelOpts<F> };
};

// The in-memory adapter over the tree, with the bulk replacement of a
// level's rows. `inMemoryGridDataSource` is the kernel over it; a wrapper
// that delays or records the adapter's answers wraps this.
export type InMemoryGridAdapter = GridAdapter & {
  readonly rootPath: GridPath;
  readonly replaceNodes: (path: GridPath, nodes: readonly TreeNode[]) => void;
};

export function inMemoryGridDataSource<F = unknown>(
  opts: InMemoryGridDataSourceOpts<F>,
): GridDataSource {
  return inMemoryGridDataSourceOver(inMemoryGridAdapter(opts), opts.schema);
}

// The kernel over an in-memory adapter, or a wrapper of one. Each level
// source it builds has `replaceNodes`.
export function inMemoryGridDataSourceOver(
  adapter: InMemoryGridAdapter,
  schema: GridSchema,
  opts: { readonly onObserverError?: (error: unknown) => void } = {},
): GridDataSource {
  const data = syncGridDataSource(adapter, {
    ...opts,
    extendLevel(path, source): InMemoryLevelSource {
      return Object.assign(source, {
        replaceNodes(nodes: readonly TreeNode[]) {
          adapter.replaceNodes(path, nodes);
        },
      });
    },
  });
  return {
    rootSource: data.rootSource,
    resolveChild(parentPath, parentRowKey, childLevelName) {
      const decomposition = decomposePath(parentPath);
      if (decomposition.rootLevelName !== schema.rootLevel) {
        throw new Error(
          `inMemoryGridDataSource: parentPath '${parentPath}' root segment '${decomposition.rootLevelName}' does not match schema.rootLevel '${schema.rootLevel}'`,
        );
      }
      return data.resolveChild(parentPath, parentRowKey, childLevelName);
    },
    canHaveChildRows: data.canHaveChildRows,
    hasUnsavedWork: data.hasUnsavedWork!,
    onWrite: data.onWrite!,
    onRename: data.onRename!,
    dispose: data.dispose,
  };
}

export function inMemoryGridAdapter<F = unknown>(
  opts: InMemoryGridDataSourceOpts<F>,
): InMemoryGridAdapter {
  const { schema, tree, levels } = opts;

  if (!schema.levels[schema.rootLevel]) {
    throw new Error(
      `inMemoryGridDataSource: schema.rootLevel '${schema.rootLevel}' not found in schema.levels (available: ${Object.keys(schema.levels).join(", ") || "<none>"})`,
    );
  }

  const root = rootPath(schema.rootLevel);

  // The tree: the root level's rows, holding every child level's rows.
  let rootRows: readonly TreeNode[] = snapshotTreeNodes(
    tree,
    createStructuralSnapshotCache(),
  );

  // The rows of the level at the end of `edges`, or none when a row on the
  // way is gone.
  function rowsAt(edges: readonly PathEdge[]): readonly TreeNode[] {
    let nodes = rootRows;
    for (const edge of edges) {
      const parent = nodes.find((node) => node.rowKey === edge.rowKey);
      if (!parent) return NO_ROWS;
      nodes = childRowsOf(parent, edge.levelName);
    }
    return nodes;
  }

  // Replaces the rows at the end of `edges` with `next`, copying each row on
  // the way down. Only the row on the path changes at each depth, and only
  // in its child rows.
  function setRowsAt(
    path: GridPath,
    edges: readonly PathEdge[],
    next: readonly TreeNode[],
  ): void {
    function under(
      nodes: readonly TreeNode[],
      depth: number,
    ): readonly TreeNode[] {
      if (depth === edges.length) return next;
      const edge = edges[depth];
      const idx = nodes.findIndex((node) => node.rowKey === edge.rowKey);
      if (idx < 0) {
        throw new Error(
          `inMemoryGridDataSource: no row '${edge.rowKey}' holds the rows of '${path}'`,
        );
      }
      const node = nodes[idx];
      return patchNodes(
        nodes,
        [idx],
        () =>
          Object.freeze({
            ...node,
            children: Object.freeze({
              ...node.children,
              [edge.levelName]: under(
                childRowsOf(node, edge.levelName),
                depth + 1,
              ),
            }),
          }),
        [],
      ).nodes;
    }
    rootRows = under(rootRows, 0);
  }

  function rowsOfPath(path: GridPath): InMemoryRows {
    const { edges } = decomposePath(path);
    return {
      get: () => rowsAt(edges),
      set: (next) => setRowsAt(path, edges, next),
    };
  }

  // The adapter levels built, each with the rows it last answered from, so a
  // bulk replacement can tell which levels it changed.
  const built = new Map<GridPath, { adapter: InMemoryAdapterLevel; edges: readonly PathEdge[]; seen: readonly TreeNode[] }>();
  let notify: ((path: GridPath) => void) | null = null;

  function levelAt(path: GridPath): InMemoryAdapterLevel {
    const { edges, rootLevelName } = decomposePath(path);
    const levelName = edges.at(-1)?.levelName ?? rootLevelName;
    const levelSchema = schema.levels[levelName];
    if (!levelSchema) {
      throw new Error(
        `inMemoryGridDataSource: schema.levels has no entry for level '${levelName}'`,
      );
    }
    const levelOpts = levels[levelName];
    if (!levelOpts) {
      throw new Error(
        `inMemoryGridDataSource: opts.levels has no entry for level '${levelName}'`,
      );
    }
    const {
      readonly: readonlySource,
      treeMatchContext,
      ...sourceOpts
    } = levelOpts;
    const last = edges.at(-1);
    const parentRows = last ? rowsAt(edges.slice(0, -1)) : null;
    const parent = last ? parentRows!.find((node) => node.rowKey === last.rowKey) : undefined;
    const footerRows = parent ? childFooterRows(parent, levelName) : levelOpts.footerRows;
    const args = {
      columns: levelSchema.columns,
      ...sourceOpts,
      label: `${levelOpts.label ?? "inMemoryGridDataSource"} level "${levelName}"`,
      footerRows,
      ...(levelSchema.tree
        ? {
            tree: {
              parentKeyField: levelSchema.tree.parentKeyField,
              ...(treeMatchContext ? { matchContext: treeMatchContext } : {}),
            },
          }
        : {}),
    };
    const adapter = inMemoryLevelAdapter<F>(rowsOfPath(path), args, readonlySource === true);
    built.set(path, { adapter, edges, seen: rowsAt(edges) });
    return adapter;
  }

  // After a bulk replacement, every built level whose rows changed fetches.
  function replaced(): void {
    for (const [path, b] of built) {
      const now = rowsAt(b.edges);
      if (now === b.seen) continue;
      b.seen = now;
      notify?.(path);
    }
  }

  // The child footer rows of the child level `childLevelName` of `node`, or
  // else the level's configured ones.
  function childFooterRows(
    node: TreeNode,
    childLevelName: string,
  ): readonly FooterRow[] | undefined {
    return (
      node.childFooterRows?.[childLevelName] ??
      levels[childLevelName]?.footerRows
    );
  }

  return {
    rootPath: root,
    level(path) {
      const { edges } = decomposePath(path);
      if (edges.length > 0) {
        const parentRows = rowsAt(edges.slice(0, -1));
        const last = edges.at(-1)!;
        const parentLevelName = edges.at(-2)?.levelName ?? schema.rootLevel;
        findByRowKey(parentRows, last.rowKey, parentLevelName, schema);
      }
      return levelAt(path).level;
    },
    // A child level shows its slice, and a writable one can gain a first row.
    canHaveChildRows(_parentPath, node, childLevelName) {
      return (
        childRowsOf(node, childLevelName).length > 0 ||
        (childFooterRows(node, childLevelName)?.length ?? 0) > 0 ||
        levels[childLevelName]?.readonly !== true
      );
    },
    refreshDelay: 0,
    onRowsChanged(fn) {
      notify = fn;
      return () => {
        notify = null;
      };
    },
    replaceNodes(path, nodes) {
      const b = built.get(path);
      if (!b) throw new Error(`inMemoryGridDataSource: no level at "${path}" to replace the rows of`);
      b.adapter.replaceNodes(nodes);
      replaced();
    },
    dispose() {
      built.clear();
    },
  };
}

function findByRowKey(
  arr: readonly TreeNode[],
  rowKey: RowKey,
  levelName: string,
  schema: GridSchema,
): TreeNode {
  const levelSchema = schema.levels[levelName];
  if (!levelSchema) {
    throw new Error(
      `inMemoryGridDataSource: schema.levels has no entry for level '${levelName}'`,
    );
  }
  for (const node of arr) {
    if (node.rowKey === rowKey) return node;
  }
  throw new Error(
    `inMemoryGridDataSource: no node with rowKey '${rowKey}' in level '${levelName}'`,
  );
}

const NO_ROWS: readonly TreeNode[] = Object.freeze([]);

// A row's `children` may hold a child level's rows as one node rather than an
// array. The array made for it is kept per row, so the level's rows keep
// their identity while the row does.
const singleChildRows = new WeakMap<
  TreeNode,
  Map<string, readonly TreeNode[]>
>();

function childRowsOf(node: TreeNode, levelName: string): readonly TreeNode[] {
  const children = node.children?.[levelName];
  if (children === undefined) return NO_ROWS;
  if (Array.isArray(children)) return children;
  let byLevel = singleChildRows.get(node);
  if (!byLevel) {
    byLevel = new Map();
    singleChildRows.set(node, byLevel);
  }
  let rows = byLevel.get(levelName);
  if (!rows) {
    rows = Object.freeze([children as TreeNode]);
    byLevel.set(levelName, rows);
  }
  return rows;
}
