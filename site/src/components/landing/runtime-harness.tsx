// Landing demo for the runtime section: a fulfillment desk whose every
// control sits outside the grid and works it through the public runtime.
// Search, region chips, sorting, expansion, cursor moves, cell ranges,
// edits, paste, row insertion and removal, and undo are each one call on
// `createGridRuntime()`'s result. A log beside the grid prints the call each
// control made and the events the runtime reported back, and the same events
// appear when the visitor works the grid with the keyboard instead. "Play the
// script" runs a sequence of those calls on a timer.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CELL_GRID_WITH_ACTIVE_ROW,
  GridLevel,
  GridRuntimeProvider,
  childPath,
  controllerFor,
  createGridRuntime,
  cursorManagerFor,
  inMemoryGridDataSource,
  makeRowId,
  rowKeyOfRowId,
  useGridActiveRow,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type CellChange,
  type CellSelectionState,
  type GridLevelRuntime,
  type GridPath,
  type GridRuntime,
  type GridSchema,
  type RowOperationTarget,
  type SortDescriptor,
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

// ---------------------------------------------------------------------------
// Schema and data
// ---------------------------------------------------------------------------

const STATUSES = ["Open", "Packed", "Blocked", "Shipped"] as const;
const REGIONS = ["North", "South", "East", "West"] as const;

const statusTone: Record<string, string> = {
  Open: "low",
  Packed: "active",
  Blocked: "out",
  Shipped: "paused",
};

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        withRowExpansionColumn(
          identifier({ id: "number", name: "Order", width: { min: 104, max: 120 } }),
        ),
        text({ id: "customer", name: "Customer", edit: "default", width: { min: 168, max: 240 } }),
        text({ id: "region", name: "Region", edit: "none", width: { min: 76, max: 92 } }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: [...STATUSES],
          width: { min: 104, max: 116 },
          renderCell: ({ value, defaultContent }) => (
            <span className={`hero-pill hero-pill--${statusTone[String(value)] ?? "paused"}`}>
              {defaultContent}
            </span>
          ),
        }),
        number({ id: "units", name: "Units", edit: "none", width: { min: 64, max: 76 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { min: 100, max: 116 } }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU", width: { min: 100, max: 116 } }),
        text({ id: "item", name: "Line item", edit: "default", width: { min: 180, max: 260 } }),
        number({ id: "qty", name: "Qty", edit: "default", width: { min: 60, max: 76 } }),
        currency({ id: "price", name: "Unit price", edit: "default", width: { min: 92, max: 108 } }),
        currency({ id: "lineTotal", name: "Line total", edit: "none", width: { min: 100, max: 116 } }),
      ],
    },
  },
};

type RawLine = readonly [sku: string, item: string, qty: number, price: number];
type RawOrder = readonly [
  key: string,
  customer: string,
  region: (typeof REGIONS)[number],
  status: (typeof STATUSES)[number],
  lines: readonly RawLine[],
];

const RAW_ORDERS: readonly RawOrder[] = [
  ["1001", "Northwind Cafe", "North", "Open", [
    ["BEAN-GUJI", "Ethiopia Guji, 1 kg", 6, 48],
    ["BEAN-HUI", "Colombia Huila, 1 kg", 4, 44],
    ["FLT-V60", "Paper filters, 100 ct", 10, 6.5],
  ]],
  ["1002", "Harbor Books & Tea", "East", "Packed", [
    ["TEA-SEN", "Uji sencha, 250 g", 8, 22],
    ["KTL-GN", "Gooseneck kettle", 2, 79],
  ]],
  ["1003", "Lumen Design Studio", "West", "Blocked", [
    ["GRD-HND", "Hand grinder", 3, 89],
    ["DRP-CER", "Ceramic dripper", 3, 26],
    ["SCL-01", "Brew scale", 1, 54],
  ]],
  ["1004", "Fjord Outfitters", "North", "Packed", [
    ["BEAN-SUM", "Sumatra Mandheling, 1 kg", 12, 41],
    ["MUG-ENM", "Enamel camp mug", 24, 14],
  ]],
  ["1005", "Saltmarsh Bakery", "South", "Open", [
    ["BEAN-BRZ", "Brazil Cerrado, 1 kg", 10, 36],
    ["FLT-CHM", "Chemex filters, 100 ct", 6, 11],
  ]],
  ["1006", "Copperleaf Hotel", "East", "Blocked", [
    ["BEAN-HSE", "House espresso, 1 kg", 20, 38],
    ["SYR-VAN", "Vanilla syrup, 750 ml", 8, 12],
    ["CUP-8OZ", "Paper cups, 8 oz, 500 ct", 4, 46],
  ]],
  ["1007", "Pinecone Co-op", "North", "Shipped", [
    ["TEA-ERL", "Earl grey, 250 g", 10, 16],
  ]],
  ["1008", "Mesa Coworking", "West", "Open", [
    ["BRW-BTCH", "Batch brewer", 1, 420],
    ["BEAN-HSE", "House espresso, 1 kg", 6, 38],
  ]],
  ["1009", "Tidewater Books", "South", "Packed", [
    ["TEA-CHM", "Chamomile, 250 g", 6, 14],
    ["MUG-CER", "Ceramic mug", 12, 18],
  ]],
];

