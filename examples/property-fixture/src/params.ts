// The scenario, read once from the URL: shape, row count, data source,
// latency, failure rate, REST faults, in-memory latency, seed, interaction preset, presentation, drafts,
// click activation, rollups, page size, boundary loads and their delay, the column set, StrictMode and forced faults. The same URL always gives the same grid. Every unknown or
// malformed value falls back to its default silently: throwing or logging would fail
// Bombadil's default properties on the first state. A parameter that only
// takes effect with another one (a REST fault without `source=rest`,
// `pageSize` on a tree) is dropped the same way, and its name is listed in
// `inert`, at the branch that drops it; scripts/url-check.mts fails on any
// documented URL with an inert parameter.

import {
  CELL_EDITING_GRID,
  CELL_EDITING_NO_SELECTION_GRID,
  CELL_GRID_WITH_ACTIVE_ROW,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW,
  CELL_PRIMARY_WITH_SIDE_PANEL_ROW,
  ROW_MULTISELECT_LIST,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
  type GridInteractionConfig,
  type GridPresentation,
} from "@nuagrid/grid";
import {
  MAX_ROWS,
  askedPageSize,
  clampInt,
  memoryLatencyOn,
  readLatency,
  readPageSize,
  readShape,
  readSource,
  type Shape,
} from "../shared/scenario";

export const INTERACTION_PRESETS = {
  CELL_EDITING_GRID,
  CELL_EDITING_NO_SELECTION_GRID,
  CELL_GRID_WITH_ACTIVE_ROW,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  CELL_PRIMARY_WITH_SIDE_PANEL_ROW,
  CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
  ROW_MULTISELECT_LIST,
} as const satisfies Record<string, GridInteractionConfig>;
export type InteractionName = keyof typeof INTERACTION_PRESETS;

export const DEFAULT_INTERACTION: InteractionName =
  "CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION";

export type Scenario = {
  readonly shape: Shape;
  readonly rows: number;
  readonly source: "memory" | "rest";
  readonly latency: number;
  readonly failRate: number;
  // REST fault injection (`source=rest` only): the URL parameters `apply`,
  // `rootLoadFail`, `childLoadFail`, `removeFail`, `reorder`, `hang` and
  // `hangMs`, parsed in `readScenario`. What each does is
  // src/sources/rest.ts's rule (its header comment).
  readonly applyOn: "answer" | "arrival";
  readonly rootLoadFail: number;
  readonly childLoadFail: number;
  readonly removeFail: number;
  readonly reorder: number;
  readonly hang: number;
  readonly hangMs: number;
  // The server modes (`source=rest` only; src/sources/rest.ts header,
  // README "Server modes"): `replica=sticky` and `readLag=TICKS` (reads
  // trail the server by that many ledger ticks), the misbehaving faults
  // `lagRead`, `missingValues`, `failAfter`, `recreate`, `lateApply` and
  // `lateMs`, `normalize=1`, `derived=1` (nested shape), and `clients=2`
  // (a second client writes to the same server).
  readonly replica: "none" | "sticky";
  readonly readLag: number;
  readonly lagRead: number;
  readonly missingValues: number;
  readonly failAfter: number;
  readonly recreate: number;
  readonly lateApply: number;
  readonly lateMs: number;
  readonly normalize: boolean;
  readonly derived: boolean;
  readonly clients: 1 | 2;
  // `refreshDelay=MS` (`source=rest` only): how long a level waits after its
  // writes go quiet before the grid fetches it again (the REST adapter's
  // `refreshDelay`; the grid's own default is 5000 ms). The fixture's
  // default is 50 ms: short enough that the settled rules judge soon after
  // a burst of writes, long enough that a burst costs one fetch and the
  // levels show `updating` in between. The in-memory source's is always 0.
  readonly refreshDelay: number;
  readonly seed: number;
  readonly interactionName: InteractionName;
  readonly interaction: GridInteractionConfig;
  readonly presentation: GridPresentation;
  readonly drafts: boolean;
  // `clickActivation=1`: one column per level has
  // a cell activation that starts on a click (src/schema.ts
  // `CLICK_ACTIVATION_COLUMN`).
  readonly clickActivation: boolean;
  // `draftKeys=default`: no `makeRowKey`, so drafts take the grid's default
  // keys. Otherwise (`fixture`) the page's own keys (App.tsx).
  // `draftKeys=taken` (with `clients=2` and `drafts=1`): the key a draft
  // takes is the one the second client's next insert will take.
  readonly draftKeys: "fixture" | "default" | "taken";
  // The in-memory latency gate (shared/scenario.ts `memoryLatencyOn`). What
  // waits and how is src/sources/memory.ts's rule (its header comment).
  readonly memoryLatency: boolean;
  // `replace=1` (with `source=memory`): the page sets
  // `window.__nuagridFixtureReplace`, the in-memory replacements. What they
  // do is src/sources/memory.ts's rule (its header comment).
  readonly replace: boolean;
  // `rollups=1` (with `source=memory`): root data rows with a rollup row
  // after them.
  readonly rollups: boolean;
  // The root level's page size when paging is on (`source=rest`, a non-tree
  // shape and a valid `pageSize`); `null` means one page holding every row.
  readonly pageSize: number | null;
  // "extended" appends the lookup columns of shared/extended-columns.json
  // to every level; "default" is shared/columns.json alone.
  readonly columns: "default" | "extended";
  // `boundary=1` (with paging on): the page answers the grid's
  // `onLoadedRowsBoundary`, so a key that leaves the first or last row of a
  // page turns to the previous or next page.
  readonly boundary: boolean;
  // `boundaryDelay=MS` (with `boundary=1`): the page waits MS before it
  // turns the page for a boundary load, the root staying `ready` meanwhile
  // (src/App.tsx `deferredTurn`). 0 turns at once, as before.
  readonly boundaryDelay: number;
  // Virtualization parameters (test-only; src/virtualization.ts).
  // `vh` and `vw`: when both are above 0, the grid sits in a scroll
  // container of that size in px (the host-named scroll element of D2).
  // 0 leaves the page as the scroller, as before.
  readonly viewportHeight: number;
  readonly viewportWidth: number;
  // `frozen=N`: freeze the first N columns of every level (plus the
  // row-header column). The grid has no frozen columns yet, so the page
  // emulates them (src/virtualization.ts) until it does.
  readonly frozen: number;
  // `virtualize`: the grid virtualizes unless `virtualize=0`, which passes
  // `virtualization={false}` (the grid's default is on).
  // `virtualize=1` is still accepted. Wired in `gridVirtualizationProps`.
  readonly virtualize: boolean;
  // `wide=N`: every level has N columns (the 7 default ones plus generated
  // ones, src/wide.ts). 0 keeps the default set.
  readonly wide: number;
  // `strict=1`: the grid renders inside <React.StrictMode> and its runtime is
  // made and disposed by the grid's `useGridRuntimeEffect` (App.tsx
  // `StrictGridHost`). scripts/property.mjs reads this parameter too, to
  // build the page with React's development build.
  readonly strict: boolean;
  // `strictSource` (with `strict=1`): `fresh` builds the data source inside
  // each runtime's create call; `shared` builds one per mount of the grid and
  // hands it to every runtime made for that mount.
  readonly strictSource: "fresh" | "shared";
  // `faults=1`: the forced faults (`window.__nuagridFixtureFaults`); what
  // each does is src/source-faults.ts's rule (its header comment).
  readonly faults: boolean;
  // The parameters the URL sets that this scenario does not act on, because
  // a parameter they need is absent or has another value (see readScenario).
  // The page ignores this list.
  readonly inert: readonly string[];
};

