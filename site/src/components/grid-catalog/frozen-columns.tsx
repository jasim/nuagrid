import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  makeRowId,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, currency, select, text } from "@nuagrid/grid/column-preset";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const months = () =>
  MONTHS.map((m) =>
    currency({ id: m.toLowerCase(), name: m, edit: "default", width: { min: 104, max: 104 } }),
  );

// #region excerpt
// Each level freezes its own columns. A sales rep keeps two in place, and the
// accounts nested under a rep keep one, while the months scroll sideways.
const schema: GridSchema = {
  rootLevel: "reps",
  levels: {
    reps: {
      name: "reps",
      rowHeaderColumn: "none",
      childLevels: ["accounts"],
      frozenColumns: 2, // Sales rep and Region
      options: {},
      columns: [
        withRowExpansionColumn(
          text({ id: "rep", name: "Sales rep", edit: "none", width: { min: 170, max: 170 } }),
        ),
        text({ id: "region", name: "Region", edit: "none", width: { min: 100, max: 100 } }),
        // #elide
        ...months(),
        // #endelide
      ],
    },
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      childLevels: [],
      frozenColumns: 1, // Account
      options: {},
      columns: [
        text({ id: "account", name: "Account", edit: "none", width: { min: 180, max: 180 } }),
        // #elide
        select({
          id: "stage",
          name: "Stage",
          edit: "default",
          options: ["Renewal", "Expansion", "New"],
          width: { min: 120, max: 120 },
        }),
        ...months(),
        // #endelide
      ],
    },
  },
};
// #endregion

const REPS: [string, string, string[]][] = [
  ["Amara Okafor", "West", ["Northwind Cafe", "Lumen Studio", "Pacific Freight"]],
  ["Daniel Brandt", "Central", ["Harbor Books", "Cobalt Dental"]],
  ["Priya Natarajan", "East", ["Atlas Robotics", "Juniper Health", "Meridian Bank"]],
  ["Lucas Moreau", "West", ["Redwood Outfitters", "Kite Analytics"]],
  ["Hana Suzuki", "South", ["Bayou Brewing", "Summit Legal"]],
];
const STAGES = ["Renewal", "Expansion", "New"];

function monthly(seed: number, base: number, spread: number) {
  const columns: Record<string, unknown> = {};
  MONTHS.forEach((m, i) => {
    columns[m.toLowerCase()] = base + ((seed * 7919 + i * 3571) % spread);
  });
  return columns;
}

const tree: TreeNode[] = REPS.map(([rep, region, accounts], r) => ({
  rowKey: String(r + 1),
  levelName: "reps",
  columns: { rep, region, ...monthly(r, 18000, 24000) },
  children: {
    accounts: accounts.map((account, a) => ({
      rowKey: `${r + 1}-${a + 1}`,
      levelName: "accounts",
      columns: {
        account,
        stage: STAGES[(r + a) % STAGES.length],
        ...monthly(r * 10 + a + 3, 3000, 9000),
      },
    })),
  },
}));

const local = { sortMode: "client", filterMode: "none", paginationMode: "none" } as const;
const presetChrome = columnPreset.chrome();

export default function FrozenColumns() {
  const runtime = useGridRuntimeEffect(() => {
    const runtime = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: { reps: local, accounts: local },
      }),
    });
    // Open the first rep so the nested accounts grid shows on load.
    runtime.root.childLevels?.expand(makeRowId(runtime.root.path, "1"));
    return runtime;
  }, []);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div style={{ overflowX: "auto" }}>
        <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
      </div>
    </GridRuntimeProvider>
  );
}
