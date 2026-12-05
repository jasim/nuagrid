// Landing showcase: a restaurant group's annual operating plan, drawn as a
// calm, rounded finance app rather than a spreadsheet. One tree level holds
// four sections (each with an icon tile) whose lines nest one or two deep,
// and a footer row for net operating income. Each line plans four quarters;
// the fiscal year is compared with last year in a pill that knows whether
// up is good (revenue) or bad (costs), and each line's share of revenue is
// a bar at the end. Editing or pasting any quarter rolls every subtotal, the
// pills, the bars, the footer, and the KPI cards above the grid, which read
// the same runtime the grid renders. Its classes (`bud-*`) live in
// src/styles/landing.css.
import { useEffect, useState, type ReactNode } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  withTreeColumn,
  type CellChange,
  type GridRuntime,
  type GridSchema,
  type TreeNode,
  makeRowId,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  number,
  percentage,
  text,
} from "@nuagrid/grid/column-preset";

const quarters = ["q1", "q2", "q3", "q4"] as const;
const quarterNames = ["Q1", "Q2", "Q3", "Q4"];

type Band = "section" | "group" | "line";
type Side = "revenue" | "cost";

type Raw = readonly [
  key: string,
  parent: string | null,
  name: string,
  plan: readonly number[] | null,
  lastYear: number | null,
];

// Figures are $ thousands.
const raw: readonly Raw[] = [
  ["rev", null, "Revenue", null, null],
  ["rev-dine", "rev", "Dine-in", [1890, 2277, 2410, 2650], 8400],
  ["rev-deliv", "rev", "Delivery & takeaway", [461, 495, 470, 520], 1720],
  ["rev-events", "rev", "Private events", [96, 207, 150, 260], 640],
  ["cogs", null, "Cost of goods", null, null],
  ["cogs-food", "cogs", "Food", [660, 795, 840, 920], 3300],
  ["cogs-bev", "cogs", "Beverage", [175, 217, 230, 250], 820],
  ["cogs-pack", "cogs", "Packaging", [29.8, 31.9, 30.5, 33], 118],
  ["labor", null, "People", null, null],
  ["labor-kitchen", "labor", "Kitchen", null, null],
  ["labor-chefs", "labor-kitchen", "Head & sous chefs", [114, 120, 120, 124], 470],
  ["labor-line", "labor-kitchen", "Line cooks", [196, 234, 240, 256], 960],
  ["labor-dish", "labor-kitchen", "Dishwashing", [43, 48, 48, 51], 182],
  ["labor-foh", "labor", "Front of house", null, null],
  ["labor-servers", "labor-foh", "Servers", [222, 267, 272, 290], 1010],
  ["labor-bar", "labor-foh", "Hosts & bar", [79, 93, 95, 100], 360],
  ["labor-tax", "labor", "Payroll taxes & benefits", [95, 114, 116, 124], 455],
  ["ops", null, "Sites & operations", null, null],
  ["ops-rent", "ops", "Rent, 3 sites", [174, 174, 180, 180], 696],
  ["ops-util", "ops", "Utilities", [48, 37, 35, 44], 170],
  ["ops-mkt", "ops", "Marketing", [34, 48, 40, 60], 140],
  ["ops-repair", "ops", "Repairs & maintenance", [20, 21, 22, 24], 92],
];

const sectionIcons: Record<string, ReactNode> = {
  rev: <path d="M3 13l4-4 3 3 6-6M12 6h4v4" />,
  cogs: <path d="M4 7h12l-1.2 8.2a1 1 0 0 1-1 .8H6.2a1 1 0 0 1-1-.8zM7.5 7l1-3h3l1 3" />,
  labor: (
    <path d="M7.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 16c0-2.5 2-4.5 4.5-4.5S12 13.5 12 16M13 4.2a2.5 2.5 0 0 1 0 4.6M14.5 11.8c1.5.6 2.5 2.2 2.5 4.2" />
  ),
  ops: <path d="M3.5 16V7l6.5-3.5L16.5 7v9M7.5 16v-5h5v5M2.5 16h15" />,
};

const childrenOf = new Map<string, string[]>();
const parentOf = new Map<string, string>();
for (const [key, parent] of raw) {
  if (!parent) continue;
  childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), key]);
  parentOf.set(key, parent);
}

function rootOf(key: string): string {
  let k = key;
  while (parentOf.has(k)) k = parentOf.get(k)!;
  return k;
}

function bandOf(key: string): Band {
  if (childrenOf.has(key)) return parentOf.has(key) ? "group" : "section";
  return "line";
}

const costSections = ["cogs", "labor", "ops"];
const sumIds = [...quarters, "ly"];

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Fills every parent from its children, then every row's year, change on
 * last year, and share of revenue. */
