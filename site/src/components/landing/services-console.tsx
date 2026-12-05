// Landing showcase: an ops team's services sheet. One tree level
// (environments, then their services) under a single header, drawn dense
// and gridded: environment rows are plum bands, every service is one line,
// and a LIVE / PAUSED chip leads each row. The chip is a cell activation
// (click, Space, or Enter) that writes through the runtime; Status keeps its
// select editor under a `renderCell` dot; CPU is a small bar. After every
// write, each environment band recounts its live services, traffic, and
// cost. Its classes (`svc-*`) live in src/styles/landing.css.
import type { ReactNode } from "react";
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
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  boolean,
  columnPreset,
  currency,
  number,
  percentage,
  select,
  text,
} from "@nuagrid/grid/column-preset";

type Kind = "web" | "api" | "db" | "cache" | "queue" | "cron" | "storage" | "env";

const glyphs: Record<Exclude<Kind, "env">, ReactNode> = {
  web: <path d="M2.5 4.5h11v8h-11zM2.5 7h11" />,
  api: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM2.5 8h11M8 2.5c1.6 1.7 2.2 3.5 2.2 5.5S9.6 11.8 8 13.5C6.4 11.8 5.8 10 5.8 8S6.4 4.2 8 2.5z" />,
  db: <path d="M3.5 4.2c0-1 2-1.7 4.5-1.7s4.5.7 4.5 1.7v7.6c0 1-2 1.7-4.5 1.7s-4.5-.7-4.5-1.7zM3.5 4.2c0 1 2 1.7 4.5 1.7s4.5-.7 4.5-1.7M3.5 8c0 1 2 1.7 4.5 1.7s4.5-.7 4.5-1.7" />,
  cache: <path d="M9 2 4 9h4l-1 5 5-7H8z" />,
  queue: <path d="M3 5h10M3 8h10M3 11h6" />,
  cron: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3l2 1.5" />,
  storage: <path d="M2.5 5 8 2.5 13.5 5v6L8 13.5 2.5 11zM2.5 5 8 7.5 13.5 5M8 7.5v6" />,
};

// The runtime the LIVE chip writes through. A schema is plain data built
// once, so the activation reaches the runtime the component creates for it.
let liveRuntime: GridRuntime | null = null;

const isEnv = (cols: Record<string, unknown>) => cols.kind === "env";

const power = boolean({
  id: "on",
  name: "",
  edit: "none",
  width: { min: 78, max: 84 },
  renderCell: ({ value, row }) => {
    if (row.kind !== "data" || isEnv(row.columns)) return null;
    const on = value === true;
    return (
      <span
        className={`svc-chip svc-chip--${on ? "on" : "off"}`}
        role="switch"
        aria-checked={on}
        aria-label={`${String(row.columns.name)} live`}
      >
        {on ? "Live" : "Paused"}
      </span>
    );
  },
  activation: {
    startsOn: ["click", "space", "enter"],
    describe: ({ value }) => ({
      label: value === true ? "Pause service" : "Resume service",
      availability: { kind: "enabled" },
    }),
    run: ({ row, value, path }) => {
      if (!liveRuntime || row.kind !== "data" || isEnv(row.columns)) return;
      const next = value !== true;
      liveRuntime.level(path).applyChanges([
        { rowKey: row.source.rowKey, colId: "on", value: next },
        { rowKey: row.source.rowKey, colId: "status", value: next ? "running" : "stopped" },
      ]);
    },
  },
});

const service = withTreeColumn(
  text({
    id: "name",
    name: "Service",
    edit: "default",
    width: { min: 180 },
    renderCell: ({ row, defaultContent }) => {
      const cols = row.kind === "data" ? row.columns : {};
      const kind = String(cols.kind ?? "env") as Kind;
      if (kind === "env") {
        return (
          <span className="svc-env">
            {defaultContent}
            <span className="svc-env__count">{String(cols.summary ?? "")}</span>
          </span>
        );
      }
      return (
        <span className="svc-name">
          <svg className="svc-glyph" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            {glyphs[kind]}
          </svg>
          {defaultContent}
        </span>
      );
    },
  }),
);

