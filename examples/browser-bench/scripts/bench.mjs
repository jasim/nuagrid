#!/usr/bin/env node
// The browser bench driver. Builds the bench page, serves it, opens system
// Chrome headless over the DevTools Protocol, and for each case (dataset x
// variant) measures: load to first paint, JS heap, DOM size, scripted scroll
// frame times with a trace split, layer count, key latency, editor open,
// expand, column resize, cost per cell and mount time. Writes one JSON file
// per run and a markdown summary. See ../README.md.

import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { loadavg, cpus, totalmem } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Page, launchChrome } from "./cdp.mjs";
import { analyzeTrace, round, roundStats, stats, withTrace } from "./trace.mjs";
import { summarize } from "./summary.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(HERE, "..");
const REPO = resolve(PKG, "../..");
const DIST = join(PKG, "dist");

// ---------- options ----------

function parseArgs(argv) {
  const o = {
    suite: "full",
    only: null,
    skip: null,
    repeat: 1,
    budget: 120,
    port: 4810,
    cdpPort: 4811,
    out: join(PKG, "results"),
    label: "",
    build: true,
    headful: false,
    params: [],
    width: 1400,
    height: 900,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--quick") o.suite = "quick";
    else if (a === "--suite") o.suite = next();
    else if (a === "--only") o.only = next().split(",");
    else if (a === "--skip") o.skip = next().split(",");
    else if (a === "--repeat") o.repeat = Math.max(1, Number(next()) | 0);
    else if (a === "--budget") o.budget = Number(next());
    else if (a === "--port") o.port = Number(next());
    else if (a === "--cdp-port") o.cdpPort = Number(next());
    else if (a === "--out") o.out = resolve(next());
    else if (a === "--label") o.label = next();
    else if (a === "--no-build") o.build = false;
    else if (a === "--headful") o.headful = true;
    else if (a === "--param") o.params.push(next());
    else if (a === "--list") o.list = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const HELP = `Usage: node scripts/bench.mjs [options]
  --quick              the gate suite (under 5 minutes)
  --suite NAME         quick | full | takeaway | ladder | all   (default full)
  --only a,b           run only these case ids (prefix match)
  --skip a,b           skip these case ids (prefix match)
  --repeat N           run each case N times, report the median (default 1)
  --budget S           seconds per case before it is recorded as fallen over (default 120)
  --param k=v          extra query parameter for every page (repeatable)
                       (the grid virtualizes by default; --param virtualize=0
                       runs it with virtualization off)
  --port P             static server port (default 4810)
  --cdp-port P         Chrome remote debugging port (default 4811)
  --out DIR            output directory (default examples/browser-bench/results)
  --label TEXT         label in the output file name
  --no-build           reuse examples/browser-bench/dist
  --headful            show the browser
  --list               print the cases of the suite and exit`;

// ---------- cases ----------

// A scroll runs for `frames` frames or `maxMs`, whichever ends first.
const FULL_SCROLL = { frames: 120, dy: 200, dx: 120, maxMs: 20000 };
const QUICK_SCROLL = { frames: 60, dy: 200, dx: 120, maxMs: 6000 };

function defaultCase(id, query, extra = {}) {
  return {
    id,
    query,
    steps: ["open", "scroll", "keys", "editor", "resize"],
    editCol: "name",
    resizeCol: "qty",
    startCol: "name",
    ...extra,
  };
}

function wideCase(id, cols, rows, extra = {}) {
  return defaultCase(id, { dataset: "wide", cols, rows }, {
    editCol: "c0",
    resizeCol: "c1",
    startCol: "c0",
    ...extra,
  });
}

const TAKEAWAY_VARIANTS = [
  ["all-on", {}],
  ["plain-cells", { plain: 1 }],
  ["no-range", { noRange: 1 }],
  ["no-borders", { noBorders: 1 }],
  ["no-rowbg", { noRowBg: 1 }],
  ["static-inputs", { staticInputs: 1 }],
  ["no-row-header", { noRowHeader: 1 }],
  ["all-off", { plain: 1, noRange: 1, noBorders: 1, noRowBg: 1, staticInputs: 1 }],
];

function takeawayCases(prefix, base, extra) {
  return TAKEAWAY_VARIANTS.map(([name, flags]) => ({
    ...extra,
    id: `takeaway/${prefix}/${name}`,
    query: { ...base, ...flags },
    // A range over every row first, so range marks are on screen to remove.
    steps: ["open", "selectRange", "scroll", "remountTimed"],
  }));
}

function suites() {
  const quick = [
    defaultCase("flat-10k", { dataset: "flat", rows: 10000 }),
    defaultCase("tree-mixed-2k", { dataset: "tree-mixed", rows: 2000 }),
    defaultCase("nested-2k", { dataset: "nested", rows: 2000 }),
    wideCase("wide-200x1k", 200, 1000),
    defaultCase("expand-1k", { dataset: "expand", rows: 200, children: 1000 }, { steps: ["open", "expand"] }),
    defaultCase("cells-1k", { dataset: "cells", cells: 1000 }, { steps: ["open", "census", "remount"] }),
  ];
  const full = [
    defaultCase("cells-1k", { dataset: "cells", cells: 1000 }, { steps: ["open", "census", "remount"] }),
    defaultCase("flat-1k", { dataset: "flat", rows: 1000 }, {
      steps: ["open", "census", "scroll", "keys", "editor", "resize"],
    }),
    defaultCase("flat-10k", { dataset: "flat", rows: 10000 }),
    defaultCase("flat-100k", { dataset: "flat", rows: 100000 }),
    defaultCase("tree-mixed-2k", { dataset: "tree-mixed", rows: 2000 }),
    defaultCase("tree-mixed-20k", { dataset: "tree-mixed", rows: 20000 }),
    defaultCase("nested-2k", { dataset: "nested", rows: 2000 }),
    defaultCase("nested-20k", { dataset: "nested", rows: 20000 }),
    wideCase("wide-50x10k", 50, 10000),
    wideCase("wide-200x10k", 200, 10000),
    wideCase("wide-1000x10k", 1000, 10000),
    defaultCase("nested-wide-200x2k", { dataset: "nested-wide", rows: 2000, cols: 200 }, {
      steps: ["open", "scroll", "keys"],
    }),
    defaultCase("expand-1k", { dataset: "expand", rows: 200, children: 1000 }, { steps: ["open", "expand"] }),
  ];
  const takeaway = [
    ...takeawayCases("flat-10k", { dataset: "flat", rows: 10000 }, {}),
    ...takeawayCases("wide-200x1k", { dataset: "wide", cols: 200, rows: 1000 }, {
      editCol: "c0",
      resizeCol: "c1",
      startCol: "c0",
    }),
  ];
  // Ladders stop at the first size that falls over.
  const ladderRows = [20000, 50000, 100000, 200000, 500000, 1000000].map((rows) =>
    defaultCase(`ladder/rows-${rows}`, { dataset: "flat", rows }, { steps: ["open", "scroll"], ladder: "rows", scrollAxes: ["v"] }),
  );
  const ladderCols = [200, 500, 1000, 2000, 5000, 10000].map((cols) =>
    wideCase(`ladder/cols-${cols}x1k`, cols, 1000, { steps: ["open", "scroll"], ladder: "cols", scrollAxes: ["h"] }),
  );
  const ladder = [...ladderRows, ...ladderCols];
  return { quick, full, takeaway, ladder, all: [...full, ...takeaway, ...ladder] };
}

// ---------- static server ----------

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

function serve(dir, port) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let path = join(dir, decodeURIComponent(url.pathname));
    if (!path.startsWith(dir)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, "index.html");
    if (!existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(path).pipe(res);
  });
  return new Promise((resolveP, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolveP(server));
  });
}

