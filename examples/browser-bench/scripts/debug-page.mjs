#!/usr/bin/env node
// Opens one bench page in headless Chrome and evaluates expressions in it,
// for debugging the bench itself. Usage:
//   node scripts/debug-page.mjs "dataset=flat&rows=1000" "expr1" "expr2" ...
// An expression starting with "key:" sends a key (key:ArrowDown, key:Ctrl+End);
// "click:ROW,COL" clicks a cell.
import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Page, launchChrome } from "./cdp.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(PKG, "dist");
const port = Number(process.env.BENCH_PORT ?? 4810);
const cdpPort = Number(process.env.BENCH_CDP_PORT ?? 4811);
const [query, ...exprs] = process.argv.slice(2);

const server = createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  let file = join(DIST, p === "/" ? "index.html" : p);
  if (!existsSync(file)) return res.writeHead(404).end();
  const t = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": t });
  createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1");

const chrome = await launchChrome({ port: cdpPort });
try {
  const page = await Page.create(chrome.browser, { width: 1400, height: 900 });
  const loaded = page.waitFor("Page.loadEventFired", 120000);
  await page.send("Page.navigate", { url: `http://127.0.0.1:${port}/?${query}` });
  await loaded;
  await page.eval("__bench.ready");
  for (const e of exprs) {
    if (e.startsWith("key:")) {
      const spec = e.slice(4);
      const parts = spec.split("+");
      const key = parts.pop();
      const mods = (parts.includes("Ctrl") ? 2 : 0) | (parts.includes("Shift") ? 8 : 0);
      const vk = { ArrowDown: 40, PageDown: 34, End: 35, Home: 36, Tab: 9, Enter: 13, Escape: 27 }[key];
      const base = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      await page.eval("__bench.afterPaint()");
      console.log(e, "->", JSON.stringify(await page.eval("__bench.cursor()")));
    } else if (e.startsWith("click:")) {
      const [row, col] = e.slice(6).split(",");
      const r = await page.eval(`__bench.cellRect(${row}, ${JSON.stringify(col)})`);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1, buttons: 1 });
      }
      await page.eval("__bench.afterPaint()");
      console.log(e, "->", JSON.stringify(await page.eval("__bench.cursor()")));
    } else {
      console.log(e, "->", JSON.stringify(await page.eval(e), null, 1));
    }
  }
} finally {
  await chrome.close();
  server.closeAllConnections(); server.close();
}
