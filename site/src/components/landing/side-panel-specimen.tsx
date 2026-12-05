// Standalone landing specimen: a row-first master-detail screen (`row-list`
// interaction mode) paired with a side-panel inspector. Arrow keys move the
// full-row selection, `useGridActiveRow()` drives the inspector, and actions
// inside the inspector write straight back to the grid runtime.
import { useEffect, useState } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
  createGridRuntime,
  inMemoryGridDataSource,
  useDisplayedRowSequence,
  useGridActiveRow,
  useGridRuntime,
  useGridRuntimeEffect,
  type GridSchema,
  type LevelRow,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  currency,
  identifier,
  select,
  text,
} from "@nuagrid/grid/column-preset";

type InvoiceMeta = {
  po: string;
  submitted: string;
  due: string;
  requester: string;
  note: string;
  items: ReadonlyArray<readonly [string, string]>;
};

const invoiceDetails: Record<string, InvoiceMeta> = {
  "2041": {
    po: "PO-884",
    submitted: "Nov 18",
    due: "Dec 18",
    requester: "Maya Lin · Roastery",
    note: "Three-pallet green coffee lot, inspected at warehouse dock B.",
    items: [
      ["Ethiopia Guji green lot (360 kg)", "$3,420.00"],
      ["GrainPro liners and freight", "$860.00"],
    ],
  },
  "2042": {
    po: "PO-891",
    submitted: "Nov 19",
    due: "Dec 04",
    requester: "Tomas Vega · Packaging",
    note: "Matte 250 g valve bags and Kraft shipping cartons for Q4.",
    items: [
      ["250 g Printed valve pouches (4,000)", "$920.00"],
      ["Corrugated 12-pack mailers", "$270.00"],
    ],
  },
  "2043": {
    po: "PO-879",
    submitted: "Nov 20",
    due: "Dec 20",
    requester: "Priya Nair · Operations",
    note: "Waiting on revised cold-chain fuel surcharge credit from carrier.",
    items: [
      ["Regional pallet distribution (Oct)", "$1,640.00"],
      ["Fuel surcharge (disputed)", "$210.00"],
    ],
  },
  "2044": {
    po: "PO-895",
    submitted: "Nov 21",
    due: "Dec 21",
    requester: " Maya Lin · Roastery",
    note: "Annual burr replacement and calibration on two commercial grinders.",
    items: [
      ["120 mm tungsten burr sets (2)", "$780.00"],
      ["On-site calibration labor", "$340.00"],
    ],
  },
  "2045": {
    po: "PO-899",
    submitted: "Nov 22",
    due: "Dec 07",
    requester: "Samir Patel · Retail",
    note: "Seasonal tasting cards and shelf talkers for three cafe locations.",
    items: [
      ["Letterpress tasting cards (1,500)", "$490.00"],
      [" Brass menu clips", "$145.00"],
    ],
  },
};

const statusTone: Record<string, string> = {
  "Needs review": "low",
  Approved: "active",
  "On hold": "paused",
};

const statusColumn = select({
  id: "status",
  name: "Status",
  options: ["Needs review", "Approved", "On hold"],
  renderCell: ({ value, defaultContent }) => (
    <span className={`hero-pill hero-pill--${statusTone[String(value)] ?? "paused"}`}>
      {defaultContent}
    </span>
  ),
});

const schema: GridSchema = {
  rootLevel: "invoices",
  levels: {
    invoices: {
      name: "invoices",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "number", name: "Invoice", width: { min: 92, max: 104 } }),
        text({ id: "vendor", name: "Vendor", width: { min: 150 } }),
        text({ id: "department", name: "Dept", width: { min: 96, max: 116 } }),
        currency({ id: "amount", name: "Amount", width: { min: 96, max: 112 } }),
        statusColumn,
      ],
    },
  },
};

const rows = [
  ["2041", "INV-2041", "Northwind Importing", "Roastery", 4280, "Needs review"],
  ["2042", "INV-2042", "Harbor Packaging", "Packaging", 1190, "Approved"],
  ["2043", "INV-2043", "Lumen Freight", "Logistics", 1850, "On hold"],
  ["2044", "INV-2044", "Cedar Millworks", "Roastery", 1120, "Needs review"],
  ["2045", "INV-2045", "Kestrel Press", "Retail", 635, "Needs review"],
] as const;