// ---------- helpers ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FellOver extends Error {
  constructor(step, reason) {
    super(`${step}: ${reason}`);
    this.step = step;
    this.reason = reason;
  }
}

function withBudget(promise, deadline, step, page) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(new FellOver(step, "budget exceeded"));
  let timer;
  let crashTimer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new FellOver(step, "budget exceeded")), remaining);
    crashTimer = setInterval(() => {
      if (page?.crashed) reject(new FellOver(step, `tab crashed (${page.crashed})`));
    }, 250);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
    clearInterval(crashTimer);
  });
}

const KEYS = {
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  PageDown: { code: "PageDown", vk: 34 },
  End: { code: "End", vk: 35 },
  Home: { code: "Home", vk: 36 },
  Tab: { code: "Tab", vk: 9 },
  Enter: { code: "Enter", vk: 13 },
  Escape: { code: "Escape", vk: 27 },
};
const CTRL = 2;
const SHIFT = 8;

async function pressKey(page, key, modifiers = 0) {
  const k = KEYS[key];
  const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
  await page.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...base,
    ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
  });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function click(page, x, y) {
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1, buttons: 1 });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function clickCell(page, rowIndex, colId) {
  let r = await page.eval(`__bench.cellRect(${rowIndex}, ${JSON.stringify(colId)})`);
  if (!r) {
    // A virtualized grid (the default; `virtualize=0` turns it off) mounts
    // only the columns near the view: after a sideways scroll, scroll back to
    // the start and look again.
    await page.eval(
      `(() => { const s = document.querySelector(".bench-scroller"); if (s) s.scrollLeft = 0; window.scrollTo(0, window.scrollY); })()`,
    );
    await page.eval("__bench.afterPaint()");
    await page.eval("__bench.afterPaint()");
    r = await page.eval(`__bench.cellRect(${rowIndex}, ${JSON.stringify(colId)})`);
  }
  if (!r) throw new Error(`no cell at row ${rowIndex}, column ${colId}`);
  await page.eval("__bench.afterPaint()");
  const r2 = await page.eval(`__bench.cellRect(${rowIndex}, ${JSON.stringify(colId)})`);
  await click(page, r2.x, r2.y);
  await page.eval("__bench.afterPaint()");
}

