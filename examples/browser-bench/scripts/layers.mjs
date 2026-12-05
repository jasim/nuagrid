#!/usr/bin/env node
// Two checks on one bench page, for the compositor-layer fix (fix-layers):
//
//   node scripts/layers.mjs layers "dataset=flat&rows=1000" [more queries...]
//     Lists every compositor layer with its compositing reasons and the DOM
//     node that owns it, grouped, after the page has scrolled once.
//
//   node scripts/layers.mjs focus "dataset=flat&rows=1000" [more queries...]
//     Toggles a row-selection checkbox with mouse clicks, with Shift+Space
//     and Space on the grid, and with Space on the focused checkbox button,
//     and focuses the hidden input by script, and records the
//     page and scroller scroll positions, the focused element and the
//     checkbox state before and after each one.
//
// Options: --dist DIR (default dist/), --port (4810), --cdp-port (4811),
// --json FILE (write the results). Build the page first (`pnpm build`).
import { createServer } from "node:http";
import { createReadStream, existsSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Page, launchChrome } from "./cdp.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const mode = args.shift();
let dist = join(PKG, "dist");
let port = 4810;
let cdpPort = 4811;
let jsonOut = null;
const queries = [];
while (args.length) {
  const a = args.shift();
  if (a === "--dist") dist = resolve(args.shift());
  else if (a === "--port") port = Number(args.shift());
  else if (a === "--cdp-port") cdpPort = Number(args.shift());
  else if (a === "--json") jsonOut = resolve(args.shift());
  else queries.push(a);
}
if (!["layers", "focus"].includes(mode) || queries.length === 0) {
  console.error("usage: layers.mjs layers|focus [--dist DIR] [--port N] [--cdp-port N] [--json FILE] QUERY...");
  process.exit(2);
}

const server = createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  const file = join(dist, p === "/" ? "index.html" : p);
  if (!existsSync(file)) return res.writeHead(404).end();
  const t = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": t });
  createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1");

async function open(chrome, query) {
  const page = await Page.create(chrome.browser, { width: 1400, height: 900 });
  const loaded = page.waitFor("Page.loadEventFired", 120000);
  await page.send("Page.navigate", { url: `http://127.0.0.1:${port}/?${query}` });
  await loaded;
  await page.eval("__bench.ready");
  return page;
}

