import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  withTreeColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, select, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      childLevels: [],
      // #region excerpt
      // Accounts point at their parent through parent_id. The grid shows them
      // as one indented list under one header.
      tree: { parentKeyField: "parent_id" },
      options: {},
      columns: [
        withTreeColumn(text({ id: "name", name: "Account", edit: "default" })),
        // #elide
        text({ id: "code", name: "Code", edit: "none" }),
        select({
          id: "type",
          name: "Type",
          options: ["Asset", "Liability", "Income", "Expense"],
        }),
        // #endelide
      ],
      // #endregion
    },
  },
};

const accounts = [
  ["1000", null, "Assets", "Asset"],
  ["1100", "1000", "Cash", "Asset"],
  ["1110", "1100", "Operating account", "Asset"],
  ["1120", "1100", "Savings account", "Asset"],
  ["1200", "1000", "Accounts receivable", "Asset"],
  ["2000", null, "Liabilities", "Liability"],
  ["2100", "2000", "Credit card", "Liability"],
  ["2200", "2000", "Sales tax payable", "Liability"],
  ["2210", "2200", "State sales tax", "Liability"],
  ["4000", null, "Income", "Income"],
  ["4100", "4000", "Consulting", "Income"],
  ["6000", null, "Expenses", "Expense"],
  ["6100", "6000", "Rent", "Expense"],
  ["6200", "6000", "Software", "Expense"],
  ["6300", "6000", "Taxes and licenses", "Expense"],
] as const;

// A flat list. The grid builds the hierarchy from parent_id.
const tree: TreeNode[] = accounts.map(([code, parent_id, name, type]) => ({
  rowKey: code,
  levelName: "accounts",
  columns: { code, parent_id, name, type },
}));

const presetChrome = columnPreset.chrome();

export default function ChartOfAccounts() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            accounts: {
              sortMode: "client",
              paginationMode: "none",
              // #region excerpt
              // The source filters the rows. Each match keeps its ancestors,
              // which render as context rows.
              filterMode: "client",
              treeMatchContext: "ancestors",
              compileFilter: (search) => {
                const needle = search?.trim().toLowerCase();
                if (!needle) return undefined;
                return (columns) =>
                  String(columns.name).toLowerCase().includes(needle);
              },
              // #endregion
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="catalog-demo-toolbar">
        <input
          type="search"
          placeholder="Find an account, e.g. tax"
          aria-label="Find an account"
          onChange={(event) =>
            void runtime.root.data.query?.filter?.set(event.target.value)
          }
        />
        {/* #region excerpt */}
        <button type="button" onClick={() => runtime.root.tree?.collapseAll()}>
          Collapse all
        </button>
        <button type="button" onClick={() => runtime.root.tree?.expandAll()}>
          Expand all
        </button>
        {/* #endregion */}
      </div>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