async function measureKey(page, key, modifiers, condition = "cursorMoved") {
  await page.eval(`__bench.armKey(${JSON.stringify(condition)})`);
  await pressKey(page, key, modifiers);
  const r = await page.eval("__bench.result()");
  return r;
}

/** One more key, under a trace: where its time went. */
async function traceKey(page, key, modifiers, condition = "cursorMoved") {
  const { result, events } = await withTrace(page, () => measureKey(page, key, modifiers, condition));
  if (!result?.window) return null;
  const t = analyzeTrace(events, result.window, "bench-interaction-start");
  return { fromEventMs: round(result.fromEventMs), ok: result.ok, totalsMs: t.totalsMs, top: t.top?.slice(0, 6), error: t.error };
}

function summarizeInteractions(list) {
  const ok = list.filter((r) => r && r.ok);
  return {
    n: list.length,
    ok: ok.length,
    fromEventMs: roundStats(stats(ok.map((r) => r.fromEventMs))),
    fromListenerMs: roundStats(stats(ok.map((r) => r.fromListenerMs))),
    taskMs: roundStats(stats(ok.map((r) => r.taskMs))),
    frames: roundStats(stats(ok.map((r) => r.frames))),
    ...(ok.length < list.length
      ? { failures: list.filter((r) => !r?.ok).slice(0, 3).map(({ window: _w, ...rest }) => rest ?? null) }
      : {}),
  };
}

// ---------- steps ----------

