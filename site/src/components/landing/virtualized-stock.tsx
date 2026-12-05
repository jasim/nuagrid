// Standalone landing specimen: a stock ledger of 100,000 SKUs by 18 columns,
// in a box with a bounded height. The grid virtualizes by default, so only the
// rows and columns near the view are in the page; the readout above the grid
// counts them as you scroll. SKU and Product are frozen. Editing a month
// recomputes the row's Year total.
import { useEffect, useState } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  makeRowId,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
  identifier,
  number,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const ROW_COUNT = 100_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WAREHOUSES = ["Reno", "Memphis", "Allentown", "Joliet", "Stockton", "Savannah"];

const schema: GridSchema = {
  rootLevel: "stock",
  levels: {
    stock: {
      name: "stock",
      rowHeaderColumn: "none",
      childLevels: [],
      frozenColumns: 2,
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU" }),
        text({ id: "product", name: "Product", edit: "none", width: { min: 168, max: 168 } }),
        select({ id: "warehouse", name: "Warehouse", edit: "default", options: WAREHOUSES }),
        number({ id: "onHand", name: "On hand", edit: "default" }),
        currency({ id: "cost", name: "Unit cost", edit: "default" }),
        ...MONTHS.map((m) => number({ id: m.toLowerCase(), name: `${m} units`, edit: "default" })),
        number({ id: "total", name: "Year total", edit: "none" }),
      ],
    },
  },
};

// A small seeded generator, so every visit shows the same 100,000 rows.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADJECTIVES = ["Steel", "Oak", "Matte", "Brass", "Linen", "Cedar", "Slate", "Copper", "Walnut", "Canvas"];
const NOUNS = ["shelf bracket", "drawer pull", "hinge, 3 in", "cabinet knob", "wall hook", "corner brace", "hasp", "caster, 2 in", "door stop", "towel bar"];

function buildRows(): TreeNode[] {
  const rand = mulberry32(42);
  const rows: TreeNode[] = new Array(ROW_COUNT);
  for (let i = 0; i < ROW_COUNT; i++) {
    const columns: Record<string, unknown> = {
      sku: `SKU-${String(i + 1).padStart(6, "0")}`,
      product: `${ADJECTIVES[i % ADJECTIVES.length]} ${NOUNS[Math.floor(i / ADJECTIVES.length) % NOUNS.length]}`,
      warehouse: WAREHOUSES[Math.floor(rand() * WAREHOUSES.length)],
      onHand: Math.floor(rand() * 2400),
      cost: Math.round((1 + rand() * 60) * 100) / 100,
    };
    let total = 0;
    for (const m of MONTHS) {
      const units = Math.floor(rand() * 900);
      columns[m.toLowerCase()] = units;
      total += units;
    }
    columns.total = total;
    rows[i] = { rowKey: String(i + 1), levelName: "stock", columns };
  }
  return rows;
}

const presetChrome = columnPreset.chrome();
const monthIds = MONTHS.map((m) => m.toLowerCase());

// How many rows and data cells are in the page right now. A virtualized grid
// keeps these near a viewport's worth however many rows the level holds.
function useMountedCounts(el: HTMLDivElement | null) {
  const [counts, setCounts] = useState({ rows: 0, cells: 0 });
  useEffect(() => {
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const body = el.querySelector('[data-grid-part="body"]');
      setCounts({
        rows: body ? body.querySelectorAll('[role="row"]').length : 0,
        cells: body ? body.querySelectorAll('[role="gridcell"]').length : 0,
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(el, { childList: true, subtree: true });
    schedule();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [el]);
  return counts;
}

export default function VirtualizedStock() {
  const runtime = useGridRuntimeEffect(() => {
    const rt = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: buildRows(),
        levels: {
          stock: { sortMode: "client", filterMode: "none", paginationMode: "none" },
        },
      }),
    });

    // Keep Year total in step with the month cells.
    rt.on("saved", ({ path, op }) => {
      if (op.kind !== "set" || !monthIds.includes(String(op.colId))) return;
      const level = rt.level(path);
      const row = level.displayedRow(makeRowId(path, op.rowKey));
      if (!row || row.kind !== "data") return;
      const total = monthIds.reduce((sum, id) => sum + Number(row.columns[id] ?? 0), 0);
      if (Number(row.columns.total) !== total) {
        level.writeCell({ rowId: row.id, colId: "total" }, total);
      }
    });
    return rt;
  }, []);

  // A callback ref: the scroller mounts only once the runtime exists.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const counts = useMountedCounts(scroller);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <p className="virt-readout" aria-live="off">
        <span>
          <strong>{ROW_COUNT.toLocaleString("en-US")}</strong> rows ×{" "}
          <strong>{schema.levels.stock.columns.length}</strong> columns
        </span>
        <span>
          In the page now: <strong>{counts.rows}</strong> rows,{" "}
          <strong>{counts.cells.toLocaleString("en-US")}</strong> cells
        </span>
      </p>
      <div className="virt-scroller" ref={setScroller}>
        <GridCopyContextMenu presentation="tabular">
          <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
        </GridCopyContextMenu>
      </div>
    </GridRuntimeProvider>
  );
}
