// Records a Chrome trace around an action and splits the renderer main
// thread's time into script, style, layout, paint and other, per animation
// frame. Frame boundaries come from the page's own rAF timestamps, lined up
// with the trace through the `bench-scroll-start` user-timing mark.

const CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "blink.user_timing",
  "v8.execute",
  "toplevel",
].join(",");

export async function withTrace(page, action, timeoutMs) {
  const events = [];
  const off = page.browser.on((msg) => {
    if (msg.sessionId !== page.sessionId) return;
    if (msg.method === "Tracing.dataCollected") events.push(...msg.params.value);
  });
  await page.send("Tracing.start", {
    traceConfig: { includedCategories: CATEGORIES.split(","), recordMode: "recordAsMuchAsPossible" },
    transferMode: "ReportEvents",
  });
  // Tracing reaches a busy renderer late; let it start before the action, or
  // the action's start mark can be missed.
  await page.eval("__bench.afterPaint()").catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  let result;
  try {
    result = await action();
  } finally {
    const done = page.waitFor("Tracing.tracingComplete", timeoutMs ?? 120_000);
    await page.send("Tracing.end").catch(() => {});
    await done.catch(() => {});
    off();
  }
  return { result, events };
}

const SCRIPT = new Set([
  "FunctionCall",
  "EvaluateScript",
  "v8.compile",
  "v8.compileModule",
  "v8.evaluateModule",
  "V8.Execute",
  "v8.run",
  "v8.callFunction",
  "TimerFire",
  "FireAnimationFrame",
  "EventDispatch",
  "RunMicrotasks",
  "V8.RunMicrotasks",
  "FireIdleCallback",
  "MinorGC",
  "MajorGC",
  "V8.GCScavenger",
  "V8.GCIncrementalMarking",
  "V8.GCFinalizeMC",
  "V8.GCCompactor",
  "BlinkGC.AtomicPhase",
  "ThreadState::performIdleLazySweep",
  "ScheduledAction::execute",
  "HandlePostMessage",
]);
const STYLE = new Set(["UpdateLayoutTree", "RecalculateStyles", "ParseAuthorStyleSheet"]);
const LAYOUT = new Set(["Layout", "LayoutShift", "IntersectionObserverController::computeIntersections"]);
const PAINT = new Set([
  "Paint",
  "PrePaint",
  "PaintImage",
  "UpdateLayer",
  "UpdateLayerTree",
  "Layerize",
  "CompositeLayers",
  "Commit",
  "Decode Image",
  "PaintSetup",
  "ScrollLayer",
]);

function categoryOf(name) {
  if (SCRIPT.has(name) || name.startsWith("V8.GC") || name.startsWith("v8.")) return "script";
  if (STYLE.has(name)) return "style";
  if (LAYOUT.has(name)) return "layout";
  if (PAINT.has(name)) return "paint";
  return "other";
}

function pct(sorted, p) {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b);
  if (v.length === 0) return { n: 0, p50: null, p95: null, max: null, mean: null };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { n: v.length, p50: pct(v, 50), p95: pct(v, 95), max: v[v.length - 1], mean };
}

/**
 * Splits main-thread self time by category, per frame.
 * `scroll` is the page's scroll result: `origin` (performance.now at the
 * start mark) and `stamps` (rAF timestamps).
 */
export function analyzeTrace(events, scroll, markName = "bench-scroll-start") {
  const mark = events.find((e) => e.name === markName && e.cat?.includes("blink.user_timing"));
  if (!mark) return { error: `no ${markName} mark in trace` };
  const pid = mark.pid;
  const mainTid = events.find(
    (e) => e.ph === "M" && e.name === "thread_name" && e.pid === pid && e.args?.name === "CrRendererMain",
  )?.tid ?? mark.tid;
  const T0 = mark.ts; // microseconds, trace clock
  const toTrace = (pnow) => T0 + (pnow - scroll.origin) * 1000;
  const bounds = scroll.stamps.map(toTrace);
  const start = bounds[0];
  const end = bounds[bounds.length - 1];
  const frames = bounds.length - 1;
  if (frames <= 0) return { error: "no frames" };

  // Complete events on the main thread inside the window, with B/E paired.
  const slices = [];
  const open = new Map();
  for (const e of events) {
    if (e.pid !== pid || e.tid !== mainTid) continue;
    if (e.ph === "X" && typeof e.dur === "number") slices.push({ name: e.name, ts: e.ts, end: e.ts + e.dur });
    else if (e.ph === "B") {
      const k = e.name;
      if (!open.has(k)) open.set(k, []);
      open.get(k).push(e.ts);
    } else if (e.ph === "E") {
      const s = open.get(e.name)?.pop();
      if (s !== undefined) slices.push({ name: e.name, ts: s, end: e.ts });
    }
  }
  const inWindow = slices.filter((s) => s.end > start && s.ts < end);
  inWindow.sort((a, b) => a.ts - b.ts || b.end - a.end);

  // Self time: each slice minus its children.
  for (const s of inWindow) s.self = s.end - s.ts;
  const stack = [];
  for (const s of inWindow) {
    while (stack.length && stack[stack.length - 1].end <= s.ts) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.self -= Math.min(s.end, parent.end) - s.ts;
    stack.push(s);
  }

  const cats = ["script", "style", "layout", "paint", "other"];
  const perFrame = cats.map(() => new Array(frames).fill(0));
  const totals = Object.fromEntries(cats.map((c) => [c, 0]));
  const byName = {};
  let f = 0;
  for (const s of inWindow) {
    if (s.name === "RunTask" || s.name === "ThreadControllerImpl::RunTask") continue;
    const c = categoryOf(s.name);
    const self = Math.max(0, s.self) / 1000; // ms
    while (f < frames - 1 && s.ts >= bounds[f + 1]) f++;
    // Slices are sorted by start, so f only moves forward.
    const frameIndex = s.ts < bounds[0] ? 0 : f;
    perFrame[cats.indexOf(c)][frameIndex] += self;
    totals[c] += self;
    byName[s.name] = (byName[s.name] ?? 0) + self;
  }
  const busy = new Array(frames).fill(0);
  perFrame.forEach((series) => series.forEach((v, i) => (busy[i] += v)));
  const top = Object.entries(byName)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, ms]) => ({ name, ms: round(ms), category: categoryOf(name) }));
  return {
    frames,
    windowMs: round((end - start) / 1000),
    perFrame: Object.fromEntries(cats.map((c, i) => [c, roundStats(stats(perFrame[i]))])),
    busyPerFrame: roundStats(stats(busy)),
    totalsMs: Object.fromEntries(cats.map((c) => [c, round(totals[c])])),
    top,
  };
}

export function round(x, digits = 2) {
  if (x === null || x === undefined || !Number.isFinite(x)) return x ?? null;
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

export function roundStats(s) {
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === "number" ? round(v) : v]));
}