async function stepOpen(page, url, deadline, scrollCfg) {
  const loaded = page.waitFor("Page.loadEventFired", Math.max(1, deadline - Date.now()));
  // First contentful paint from the lifecycle events (the page's own paint
  // timing entries arrive late or not at all in headless Chrome).
  await page.send("Page.setLifecycleEventsEnabled", { enabled: true });
  const lifecycle = {};
  const fcp = page.waitFor("Page.lifecycleEvent", Math.max(1, deadline - Date.now()), (p) => {
    if (!(p.name in lifecycle)) lifecycle[p.name] = p.timestamp;
    return p.name === "firstContentfulPaint";
  });
  fcp.catch(() => {});
  const navStart = Date.now();
  await page.send("Page.navigate", { url });
  await withBudget(loaded, deadline, "open", page);
  const marks = await withBudget(page.eval("__bench.ready"), deadline, "open", page);
  const wallMs = Date.now() - navStart;
  await withBudget(Promise.race([fcp, sleep(5000)]), deadline, "open", page);
  const fcpMs =
    lifecycle.firstContentfulPaint !== undefined && lifecycle.init !== undefined
      ? (lifecycle.firstContentfulPaint - lifecycle.init) * 1000
      : null;
  const info = await page.eval("__bench.info");
  const dom = await withBudget(page.eval("__bench.dom()"), deadline, "open", page);
  const nodesPerCell = await page.eval("__bench.nodesPerCell()");
  await page.send("HeapProfiler.enable").catch(() => {});
  await withBudget(page.send("HeapProfiler.collectGarbage"), deadline, "open", page).catch(() => {});
  const heap = await page.send("Runtime.getHeapUsage");
  await page.send("Performance.enable");
  const metricsList = (await page.send("Performance.getMetrics")).metrics;
  const metrics = Object.fromEntries(metricsList.map((m) => [m.name, m.value]));
  return {
    info,
    load: {
      firstContentfulPaintMs: round(fcpMs),
      readyPaintedMs: round(marks.painted),
      // Ready from the grid's start (dataset built, runtime next): the
      // grid's own time, without the page's dataset build.
      readyFromGridStartMs: round(marks.painted - (marks.gridStart ?? marks.dataEnd)),
      wallMs,
      dataMs: round(marks.dataEnd - marks.dataStart),
      runtimeMs: round(marks.runtimeEnd - marks.dataEnd),
      mountMs: round(marks.mountEnd - marks.mountStart),
      mountToPaintedMs: round(marks.painted - marks.mountEnd),
    },
    heap: { usedMB: round(heap.usedSize / 2 ** 20), totalMB: round(heap.totalSize / 2 ** 20) },
    dom: { ...dom, nodesPerCell, cdpNodes: metrics.Nodes, listeners: metrics.JSEventListeners },
    scrollCfg,
  };
}

async function countLayers(page, deadline) {
  try {
    const got = page.waitFor("LayerTree.layerTreeDidChange", Math.max(1, Math.min(30000, deadline - Date.now())), (p) => Array.isArray(p.layers));
    await page.send("LayerTree.enable");
    // Nudge a frame so the layer tree is sent.
    await page.eval("window.scrollBy(0, 1); window.scrollBy(0, -1); __bench.afterPaint()");
    const p = await withBudget(got, deadline, "layers", page);
    await page.send("LayerTree.disable").catch(() => {});
    const layers = p.layers;
    return { count: layers.length, drawing: layers.filter((l) => l.drawsContent).length };
  } catch (e) {
    if (e instanceof FellOver) throw e;
    return { count: null, error: String(e.message ?? e) };
  }
}

async function stepScroll(page, axes, cfg, deadline) {
  const out = {};
  const plans = { v: [0, cfg.dy], h: [cfg.dx, 0], d: [cfg.dx, cfg.dy] };
  const max = await withBudget(page.eval("__bench.scrollable()"), deadline, "scroll", page);
  for (const axis of axes) {
    const [dx, dy] = plans[axis];
    if ((dx === 0 || max.x <= 0) && (dy === 0 || max.y <= 0)) {
      out[axis] = { scrolled: "n/a", scrollable: max };
      continue;
    }
    await withBudget(page.eval("__bench.resetScroll()"), deadline, `scroll-${axis}`, page);
    const { result, events } = await withBudget(
      withTrace(page, () => page.eval(`__bench.scroll(${dx}, ${dy}, ${cfg.frames}, ${cfg.maxMs})`)),
      deadline,
      `scroll-${axis}`,
      page,
    );
    const frame = roundStats(stats(result.frameTimes));
    const moved = result.moved;
    // Refuse to pass by not scrolling.
    // An axis with nothing to scroll is "n/a", not a pass.
    const wanted = { x: dx > 0 && result.max.x > 0, y: dy > 0 && result.max.y > 0 };
    const scrolled =
      !wanted.x && !wanted.y
        ? "n/a"
        : (!wanted.x || moved.x > 0) && (!wanted.y || moved.y > 0);
    out[axis] = {
      frameMs: frame,
      cappedByTime: result.cappedByTime,
      moved,
      scrollable: result.max,
      scrolled,
      trace: analyzeTrace(events, result),
    };
  }
  await page.eval("__bench.resetScroll()").catch(() => {});
  return out;
}

