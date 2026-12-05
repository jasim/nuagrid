// Turns one bench report (JSON) into a short markdown summary. Also runnable
// on its own: `node scripts/summary.mjs results/<run>.json`.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const f = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? "–" : typeof x === "number" ? x.toFixed(d) : String(x));
const int = (x) => (x === null || x === undefined ? "–" : Math.round(x).toLocaleString("en-US"));

function status(r) {
  if (r.status === "ok") return "ok";
  if (r.status === "fell-over") return `**falls over** at ${r.fellOver?.step} (${r.fellOver?.reason}, ${r.fellOver?.afterS}s)`;
  if (r.status === "skipped") return `skipped (${r.reason})`;
  return `error: ${(r.error ?? "").split("\n")[0]}`;
}

function key(r, name) {
  const k = r.keys?.[name];
  if (!k) return "–";
  if (k.ok === 0) return "fail";
  return f(k.fromEventMs?.p50, 0);
}

export function summarize(report) {
  const { env, results } = report;
  const lines = [];
  lines.push(`# Browser bench: ${env.suite}`);
  lines.push("");
  lines.push(
    `${env.startedAt} · ${env.commit}${env.dirty ? " (dirty)" : ""} on ${env.branch} · ${env.chrome} · ${env.cpu} (${env.cpus} cores, ${env.memoryGB} GB) · viewport ${env.viewport.width}×${env.viewport.height} · repeat ${env.repeat} (median) · budget ${env.budgetS}s · ${env.elapsedS}s`,
  );
  lines.push("");
  lines.push(`Load average: ${env.loadAverageStart.join(" ")} at start, ${env.loadAverageEnd.join(" ")} at end.${env.params?.length ? ` Extra params: ${env.params.join(" ")}.` : ""}`);
  lines.push("");

  lines.push("## Open");
  lines.push("");
  lines.push("| Case | Status | FCP ms | Ready ms | Ready from grid start ms | Mount ms | Heap MB | DOM elements | Cells | Elements/cell | Layers |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of results) {
    lines.push(
      `| ${r.id} | ${status(r)} | ${int(r.load?.firstContentfulPaintMs)} | ${int(r.load?.readyPaintedMs)} | ${int(r.load?.readyFromGridStartMs)} | ${int(r.load?.mountMs)} | ${f(r.heap?.usedMB, 0)} | ${int(r.dom?.elements)} | ${int(r.dom?.cells)} | ${f(r.dom?.nodesPerCell?.elements, 1)} | ${r.layers?.count ?? "–"} |`,
    );
  }
  lines.push("");

  const scrolled = results.filter((r) => r.scroll);
  if (scrolled.length) {
    lines.push("## Scroll frames");
    lines.push("");
    lines.push("Frame time is the time between animation frames while the page scrolls by a fixed step each frame. Script, style, layout and paint are main-thread self time per frame from the trace (p95).");
    lines.push("");
    lines.push("| Case | Axis | p50 ms | p95 ms | max ms | script p95 | style p95 | layout p95 | paint p95 | scrolled |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
    for (const r of scrolled) {
      for (const [axis, s] of Object.entries(r.scroll)) {
        if (s.scrolled === "n/a") {
          lines.push(`| ${r.id} | ${axis} | | | | | | | | n/a (nothing to scroll) |`);
          continue;
        }
        const t = s.trace?.perFrame ?? {};
        lines.push(
          `| ${r.id} | ${axis} | ${f(s.frameMs.p50)}${s.cappedByTime ? ` (${s.frameMs.n} fr)` : ""} | ${f(s.frameMs.p95)} | ${f(s.frameMs.max)} | ${f(t.script?.p95)} | ${f(t.style?.p95)} | ${f(t.layout?.p95)} | ${f(t.paint?.p95)} | ${s.scrolled === "n/a" ? "n/a (nothing to scroll)" : s.scrolled ? "yes" : "**no**"} |`,
        );
      }
    }
    lines.push("");
  }

  const keyed = results.filter((r) => r.keys || r.editor || r.resize || r.expand || r.selectRange);
  if (keyed.length) {
    lines.push("## Interactions (ms from the key or pointer event to the painted result, p50)");
    lines.push("");
    lines.push("| Case | ArrowDown | PageDown | Ctrl+End | Ctrl+Home | Tab | End | Home | Open editor | Resize | Expand 1k | Select range |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of keyed) {
      lines.push(
        `| ${r.id} | ${key(r, "ArrowDown")} | ${key(r, "PageDown")} | ${key(r, "Ctrl+End")} | ${key(r, "Ctrl+Home")} | ${key(r, "Tab")} | ${key(r, "End")} | ${key(r, "Home")} | ${r.editor ? (r.editor.ok ? f(r.editor.fromEventMs.p50, 0) : "fail") : "–"} | ${r.resize ? (r.resize.ok ? f(r.resize.fromEventMs.p50, 0) : r.resize.error ?? "fail") : "–"} | ${r.expand ? (r.expand.ok === false ? "fail" : f(r.expand.toPaintedMs, 0)) : "–"} | ${r.selectRange ? f(r.selectRange.fromEventMs?.p50, 0) : "–"} |`,
      );
    }
    lines.push("");
  }

  const traced = results.filter((r) => r.keys?.traced?.ArrowDown);
  if (traced.length) {
    lines.push("### Where one key's time goes (traced, main-thread self time, ms)");
    lines.push("");
    lines.push("| Case | Key | Total | script | style | layout | paint | other |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of traced) {
      for (const [k, t] of Object.entries(r.keys.traced)) {
        if (!t?.totalsMs) continue;
        const m = t.totalsMs;
        lines.push(`| ${r.id} | ${k} | ${f(t.fromEventMs, 0)} | ${f(m.script, 0)} | ${f(m.style, 0)} | ${f(m.layout, 0)} | ${f(m.paint, 0)} | ${f(m.other, 0)} |`);
      }
    }
    lines.push("");
  }

  const census = results.filter((r) => r.census?.perCell || r.remount);
  if (census.length) {
    lines.push("## Cost per cell");
    lines.push("");
    lines.push("| Case | Cells | Fibers/cell | Components/cell | Elements/cell | Hooks/cell | Store subs/cell | Effects/cell | Mount ms (p50) | Mount per 1,000 cells ms |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of census) {
      const c = r.census?.perCell;
      lines.push(
        `| ${r.id} | ${int(r.remount?.cells ?? r.census?.cells)} | ${f(c?.fibers)} | ${f(c?.components)} | ${f(c?.hostElements)} | ${f(c?.hooks)} | ${f(c?.stores)} | ${f(c?.effects)} | ${f(r.remount?.mountMs?.p50)} | ${f(r.remount?.mountPer1000CellsMs)} |`,
      );
    }
    const first = census.find((r) => r.census?.perCell?.tree);
    if (first) {
      lines.push("");
      lines.push(`Data cells only (the row-header checkbox cells are counted apart). One data cell's components (${first.id}): ${first.census.perCell.tree.join(" › ")}`);
      const rh = first.census.perRowHeaderCell;
      if (rh) lines.push(`One row-header (checkbox) cell: ${rh.tree.join(" › ")}; ${rh.hooks} hooks, ${rh.hostElements} elements.`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
  process.stdout.write(summarize(report));
}
