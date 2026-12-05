// Landing showcase: a freight desk's spot-rate board. Rates tick in while the
// board is on screen: a timer writes a new rate, weekly change, and trend
// point for one lane through the runtime, exactly as a websocket feed would.
// Green and red moves, the 12-week sparkline, the signal arrows, the tinted
// "vs last year" cells, and the price flash are all `renderCell`, so every
// column still sorts and copies its plain value. The Quote column is an
// ordinary editable currency cell. Its classes (`frt-*`) live in
// src/styles/landing.css.
import { useEffect, useRef } from "react";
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
  column,
  columnPreset,
  currency,
  percentage,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const dollars = (value: unknown) =>
  value == null || value === "" ? "" : `$${Number(value).toLocaleString("en-US")}`;

const signedPct = (value: unknown) => {
  const n = Number(value ?? 0);
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(1)}%`;
};

function Sparkline({ points }: { points: readonly number[] }) {
  if (points.length < 2) return null;
  const w = 92;
  const h = 22;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const xy = points.map((p, i) => [
    (i / (points.length - 1)) * w,
    h - 2 - ((p - min) / span) * (h - 4),
  ]);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const up = points[points.length - 1] >= points[0];
  const [lx, ly] = xy[xy.length - 1];
  return (
    <svg
      className={`frt-spark frt-spark--${up ? "up" : "down"}`}
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      aria-hidden="true"
    >
      <polygon points={`0,${h} ${line} ${w},${h}`} className="frt-spark__area" />
      <polyline points={line} className="frt-spark__line" />
      <circle cx={lx} cy={ly} r="2.2" className="frt-spark__dot" />
    </svg>
  );
}

const signals = [
  { value: "surging", label: "Surging" },
  { value: "rising", label: "Rising" },
  { value: "easing", label: "Easing" },
  { value: "falling", label: "Falling" },
];

function signalFor(change: number): string {
  if (change >= 0.06) return "surging";
  if (change >= 0) return "rising";
  if (change > -0.06) return "easing";
  return "falling";
}

const arrows: Record<string, string> = {
  surging: "M3 9.5 8 4.5l5 5M3 13.5l5-5 5 5",
  rising: "M3 11 8 6l5 5",
  easing: "M3 6l5 5 5-5",
  falling: "M3 3.5l5 5 5-5M3 7.5l5 5 5-5",
};

const schema: GridSchema = {
  rootLevel: "lanes",
  levels: {
    lanes: {
      name: "lanes",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({
          id: "lane",
          name: "Lane",
          edit: "none",
          width: { min: 200 },
          renderCell: ({ row, defaultContent }) => (
            <span className="frt-lane">
              <span className="frt-lane__name">{defaultContent}</span>
              <span className="frt-lane__mode">
                {row.kind === "data" ? String(row.columns.mode ?? "") : ""}
              </span>
            </span>
          ),
        }),
        currency({
          id: "rate",
          name: "Spot rate",
          edit: "none",
          format: dollars,
          width: { min: 92, max: 104 },
          renderCell: ({ row, defaultContent }) => {
            const moved = row.kind === "data" ? String(row.columns.moved ?? "") : "";
            const tick = row.kind === "data" ? String(row.columns.tick ?? 0) : "0";
            return (
              <span key={tick} className={moved ? `frt-flash frt-flash--${moved}` : undefined}>
                {defaultContent}
              </span>
            );
          },
        }),
        percentage({
          id: "change",
          name: "Chg 1W",
          edit: "none",
          format: signedPct,
          width: { min: 80, max: 92 },
          renderCell: ({ value, defaultContent }) => (
            <span className={Number(value) < 0 ? "frt-down" : "frt-up"}>{defaultContent}</span>
          ),
        }),
        column({
          id: "trend",
          name: "12 weeks",
          edit: "none",
          sortable: false,
          width: { min: 108, max: 116 },
          format: (value) => (Array.isArray(value) ? value.join(" ") : ""),
          renderCell: ({ value }) => (
            <Sparkline points={Array.isArray(value) ? (value as number[]) : []} />
          ),
        }),
        select({
          id: "signal",
          name: "Signal",
          edit: "none",
          width: { min: 104, max: 116 },
          options: signals,
          renderCell: ({ value, defaultContent }) => {
            const v = String(value ?? "");
            const up = v === "surging" || v === "rising";
            return (
              <span className={`frt-signal ${up ? "frt-up" : "frt-down"}`}>
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d={arrows[v] ?? ""} />
                </svg>
                {defaultContent}
              </span>
            );
          },
        }),
        currency({
          id: "yoy",
          name: "vs last year",
          edit: "none",
          width: { min: 98, max: 110 },
          format: (value) => {
            const n = Number(value ?? 0);
            return `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US")}`;
          },
          renderCell: ({ value, defaultContent }) => (
            <span className={`frt-tint ${Number(value) < 0 ? "frt-tint--down frt-down" : "frt-tint--up frt-up"}`}>
              {defaultContent}
            </span>
          ),
        }),
        percentage({
          id: "capacity",
          name: "Space left",
          edit: "none",
          width: { min: 84, max: 96 },
        }),
        currency({
          id: "quote",
          name: "Your quote",
          edit: "default",
          format: dollars,
          zeroDisplay: "blank",
          width: { min: 92, max: 104 },
        }),
      ],
    },
  },
};