async function stepKeys(page, kase, deadline, reps) {
  const col = kase.startCol;
  const run = async () => {
    const r = {};
    await clickCell(page, 0, col);
    const arrow = [];
    for (let i = 0; i < reps; i++) arrow.push(await measureKey(page, "ArrowDown", 0));
    r.ArrowDown = summarizeInteractions(arrow);
    const pd = [];
    for (let i = 0; i < reps; i++) pd.push(await measureKey(page, "PageDown", 0));
    r.PageDown = summarizeInteractions(pd);
    r["Ctrl+End"] = summarizeInteractions([await measureKey(page, "End", CTRL)]);
    r["Ctrl+Home"] = summarizeInteractions([await measureKey(page, "Home", CTRL)]);
    // Back to the start column on the first row, then Tab along the row.
    await clickCell(page, 0, col);
    const tab = [];
    for (let i = 0; i < reps; i++) tab.push(await measureKey(page, "Tab", 0));
    r.Tab = summarizeInteractions(tab);
    await clickCell(page, 0, col);
    r.End = summarizeInteractions([await measureKey(page, "End", 0)]);
    r.Home = summarizeInteractions([await measureKey(page, "Home", 0)]);
    // Traced repeats, measured apart so tracing does not slow the numbers above.
    await clickCell(page, 0, col);
    r.traced = {
      ArrowDown: await traceKey(page, "ArrowDown", 0),
      "Ctrl+End": await traceKey(page, "End", CTRL),
    };
    return r;
  };
  const r = await withBudget(run(), deadline, "keys", page);
  await page.eval("__bench.resetScroll()").catch(() => {});
  return r;
}

async function stepEditor(page, kase, deadline, reps) {
  const run = async () => {
    const list = [];
    for (let i = 0; i < reps; i++) {
      await clickCell(page, 1, kase.editCol);
      list.push(await measureKey(page, "Enter", 0, "editorOpen"));
      // Escape is sent as a page event, not through Input.dispatchKeyEvent:
      // in headless Chrome a dispatched Escape stops the page producing
      // frames (requestAnimationFrame never fires again). The grid does not
      // check isTrusted.
      await page.eval(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })), __bench.afterPaint()",
      );
    }
    return summarizeInteractions(list);
  };
  return withBudget(run(), deadline, "editor", page);
}

async function stepResize(page, kase, deadline, reps) {
  const run = async () => {
    await page.eval("__bench.resetScroll()");
    const list = [];
    for (let i = 0; i < reps; i++) {
      const h = await page.eval(`__bench.resizeHandleRect(${JSON.stringify(kase.resizeCol)})`);
      if (!h) return { error: `no resize handle for ${kase.resizeCol}` };
      const dx = i % 2 === 0 ? 40 : -40;
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: h.x, y: h.y });
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: h.x, y: h.y, button: "left", clickCount: 1, buttons: 1 });
      await page.eval(`__bench.armResize(${JSON.stringify(kase.resizeCol)})`);
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: h.x + dx, y: h.y, button: "left", buttons: 1 });
      list.push(await page.eval("__bench.result()"));
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: h.x + dx, y: h.y, button: "left", clickCount: 1 });
      await page.eval("__bench.afterPaint()");
    }
    return summarizeInteractions(list);
  };
  return withBudget(run(), deadline, "resize", page);
}

async function stepSelectRange(page, kase, deadline) {
  const run = async () => {
    await clickCell(page, 0, kase.startCol ?? "name");
    const r = await measureKey(page, "End", CTRL | SHIFT, "cursorMoved");
    const counts = await page.eval(
      "document.querySelectorAll('[data-cell-status=\"in-selection\"]').length",
    );
    await page.eval("__bench.resetScroll()");
    return { ...summarizeInteractions([r]), cellsInSelection: counts };
  };
  return withBudget(run(), deadline, "selectRange", page);
}

async function stepRemount(page, deadline, reps) {
  const run = async () => {
    const list = [];
    for (let i = 0; i < reps; i++) list.push(await page.eval("__bench.remount()"));
    const dom = await page.eval("__bench.dom()");
    return {
      n: reps,
      cells: dom.cells,
      mountMs: roundStats(stats(list.map((r) => r.mountMs))),
      unmountMs: roundStats(stats(list.map((r) => r.unmountMs))),
      paintAfterMountMs: roundStats(stats(list.map((r) => r.paintAfterMountMs))),
      mountPer1000CellsMs: round((stats(list.map((r) => r.mountMs)).p50 / Math.max(1, dom.cells)) * 1000),
    };
  };
  return withBudget(run(), deadline, "remount", page);
}