function lineNode(key: string, [sku, item, qty, price]: RawLine): TreeNode {
  return {
    rowKey: key,
    levelName: "lines",
    columns: { sku, item, qty, price, lineTotal: qty * price },
  };
}

function buildTree(): TreeNode[] {
  return RAW_ORDERS.map(([key, customer, region, status, lines]) => ({
    rowKey: key,
    levelName: "orders",
    columns: {
      number: `SO-${key}`,
      customer,
      region,
      status,
      units: lines.reduce((s, l) => s + l[2], 0),
      total: lines.reduce((s, l) => s + l[2] * l[3], 0),
    },
    children: { lines: lines.map((l, i) => lineNode(`${key}-${i + 1}`, l)) },
  }));
}

// The numeric columns a person can edit; the rest are derived.
const EDITABLE_NUMBERS = new Set(["qty", "price"]);

type OrderFilter = { readonly q: string; readonly region: string | null };

const presetChrome = columnPreset.chrome();

// ---------------------------------------------------------------------------
// The log: calls the harness made and events the runtime reported
// ---------------------------------------------------------------------------

type LogEntry = {
  readonly id: number;
  readonly kind: "call" | "event";
  readonly text: string;
  readonly detail?: string;
  readonly repeat: number;
};

function createLog() {
  let entries: readonly LogEntry[] = [];
  let next = 1;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    get: () => entries,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // A run of the same event (arrow keys, say) folds into one line with a
    // count, so the log stays readable while someone works the keyboard.
    push(kind: LogEntry["kind"], text: string, detail?: string, fold?: string) {
      const last = entries[0];
      if (fold && last && last.kind === kind && last.text.startsWith(fold)) {
        entries = [{ ...last, text, detail, repeat: last.repeat + 1 }, ...entries.slice(1)];
      } else {
        entries = [{ id: next++, kind, text, detail, repeat: 1 }, ...entries].slice(0, 60);
      }
      emit();
    },
    clear() {
      entries = [];
      emit();
    },
  };
}

type Log = ReturnType<typeof createLog>;

// Short, readable names for paths in the log: `orders` and `lines(1004)`.
function levelName(path: GridPath): string {
  const m = /^orders\.(.+)\.lines$/.exec(path);
  return m ? `lines(${m[1]})` : "orders";
}

function rowLabel(runtime: GridRuntime, path: GridPath, rowKey: string): string {
  try {
    const row = runtime.level(path).displayedRow(makeRowId(path, rowKey));
    const label = row?.columns.number ?? row?.columns.sku;
    return label ? String(label) : rowKey;
  } catch {
    return rowKey;
  }
}

const fmt = (v: unknown) =>
  typeof v === "string" ? JSON.stringify(v) : typeof v === "number" ? String(v) : String(v);

// ---------------------------------------------------------------------------
// Helpers over the public runtime
// ---------------------------------------------------------------------------

const linesPath = (rt: GridRuntime, orderKey: string) =>
  childPath(rt.root.path, orderKey, "lines");

/** The order the cursor is on, or the order whose lines hold the cursor. */
function activeOrderKey(rt: GridRuntime): string | null {
  const active = rt.activeRow();
  if (!active || active.row.kind !== "data") return null;
  if (active.level.path === rt.root.path) return rowKeyOfRowId(active.row.id);
  const m = /^orders\.(.+)\.lines$/.exec(active.level.path);
  return m ? m[1] : null;
}

/** Resolves once a level's source has published ready rows. */
function whenReady(level: GridLevelRuntime): Promise<void> {
  if (level.data.state().status === "ready") return Promise.resolve();
  return new Promise((resolve) => {
    const off = level.data.subscribe(() => {
      if (level.data.state().status === "ready") {
        off();
        resolve();
      }
    });
  });
}

