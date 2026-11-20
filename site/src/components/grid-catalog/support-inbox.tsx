import { useEffect } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridActiveRow,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  boolean,
  columnPreset,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "tickets",
  levels: {
    tickets: {
      name: "tickets",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        boolean({ id: "unread", name: "New" }),
        text({ id: "subject", name: "Subject" }),
        text({ id: "from", name: "From" }),
        select({
          id: "priority",
          name: "Priority",
          options: ["Low", "Normal", "Urgent"],
        }),
      ],
    },
  },
};

const tickets = [
  [
    "t1",
    "Card declined at checkout",
    "ana@northwind.cafe",
    "Urgent",
    "Three customers reported a declined card since 9:40. Our processor shows no outage.",
  ],
  [
    "t2",
    "Invoice address is wrong",
    "billing@harborbooks.com",
    "Normal",
    "The October invoice still shows our old Pine Street address.",
  ],
  [
    "t3",
    "Feature request: CSV import",
    "lee@lumen.studio",
    "Low",
    "We keep our price list in a spreadsheet and would like to import it.",
  ],
  [
    "t4",
    "Can't reset my password",
    "sam@atlasgym.co",
    "Urgent",
    "The reset email never arrives. Checked spam.",
  ],
];

const tree: TreeNode[] = tickets.map(
  ([rowKey, subject, from, priority, body]) => ({
    rowKey,
    levelName: "tickets",
    columns: { unread: true, subject, from, priority, body },
  }),
);

// #region excerpt
// The preview follows the row cursor: arrows move it, the panel re-renders.
function Preview() {
  const active = useGridActiveRow();
  if (!active || active.row.kind !== "data") {
    return <aside style={panel}>Select a ticket.</aside>;
  }
  const { subject, from, body, unread } = active.row.columns;
  // #elide
  return (
    <aside style={panel}>
      <strong>{String(subject)}</strong>
      <div style={{ color: "var(--muted)", margin: "4px 0 12px" }}>
        {String(from)}
      </div>
      <p style={{ margin: 0 }}>{String(body)}</p>
      <p style={{ color: "var(--muted)", fontSize: 13 }}>
        {unread ? "Press Enter or double-click to mark it read." : "Read."}
      </p>
    </aside>
  );
  // #endelide
}
// #endregion

const panel = {
  borderLeft: "1px solid var(--rule)",
  fontSize: 14,
  padding: 12,
  width: 260,
};
const presetChrome = columnPreset.chrome();

export default function SupportInbox() {
  // #region excerpt
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        // Row-first list: arrows move whole rows, Enter and double-click
        // activate the row instead of editing a cell.
        interaction: ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
        // #elide
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            tickets: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
        // #endelide
      }),
    [],
  );
  // #endregion

  // #region excerpt
  // Activation is an event, so the app decides what it means.
  useEffect(
    () =>
      runtime?.on("rowActivated", ({ activeRow }) => {
        if (activeRow.row.kind !== "data") return;
        activeRow.level.writeCell(
          { rowId: activeRow.row.id, colId: "unread" },
          false,
        );
      }),
    [runtime],
  );
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div style={{ display: "flex" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <GridLevel
            path={runtime.root.path}
            chrome={presetChrome}
            presentation="tabular"
          />
        </div>
        <Preview />
      </div>
    </GridRuntimeProvider>
  );
}