function recompute(rows: Map<string, Record<string, unknown>>): void {
  function visit(key: string): number[] {
    const kids = childrenOf.get(key);
    const cols = rows.get(key)!;
    if (!kids) return sumIds.map((id) => Number(cols[id] ?? 0) || 0);
    const sums = sumIds.map(() => 0);
    for (const kid of kids) visit(kid).forEach((v, i) => (sums[i] += v));
    sumIds.forEach((id, i) => (cols[id] = round(sums[i])));
    return sums;
  }
  for (const [key, parent] of raw) if (!parent) visit(key);
  for (const cols of rows.values()) {
    cols.fy = round(quarters.reduce((s, q) => s + (Number(cols[q] ?? 0) || 0), 0));
    const ly = Number(cols.ly ?? 0);
    cols.vs = ly ? Number(cols.fy) / ly - 1 : null;
  }
  const revenue = Number(rows.get("rev")!.fy) || 0;
  for (const cols of rows.values()) {
    cols.share = revenue ? Number(cols.fy) / revenue : null;
  }
}

const seedRows = new Map<string, Record<string, unknown>>(
  raw.map(([key, parent_id, name, plan, ly]) => [
    key,
    {
      parent_id,
      name,
      band: bandOf(key),
      section: rootOf(key),
      side: rootOf(key) === "rev" ? "revenue" : "cost",
      ly: ly ?? 0,
      ...Object.fromEntries(quarters.map((q, i) => [q, plan ? plan[i] : 0])),
    },
  ]),
);
recompute(seedRows);

const tree: TreeNode[] = [...seedRows].map(([rowKey, columns]) => ({
  rowKey,
  levelName: "plan",
  columns,
}));

const thousands = (value: unknown) =>
  value == null || value === ""
    ? ""
    : `$${Number(value).toLocaleString("en-US", {
        maximumFractionDigits: Math.abs(Number(value)) >= 100 ? 0 : 1,
      })}k`;

const schema: GridSchema = {
  rootLevel: "plan",
  levels: {
    plan: {
      name: "plan",
      rowHeaderColumn: "none",
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
      options: {},
      rowAttributes: (row) => ({ band: String(row.columns.band ?? "line") }),
      columns: [
        withTreeColumn(
          text({
            id: "name",
            name: "Line",
            edit: "default",
            width: { min: 230 },
            renderCell: ({ row, defaultContent }) => {
              const key = row.kind === "data" ? row.source.rowKey : "";
              const icon = sectionIcons[key];
              return icon ? (
                <span className="bud-section">
                  <span className="bud-section__icon" aria-hidden="true">
                    <svg viewBox="0 0 20 20" width="16" height="16">
                      {icon}
                    </svg>
                  </span>
                  {defaultContent}
                </span>
              ) : (
                defaultContent
              );
            },
          }),
        ),
        number({
          id: "fy",
          name: "FY 2027",
          edit: "none",
          format: thousands,
          width: { min: 100, max: 112 },
        }),
        percentage({
          id: "vs",
          name: "vs 2026",
          edit: "none",
          width: { min: 92, max: 100 },
          renderCell: ({ value, row }) => {
            if (value == null || value === "") return null;
            const n = Number(value);
            const side: Side =
              row.kind === "data" && row.columns.side === "cost" ? "cost" : "revenue";
            const good = side === "revenue" ? n >= 0 : n <= 0;
            const sign = n > 0 ? "+" : n < 0 ? "−" : "";
            return (
              <span className={`bud-pill bud-pill--${good ? "good" : "bad"}`}>
                {sign}
                {Math.abs(n * 100).toFixed(1)}%
              </span>
            );
          },
        }),
        ...quarters.map((id, i) =>
          number({
            id,
            name: quarterNames[i],
            edit: "default",
            format: thousands,
            width: { min: 84, max: 96 },
          }),
        ),
        percentage({
          id: "share",
          name: "Of revenue",
          edit: "none",
          width: { min: 118, max: 132 },
          renderCell: ({ value, row }) => {
            if (value == null || value === "") return null;
            if (row.kind === "data" && row.source.rowKey === "rev") return null;
            const n = Math.max(0, Math.min(1, Number(value)));
            return (
              <span className="bud-share">
                <span className="bud-share__track" aria-hidden="true">
                  <span className="bud-share__fill" style={{ width: `${Math.min(1, n / 0.4) * 100}%` }} />
                </span>
                {(n * 100).toFixed(1)}%
              </span>
            );
          },
        }),
      ],
    },
  },
};

