// Standalone landing specimen: a hierarchical operating budget rendered as one
// tree under one header (`tree: { parentKeyField: "parent_id" }`). Searching
// keeps matching rows' ancestor categories visible as muted context, and
// editing any leaf Actual cell rolls subtotals and variance all the way up the
// tree and into the footer row.
import { useState } from "react";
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
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
  text,
} from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
      options: {},
      columns: [
        withTreeColumn(
          text({ id: "name", name: "Account", edit: "none", width: { min: 220 } }),
        ),
        text({ id: "code", name: "Code", edit: "none", width: { min: 72, max: 86 } }),
        text({ id: "owner", name: "Owner", edit: "default", width: { min: 112, max: 132 } }),
        currency({ id: "budget", name: "Q4 budget", edit: "default", width: { min: 108, max: 124 } }),
        currency({ id: "actual", name: "Q4 actual", edit: "default", width: { min: 108, max: 124 } }),
        currency({
          id: "variance",
          name: "Remaining",
          edit: "none",
          width: { min: 108, max: 124 },
          renderCell: ({ value, defaultContent }) => {
            const n = Number(value ?? 0);
            const cls =
              n < 0
                ? "specimen-delta specimen-delta--over"
                : "specimen-delta specimen-delta--ok";
            return <span className={cls}>{defaultContent}</span>;
          },
        }),
      ],
    },
  },
};

type RawAccount = readonly [
  code: string,
  parentId: string | null,
  name: string,
  owner: string,
  budget: number,
  actual: number,
];

const rawAccounts: readonly RawAccount[] = [
  ["5000", null, "Engineering", "R. Lin", 0, 0],
  ["5100", "5000", "Cloud infrastructure", "R. Lin", 24000, 21800],
  ["5200", "5000", "Developer tooling & CI", "A. Gomez", 6500, 6100],
  ["5300", "5000", "Security audit", "R. Lin", 9000, 10400],
  ["6000", null, "Operations", "M. Vance", 0, 0],
  ["6100", "6000", "Roastery & warehouse lease", "M. Vance", 18000, 18000],
  ["6200", "6000", "Compliance & tax filings", "K. Cho", 7500, 6900],
  ["6210", "6200", "State & local tax prep", "K. Cho", 4500, 4200],
  ["6220", "6200", "Import customs & duties", "K. Cho", 3000, 2700],
  ["7000", null, "Go-to-market", "S. Patel", 0, 0],
  ["7100", "7000", "Trade shows & tastings", "S. Patel", 8000, 7400],
  ["7200", "7000", "Wholesale sample kits", "S. Patel", 3500, 3900],
];

const childrenByParent = new Map<string, string[]>();
for (const [code, parentId] of rawAccounts) {
  if (parentId) {
    const list = childrenByParent.get(parentId) ?? [];
    list.push(code);
    childrenByParent.set(parentId, list);
  }
}

function computeRollups(
  values: Map<string, { budget: number; actual: number }>,
): void {
  function visit(code: string): { budget: number; actual: number } {
    const kids = childrenByParent.get(code);
    if (!kids || kids.length === 0) {
      return values.get(code) ?? { budget: 0, actual: 0 };
    }
    let budget = 0;
    let actual = 0;
    for (const kid of kids) {
      const sub = visit(kid);
      budget += sub.budget;
      actual += sub.actual;
    }
    values.set(code, { budget, actual });
    return { budget, actual };
  }
  for (const [code, parentId] of rawAccounts) {
    if (parentId === null) visit(code);
  }
}

const seedValues = new Map<string, { budget: number; actual: number }>(
  rawAccounts.map(([code, , , , budget, actual]) => [code, { budget, actual }]),
);
computeRollups(seedValues);

const seedTree: TreeNode[] = rawAccounts.map(([code, parent_id, name, owner]) => {
  const { budget, actual } = seedValues.get(code)!;
  return {
    rowKey: code,
    levelName: "accounts",
    columns: {
      code,
      parent_id,
      name,
      owner,
      budget,
      actual,
      variance: budget - actual,
    },
  };
});

const presetChrome = columnPreset.chrome();

export default function BudgetTreeSpecimen() {
  const [search, setSearch] = useState("");

  const runtime = useGridRuntimeEffect(() => {
    const rt = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource<string>({
        schema,
        tree: seedTree,
        levels: {
          accounts: {
            sortMode: "client",
            paginationMode: "none",
            filterMode: "client",
            treeMatchContext: "ancestors",
            compileFilter: (query) => {
              const needle = query?.trim().toLowerCase();
              if (!needle) return undefined;
              return (cols) =>
                ["name", "code", "owner"].some((k) =>
                  String(cols[k] ?? "").toLowerCase().includes(needle),
                );
            },
            aggregator: (nodes) => {
              const leaves = nodes.filter(
                (n) => !childrenByParent.has(n.rowKey),
              );
              const budget = leaves.reduce(
                (sum, n) => sum + Number(n.columns.budget ?? 0),
                0,
              );
              const actual = leaves.reduce(
                (sum, n) => sum + Number(n.columns.actual ?? 0),
                0,
              );
              return {
                perRowRollup: new Map(),
                footerRows: [
                  {
                    rowKey: "total",
                    columns: {
                      name: "Total",
                      budget,
                      actual,
                      variance: budget - actual,
                    },
                  },
                ],
              };
            },
          },
        },
      }),
    });

    const currentLeafValues = new Map<string, { budget: number; actual: number }>(
      seedValues,
    );

    let syncing = false;
    function syncRollups() {
      if (syncing) return;
      syncing = true;
      try {
        const displayed = rt.root.displayedRows().rows;
        for (const row of displayed) {
          if (row.kind !== "data") continue;
          const key = row.source.rowKey;
          if (!childrenByParent.has(key)) {
            const b = Number(row.columns.budget ?? 0);
            const a = Number(row.columns.actual ?? 0);
            currentLeafValues.set(key, {
              budget: Number.isFinite(b) ? b : 0,
              actual: Number.isFinite(a) ? a : 0,
            });
          }
        }
        const next = new Map(currentLeafValues);
        computeRollups(next);
        for (const row of displayed) {
          if (row.kind !== "data") continue;
          const totals = next.get(row.source.rowKey);
          if (!totals) continue;
          const variance = totals.budget - totals.actual;
          if (Number(row.columns.budget ?? 0) !== totals.budget) {
            rt.root.writeCell({ rowId: row.id, colId: "budget" }, totals.budget);
          }
          if (Number(row.columns.actual ?? 0) !== totals.actual) {
            rt.root.writeCell({ rowId: row.id, colId: "actual" }, totals.actual);
          }
          if (Number(row.columns.variance ?? 0) !== variance) {
            rt.root.writeCell({ rowId: row.id, colId: "variance" }, variance);
          }
        }
      } finally {
        syncing = false;
      }
    }

    rt.on("saved", () => syncRollups());
    rt.root.subscribeDisplayedRowSequence(syncRollups);

    return rt;
  }, []);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <input
          type="search"
          value={search}
          placeholder="Search accounts, e.g. tax or cloud"
          aria-label="Search accounts"
          onChange={(event) => {
            setSearch(event.target.value);
            void runtime.root.data.query?.filter?.set(event.target.value);
          }}
        />
        <button type="button" onClick={() => runtime.root.tree?.collapseAll()}>
          Collapse all
        </button>
        <button type="button" onClick={() => runtime.root.tree?.expandAll()}>
          Expand all
        </button>
      </div>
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
