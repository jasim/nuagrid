// The theming demo's "Brand" world: a made-up private bank, Fernbank, whose
// money app shows an account ledger. The grid inside is an ordinary preset
// grid; everything that makes it look like Fernbank is the --nua-* tokens and
// the font set on the theme stage (see theme-playground.tsx), plus the app
// chrome around it. Its classes live in src/styles/landing.css.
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
  date,
  deviceTimeZone,
  select,
  setDisplayTimeZone,
  text,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone());

const category = select({
  id: "category",
  name: "Category",
  edit: "default",
  width: { min: 132, max: 150 },
  options: [
    { value: "income", label: "Income" },
    { value: "home", label: "Home" },
    { value: "groceries", label: "Groceries" },
    { value: "travel", label: "Travel" },
    { value: "dining", label: "Dining" },
    { value: "savings", label: "Savings" },
  ],
  renderCell: ({ value, defaultContent }) => (
    <span className={`fern-cat fern-cat--${String(value)}`}>
      <span className="fern-cat__dot" aria-hidden="true" />
      {defaultContent}
    </span>
  ),
});

const schema: GridSchema = {
  rootLevel: "ledger",
  levels: {
    ledger: {
      name: "ledger",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        date({ id: "date", name: "Date", edit: "default", width: { min: 128, max: 140 } }),
        text({ id: "payee", name: "Payee", edit: "default", width: { min: 190 } }),
        category,
        text({ id: "account", name: "Account", edit: "default", width: { min: 120, max: 140 } }),
        currency({
          id: "amount",
          name: "Amount",
          edit: "default",
          colorRule: "signed",
          width: { min: 104, max: 120 },
        }),
      ],
    },
  },
};

const entries = [
  ["t1", "2026-11-24", "Northwind Studio, salary", "income", "Everyday", 6840],
  ["t2", "2026-11-23", "Harbourside Lettings", "home", "Everyday", -2150],
  ["t3", "2026-11-22", "Green Fig Market", "groceries", "Joint card", -86.42],
  ["t4", "2026-11-21", "Transfer to Rainy Day", "savings", "Everyday", -750],
  ["t5", "2026-11-20", "Alpine Rail, Zurich return", "travel", "Travel card", -312.8],
  ["t6", "2026-11-19", "Osteria Lume", "dining", "Joint card", -128.5],
  ["t7", "2026-11-18", "Dividend, Fernbank Global Fund", "income", "Investments", 214.36],
] as const;

const tree: TreeNode[] = entries.map(([rowKey, day, payee, cat, account, amount]) => ({
  rowKey,
  levelName: "ledger",
  columns: { date: day, payee, category: cat, account, amount },
}));

const searchable = ["payee", "category", "account"];
const presetChrome = columnPreset.chrome();

export default function BrandLedger() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            ledger: {
              sortMode: "client",
              paginationMode: "none",
              filterMode: "client",
              compileFilter: (search) => {
                const needle = search?.trim().toLowerCase();
                if (!needle) return undefined;
                return (columns) =>
                  searchable.some((key) =>
                    String(columns[key] ?? "").toLowerCase().includes(needle),
                  );
              },
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="fern">
        <div className="fern__bar">
          <span className="fern__logo">
            <span className="fern__mark" aria-hidden="true">
              F
            </span>
            Fernbank
          </span>
          <span className="fern__nav" aria-hidden="true">
            <span className="is-current">Activity</span>
            <span>Accounts</span>
            <span>Payments</span>
            <span>Insights</span>
          </span>
        </div>
        <div className="fern__summary">
          <div>
            <span className="fern__eyebrow">All accounts · November</span>
            <span className="fern__balance">$24,318.06</span>
          </div>
          <input
            type="search"
            className="fern__search"
            placeholder="Search payees, e.g. market"
            aria-label="Search transactions"
            onChange={(event) =>
              void runtime.root.data.query?.filter?.set(event.target.value)
            }
          />
        </div>
        <div className="fern__card">
          <GridCopyContextMenu presentation="tabular">
            <GridLevel
              path={runtime.root.path}
              chrome={presetChrome}
              presentation="tabular"
            />
          </GridCopyContextMenu>
        </div>
      </div>
    </GridRuntimeProvider>
  );
}