async function stepExpand(page, deadline) {
  return withBudget(page.eval("__bench.expand()"), deadline, "expand", page);
}

async function stepCensus(page, deadline) {
  const c = await withBudget(page.eval("__bench.census()"), deadline, "census", page);
  if (!c) return null;
  const interesting = Object.fromEntries(
    Object.entries(c.components)
      .filter(([, v]) => v.instances >= 10)
      .sort((a, b) => b[1].instances - a[1].instances)
      .slice(0, 25),
  );
  return {
    fibers: c.fibers,
    cells: c.cells,
    perCell: c.perCell,
    perRowHeaderCell: c.perRowHeaderCell,
    perCellAll: c.perCellAll,
    components: interesting,
  };
}

// ---------- one case ----------

async function runCase(chrome, kase, opts, baseUrl) {
  const quick = opts.suite === "quick";
  const scrollCfg = quick ? QUICK_SCROLL : FULL_SCROLL;
  const reps = quick ? 3 : 5;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(kase.query)) query.set(k, String(v));
  for (const p of opts.params) {
    const [k, ...rest] = p.split("=");
    query.set(k, rest.join("="));
  }
  const url = `${baseUrl}/?${query}`;
  const deadline = Date.now() + opts.budget * 1000;
  const started = Date.now();
  const result = { id: kase.id, url: url.replace(baseUrl, ""), status: "ok" };
  let page;
  try {
    page = await Page.create(chrome.browser, { width: opts.width, height: opts.height });
    for (const step of kase.steps) {
      if (step === "open") {
        Object.assign(result, await stepOpen(page, url, deadline, scrollCfg));
        // Counted after the open numbers are kept, so a slow layer tree still
        // leaves them in the report.
        result.layers = await countLayers(page, deadline);
      }
      else if (step === "scroll") result.scroll = await stepScroll(page, kase.scrollAxes ?? ["v", "h", "d"], scrollCfg, deadline);
      else if (step === "keys") result.keys = await stepKeys(page, kase, deadline, reps);
      else if (step === "editor") result.editor = await stepEditor(page, kase, deadline, 3);
      else if (step === "resize") result.resize = await stepResize(page, kase, deadline, 4);
      else if (step === "selectRange") result.selectRange = await stepSelectRange(page, kase, deadline);
      else if (step === "remount") result.remount = await stepRemount(page, deadline, quick ? 5 : 10);
      else if (step === "remountTimed") result.remount = await stepRemount(page, deadline, 3);
      else if (step === "expand") result.expand = await stepExpand(page, deadline);
      else if (step === "census") result.census = await stepCensus(page, deadline);
    }
  } catch (e) {
    if (e instanceof FellOver) {
      result.status = "fell-over";
      result.fellOver = { step: e.step, reason: e.reason, afterS: round((Date.now() - started) / 1000, 1) };
    } else {
      result.status = page?.crashed ? "fell-over" : "error";
      if (page?.crashed) result.fellOver = { step: "?", reason: `tab crashed (${page.crashed})`, afterS: round((Date.now() - started) / 1000, 1) };
      result.error = String(e.stack ?? e).slice(0, 2000);
    }
  } finally {
    if (page) await page.close();
  }
  result.elapsedS = round((Date.now() - started) / 1000, 1);
  return result;
}

// ---------- medians over repeats ----------

function medianOf(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return values[0];
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : round((v[m - 1] + v[m]) / 2, 3);
}

/** Merges repeated results: numbers become their median, the rest the first value. */
function mergeRuns(runs) {
  const first = runs[0];
  if (runs.length === 1) return first;
  if (typeof first === "number") return medianOf(runs);
  if (Array.isArray(first)) return first;
  if (first && typeof first === "object") {
    const out = {};
    for (const key of Object.keys(first)) out[key] = mergeRuns(runs.map((r) => r?.[key]));
    return out;
  }
  return first;
}

