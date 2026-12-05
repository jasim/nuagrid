// A small Chrome DevTools Protocol client: launches system Chrome headless,
// connects to its browser endpoint over WebSocket (Node's global WebSocket),
// and talks to page targets through flattened sessions. No dependencies.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

export function findChrome() {
  const found = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!found) throw new Error("No Chrome found; set CHROME_PATH");
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ port, headful = false, width = 1400, height = 900 }) {
  const path = findChrome();
  const userDataDir = mkdtempSync(join(tmpdir(), "nuagrid-bench-chrome-"));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-component-update",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    "--js-flags=--max-old-space-size=8192",
    "about:blank",
  ];
  if (!headful) args.unshift("--headless=new");
  const proc = spawn(path, args, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr = (stderr + d.toString()).slice(-4000);
  });
  let version = null;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      version = await res.json();
      break;
    } catch {
      await sleep(100);
    }
  }
  if (!version) {
    proc.kill("SIGKILL");
    throw new Error(`Chrome did not start on port ${port}: ${stderr}`);
  }
  const browser = await CdpConnection.connect(version.webSocketDebuggerUrl);
  return {
    browser,
    version,
    path,
    async close() {
      try {
        await browser.send("Browser.close", {}, null, 5000);
      } catch {}
      browser.close();
      await Promise.race([new Promise((r) => proc.once("exit", r)), sleep(5000)]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

export class CdpConnection {
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new CdpConnection(ws));
      ws.onerror = (e) => reject(new Error(`CDP connect failed: ${e.message ?? e}`));
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.onmessage = (event) => {
      const msg = JSON.parse(typeof event.data === "string" ? event.data : event.data.toString());
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
        return;
      }
      for (const l of this.listeners) l(msg);
    };
    ws.onclose = () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("CDP connection closed"));
      }
      this.pending.clear();
    };
  }

  /** Sends a command; `sessionId` null for the browser target. */
  send(method, params = {}, sessionId = null, timeoutMs = 600_000) {
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, method, timer });
      this.ws.send(JSON.stringify(msg));
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

/** A page target with its own session. */
export class Page {
  static async create(browser, { width, height }) {
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(browser, targetId, sessionId);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Inspector.enable").catch(() => {});
    await page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    return page;
  }

  constructor(browser, targetId, sessionId) {
    this.browser = browser;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.crashed = null;
    this.eventWaiters = [];
    this.off = browser.on((msg) => {
      if (msg.sessionId !== sessionId) {
        if (msg.method === "Target.targetCrashed" && msg.params?.targetId === targetId) {
          this.crashed = "Target.targetCrashed";
        }
        if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId === sessionId) {
          this.crashed ??= "detached";
        }
        return;
      }
      if (msg.method === "Inspector.targetCrashed") this.crashed = "Inspector.targetCrashed";
      for (const w of [...this.eventWaiters]) {
        if (w.method === msg.method && (!w.filter || w.filter(msg.params))) {
          this.eventWaiters.splice(this.eventWaiters.indexOf(w), 1);
          w.resolve(msg.params);
        }
      }
      if (this.onEvent) this.onEvent(msg);
    });
  }

  send(method, params = {}, timeoutMs) {
    if (this.crashed) return Promise.reject(new Error(`page crashed (${this.crashed})`));
    return this.browser.send(method, params, this.sessionId, timeoutMs);
  }

  waitFor(method, timeoutMs = 600_000, filter) {
    const promise = new Promise((resolve, reject) => {
      const w = { method, filter, resolve };
      this.eventWaiters.push(w);
      setTimeout(() => {
        const i = this.eventWaiters.indexOf(w);
        if (i >= 0) {
          this.eventWaiters.splice(i, 1);
          reject(new Error(`${method}: no event in ${timeoutMs} ms`));
        }
      }, timeoutMs);
    });
    // A waiter nobody awaits any more (its step already failed) must not
    // become an unhandled rejection.
    promise.catch(() => {});
    return promise;
  }

  /** Evaluates an expression in the page, awaiting a returned promise. */
  async eval(expression, timeoutMs) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(`page: ${d.exception?.description ?? d.text}`);
    }
    return res.result.value;
  }

  async close() {
    this.off();
    try {
      await this.browser.send("Target.closeTarget", { targetId: this.targetId }, null, 20_000);
    } catch {}
  }
}