const tree: TreeNode[] = rows.map(
  ([rowKey, number, vendor, department, amount, status]) => ({
    rowKey,
    levelName: "invoices",
    columns: { number, vendor, department, amount, status },
  }),
);

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function InvoiceInspector() {
  const runtime = useGridRuntime();
  const active = useGridActiveRow();
  // Subscribe to displayed rows so edits and filters keep the fallback current
  // without stealing page scroll focus on initial mount.
  useDisplayedRowSequence(runtime.root.path);

  const displayed = runtime.root.displayedRows().rows;
  const fallback = displayed.find(
    (r): r is Extract<LevelRow, { kind: "data" }> => r.kind === "data",
  );
  const row =
    active && active.row.kind === "data" ? active.row : fallback ?? null;

  if (!row) {
    return (
      <aside className="specimen-panel" aria-label="Invoice details">
        <p className="specimen-panel__empty">No matching invoices.</p>
      </aside>
    );
  }

  const key = row.source.rowKey;
  const detail = invoiceDetails[key];
  const status = String(row.columns.status ?? "");
  const setStatus = (next: string) => {
    runtime.root.writeCell({ rowId: row.id, colId: "status" }, next);
  };

  return (
    <aside className="specimen-panel" aria-label="Invoice details">
      <div className="specimen-panel__head">
        <div>
          <div className="specimen-panel__id">{String(row.columns.number)}</div>
          <h4 className="specimen-panel__title">{String(row.columns.vendor)}</h4>
        </div>
        <span className="specimen-panel__amount">
          {money.format(Number(row.columns.amount ?? 0))}
        </span>
      </div>

      {detail && (
        <>
          <dl className="specimen-panel__meta">
            <div>
              <dt>Purchase order</dt>
              <dd>{detail.po}</dd>
            </div>
            <div>
              <dt>Due</dt>
              <dd>{detail.due}</dd>
            </div>
            <div>
              <dt>Requested by</dt>
              <dd>{detail.requester.trim()}</dd>
            </div>
          </dl>

          <ul className="specimen-panel__items">
            {detail.items.map(([label, price]) => (
              <li key={label}>
                <span>{label}</span>
                <span>{price}</span>
              </li>
            ))}
          </ul>

          <p className="specimen-panel__note">{detail.note}</p>
        </>
      )}

      <div className="specimen-panel__actions">
        <button
          type="button"
          aria-pressed={status === "Approved"}
          onClick={() => setStatus("Approved")}
        >
          Approve
        </button>
        <button
          type="button"
          aria-pressed={status === "On hold"}
          onClick={() => setStatus("On hold")}
        >
          Put on hold
        </button>
        {status !== "Needs review" && (
          <button type="button" onClick={() => setStatus("Needs review")}>
            Reset
          </button>
        )}
      </div>
    </aside>
  );
}

const presetChrome = columnPreset.chrome();

export default function SidePanelSpecimen() {
  const [search, setSearch] = useState("");

  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            invoices: {
              sortMode: "client",
              paginationMode: "none",
              filterMode: "client",
              compileFilter: (query) => {
                const needle = query?.trim().toLowerCase();
                if (!needle) return undefined;
                return (cols) =>
                  ["number", "vendor", "department", "status"].some((k) =>
                    String(cols[k] ?? "").toLowerCase().includes(needle),
                  );
              },
            },
          },
        }),
      }),
    [],
  );

  useEffect(
    () =>
      runtime?.on("rowActivated", ({ activeRow }) => {
        if (activeRow.row.kind !== "data") return;
        const current = String(activeRow.row.columns.status ?? "");
        const next = current === "Approved" ? "Needs review" : "Approved";
        activeRow.level.writeCell(
          { rowId: activeRow.row.id, colId: "status" },
          next,
        );
      }),
    [runtime],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <input
          type="search"
          value={search}
          placeholder="Filter invoices or status…"
          aria-label="Filter invoices"
          onChange={(event) => {
            setSearch(event.target.value);
            void runtime.root.data.query?.filter?.set(event.target.value);
          }}
        />
      </div>
      <div className="specimen-split">
        <div className="specimen-split__grid">
          <GridLevel
            path={runtime.root.path}
            chrome={presetChrome}
            presentation="tabular"
          />
        </div>
        <InvoiceInspector />
      </div>
    </GridRuntimeProvider>
  );
}
