// `columns=extended`: the lookup columns the default column set lacks, from
// ../shared/extended-columns.json (the specs read the same file).
//
// - `owner`, a foreign-key column: numeric ids, and a search lookup that
//   answers after a delay, as a server would, so a paste can meet entries
//   its search has not loaded yet (owner question 23). Its value lookup
//   (the labels cells show) knows every entry at once.
// - `status`, a static lookup column: string values, every entry known at
//   once.
//
// Each has disabled entries and one label two entries share. Lookups are
// created per runtime, so a remount starts with empty caches. Rows get their
// values from a hash of the row key: no draw from the record stream, so the
// base columns hold the same values with or without the extension.

import type { ColumnSchema, TreeNode } from "@nuagrid/grid";
import { foreignKey, lookupValue, type PresetCellRenderProps } from "@nuagrid/grid/column-preset";
import {
  CachedSearchLookup,
  StaticSearchLookup,
  StaticValueLookup,
  lookupEntryContainsText,
  type LookupEntry,
  type LookupValue,
  type ValueLookup,
} from "@nuagrid/grid/lookup";
import extendedJson from "../shared/extended-columns.json";
import type { Dataset } from "./dataset";
import type { RenderRecorders } from "./schema";

type Entry = LookupEntry<LookupValue>;

const OWNER: readonly Entry[] = extendedJson.entries.owner;
const STATUS: readonly Entry[] = extendedJson.entries.status;

export type ExtendedColumns = {
  /** The columns to append to every level, in the order of the JSON file. */
  readonly columns: readonly ColumnSchema[];
  /** Per column id, the value lookup whose labels the cells show. */
  readonly valueLookups: ReadonlyArray<{ colId: string; valueLookup: ValueLookup }>;
};

declare global {
  interface Window {
    /** True once the owner search has loaded every owner (`columns=extended`). */
    __nuagridFixtureOwnersLoaded?: () => boolean;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildExtendedColumns(latency: number, state: RenderRecorders): ExtendedColumns {
  const delay = latency > 0 ? latency : extendedJson.lookupLatency;
  // Labels are known at once: a label that loaded a step after the rows
  // would rewrite every foreign-key cell with no input, which the rendering
  // rules (performance.ts) rightly count as writes no action explains.
  const ownerValues = new StaticValueLookup<LookupValue>(OWNER);
  const ownerSearch = new CachedSearchLookup<LookupValue>({
    loadEntriesForSearch: async ({ searchText, limit }) => {
      await wait(delay);
      const text = (searchText ?? "").trim();
      const found = text === "" ? OWNER : OWNER.filter((e) => lookupEntryContainsText(e, text, []));
      return { entries: found.slice(0, limit ?? found.length) };
    },
    // Keep every search, so the warm-up below is never evicted.
    maxCachedSearches: 100_000,
  });
  // Load every owner once, as an app would on opening the page: until it
  // answers, a pasted owner name may match nothing (owner question 23);
  // after, every enabled, unshared name matches. The specs read
  // `window.__nuagridFixtureOwnersLoaded` to tell the two apart.
  const warm = { done: false };
  window.__nuagridFixtureOwnersLoaded = () => warm.done;
  void ownerSearch.loadSearchResults({}).then(() => {
    warm.done = true;
  });
  const statusValues = new StaticValueLookup<LookupValue>(STATUS);
  const statusSearch = new StaticSearchLookup<LookupValue>(STATUS);

  const renderCell = (props: PresetCellRenderProps) => {
    state.recordCellRender(props.row.id, props.column.id);
    return props.defaultContent;
  };
  const columns = extendedJson.columns.map((spec): ColumnSchema => {
    const base = { id: spec.id, name: spec.name, edit: "default" as const, renderCell };
    if (spec.id === "owner") return foreignKey({ ...base, valueLookup: ownerValues, searchLookup: ownerSearch });
    if (spec.id === "status") return lookupValue({ ...base, valueLookup: statusValues, searchLookup: statusSearch });
    throw new Error(`fixture: unknown extended column ${spec.id}`);
  });
  return {
    columns,
    valueLookups: [
      { colId: "owner", valueLookup: ownerValues },
      { colId: "status", valueLookup: statusValues },
    ],
  };
}

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** One of the entries' values, or null (one slot in `entries.length + 1`). */
function pick(entries: readonly Entry[], key: string): LookupValue | null {
  const n = hash(key) % (entries.length + 1);
  return n === entries.length ? null : entries[n]!.value;
}

function extendNode(node: TreeNode): TreeNode {
  const children = node.children
    ? Object.fromEntries(
        Object.entries(node.children).map(([name, value]) => [
          name,
          Array.isArray(value) ? value.map(extendNode) : extendNode(value as TreeNode),
        ]),
      )
    : undefined;
  // Opening, subtotal and closing rows keep only their own columns.
  if (node.kind !== undefined) return children ? { ...node, children } : node;
  return {
    ...node,
    columns: {
      ...node.columns,
      owner: pick(OWNER, "owner:" + node.rowKey),
      status: pick(STATUS, "status:" + node.rowKey),
    },
    ...(children ? { children } : {}),
  };
}

export function withExtendedValues(dataset: Dataset): Dataset {
  return { ...dataset, nodes: dataset.nodes.map(extendNode) };
}