function netIncome(rows: Map<string, Record<string, unknown>>) {
  const out: Record<string, unknown> = { name: "Net operating income" };
  const revenue = rows.get("rev")!;
  for (const id of [...quarters, "fy", "ly"]) {
    const costs = costSections.reduce((sum, s) => sum + Number(rows.get(s)?.[id] ?? 0), 0);
    out[id] = round(Number(revenue[id] ?? 0) - costs);
  }
  const ly = Number(out.ly);
  out.vs = ly ? Number(out.fy) / ly - 1 : null;
  const rev = Number(revenue.fy ?? 0);
  out.share = rev ? Number(out.fy) / rev : null;
  return out;
}

type Kpis = { revenue: number; prime: number; net: number; margin: number };

function readKpis(rt: GridRuntime): Kpis | null {
  const rows = new Map<string, Record<string, unknown>>();
  for (const row of rt.root.displayedRows().rows) {
    if (row.kind === "data") rows.set(row.source.rowKey, row.columns);
  }
  if (!rows.has("rev")) return null;
  const fy = (k: string) => Number(rows.get(k)?.fy ?? 0);
  const revenue = fy("rev");
  const net = revenue - fy("cogs") - fy("labor") - fy("ops");
  return {
    revenue,
    prime: revenue ? (fy("cogs") + fy("labor")) / revenue : 0,
    net,
    margin: revenue ? net / revenue : 0,
  };
}

const presetChrome = columnPreset.chrome();

export default function RestaurantBudget() {
  const runtime = useGridRuntimeEffect(() => {
    const rt = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource<string>({
        schema,
        tree,
        levels: {
          plan: {
            sortMode: "none",
            paginationMode: "none",
            filterMode: "none",
            aggregator: (nodes) => {
              const rows = new Map(nodes.map((n) => [n.rowKey, { ...n.columns }]));
              return {
                perRowRollup: new Map(),
                footerRows: rows.has("rev")
                  ? [{ rowKey: "net", columns: netIncome(rows) }]
                  : [],
              };
            },
          },
        },
      }),
    });

    // Open with only Revenue and Cost of goods expanded, so the plan's default
    // height matches the other landing demos.
    rt.root.tree?.collapseAll();
    for (const key of ["rev", "cogs"]) rt.root.tree?.expand(makeRowId(rt.root.path, key));

    // Recompute subtotals, years, pills, and shares after each edit or paste.
    // Rows under a collapsed section are not displayed, so `live` keeps the
    // last known values of every row and takes displayed rows over it.
    const live = new Map([...seedRows].map(([k, v]) => [k, { ...v }]));
    let syncing = false;
    rt.on("saved", () => {
      if (syncing) return;
      syncing = true;
      try {
        for (const row of rt.root.displayedRows().rows) {
          if (row.kind === "data" && live.has(row.source.rowKey)) {
            live.set(row.source.rowKey, { ...row.columns });
          }
        }
        const current = new Map([...live].map(([k, v]) => [k, { ...v }]));
        const next = new Map([...current].map(([k, v]) => [k, { ...v }]));
        recompute(next);
        const changes: CellChange[] = [];
        for (const [key, cols] of next) {
          for (const id of [...quarters, "ly", "fy", "vs", "share"]) {
            if (current.get(key)![id] !== cols[id]) {
              changes.push({ rowKey: key, colId: id, value: cols[id] });
            }
          }
        }
        for (const [key, cols] of next) live.set(key, cols);
        if (changes.length > 0) rt.root.applyChanges(changes);
      } finally {
        syncing = false;
      }
    });
    return rt;
  }, []);

  // The KPI cards are ordinary React outside the grid, reading the runtime.
  const [kpis, setKpis] = useState<Kpis | null>(null);
  useEffect(() => {
    if (!runtime) return;
    setKpis(readKpis(runtime));
    return runtime.on("saved", () => setKpis(readKpis(runtime)));
  }, [runtime]);

  if (!runtime) return null;

  const money = (n: number) =>
    `$${(n / 1000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="bud" data-theme="light">
        <div className="bud__head">
          <div>
            <p className="bud__eyebrow">Harbor &amp; Vine · 3 restaurants</p>
            <p className="bud__title">2027 operating plan</p>
          </div>
          {kpis && (
            <dl className="bud__kpis">
              <div>
                <dt>Revenue</dt>
                <dd>{money(kpis.revenue)}</dd>
              </div>
              <div>
                <dt>Prime cost</dt>
                <dd className={kpis.prime > 0.65 ? "bud-warn" : undefined}>{pct(kpis.prime)}</dd>
              </div>
              <div>
                <dt>Net margin</dt>
                <dd>{pct(kpis.margin)}</dd>
              </div>
            </dl>
          )}
        </div>
        <div className="bud__card">
          <GridCopyContextMenu presentation="tabular">
            <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
          </GridCopyContextMenu>
        </div>
      </div>
    </GridRuntimeProvider>
  );
}
