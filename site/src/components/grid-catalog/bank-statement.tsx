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
  setDisplayTimeZone,
  text,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone());

const schema: GridSchema = {
  rootLevel: "entries",
  levels: {
    entries: {
      name: "entries",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        date({ id: "date", name: "Date" }),
        text({ id: "memo", name: "Memo" }),
        // #region excerpt
        // Money in is green, money out is red, zero stays in ink.
        currency({ id: "amount", name: "Amount", colorRule: "signed" }),
        currency({ id: "balance", name: "Balance", strong: true }),
        // #endregion
      ],
    },
  },
};

const opening = 4210.55;
const movements = [
  ["2026-10-01", "Rent, October", -1850],
  ["2026-10-03", "Invoice 1042 paid", 3200],
  ["2026-10-09", "Card: office supplies", -86.4],
  ["2026-10-15", "Payroll", -2400],
  ["2026-10-28", "Invoice 1047 paid", 1475],
] as const;

// #region excerpt
// The running balance is computed while the rows are shaped, so the grid
// renders the statement exactly as the bank would print it. Opening and
// closing rows are their own row kinds: styled apart, never editable.
let balance = opening;
const tree: TreeNode[] = [
  {
    rowKey: "opening",
    levelName: "entries",
    kind: "opening",
    columns: { date: "2026-10-01", memo: "Opening balance", balance },
  },
  // #elide
  ...movements.map(([day, memo, amount], index) => {
    balance += amount;
    return {
      rowKey: String(index + 1),
      levelName: "entries",
      columns: { date: day, memo, amount, balance },
    };
  }),
  // #endelide
  {
    rowKey: "closing",
    levelName: "entries",
    kind: "closing",
    columns: { date: "2026-10-31", memo: "Closing balance", balance },
  },
];
// #endregion

const presetChrome = columnPreset.chrome();

export default function BankStatement() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            // #region excerpt
            entries: {
              readonly: true,
              sortMode: "none",
              filterMode: "none",
              paginationMode: "none",
            },
            // #endregion
          },
        }),
      }),
    [],
  );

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