async function layerReport(page) {
  await page.send("DOM.enable");
  await page.send("DOM.getDocument", { depth: 0 });
  // Scroll once so scroll-dependent layers (sticky, fixed) are in the tree.
  await page.eval(`(async () => {
    const s = document.querySelector(".bench-scroller") ?? document.scrollingElement;
    s.scrollTop = 2000; await __bench.afterPaint();
    s.scrollTop = 0; await __bench.afterPaint();
  })()`);
  let layerEvent = null;
  const got = page.waitFor("LayerTree.layerTreeDidChange", 120000, (p) => Array.isArray(p.layers));
  got.then((p) => (layerEvent = p));
  await page.send("LayerTree.enable");
  // Nudge frames until the layer tree is sent.
  for (let i = 0; i < 40 && !layerEvent; i++) {
    await page.eval(`(async () => {
      const s = document.querySelector(".bench-scroller") ?? document.scrollingElement;
      s.scrollTop += 1; await __bench.afterPaint(); s.scrollTop -= 1; await __bench.afterPaint();
    })()`);
  }
  const { layers } = await got;
  const groups = new Map();
  for (const layer of layers) {
    let reasons = [];
    try {
      const r = await page.send("LayerTree.compositingReasons", { layerId: layer.layerId });
      reasons = r.compositingReasonIds ?? r.compositingReasons ?? [];
    } catch {}
    let node = "(no node)";
    if (layer.backendNodeId) {
      try {
        const { node: n } = await page.send("DOM.describeNode", { backendNodeId: layer.backendNodeId });
        const attrs = {};
        for (let i = 0; i < (n.attributes ?? []).length; i += 2) attrs[n.attributes[i]] = n.attributes[i + 1];
        const parts = [n.nodeName.toLowerCase()];
        if (attrs["data-grid-part"]) parts.push(`[data-grid-part=${attrs["data-grid-part"]}]`);
        if (attrs.type) parts.push(`[type=${attrs.type}]`);
        if (attrs["aria-hidden"]) parts.push(`[aria-hidden]`);
        if (attrs.class) parts.push(`.${attrs.class.split(/\s+/)[0]}`);
        node = parts.join("");
      } catch {
        node = "(detached)";
      }
    }
    const key = `${node} :: ${reasons.join(",") || "(none)"}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  await page.send("LayerTree.disable").catch(() => {});
  // The styles that can promote an element to its own layer, counted over
  // every element on the page, grouped by grid part and tag.
  const styles = await page.eval(`(() => {
    const out = {};
    for (const el of document.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      const why = [];
      if (cs.position === "fixed" || cs.position === "sticky") why.push("position:" + cs.position);
      if (cs.willChange !== "auto") why.push("will-change:" + cs.willChange);
      if (cs.transform !== "none") why.push("transform");
      if (cs.backdropFilter && cs.backdropFilter !== "none") why.push("backdrop-filter");
      if (cs.filter !== "none") why.push("filter");
      if (["VIDEO", "CANVAS", "IFRAME"].includes(el.tagName)) why.push(el.tagName.toLowerCase());
      if (!why.length) continue;
      const part = el.closest("[data-grid-part]")?.dataset.gridPart ?? "-";
      const key = el.tagName.toLowerCase() + (el.dataset.gridPart ? "[" + el.dataset.gridPart + "]" : " in " + part) + " :: " + why.join(",");
      out[key] = (out[key] ?? 0) + 1;
    }
    out["(running animations)"] = document.getAnimations().length;
    return out;
  })()`);
  return {
    styles: Object.entries(styles).sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ n, key })),
    count: layers.length,
    drawing: layers.filter((l) => l.drawsContent).length,
    groups: [...groups].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ n, key })),
  };
}

// What the page looks like from the outside: scroll positions, the focused
// element, and the checked state of the target row's checkbox.
const SNAPSHOT = `(i) => {
  const s = document.querySelector(".bench-scroller");
  const a = document.activeElement;
  const boxes = document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]');
  return {
    pageY: Math.round(window.scrollY), pageX: Math.round(window.scrollX),
    scrollerTop: s ? Math.round(s.scrollTop) : null,
    active: a ? a.tagName.toLowerCase() + (a.getAttribute("role") ? "[role=" + a.getAttribute("role") + "]" : "") + (a.dataset.gridPart ? "[" + a.dataset.gridPart + "]" : "") : null,
    checked: boxes[i]?.getAttribute("aria-checked") ?? null,
    inputPosition: boxes[i] ? getComputedStyle(boxes[i].parentElement.querySelector('input[aria-hidden="true"]')).position : null,
  };
}`;

async function snap(page, i) {
  if (process.env.LAYERS_DEBUG) console.error("snap", new Date().toISOString());
  // Headless Chrome sometimes stops sending frames to an idle page after a
  // synthetic key; a short timer stands in for the frame then.
  await page.eval("Promise.race([__bench.afterPaint(), new Promise((r) => setTimeout(r, 500))])", 30000);
  return page.eval(`(${SNAPSHOT})(${i})`);
}

async function key(page, k, code = k, modifiers = 0) {
  const vk = { " ": 32, Home: 36, Escape: 27 }[k] ?? 0;
  const base = { key: k, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  if (process.env.LAYERS_DEBUG) console.error("key", JSON.stringify(k), modifiers);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base }, 30000);
  if (k === " ") await page.send("Input.dispatchKeyEvent", { type: "char", ...base, text: " " }, 30000);
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, 30000);
}

async function focusReport(page) {
  // Scroll somewhere in the middle, so a page jump in either direction shows.
  await page.eval(`(async () => {
    const s = document.querySelector(".bench-scroller") ?? document.scrollingElement;
    s.scrollTop = 3000; await __bench.afterPaint();
  })()`);
  // The target: the fifth row checkbox inside the viewport.
  const i = await page.eval(`(() => {
    const boxes = [...document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]')];
    const visible = boxes.map((b, i) => [b.getBoundingClientRect(), i]).filter(([r]) => r.top > 80 && r.bottom < innerHeight - 80);
    return visible[4][1];
  })()`);
  const rect = await page.eval(`(() => { const r = document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]')[${i}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const steps = [];
  steps.push({ step: "start", ...(await snap(page, i)) });

  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1, buttons: type === "mouseReleased" ? 0 : 1 });
  }
  steps.push({ step: "mouse click on checkbox", ...(await snap(page, i)) });
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1, buttons: type === "mouseReleased" ? 0 : 1 });
  }
  steps.push({ step: "mouse click on checkbox again", ...(await snap(page, i)) });

  // Put the cell cursor on that row (click a data cell in it), then
  // Shift+Space, the grid's row-selection key.
  const cell = await page.eval(`(() => { const row = document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]')[${i}].closest('[data-grid-part="row"]'); const c = row.querySelectorAll('[data-grid-part="cell"]')[1]; const r = c.getBoundingClientRect(); return { x: r.x + 10, y: r.y + r.height / 2 }; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", { type, x: cell.x, y: cell.y, button: "left", clickCount: 1, buttons: type === "mouseReleased" ? 0 : 1 });
  }
  steps.push({ step: "mouse click on a data cell in the row", ...(await snap(page, i)) });
  await key(page, " ", "Space", 8);
  steps.push({ step: "Shift+Space on the grid", ...(await snap(page, i)) });
  await key(page, " ", "Space", 8);
  steps.push({ step: "Shift+Space on the grid again", ...(await snap(page, i)) });
  // Plain Space with the cursor on the checkbox column.
  await key(page, "Home");
  steps.push({ step: "Home (cursor to the checkbox column)", ...(await snap(page, i)) });
  await key(page, " ", "Space");
  steps.push({ step: "Space on the checkbox cell", ...(await snap(page, i)) });
  await key(page, "Escape");

  // Space on the checkbox button itself, focused by script (a host or a
  // screen reader can put focus there).
  await page.eval(`document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]')[${i}].focus({ preventScroll: true })`);
  steps.push({ step: "checkbox button focused", ...(await snap(page, i)) });
  await key(page, " ", "Space");
  steps.push({ step: "Space on the focused checkbox", ...(await snap(page, i)) });

  // Focus the hidden input itself: what Base UI's fixed position guards.
  await page.eval(`document.querySelectorAll('[data-grid-part="row"] [role="checkbox"]')[${i}].parentElement.querySelector('input[aria-hidden="true"]').focus()`);
  steps.push({ step: "hidden input focused by script", ...(await snap(page, i)) });
  return { target: i, steps };
}

const chrome = await launchChrome({ port: cdpPort });
const out = [];
try {
  for (const q of queries) {
    const page = await open(chrome, q);
    const result = mode === "layers" ? await layerReport(page) : await focusReport(page);
    out.push({ query: q, ...result });
    console.log(`\n## ${q}`);
    if (mode === "layers") {
      console.log(`layers: ${result.count} (drawing ${result.drawing})`);
      for (const g of result.groups) console.log(`${String(g.n).padStart(6)}  ${g.key}`);
      console.log("styles that can promote:");
      for (const g of result.styles) console.log(`${String(g.n).padStart(6)}  ${g.key}`);
    } else {
      for (const s of result.steps) console.log(JSON.stringify(s));
    }
    await page.close();
  }
} finally {
  await chrome.close();
  server.closeAllConnections();
  server.close();
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 2));
