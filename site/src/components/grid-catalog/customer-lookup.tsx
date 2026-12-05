import { useEffect } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
  foreignKey,
  identifier,
} from "@nuagrid/grid/column-preset";
import {
  CachedSearchLookup,
  CachedValueLookup,
  startLoadingValueLookupEntriesForGridRows,
  type LookupEntry,
} from "@nuagrid/grid/lookup";

// --- A stand-in for your customers API. ------------------------------------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Customer = { id: string; name: string; city: string };
const customers: Customer[] = [
  { id: "cus_101", name: "Northwind Cafe", city: "Portland" },
  { id: "cus_102", name: "Harbor Books", city: "Seattle" },
  { id: "cus_103", name: "Lumen Studio", city: "Oakland" },
  { id: "cus_104", name: "Fernwood Bakery", city: "Portland" },
  { id: "cus_105", name: "Atlas Climbing Gym", city: "Denver" },
  { id: "cus_106", name: "Northgate Dental", city: "Seattle" },
];
const toEntry = (c: Customer): LookupEntry<string> => ({
  value: c.id,
  label: c.name,
  description: c.city,
});
// ---------------------------------------------------------------------------

// #region excerpt
// Labels for the ids already in the rows, loaded in one batch and cached.
const customerLabels = new CachedValueLookup<string>({
  loadEntriesForValues: async (ids) => {
    await wait(300);
    return customers.filter((c) => ids.includes(c.id)).map(toEntry);
  },
});

// Server-side search for the editor. Results are cached per search text.
const customerSearch = new CachedSearchLookup<string>({
  loadEntriesForSearch: async ({ searchText, limit }) => {
    await wait(350);
    const needle = searchText.toLowerCase();
    return {
      entries: customers
        .filter((c) => `${c.name} ${c.city}`.toLowerCase().includes(needle))
        .slice(0, limit)
        .map(toEntry),
    };
  },
});
// #endregion

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "number", name: "Order" }),
        // #region excerpt
        // Stores the customer id, shows the name, searches by name or city.
        foreignKey({
          id: "customer_id",
          name: "Customer",
          edit: "default",
          valueLookup: customerLabels,
          searchLookup: customerSearch,
          // #elide
          renderEntry: ({ entry, surface, defaultContent }) =>
            surface === "option" ? (
              <span>
                {defaultContent}
                <span style={{ color: "var(--muted)", marginLeft: 8 }}>
                  {entry.description}
                </span>
              </span>
            ) : (
              defaultContent
            ),
            // #endelide
        }),
        // #endregion
        currency({ id: "total", name: "Total", edit: "none" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["SO-1001", "cus_101", 337],
  ["SO-1002", "cus_102", 64.9],
  ["SO-1003", null, 367],
].map(([number, customer_id, total]) => ({
  rowKey: String(number),
  levelName: "orders",
  columns: { number, customer_id, total },
}));

const presetChrome = columnPreset.chrome();

export default function CustomerLookup() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            orders: {
              sortMode: "none",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      }),
    [],
  );

  // #region excerpt
  // Ask the label cache for every customer id the loaded rows contain,
  // again whenever rows change.
  useEffect(() => {
    if (!runtime) return;
    return startLoadingValueLookupEntriesForGridRows({
      runtime,
      lookupColumnsForGridPath: () => [
        { colId: "customer_id", valueLookup: customerLabels },
      ],
    });
  }, [runtime]);
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridCopyContextMenu presentation="tabular">
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