type Raw = readonly [
  key: string,
  lane: string,
  mode: string,
  rate: number,
  weekOpen: number,
  lastYear: number,
  capacity: number,
  quote: number | null,
];

const raw: readonly Raw[] = [
  ["sha-rtm", "Shanghai → Rotterdam", "Ocean · 40ft container", 3120, 2860, 1840, 0.18, 3050],
  ["ngb-lax", "Ningbo → Los Angeles", "Ocean · 40ft container", 2480, 2610, 2210, 0.34, null],
  ["sin-gen", "Singapore → Genoa", "Ocean · 40ft container", 2905, 2790, 1980, 0.22, null],
  ["bom-fxt", "Mumbai → Felixstowe", "Ocean · 20ft container", 1460, 1590, 1720, 0.41, 1420],
  ["hkg-ord", "Hong Kong → Chicago", "Air · per 100 kg", 412, 371, 458, 0.09, null],
  ["fra-jfk", "Frankfurt → New York", "Air · per 100 kg", 286, 301, 262, 0.27, 280],
  ["pus-sea", "Busan → Seattle", "Ocean · 40ft container", 2210, 2145, 2390, 0.3, null],
  ["sao-ham", "Santos → Hamburg", "Ocean · 40ft reefer", 4380, 3990, 3540, 0.12, null],
  ["dxb-nbo", "Dubai → Nairobi", "Air · per 100 kg", 198, 214, 176, 0.38, null],
];

function seededTrend(key: string, end: number, start: number): number[] {
  let seed = [...key].reduce((s, c) => s * 31 + c.charCodeAt(0), 7) >>> 0;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return Array.from({ length: 12 }, (_, i) => {
    const t = i / 11;
    const base = start + (end - start) * t;
    return Math.round(base * (1 + (rand() - 0.5) * 0.08 * (1 - t)));
  });
}

const weekOpen = new Map(raw.map(([key, , , , open]) => [key, open]));

const tree: TreeNode[] = raw.map(([rowKey, lane, mode, rate, open, lastYear, capacity, quote]) => {
  const change = rate / open - 1;
  return {
    rowKey,
    levelName: "lanes",
    columns: {
      lane,
      mode,
      rate,
      change,
      trend: seededTrend(rowKey, rate, lastYear),
      signal: signalFor(change),
      yoy: rate - lastYear,
      capacity,
      quote,
      moved: "",
      tick: 0,
    },
  };
});

const presetChrome = columnPreset.chrome();

export default function FreightRates() {
  const frame = useRef<HTMLDivElement>(null);
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            lanes: { sortMode: "client", paginationMode: "none", filterMode: "none" },
          },
        }),
      }),
    [],
  );

  // The feed: while the board is on screen, one lane reprices every
  // couple of seconds.
  useEffect(() => {
    if (!runtime || !frame.current) return;
    let visible = false;
    let tick = 0;
    let lastKey: string | null = null;
    const io = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
    io.observe(frame.current);
    const timer = window.setInterval(() => {
      if (!visible || document.hidden) return;
      const rows = runtime.root.displayedRows().rows.filter((r) => r.kind === "data");
      if (rows.length === 0) return;
      const row = rows[Math.floor(Math.random() * rows.length)];
      if (row.kind !== "data") return;
      const key = row.source.rowKey;
      const rate = Number(row.columns.rate);
      const step = (Math.random() - 0.45) * 0.035;
      const next = Math.max(1, Math.round(rate * (1 + step)));
      const change = next / (weekOpen.get(key) ?? next) - 1;
      const trend = [...((row.columns.trend as number[]) ?? [])];
      trend[trend.length - 1] = next;
      const yoy = Number(row.columns.yoy) + (next - rate);
      tick += 1;
      runtime.root.applyChanges([
        ...(lastKey && lastKey !== key
          ? [{ rowKey: lastKey, colId: "moved", value: "" }]
          : []),
        { rowKey: key, colId: "rate", value: next },
        { rowKey: key, colId: "change", value: change },
        { rowKey: key, colId: "trend", value: trend },
        { rowKey: key, colId: "signal", value: signalFor(change) },
        { rowKey: key, colId: "yoy", value: yoy },
        { rowKey: key, colId: "moved", value: next >= rate ? "up" : "down" },
        { rowKey: key, colId: "tick", value: tick },
      ]);
      lastKey = key;
    }, 1600);
    return () => {
      window.clearInterval(timer);
      io.disconnect();
    };
  }, [runtime]);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="frt" data-theme="light" ref={frame}>
        <div className="frt__head">
          <p className="frt__title">
            <span className="frt__live" aria-hidden="true" />
            Spot rates
          </p>
          <p className="frt__meta">USD · repriced live · click a header to sort</p>
        </div>
        <GridCopyContextMenu presentation="tabular">
          <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
        </GridCopyContextMenu>
      </div>
    </GridRuntimeProvider>
  );
}