// The fixture's REST `refreshDelay` when the URL sets none (see `Scenario`).
export const DEFAULT_REFRESH_DELAY = 50;

// `readLag` and `lateMs` when the URL sets none: reads trail the server by
// 4 ledger ticks (about two calls), and a given-up write is applied 400 ms
// after it was answered.
export const DEFAULT_READ_LAG = 4;
export const DEFAULT_LATE_MS = 400;

// Upper bound on `wide`; the bench lane uses 1000.
const MAX_WIDE = 1000;

export function readScenario(search: string): Scenario {
  const params = new URLSearchParams(search);

  const shape: Shape = readShape(params);

  const inert: string[] = [];

  const rows = clampInt(params.get("rows"), 200, 0, MAX_ROWS);
  const source = readSource(params);
  const latency = readLatency(params);

  // The REST faults: only the fake server (src/sources/rest.ts) injects them.
  const rest = source === "rest";
  for (const name of ["failRate", "apply", "rootLoadFail", "childLoadFail", "removeFail", "reorder", "hang", "hangMs", "refreshDelay", "replica", "readLag", "lagRead", "missingValues", "failAfter", "recreate", "lateApply", "lateMs", "normalize", "derived", "clients"]) {
    if (!rest && params.get(name) !== null) inert.push(name);
  }
  const failRate = rest ? clampFloat(params.get("failRate"), 0, 0, 1) : 0;
  const applyOn = rest && params.get("apply") === "arrival" ? "arrival" : "answer";
  const rootLoadFail = rest ? clampFloat(params.get("rootLoadFail"), 0, 0, 1) : 0;
  const childLoadFail = rest ? clampFloat(params.get("childLoadFail"), 0, 0, 1) : 0;
  const removeFail = rest ? clampFloat(params.get("removeFail"), 0, 0, 1) : 0;
  const reorder = rest ? clampFloat(params.get("reorder"), 0, 0, 1) : 0;
  const hang = rest ? clampFloat(params.get("hang"), 0, 0, 1) : 0;
  const hangMs = rest ? clampInt(params.get("hangMs"), 0, 0, 600000) : 0;
  const refreshDelay = rest ? clampInt(params.get("refreshDelay"), DEFAULT_REFRESH_DELAY, 0, 60000) : 0;
  const replica = rest && params.get("replica") === "sticky" ? "sticky" : "none";
  const readLag = rest ? clampInt(params.get("readLag"), DEFAULT_READ_LAG, 0, 100000) : 0;
  const lagRead = rest ? clampFloat(params.get("lagRead"), 0, 0, 1) : 0;
  const missingValues = rest ? clampFloat(params.get("missingValues"), 0, 0, 1) : 0;
  const failAfter = rest ? clampFloat(params.get("failAfter"), 0, 0, 1) : 0;
  const recreate = rest ? clampFloat(params.get("recreate"), 0, 0, 1) : 0;
  const lateApply = rest ? clampFloat(params.get("lateApply"), 0, 0, 1) : 0;
  const lateMs = rest ? clampInt(params.get("lateMs"), DEFAULT_LATE_MS, 0, 600000) : 0;
  const normalize = rest && params.get("normalize") === "1";
  // Derived values need a parent with children: the nested shape.
  const derived = rest && shape === "nested" && params.get("derived") === "1";
  if (rest && !derived && params.get("derived") !== null) inert.push("derived");
  const clients = rest && params.get("clients") === "2" ? 2 : 1;
  const seed = clampInt(params.get("seed"), 1, -2147483648, 2147483647);

  const interactionParam = params.get("interaction") ?? "";
  const interactionName: InteractionName = Object.hasOwn(
    INTERACTION_PRESETS,
    interactionParam,
  )
    ? (interactionParam as InteractionName)
    : DEFAULT_INTERACTION;

  const presentation: GridPresentation =
    params.get("presentation") === "cards" ? "cards" : "tabular";
  const drafts = params.get("drafts") === "1";
  // Under every preset; whether a preset runs a cell's click activation is
  // the grid's call.
  const clickActivation = params.get("clickActivation") === "1";
  const draftKeysParam = params.get("draftKeys");
  const draftKeys = draftKeysParam === "default" ? "default" : draftKeysParam === "taken" && clients === 2 && drafts ? "taken" : "fixture";
  if (draftKeysParam === "taken" && draftKeys !== "taken") inert.push("draftKeys");
  const memoryLatency = memoryLatencyOn(params);
  if (!memoryLatency && params.get("memoryLatency") === "1") inert.push("memoryLatency");
  const replace = source === "memory" && params.get("replace") === "1";
  if (!replace && params.get("replace") === "1") inert.push("replace");
  // The REST mock does not carry rollup rows (src/sources/rest.ts `toStored`).
  const rollups = source === "memory" && params.get("rollups") === "1";
  if (!rollups && params.get("rollups") === "1") inert.push("rollups");

  // When paging is on is shared/scenario.ts's rule (`readPageSize`).
  const pageSize = readPageSize(params);
  if (pageSize === null && askedPageSize(params) > 0) inert.push("pageSize");
  const boundary = pageSize !== null && params.get("boundary") === "1";
  if (!boundary && params.get("boundary") === "1") inert.push("boundary");
  const boundaryDelay = boundary ? clampInt(params.get("boundaryDelay"), 0, 0, 60000) : 0;
  if (!boundary && params.get("boundaryDelay") !== null) inert.push("boundaryDelay");

  const columns = params.get("columns") === "extended" ? "extended" : "default";

  const viewportHeight = clampInt(params.get("vh"), 0, 0, 10000);
  const viewportWidth = clampInt(params.get("vw"), 0, 0, 10000);
  const frozen = clampInt(params.get("frozen"), 0, 0, 50);
  const virtualize = params.get("virtualize") !== "0";
  const wideRaw = clampInt(params.get("wide"), 0, 0, MAX_WIDE);
  const wide = wideRaw > 7 ? wideRaw : 0;
  if (wide === 0 && wideRaw > 0) inert.push("wide");

  const strict = params.get("strict") === "1";
  const strictSource = strict && params.get("strictSource") === "shared" ? "shared" : "fresh";
  if (!strict && params.get("strictSource") !== null) inert.push("strictSource");
  const faults = params.get("faults") === "1";

  return {
    inert,
    viewportHeight,
    viewportWidth,
    frozen,
    virtualize,
    wide,
    strict,
    strictSource,
    faults,
    shape,
    rows,
    source,
    latency,
    failRate,
    applyOn,
    rootLoadFail,
    childLoadFail,
    removeFail,
    reorder,
    hang,
    hangMs,
    replica,
    readLag,
    lagRead,
    missingValues,
    failAfter,
    recreate,
    lateApply,
    lateMs,
    normalize,
    derived,
    clients,
    refreshDelay,
    seed,
    interactionName,
    interaction: INTERACTION_PRESETS[interactionName],
    presentation,
    drafts,
    clickActivation,
    draftKeys,
    memoryLatency,
    replace,
    rollups,
    pageSize,
    columns,
    boundary,
    boundaryDelay,
  };
}

function clampFloat(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