/** The cells inside a range, in displayed row and column order. */
function cellsInRange(level: GridLevelRuntime, sel: CellSelectionState) {
  const rows = level.displayedRows().rows;
  const cols = level.schema.columns.map((c) => c.id);
  const r = [sel.anchor.rowId, sel.head.rowId].map((id) => rows.findIndex((x) => x.id === id));
  const c = [sel.anchor.colId, sel.head.colId].map((id) => cols.indexOf(id));
  if (r.includes(-1) || c.includes(-1)) return [];
  const out: { row: (typeof rows)[number]; colId: string }[] = [];
  for (let i = Math.min(...r); i <= Math.max(...r); i++) {
    for (let j = Math.min(...c); j <= Math.max(...c); j++) {
      out.push({ row: rows[i], colId: cols[j] });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Runtime construction: totals and undo live on the `saved` events
// ---------------------------------------------------------------------------

type UndoEntry = { readonly path: GridPath; readonly changes: readonly CellChange[] };

function buildRuntime(log: Log, undo: UndoEntry[]) {
  const tree = buildTree();
  const rt = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_ACTIVE_ROW,
    dataSource: inMemoryGridDataSource<OrderFilter>({
      schema,
      tree,
      levels: {
        orders: {
          sortMode: "client",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: (f) => {
            const q = f?.q.trim().toLowerCase() ?? "";
            const region = f?.region ?? null;
            if (!q && !region) return undefined;
            return (cols) =>
              (!region || cols.region === region) &&
              (!q ||
                ["number", "customer", "status"].some((k) =>
                  String(cols[k] ?? "").toLowerCase().includes(q),
                ));
          },
        },
        lines: { sortMode: "client", filterMode: "none", paginationMode: "none" },
      },
    }),
  });

  // Derived values: a line's total and its order's units and total follow
  // every saved edit, whether a key press, a paste, or a harness button made
  // it. The derived columns are written by this code only, so their own
  // saves are neither logged nor undoable.
  const DERIVED: Record<string, ReadonlySet<string>> = {
    orders: new Set(["units", "total"]),
    lines: new Set(["lineTotal"]),
  };
  const isDerived = (path: GridPath, colId: string) =>
    DERIVED[rt.schemaAt(path).name]?.has(colId) ?? false;
  let undoing = false;
  const recompute = (path: GridPath) => {
    const m = /^orders\.(.+)\.lines$/.exec(path);
    if (!m) return;
    const lines = rt.level(path);
    let units = 0;
    let total = 0;
    for (const row of lines.displayedRows().rows) {
      if (row.kind !== "data") continue;
      const qty = Number(row.columns.qty) || 0;
      const price = Number(row.columns.price) || 0;
      units += qty;
      total += qty * price;
      if (Number(row.columns.lineTotal) !== qty * price) {
        lines.writeCell({ rowId: row.id, colId: "lineTotal" }, qty * price);
      }
    }
    const orderId = makeRowId(rt.root.path, m[1]);
    if (rt.root.displayedRow(orderId)) {
      rt.root.applyChanges([
        { rowKey: m[1], colId: "units", value: units },
        { rowKey: m[1], colId: "total", value: total },
      ]);
    }
  };

  // The values each row held before its saves, for undo: a `saved` event
  // carries the new value, so the old one is read from here.
  const held = new Map<string, Record<string, unknown>>();
  const heldRow = (path: GridPath, rowKey: string): Record<string, unknown> => {
    const key = `${path} ${rowKey}`;
    let row = held.get(key);
    if (row === undefined) {
      const m = /^orders\.(.+)\.lines$/.exec(path);
      const order = tree.find((o) => o.rowKey === (m ? m[1] : rowKey));
      const lines = order?.children?.lines;
      const node = m
        ? (Array.isArray(lines) ? lines : []).find((l: TreeNode) => l.rowKey === rowKey)
        : order;
      const fresh: Record<string, unknown> = { ...node?.columns };
      held.set(key, fresh);
      return fresh;
    }
    return row;
  };

  // One call's saves (a paste, a batch) arrive together: they are one undo
  // step and one log line.
  let batch: { path: GridPath; changes: CellChange[]; text: string[] } | null = null;
  const flush = () => {
    const done = batch;
    batch = null;
    if (!done) return;
    log.push(
      "event",
      `saved · ${levelName(done.path)}`,
      done.text.length === 1 ? done.text[0] : `${done.text.length} cells`,
    );
    if (!undoing) undo.push({ path: done.path, changes: done.changes });
  };

  rt.on("saved", (e) => {
    const where = levelName(e.path);
    if (e.op.kind === "set") {
      const { rowKey, colId } = e.op;
      if (isDerived(e.path, colId)) return;
      const row = heldRow(e.path, rowKey);
      const oldValue = row[colId];
      row[colId] = e.value;
      if (batch && batch.path !== e.path) flush();
      if (!batch) {
        batch = { path: e.path, changes: [], text: [] };
        queueMicrotask(flush);
      }
      batch.changes.push({ rowKey, colId, value: oldValue });
      batch.text.push(`${rowLabel(rt, e.path, rowKey)}.${colId}: ${fmt(oldValue)} → ${fmt(e.value)}`);
    } else if (e.op.kind === "insert" && e.node) {
      held.set(`${e.path} ${e.node.rowKey}`, { ...e.node.columns });
      log.push("event", `saved · ${where}`, `insert ${e.node.rowKey}`);
    } else if (e.op.kind === "remove") {
      log.push("event", `saved · ${where}`, `remove ${e.op.rowKey}`);
    }
    recompute(e.path);
  });

  rt.on("failed", (e) => {
    log.push("event", `failed · ${levelName(e.path)}`, `${e.op.kind}: ${e.reason}`);
  });

  rt.on("cellSelectionChanged", (e) => {
    const s = e.selection;
    const detail =
      s && (s.anchor.rowId !== s.head.rowId || s.anchor.colId !== s.head.colId)
        ? `${levelName(e.path)}: ${s.anchor.colId} → ${s.head.colId}`
        : `${levelName(e.path)}: ${s ? "one cell" : "cleared"}`;
    log.push("event", "cellSelectionChanged", detail, "cellSelectionChanged");
  });

  // Cursor moves from any source, a key press included, show up here.
  rt.subscribeActiveRow(() => {
    const active = rt.activeRow();
    if (!active || active.row.kind !== "data") return;
    const c = active.row.columns;
    log.push(
      "event",
      "subscribeActiveRow",
      `${levelName(active.level.path)} · ${String(c.number ?? c.sku)}`,
      "subscribeActiveRow",
    );
  });

  rt.on("levelStatusChanged", (e) => {
    log.push("event", `levelStatusChanged · ${levelName(e.path)}`, e.status);
  });

  rt.root.childLevels?.subscribe(() => {
    log.push("event", "childLevels changed · orders", undefined, "childLevels changed");
  });

  return {
    rt,
    undoLast(): string | null {
      flush();
      const last = undo.pop();
      if (!last) return null;
      const code = `${levelName(last.path)}.applyChanges(${JSON.stringify(
        last.changes.map((c) => ({ rowKey: c.rowKey, colId: c.colId, value: c.value })),
      )})`;
      log.push("call", code);
      // The in-memory source saves in the call, so the undo's own saves
      // arrive before it returns, and are flushed unrecorded.
      undoing = true;
      try {
        rt.level(last.path).applyChanges(last.changes);
        flush();
      } catch (err) {
        log.push("event", "threw", err instanceof Error ? err.message : String(err));
      } finally {
        undoing = false;
      }
      return code;
    },
  };
}

// ---------------------------------------------------------------------------
// The harness
// ---------------------------------------------------------------------------

type Sort = "none" | "total-desc" | "customer-asc" | "status-asc";

const SORTS: Record<Sort, { label: string; value: readonly SortDescriptor[] | undefined }> = {
  none: { label: "As loaded", value: undefined },
  "total-desc": { label: "Total, high first", value: [{ colId: "total", direction: "desc" }] },
  "customer-asc": { label: "Customer A–Z", value: [{ colId: "customer", direction: "asc" }] },
  "status-asc": { label: "Status", value: [{ colId: "status", direction: "asc" }] },
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function RuntimeHarness() {
  const [log] = useState(createLog);
  const undoRef = useRef<UndoEntry[]>([]);
  const undoLastRef = useRef<() => string | null>(() => null);

  const runtime = useGridRuntimeEffect(() => {
    undoRef.current = [];
    log.clear();
    const built = buildRuntime(log, undoRef.current);
    undoLastRef.current = built.undoLast;
    return built.rt;
  }, [log]);

  if (!runtime) return null;
  return (
    <Harness
      runtime={runtime}
      log={log}
      undoLast={() => undoLastRef.current()}
      undoDepth={() => undoRef.current.length}
    />
  );
}

function Harness({
  runtime,
  log,
  undoLast,
  undoDepth,
}: {
  runtime: GridRuntime;
  log: Log;
  undoLast: () => string | null;
  undoDepth: () => number;
}) {
  const orders = runtime.root;
  const cursor = cursorManagerFor(runtime);
  const entries = useSyncExternalStore(log.subscribe, log.get, log.get);
  const active = useGridActiveRow(runtime);

  const [q, setQ] = useState("");
  const [region, setRegion] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("none");
  const [step, setStep] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const stopRef = useRef(false);

  // The selection readout follows the runtime's own selection event.
  const [selection, setSelection] = useState<{ path: GridPath; sel: CellSelectionState } | null>(
    null,
  );
  // Handlers read the ref, not render state: the script runs handlers built
  // by an earlier render.
  const selectionRef = useRef(selection);
  useEffect(
    () =>
      runtime.on("cellSelectionChanged", (e) => {
        const next = e.selection ? { path: e.path, sel: e.selection } : null;
        selectionRef.current = next;
        setSelection(next);
      }),
    [runtime],
  );

  const call = (code: string, run: () => unknown) => {
    log.push("call", code);
    try {
      const out = run();
      if (out instanceof Promise) out.catch((err) => log.push("event", "error", String(err)));
    } catch (err) {
      log.push("event", "threw", err instanceof Error ? err.message : String(err));
    }
  };

  // -- Query ------------------------------------------------------------
  const applyFilter = (next: OrderFilter) => {
    setQ(next.q);
    setRegion(next.region);
    const value = next.q || next.region ? next : undefined;
    return orders.data.query?.filter?.set(value);
  };
  const filterCode = (next: OrderFilter) =>
    next.q || next.region
      ? `orders.data.query.filter.set(${JSON.stringify(next)})`
      : "orders.data.query.filter.set(undefined)";

  const applySort = (next: Sort) => {
    setSort(next);
    return orders.data.query?.sort?.set(SORTS[next].value);
  };
  const sortCode = (next: Sort) =>
    `orders.data.query.sort.set(${SORTS[next].value ? JSON.stringify(SORTS[next].value) : "undefined"})`;

  // -- Cursor -----------------------------------------------------------
  const orderRows = () => orders.displayedRows().rows.filter((r) => r.kind === "data");

  const nextBlocked = () => {
    const rows = orderRows();
    const current = activeOrderKey(runtime);
    const start = rows.findIndex((r) => rowKeyOfRowId(r.id) === current);
    for (let i = 1; i <= rows.length; i++) {
      const row = rows[(start + i + rows.length) % rows.length];
      if (row.columns.status === "Blocked") return rowKeyOfRowId(row.id);
    }
    return null;
  };

  const stepInto = async (key: string) => {
    orders.childLevels?.expand(makeRowId(orders.path, key));
    const lines = runtime.level(linesPath(runtime, key));
    await whenReady(lines);
    const first = lines.displayedRows().rows.find((r) => r.kind === "data");
    if (first) cursor.moveCellCursorTo({ path: lines.path, rowId: first.id, colId: "qty" });
  };

  const selectQty = (key: string) => {
    const lines = runtime.level(linesPath(runtime, key));
    const rows = lines.displayedRows().rows.filter((r) => r.kind === "data");
    if (!rows.length) return;
    cursor.setCellRange(
      lines.path,
      { rowId: rows[0].id, colId: "qty" },
      { rowId: rows[rows.length - 1].id, colId: "qty" },
    );
  };

  // -- Editing ----------------------------------------------------------
  const bumpSelection = (by: number) => {
    const selection = selectionRef.current;
    if (!selection) return null;
    const level = runtime.level(selection.path);
    const changes: CellChange[] = [];
    for (const { row, colId } of cellsInRange(level, selection.sel)) {
      if (row.kind !== "data" || !EDITABLE_NUMBERS.has(colId)) continue;
      changes.push({ rowKey: rowKeyOfRowId(row.id), colId, value: Number(row.columns[colId]) + by });
    }
    return { level, changes };
  };

  // Rows under the cell range, else the cursor's row.
  const removalTargets = (): { code: string; targets: RowOperationTarget<"data">[] } => {
    const inRange = runtime.rowOperations
      .targets()
      .filter((t): t is RowOperationTarget<"data"> => t.row.kind === "data");
    if (inRange.length) {
      return { code: "runtime.rowOperations.remove(runtime.rowOperations.targets())", targets: inRange };
    }
    const active = runtime.activeRow();
    const target = active && active.level.dataRowTarget(active.row.id);
    if (!active || !target) return { code: "", targets: [] };
    return {
      code: `runtime.rowOperations.remove([${levelName(active.level.path)}.dataRowTarget(activeRow.id)])`,
      targets: [target],
    };
  };

  const removeRows = async (targets: RowOperationTarget<"data">[]) => {
    const result = await runtime.rowOperations.remove(targets);
    log.push(
      "event",
      `remove → ${result.kind}`,
      `${result.removed.length} row${result.removed.length === 1 ? "" : "s"} removed`,
    );
  };


  const lineSeq = useRef(1);
  const addLine = async (key: string) => {
    orders.childLevels?.expand(makeRowId(orders.path, key));
    const lines = runtime.level(linesPath(runtime, key));
    await whenReady(lines);
    const rowKey = `${key}-new${lineSeq.current++}`;
    await lines.createRow(lineNode(rowKey, ["NEW-ITEM", "New line item", 1, 10]));
    lines.focusRow(rowKey, { colId: "item" });
  };

  // -- The buttons ------------------------------------------------------
  const activeKey = activeOrderKey(runtime);
  const activeLabel = activeKey ? `SO-${activeKey}` : null;

  type Action = {
    id: string;
    label: string;
    hint?: string;
    disabled?: boolean;
    run: () => void;
  };

  const actions: Record<string, Action[]> = {
    Expansion: [
      {
        id: "expand-all",
        label: "Expand all",
        run: () => call("orders.childLevels.expandAll()", () => orders.childLevels?.expandAll()),
      },
      {
        id: "collapse-all",
        label: "Collapse all",
        run: () => call("orders.childLevels.collapseAll()", () => orders.childLevels?.collapseAll()),
      },
      {
        id: "toggle",
        label: activeLabel ? `Toggle ${activeLabel}` : "Toggle order",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (activeKey) call(`orders.childLevels.toggle(makeRowId(orders.path, "${activeKey}"))`, () =>
            orders.childLevels?.toggle(makeRowId(orders.path, activeKey)),
          );
        },
      },
    ],
    Cursor: [
      {
        id: "first",
        label: "First order",
        run: () => {
          const first = orderRows()[0];
          if (!first) return;
          const key = rowKeyOfRowId(first.id);
          call(`orders.focusRow("${key}", { colId: "customer" })`, () =>
            orders.focusRow(key, { colId: "customer" }),
          );
        },
      },
      {
        id: "blocked",
        label: "Next blocked order",
        run: () => {
          const key = nextBlocked();
          if (!key) return log.push("event", "no blocked order in view");
          call(`orders.focusRow("${key}", { colId: "status" })`, () =>
            orders.focusRow(key, { colId: "status" }),
          );
        },
      },
      {
        id: "into",
        label: activeLabel ? `Into ${activeLabel} lines` : "Into its lines",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (activeKey) call(
            `cursor.moveCellCursorTo({ path: childPath(orders.path, "${activeKey}", "lines"), rowId, colId: "qty" })`,
            () => stepInto(activeKey),
          );
        },
      },
    ],
    Selection: [
      {
        id: "select-qty",
        label: activeLabel ? `Select ${activeLabel} Qty` : "Select Qty column",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (activeKey) call(`cursor.setCellRange(lines(${activeKey}).path, firstQty, lastQty)`, async () => {
            orders.childLevels?.expand(makeRowId(orders.path, activeKey));
            await whenReady(runtime.level(linesPath(runtime, activeKey)));
            selectQty(activeKey);
          });
        },
      },
      {
        id: "clear-range",
        label: "Clear range",
        disabled: !selection,
        run: () => {
          const selection = selectionRef.current;
          if (selection) call(`cursor.clearCellRange(${levelName(selection.path)}.path)`, () =>
            cursor.clearCellRange(selection.path),
          );
        },
      },
    ],
    Editing: [
      {
        id: "bump",
        label: "+1 to selected numbers",
        disabled: !selection,
        run: () => {
          const plan = bumpSelection(1);
          if (!plan || !plan.changes.length) return log.push("event", "no editable numbers in range");
          call(
            `${levelName(plan.level.path)}.applyChanges([${plan.changes.length} changes])`,
            () => plan.level.applyChanges(plan.changes),
          );
        },
      },
      {
        id: "ship",
        label: activeLabel ? `Ship ${activeLabel}` : "Mark shipped",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (activeKey) call(
            `orders.writeCell({ rowId: makeRowId(orders.path, "${activeKey}"), colId: "status" }, "Shipped")`,
            () => orders.writeCell({ rowId: makeRowId(orders.path, activeKey), colId: "status" }, "Shipped"),
          );
        },
      },
      {
        id: "edit",
        label: activeLabel ? `Edit ${activeLabel} customer` : "Edit customer",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (!activeKey) return;
          const coord = { rowId: makeRowId(orders.path, activeKey), colId: "customer" };
          call(`controllerFor(runtime, orders.path).startEdit(coord, "enter")`, () => {
            cursor.moveCellCursorTo({ path: orders.path, ...coord });
            controllerFor(runtime, orders.path).startEdit(coord, "enter");
          });
        },
      },
      {
        id: "paste",
        label: "Paste 2×2 at cursor",
        disabled: !active || active.level.path === orders.path,
        run: () => {
          const active = runtime.activeRow();
          if (!active) return;
          const level = active.level;
          call(`${levelName(level.path)}.pasteCells([["3", "40"], ["5", "12"]], "tabular")`, () =>
            level.pasteCells([
              ["3", "40"],
              ["5", "12"],
            ], "tabular"),
          );
        },
      },
      {
        id: "undo",
        label: "Undo last edit",
        run: () => {
          if (!undoDepth()) return log.push("event", "nothing to undo");
          log.push("call", "// undo: write back the values the last saves replaced");
          undoLast();
        },
      },
    ],
    Rows: [
      {
        id: "add-line",
        label: activeLabel ? `Add line to ${activeLabel}` : "Add a line",
        disabled: !activeKey,
        run: () => {
          const activeKey = activeOrderKey(runtime);
          if (activeKey) call(`lines(${activeKey}).createRow({ rowKey, levelName: "lines", columns })`, () =>
            addLine(activeKey),
          );
        },
      },
      {
        id: "remove",
        label: "Remove rows",
        disabled: !active,
        run: () => {
          const { code, targets } = removalTargets();
          if (!targets.length) return log.push("event", "no data row under the cursor or range");
          call(code, () => removeRows(targets));
        },
      },
    ],
  };

  const allActions = Object.values(actions).flat();
  const byId = (id: string) => allActions.find((a) => a.id === id)!;

  // -- The script ---------------------------------------------------------
  const script: { say: string; run: () => unknown }[] = [
    {
      say: "Filter to the North region",
      run: () => call(filterCode({ q: "", region: "North" }), () => applyFilter({ q: "", region: "North" })),
    },
    {
      say: "Sort by total, high first",
      run: () => call(sortCode("total-desc"), () => applySort("total-desc")),
    },
    {
      say: "Put the cursor on the first order",
      run: () => {
        const key = rowKeyOfRowId(orderRows()[0].id);
        call(`orders.focusRow("${key}", { colId: "customer" })`, () =>
          orders.focusRow(key, { colId: "customer" }),
        );
      },
    },
    {
      say: "Open its lines and step the cursor into them",
      run: () => {
        const key = activeOrderKey(runtime)!;
        call(
          `cursor.moveCellCursorTo({ path: childPath(orders.path, "${key}", "lines"), rowId, colId: "qty" })`,
          () => stepInto(key),
        );
      },
    },
    {
      say: "Select the Qty column of those lines",
      run: () => {
        const key = activeOrderKey(runtime)!;
        call(`cursor.setCellRange(lines(${key}).path, firstQty, lastQty)`, () => selectQty(key));
      },
    },
    { say: "Add 1 to every selected quantity", run: () => byId("bump").run() },
    { say: "Mark the order shipped", run: () => byId("ship").run() },
    { say: "Undo the last edit", run: () => byId("undo").run() },
    { say: "Jump to the next blocked order", run: () => {
      call(filterCode({ q: "", region: null }), () => applyFilter({ q: "", region: null }));
      const key = nextBlocked();
      if (key) call(`orders.focusRow("${key}", { colId: "status" })`, () => orders.focusRow(key, { colId: "status" }));
    } },
    {
      say: "Put the sort back and collapse everything",
      run: () => {
        call(sortCode("none"), () => applySort("none"));
        call("orders.childLevels.collapseAll()", () => orders.childLevels?.collapseAll());
      },
    },
  ];

  const play = async () => {
    if (playing) {
      stopRef.current = true;
      return;
    }
    stopRef.current = false;
    setPlaying(true);
    log.push("call", "// script: the same calls, on a timer");
    try {
      for (const s of script) {
        if (stopRef.current) break;
        setStep(s.say);
        s.run();
        await wait(1400);
      }
    } finally {
      setStep(null);
      setPlaying(false);
    }
  };

  // -- Readouts -----------------------------------------------------------
  const activeText = (() => {
    if (!active || active.row.kind !== "data") return "none";
    const c = active.row.columns;
    if (active.level.path === orders.path) {
      return `${c.number} · ${c.customer} · ${c.status}`;
    }
    return `${levelName(active.level.path)} · ${c.sku} · qty ${c.qty}`;
  })();

  const selectionText = (() => {
    if (!selection) return "none";
    try {
      const level = runtime.level(selection.path);
      const cells = cellsInRange(level, selection.sel);
      const nums = cells
        .map(({ row, colId }) => row.columns[colId])
        .filter((v): v is number => typeof v === "number");
      const sum = nums.reduce((s, n) => s + n, 0);
      return `${cells.length} cell${cells.length === 1 ? "" : "s"}${nums.length ? ` · sum ${sum.toLocaleString()}` : ""}`;
    } catch {
      return "none";
    }
  })();

  return (
    <div className="rth">
      <div className="rth__bar">
        <div className="rth__query">
          <input
            type="search"
            className="rth__search"
            placeholder="Search orders, customers, status"
            aria-label="Search orders"
            value={q}
            onChange={(e) => {
              const next = { q: e.target.value, region };
              call(filterCode(next), () => applyFilter(next));
            }}
          />
          <div className="rth__chips" role="group" aria-label="Region">
            {[null, ...REGIONS].map((r) => (
              <button
                key={r ?? "all"}
                type="button"
                aria-pressed={region === r}
                onClick={() => {
                  const next = { q, region: r };
                  call(filterCode(next), () => applyFilter(next));
                }}
              >
                {r ?? "All regions"}
              </button>
            ))}
          </div>
          <label className="rth__sort">
            <span>Sort</span>
            <select
              value={sort}
              onChange={(e) => {
                const next = e.target.value as Sort;
                call(sortCode(next), () => applySort(next));
              }}
            >
              {(Object.keys(SORTS) as Sort[]).map((s) => (
                <option key={s} value={s}>
                  {SORTS[s].label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button type="button" className="rth__play" aria-pressed={playing} onClick={play}>
          {playing ? "Stop" : "Play the script"}
        </button>
      </div>

      <div className="rth__body">
        <div className="rth__controls">
          {Object.entries(actions).map(([group, list]) => (
            <div className="rth__group" key={group}>
              <span className="rth__group-name">{group}</span>
              {list.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={a.disabled || playing}
                  // Keep DOM focus where it is: a press on a harness button
                  // would otherwise pull focus out of the grid first.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={a.run}
                >
                  {a.label}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="rth__grid">
          <div className="rth__status" aria-live="polite">
            <span>
              <b>Active row</b> {activeText}
            </span>
            <span>
              <b>Range</b> {selectionText}
            </span>
            {step && <span className="rth__step">{step}</span>}
          </div>
          <div className="rth__table">
            <GridRuntimeProvider runtime={runtime}>
              <GridCopyContextMenu presentation="tabular">
                <GridLevel path={orders.path} chrome={presetChrome} presentation="tabular" />
              </GridCopyContextMenu>
            </GridRuntimeProvider>
          </div>
        </div>

        <aside className="rth__log" aria-label="Runtime calls and events">
          <div className="rth__log-head">
            <span>Calls and events</span>
            <button type="button" onClick={() => log.clear()}>
              Clear
            </button>
          </div>
          <pre className="rth__legend">
            {"const orders = runtime.root;\nconst cursor = cursorManagerFor(runtime);"}
          </pre>
          <ol className="rth__entries">
            {entries.length === 0 && (
              <li className="rth__empty">
                Press a button, or click into the grid and use the keyboard. Both reach the
                same runtime, so both log here.
              </li>
            )}
            {entries.map((e) => (
              <li key={e.id} data-kind={e.kind}>
                <code>{e.text}</code>
                {e.repeat > 1 && <span className="rth__repeat">×{e.repeat}</span>}
                {e.detail && <span className="rth__detail">{e.detail}</span>}
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}
