import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  restGridDataSource,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  type GridSchema,
  type SortDescriptor,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, currency, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "deals",
  levels: {
    deals: {
      name: "deals",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "account", name: "Account", edit: "none" }),
        text({ id: "owner", name: "Owner", edit: "none" }),
        text({ id: "stage", name: "Stage", edit: "none" }),
        currency({ id: "value", name: "Value", edit: "none" }),
      ],
    },
  },
};

// --- A stand-in for your API: it sorts, the browser only renders. ---------
type Deal = { account: string; owner: string; stage: string; value: number };
const deals: Deal[] = [
  { account: "Northwind Cafe", owner: "Ana", stage: "Proposal", value: 12400 },
  { account: "Harbor Books", owner: "Lee", stage: "Won", value: 4800 },
  { account: "Atlas Gym", owner: "Sam", stage: "Discovery", value: 31000 },
  { account: "Lumen Studio", owner: "Ana", stage: "Negotiation", value: 9600 },
  { account: "Pine & Co", owner: "Lee", stage: "Proposal", value: 21750 },
];

async function listDeals(sort: readonly SortDescriptor[] | undefined) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  const [by] = sort ?? [];
  if (!by) return deals;
  const key = by.colId as keyof Deal;
  const sign = by.direction === "asc" ? 1 : -1;
  return [...deals].sort((a, b) =>
    a[key] > b[key] ? sign : a[key] < b[key] ? -sign : 0,
  );
}
// ---------------------------------------------------------------------------

const toNode = (deal: Deal): TreeNode => ({
  rowKey: deal.account,
  levelName: "deals",
  columns: deal,
});

const readOnly = async () => {
  throw new Error("This list is read-only.");
};

// #region excerpt
const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      deals: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        // A header click changes the query's sort. The source refetches
        // with it and renders the rows in the order the server returns.
        fetchPage: async ({ sort }) => ({
          nodes: (await listDeals(sort)).map(toNode),
        }),
        // REST write handlers are all or none.
        patchCell: readOnly,
        insertNode: readOnly,
        removeNode: readOnly,
      }),
    },
  });
  // #endregion

const presetChrome = columnPreset.chrome();

export default function ServerSort() {
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