const status = select({
  id: "status",
  name: "Health",
  edit: "default",
  width: { min: 104, max: 110 },
  options: [
    { value: "running", label: "Healthy" },
    { value: "degraded", label: "Degraded" },
    { value: "idle", label: "Idle" },
    { value: "stopped", label: "Stopped" },
  ],
  renderCell: ({ value, defaultContent }) =>
    value ? (
      <span className={`svc-health svc-health--${String(value)}`}>{defaultContent}</span>
    ) : null,
});

const region = text({
  id: "region",
  name: "Region",
  edit: "default",
  width: { min: 96, max: 104 },
  renderCell: ({ defaultContent }) => <span className="svc-mono">{defaultContent}</span>,
});

const replicas = number({
  id: "replicas",
  name: "Pods",
  edit: "default",
  zeroDisplay: "dot",
  width: { min: 60, max: 68 },
});

const cpu = percentage({
  id: "cpu",
  name: "CPU",
  edit: "none",
  width: { min: 100, max: 108 },
  renderCell: ({ value, row, defaultContent }) => {
    if (row.kind !== "data" || isEnv(row.columns)) return null;
    if (row.columns.on !== true) return <span className="svc-dim">·</span>;
    const share = Math.max(0, Math.min(1, Number(value ?? 0)));
    return (
      <span className={`svc-cpu${share > 0.75 ? " svc-cpu--hot" : ""}`}>
        <span className="svc-cpu__track" aria-hidden="true">
          <span className="svc-cpu__fill" style={{ width: `${share * 100}%` }} />
        </span>
        {defaultContent}
      </span>
    );
  },
});

const rpm = number({
  id: "rpm",
  name: "Req / min",
  edit: "none",
  zeroDisplay: "dot",
  width: { min: 86, max: 96 },
  renderCell: ({ row, defaultContent }) =>
    row.kind === "data" && !isEnv(row.columns) && row.columns.on !== true ? (
      <span className="svc-dim">·</span>
    ) : (
      defaultContent
    ),
});

const cost = currency({
  id: "cost",
  name: "Spend today",
  edit: "none",
  format: (value) => `$${Number(value ?? 0).toFixed(2)}`,
  width: { min: 104, max: 112 },
});

const schema: GridSchema = {
  rootLevel: "services",
  levels: {
    services: {
      name: "services",
      rowHeaderColumn: "none",
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
      options: {},
      rowAttributes: (row) => ({
        kind: isEnv(row.columns) ? "group" : "item",
        live: isEnv(row.columns) ? undefined : String(row.columns.on === true),
      }),
      columns: [power, service, status, region, replicas, cpu, rpm, cost],
    },
  },
};

type Raw = readonly [
  key: string,
  parent: string | null,
  kind: Kind,
  name: string,
  region: string,
  replicas: number,
  status: string,
  cpu: number,
  rpm: number,
  cost: number,
];

const raw: readonly Raw[] = [
  ["prod", null, "env", "production", "", 0, "", 0, 0, 0],
  ["p-web", "prod", "web", "storefront", "edge ×12", 24, "running", 0.34, 18400, 41.2],
  ["p-api", "prod", "api", "orders-api", "eu-west-1", 6, "running", 0.62, 5200, 58.75],
  ["p-db", "prod", "db", "postgres-primary", "eu-west-1", 1, "running", 0.81, 31000, 96.4],
  ["p-cache", "prod", "cache", "session-cache", "eu-west-1", 2, "degraded", 0.47, 44000, 12.3],
  ["p-queue", "prod", "queue", "fulfilment-worker", "eu-west-1", 4, "running", 0.28, 1200, 9.8],
  ["stage", null, "env", "staging", "", 0, "", 0, 0, 0],
  ["s-web", "stage", "web", "storefront", "edge ×2", 2, "running", 0.08, 310, 4.1],
  ["s-api", "stage", "api", "orders-api", "us-east-1", 1, "idle", 0.02, 12, 0.9],
  ["s-db", "stage", "db", "postgres", "us-east-1", 1, "running", 0.12, 640, 11.6],
  ["s-cron", "stage", "cron", "invoice-runner", "us-east-1", 0, "stopped", 0, 0, 0],
  ["pr", null, "env", "preview/pr-482", "", 0, "", 0, 0, 0],
  ["r-web", "pr", "web", "storefront", "edge ×1", 1, "running", 0.05, 40, 1.2],
  ["r-files", "pr", "storage", "product-images", "eu-west-1", 0, "stopped", 0, 0, 0.3],
];

