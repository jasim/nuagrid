// Names of the host actions (lib/host.ts, and lib/async-actions.ts's
// `host:rewrite-pending`) and what each can do, in a module with no
// imports, so rule files can recognise a host action without registering
// the actions. Also which row kinds take cell writes (`ROW_KIND_WRITES`),
// shared by the host expectations and the editing rules.

/**
 * Whether a row of each kind takes cell writes, per kind as the grid's
 * capability table gives it (`capabilitiesFor(kind).writeTo`,
 * packages/grid/src/core/types/capabilities.ts; `writeCell` routes through
 * it, runtime/mutations.ts `routeWrite`): a data row writes to the source, a
 * draft to its own insert; rollup, opening, closing, subtotal, footer and
 * group rows have nowhere to write, so no editor opens on them and
 * `writeCell` throws. Written out here, not read from the grid, so a grid
 * that let one of them take a write fails the rules that use it.
 */
export const ROW_KIND_WRITES: Readonly<Record<string, boolean>> = {
  data: true,
  phantom: true,
  rollup: false,
  opening: false,
  closing: false,
  subtotal: false,
  footer: false,
  group: false,
};

/** Every host action's name starts with this. */
export const HOST_PREFIX = "host:";

/** `host:write(role, col, variant)`: a host cell write. */
export const HOST_WRITE = "host:write";
/** `host:refetch(role)`: a host refetch of a level. */
export const HOST_REFETCH = "host:refetch";
/** `host:collapse(role)` and `host:expand(role)`: a host expansion command on one row. */
export const HOST_COLLAPSE = "host:collapse";
export const HOST_EXPAND = "host:expand";
/** `host:expansion-all(method)`: `expandAll` or `collapseAll` on the root. */
export const HOST_EXPANSION_ALL = "host:expansion-all";
/** `host:remove-row(role)`: `rowOperations.remove` through the level's `removeRow`. */
export const HOST_REMOVE_ROW = "host:remove-row";

export function isHostAction(name: string): boolean {
  return name.indexOf(HOST_PREFIX) === 0;
}

/**
 * Every host action, by name, and whether it can write a cell: the cell and
 * draft writes and commits, and every action that can commit an open
 * editor, which writes its cell (a cursor move off it, a focus that blurs
 * it, a collapse that hides its row, collapse-all, a refetch that moves its
 * row off display). The host actions are defined under these names only
 * (`hostAction`, lib/host.ts), so a new or renamed one must be classified
 * here before it compiles.
 */
export const HOST_ACTIONS = {
  "host:write": { writes: true },
  "host:draft-set": { writes: true },
  "host:draft-commit": { writes: true },
  "host:rewrite-pending": { writes: true },
  "host:cursor": { writes: true },
  "host:focus-row": { writes: true },
  "host:focus": { writes: true },
  "host:clear-cursor": { writes: true },
  "host:collapse": { writes: true },
  "host:expansion-all": { writes: true },
  "host:refetch": { writes: true },
  /** Shows rows, hides none. */
  "host:expand": { writes: false },
  /** Adds a draft, commits nothing. */
  "host:draft-add": { writes: false },
  /** Cancels an edit on the row it removes, writes no cell. */
  "host:remove-row": { writes: false },
} as const;

export type HostActionName = keyof typeof HOST_ACTIONS;

/** Whether `name` is a host action that can write a cell (`HOST_ACTIONS`). */
export function isWritingHostAction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(HOST_ACTIONS, name) && HOST_ACTIONS[name as HostActionName].writes;
}

/** Host actions that expand or collapse rows (treated as tree gestures). */
export function isHostExpansion(name: string): boolean {
  return name === HOST_COLLAPSE || name === HOST_EXPAND || name === HOST_EXPANSION_ALL;
}