// ---------- main ----------

function loadAverage() {
  return loadavg().map((x) => round(x, 2));
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const all = suites();
  let cases = all[opts.suite];
  if (!cases) throw new Error(`unknown suite ${opts.suite}`);
  if (opts.only) cases = cases.filter((c) => opts.only.some((p) => c.id.startsWith(p)));
  if (opts.skip) cases = cases.filter((c) => !opts.skip.some((p) => c.id.startsWith(p)));
  if (opts.list) {
    for (const c of cases) console.log(`${c.id}  ${new URLSearchParams(c.query)}  [${c.steps.join(",")}]`);
    return;
  }
  if (opts.build) {
    console.error("building the bench page...");
    const b = spawnSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], { cwd: PKG, stdio: "inherit" });
    if (b.status !== 0) throw new Error("vite build failed");
  }
  if (!existsSync(join(DIST, "index.html"))) throw new Error("no build in dist/; drop --no-build");

  const server = await serve(DIST, opts.port);
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  const chrome = await launchChrome({ port: opts.cdpPort, headful: opts.headful, width: opts.width, height: opts.height });
  await chrome.browser.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
  const started = new Date();
  const env = {
    startedAt: started.toISOString(),
    loadAverageStart: loadAverage(),
    cpu: cpus()[0]?.model,
    cpus: cpus().length,
    memoryGB: round(totalmem() / 2 ** 30, 1),
    chrome: chrome.version.Browser,
    chromePath: chrome.path,
    node: process.version,
    commit: git(["rev-parse", "--short", "HEAD"]),
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    dirty: (git(["status", "--porcelain"]) ?? "").length > 0,
    suite: opts.suite,
    repeat: opts.repeat,
    budgetS: opts.budget,
    params: opts.params,
    viewport: { width: opts.width, height: opts.height },
  };
  const results = [];
  const fallen = new Set();
  try {
    for (const kase of cases) {
      if (kase.ladder && fallen.has(kase.ladder)) {
        results.push({ id: kase.id, status: "skipped", reason: `an earlier ${kase.ladder} step fell over` });
        continue;
      }
      const runs = [];
      for (let i = 0; i < opts.repeat; i++) {
        const la = loadAverage();
        process.stderr.write(`${kase.id} run ${i + 1}/${opts.repeat} (load ${la[0]})... `);
        const r = await runCase(chrome, kase, opts, baseUrl);
        r.loadAverage = la;
        runs.push(r);
        process.stderr.write(`${r.status} in ${r.elapsedS}s${r.fellOver ? ` (fell over at ${r.fellOver.step}: ${r.fellOver.reason})` : ""}${r.error ? `\n  ${r.error.split("\n")[0]}` : ""}\n`);
        if (r.status !== "ok") break;
      }
      const okRuns = runs.filter((r) => r.status === "ok");
      const merged = okRuns.length === runs.length ? mergeRuns(runs) : runs[runs.length - 1];
      merged.runs = runs.length;
      results.push(merged);
      if (kase.ladder && merged.status === "fell-over") fallen.add(kase.ladder);
    }
  } finally {
    await chrome.close();
    server.closeAllConnections();
    server.close();
  }
  env.finishedAt = new Date().toISOString();
  env.loadAverageEnd = loadAverage();
  env.elapsedS = round((Date.now() - started.getTime()) / 1000, 1);
  const report = { schema: "nuagrid-browser-bench/1", env, results };
  mkdirSync(opts.out, { recursive: true });
  const stamp = started.toISOString().replace(/[:.]/g, "-").replace("Z", "");
  const name = `${stamp}-${opts.suite}${opts.label ? `-${opts.label}` : ""}`;
  const jsonPath = join(opts.out, `${name}.json`);
  const mdPath = join(opts.out, `${name}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  writeFileSync(mdPath, summarize(report));
  console.error(`\nwrote ${jsonPath}\nwrote ${mdPath}\n(${env.elapsedS}s, load ${env.loadAverageStart.join(" ")} -> ${env.loadAverageEnd.join(" ")})`);
  const bad = results.filter((r) => r.status === "error");
  // Exit now: pending CDP timers would otherwise keep the process alive.
  process.exit(bad.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