const childrenOf = new Map<string, string[]>();
for (const [key, parent] of raw) {
  if (parent) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), key]);
}

function groupSummary(rows: Map<string, Record<string, unknown>>, env: string) {
  const kids = (childrenOf.get(env) ?? []).map((k) => rows.get(k) ?? {});
  const live = kids.filter((c) => c.on === true);
  const sum = (list: Record<string, unknown>[], id: string) =>
    list.reduce((s, c) => s + Number(c[id] ?? 0), 0);
  return {
    summary: `${live.length}/${kids.length} live`,
    replicas: sum(live, "replicas"),
    rpm: sum(live, "rpm"),
    cost: Math.round(sum(kids, "cost") * 100) / 100,
  };
}

const seedRows = new Map<string, Record<string, unknown>>(
  raw.map(([key, parent_id, kind, name, region, replicas, status, cpu, rpm, cost]) => [
    key,
    {
      parent_id,
      kind,
      name,
      region,
      replicas,
      status,
      cpu,
      rpm,
      cost,
      on: kind === "env" ? null : status !== "stopped",
    },
  ]),
);
for (const env of childrenOf.keys()) Object.assign(seedRows.get(env)!, groupSummary(seedRows, env));

const tree: TreeNode[] = [...seedRows].map(([rowKey, columns]) => ({
  rowKey,
  levelName: "services",
  columns,
}));

const presetChrome = columnPreset.chrome();

export default function ServicesConsole() {
  const runtime = useGridRuntimeEffect(() => {
    const rt = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource<string>({
        schema,
        tree,
        levels: {
          services: {
            sortMode: "none",
            paginationMode: "none",
            filterMode: "client",
            treeMatchContext: "ancestors",
            compileFilter: (search) => {
              const needle = search?.trim().toLowerCase();
              if (!needle) return undefined;
              return (cols) =>
                ["name", "region", "status"].some((k) =>
                  String(cols[k] ?? "").toLowerCase().includes(needle),
                );
            },
          },
        },
      }),
    });
    liveRuntime = rt;

    // A health picked in the Health editor moves the chip with it, and each
    // environment band recounts its live services, pods, traffic, and cost.
    let syncing = false;
    rt.on("saved", () => {
      if (syncing) return;
      syncing = true;
      try {
        const rows = new Map<string, Record<string, unknown>>();
        for (const row of rt.root.displayedRows().rows) {
          if (row.kind === "data") rows.set(row.source.rowKey, { ...row.columns });
        }
        const changes: CellChange[] = [];
        for (const [key, cols] of rows) {
          if (isEnv(cols)) continue;
          const on = cols.status !== "stopped";
          if (cols.on !== on) {
            changes.push({ rowKey: key, colId: "on", value: on });
            cols.on = on;
          }
        }
        for (const env of childrenOf.keys()) {
          const cols = rows.get(env);
          if (!cols) continue;
          for (const [id, value] of Object.entries(groupSummary(rows, env))) {
            if (cols[id] !== value) changes.push({ rowKey: env, colId: id, value });
          }
        }
        if (changes.length > 0) rt.root.applyChanges(changes);
      } finally {
        syncing = false;
      }
    });
    return rt;
  }, []);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="svc" data-theme="light">
        <div className="svc__bar">
          <span className="svc__crumbs">
            Kestrel Outfitters <span aria-hidden="true">/</span> <strong>services</strong>
          </span>
          <input
            className="svc__search"
            type="search"
            placeholder="filter: name, region, health"
            aria-label="Filter services"
            onChange={(event) =>
              void runtime.root.data.query?.filter?.set(event.target.value)
            }
          />
        </div>
        <div className="svc__sheet">
          <GridCopyContextMenu presentation="tabular">
            <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
          </GridCopyContextMenu>
        </div>
      </div>
    </GridRuntimeProvider>
  );
}
