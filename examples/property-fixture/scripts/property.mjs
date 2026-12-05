#!/usr/bin/env node
// The one way property runs are started, so every run is built, served and
// recorded the same way and can be replayed. For `test` and `fuzz` it builds
// the app, serves it with
// `vite preview --strictPort`, waits for the URL to answer, runs Bombadil
// from the fixture package directory without a shell, writes the exact
// argument list to `NAME.args.json` beside the trace, stops the server and
// exits with Bombadil's code: 0 completed, 1 error, 2 violations found.
// `reproduce` and `shrink` read that sidecar, so the options cannot drift.
//
// Usage (paths relative to examples/property-fixture):
//
//   node scripts/property.mjs test <spec> [?query] [options] [-- bombadil options]
//   node scripts/property.mjs fuzz <spec> [?query] [options] [-- bombadil options]
//   node scripts/property.mjs reproduce <trace.bin> [--port N] [--no-build]
//   node scripts/property.mjs shrink <trace.bin> --property NAME [--port N] [--no-build]
//   node scripts/property.mjs inspect <trace.bin>
//   node scripts/property.mjs trace <trace.bin> [bombadil trace options, e.g. --json]
//
// Options:
//   --port N          port for vite preview (default 4630; always --strictPort)
//   --time-limit T    test: run time (default 2m); fuzz: --time-limit-fuzz (default 5m)
//   --app DIR         app package to build and serve, relative to the fixture
//                     (default "."; "../plain-vite" for the plain-vite example,
//                     whose build reads the grid's dist: run `pnpm build` first)
//   --url URL         use a server that is already running (no build, no serve);
//                     the query is appended to it
//   --no-build        serve the existing build without building (dist/, or
//                     dist-react-dev/ for a `strict=1` query, see reactDevOf)
//   --headed          show the browser in full Chrome (default: headless, in
//                     chrome-headless-shell)
//   --keep-going      test: do not pass --exit-on-violation
//   --name NAME       trace base name (default <spec>-<shape>-<UTC timestamp>)
//   --property NAME   shrink: the property to shrink against
//
// Options after `--` go to Bombadil and are recorded; the ones a replay must
// repeat (viewport, permissions, instrumentation, virtual time, Chrome
// variant, headers, cookies, allowed URLs) are replayed from the sidecar.
//
// Headless runs use chrome-headless-shell (`--chrome-variant headless-shell`),
// which Bombadil drives frame by frame and which is faster than full Chrome.
// The build is pinned below and installed into .browsers/ on first use; set
// CHROME to use another executable. Pass `-- --chrome-variant full` to run in
// full Chrome. The variant and executable are recorded in the sidecar, and a
// replay uses the same ones (see Bombadil's documentation on replays).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Browser, computeExecutablePath, detectBrowserPlatform, install } from "@puppeteer/browsers";

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRACES = join(FIXTURE, "traces");
const BOMBADIL = join(FIXTURE, "node_modules", ".bin", "bombadil");
const DEFAULT_PORT = 4630;
const BROWSERS = join(FIXTURE, ".browsers");
// Chrome for Testing stable on 2026-11-23. Change it deliberately: traces
// replay against the build recorded in their sidecar.
const HEADLESS_SHELL_BUILD = "158.0.8127.36";

// Options a replay must use exactly as the original run: a different
// viewport or scale moves the recorded click points. Recorded explicitly, with Bombadil's defaults, so a later Bombadil default
// change cannot alter a replay.
const DEFAULT_REPLAY_OPTS = ["--width", "1024", "--height", "768", "--device-scale-factor", "1"];
const REPLAY_FLAGS_WITH_VALUE = new Set([
  "--width", "--height", "--device-scale-factor", "--chrome-grant-permissions",
  "--instrument-javascript", "--chrome-virtual-time-policy", "--chrome-variant",
  "--header", "--cookie", "--allow-url",
]);
const REPLAY_FLAGS_BARE = new Set(["--no-sandbox"]);

function usage(message) {
  if (message) console.error("property.mjs: " + message);
  console.error("usage: property.mjs test|fuzz <spec> [?query] [options] | reproduce|shrink|inspect|trace <trace.bin> [options]");
  process.exit(1);
}

function parseArgs(argv) {
  const out = { positional: [], passthrough: [], flags: {} };
  const withValue = new Set(["--port", "--time-limit", "--app", "--url", "--name", "--property"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out.passthrough = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (withValue.has(name)) {
        const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
        if (value === undefined) usage(name + " needs a value");
        out.flags[name.slice(2)] = value;
      } else if (["--no-build", "--headed", "--keep-going"].includes(name)) {
        out.flags[name.slice(2)] = true;
      } else {
        usage("unknown option " + a + " (put Bombadil options after --)");
      }
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

/** Splits Bombadil passthrough options into the ones a replay must repeat and the rest. */
function splitReplayOpts(args) {
  const replay = [];
  const other = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
    if (REPLAY_FLAGS_BARE.has(name)) replay.push(a);
    else if (REPLAY_FLAGS_WITH_VALUE.has(name)) {
      replay.push(a);
      if (!a.includes("=")) replay.push(args[++i]);
    } else other.push(a);
  }
  // Defaults first; Bombadil takes the last value of a repeated flag.
  const given = new Set(replay.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]));
  const defaults = [];
  for (let i = 0; i < DEFAULT_REPLAY_OPTS.length; i += 2) {
    if (!given.has(DEFAULT_REPLAY_OPTS[i])) defaults.push(DEFAULT_REPLAY_OPTS[i], DEFAULT_REPLAY_OPTS[i + 1]);
  }
  return { replay: defaults.concat(replay), other };
}

/** The last `--chrome-variant` value in an option list, or Bombadil's default. */
function chromeVariantOf(args) {
  let variant = "full";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--chrome-variant") variant = args[++i];
    else if (args[i].startsWith("--chrome-variant=")) variant = args[i].slice("--chrome-variant=".length);
  }
  return variant;
}

/**
 * The chrome-headless-shell executable for a run: CHROME if set, else the
 * given build, installed into .browsers/ if it is not there yet.
 */
async function headlessShell(build = HEADLESS_SHELL_BUILD) {
  if (process.env.CHROME) return { executable: process.env.CHROME, build: null };
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error("chrome-headless-shell has no build for this platform; set CHROME");
  const opts = { browser: Browser.CHROMEHEADLESSSHELL, buildId: build, cacheDir: BROWSERS, platform };
  const executable = computeExecutablePath(opts);
  if (!existsSync(executable)) {
    console.error("property.mjs: installing chrome-headless-shell " + build + " into " + relative(process.cwd(), BROWSERS));
    await install(opts);
  }
  return { executable, build };
}

/** The `chrome` sidecar entry and the env Bombadil runs with, for a variant. */
async function chromeFor(variant, recordedBuild) {
  if (variant !== "headless-shell") return { chrome: { variant }, env: process.env };
  const { executable, build } = await headlessShell(recordedBuild ?? HEADLESS_SHELL_BUILD);
  return { chrome: { variant, build, executable }, env: { ...process.env, CHROME: executable } };
}

function utcStamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

// Whether the page needs React's development build: a `strict=1` query
// (src/params.ts reads `strict` the same way, first value), whose
// <StrictMode> runs its trial effects only in that build. Derived from the
// query, which the sidecar records, so a replay builds and serves the same.
function reactDevOf(query) {
  return new URLSearchParams(query || "").get("strict") === "1";
}

function shapeOf(query) {
  const m = /[?&]shape=([^&]*)/.exec(query || "");
  return m ? decodeURIComponent(m[1]) : "default";
}

function run(cmd, args, opts = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { stdio: "inherit", ...opts });
    child.on("exit", (code, signal) => resolvePromise(code ?? (signal ? 1 : 0)));
    child.on("error", (e) => {
      console.error(String(e));
      resolvePromise(1);
    });
  });
}

// ---------------------------------------------------------------------------
// Server

async function waitFor(url, ms) {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
      last = "HTTP " + r.status;
    } catch (e) {
      last = String(e.cause?.code ?? e);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not answer at " + url + " (" + last + ")");
}

async function startServer({ app, port, build, reactDev }) {
  const appDir = resolve(FIXTURE, app);
  const vite = ["exec", "vite"];
  // A React development build (`reactDevOf`) goes to its own directory, so
  // a `--no-build` run of another query never serves it by mistake.
  const outDir = reactDev ? ["--outDir", "dist-react-dev"] : [];
  if (build) {
    console.error("property.mjs: building " + (relative(process.cwd(), appDir) || ".") + (reactDev ? " (React development build)" : ""));
    const env = reactDev ? { ...process.env, NODE_ENV: "development" } : process.env;
    const code = await run("pnpm", [...vite, "build", "--logLevel", "warn", ...outDir], { cwd: appDir, env });
    if (code !== 0) throw new Error("build failed in " + appDir);
  }
  const server = spawn("pnpm", [...vite, "preview", "--port", String(port), "--strictPort", ...outDir], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  server.stdout.on("data", (d) => (output += d));
  server.stderr.on("data", (d) => (output += d));
  let exited = null;
  server.on("exit", (code) => (exited = code));
  const base = "http://localhost:" + port + "/";
  try {
    await Promise.race([
      waitFor(base, 30000),
      new Promise((_, reject) => {
        const timer = setInterval(() => {
          if (exited !== null) {
            clearInterval(timer);
            reject(new Error("vite preview exited (" + exited + "):\n" + output));
          }
        }, 100);
      }),
    ]);
  } catch (e) {
    stopServer(server);
    throw e;
  }
  return { base, stop: () => stopServer(server) };
}

function stopServer(server) {
  if (server.exitCode !== null) return;
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    try {
      server.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}

async function withServer(flags, recorded, query, body) {
  if (flags.url) return body(flags.url.endsWith("/") ? flags.url : flags.url + "/");
  const server = await startServer({
    app: flags.app ?? recorded?.app ?? ".",
    port: Number(flags.port ?? recorded?.port ?? DEFAULT_PORT),
    build: !flags["no-build"],
    reactDev: reactDevOf(query),
  });
  const stop = () => server.stop();
  process.on("exit", stop);
  try {
    return await body(server.base);
  } finally {
    stop();
  }
}

// ---------------------------------------------------------------------------
// Bombadil

/** Runs Bombadil from the fixture directory, teeing its output to `logPath`. */
function bombadil(args, logPath, env = process.env) {
  return new Promise((resolvePromise) => {
    const log = logPath ? createWriteStream(logPath) : null;
    const child = spawn(BOMBADIL, args, { cwd: FIXTURE, env, stdio: ["inherit", "pipe", "pipe"] });
    child.stdout.on("data", (d) => {
      process.stdout.write(d);
      log?.write(d);
    });
    child.stderr.on("data", (d) => {
      process.stderr.write(d);
      log?.write(d);
    });
    const forward = (sig) => () => child.kill(sig);
    const onInt = forward("SIGINT");
    const onTerm = forward("SIGTERM");
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    child.on("exit", (code, signal) => {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      log?.end();
      resolvePromise(code ?? (signal ? 1 : 0));
    });
    child.on("error", (e) => {
      console.error("property.mjs: cannot run bombadil: " + e);
      resolvePromise(1);
    });
  });
}

function traceArg(p) {
  if (!p) usage("missing trace file");
  const abs = resolve(process.cwd(), p);
  if (!existsSync(abs)) usage("no such trace: " + p);
  return abs;
}

/** The sidecar of a trace: `X.args.json`, or for a fuzz run `X-3.bin`, the base's. */
function readSidecar(trace) {
  const tries = [trace.replace(/\.bin$/, ".args.json")];
  const fuzz = /^(.*)-\d+\.bin$/.exec(trace);
  if (fuzz) tries.push(fuzz[1] + ".args.json");
  // A shrunk or reproduced trace points back to its source's sidecar.
  const derived = /^(.*?)(\.(min|repro)[^/]*)\.bin$/.exec(trace);
  if (derived) tries.push(derived[1] + ".args.json");
  for (const p of tries) {
    if (existsSync(p)) return { path: p, data: JSON.parse(readFileSync(p, "utf8")) };
  }
  usage("no sidecar for " + trace + " (looked for " + tries.map((p) => basename(p)).join(", ") + ")");
}

function freshName(dir, base, ext) {
  let name = base + ext;
  for (let i = 2; existsSync(join(dir, name)); i++) name = base + "." + i + ext;
  return join(dir, name);
}

function writeSidecar(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  console.error("property.mjs: arguments recorded in " + relative(process.cwd(), path));
}

async function testOrFuzz(mode, parsed) {
  const [spec, queryArg] = parsed.positional;
  if (!spec) usage("missing spec file");
  const specRel = relative(FIXTURE, resolve(process.cwd(), spec));
  if (!existsSync(join(FIXTURE, specRel))) usage("no such spec: " + spec);
  const query = queryArg ?? "";
  if (query && !query.startsWith("?")) usage("the query must start with ? (got " + query + ")");
  const { flags } = parsed;
  const { replay, other } = splitReplayOpts(parsed.passthrough);
  // Headless runs default to chrome-headless-shell; --headed needs full Chrome.
  if (!replay.some((a) => a.split("=")[0] === "--chrome-variant")) {
    replay.push("--chrome-variant", flags.headed ? "full" : "headless-shell");
  }
  const variant = chromeVariantOf(replay);
  if (flags.headed && variant === "headless-shell") usage("--headed cannot be used with --chrome-variant headless-shell");
  const { chrome, env } = await chromeFor(variant);
  mkdirSync(TRACES, { recursive: true });
  const specName = basename(specRel).replace(/\.[^.]+$/, "");
  const base = flags.name ?? specName + "-" + shapeOf(query) + "-" + utcStamp();
  const outPath = freshName(TRACES, base, ".bin");
  const stem = outPath.replace(/\.bin$/, "");
  const port = Number(flags.port ?? DEFAULT_PORT);
  const app = flags.app ?? ".";

  return withServer(flags, null, query, async (origin) => {
    const url = origin + query;
    const head = flags.headed ? [] : ["--headless"];
    let args;
    if (mode === "test") {
      args = [
        "browser", "test", ...replay, ...head,
        ...(flags["keep-going"] ? [] : ["--exit-on-violation"]),
        "--time-limit", flags["time-limit"] ?? "2m",
        "--output-path", relative(FIXTURE, outPath),
        ...other, url, specRel,
      ];
    } else {
      args = [
        "browser", "fuzz", ...replay, ...head,
        "--time-limit-fuzz", flags["time-limit"] ?? "5m",
        "--output-path", relative(FIXTURE, outPath),
        ...other, url, specRel,
      ];
    }
    writeSidecar(stem + ".args.json", {
      mode, spec: specRel, query, url, origin, port: flags.url ? null : port, app: flags.url ? null : app,
      external: flags.url ?? null, replayOptions: replay, headless: !flags.headed, chrome,
      bombadil: args, cwd: FIXTURE, started: new Date().toISOString(),
    });
    console.error("property.mjs: bombadil " + args.join(" "));
    const code = await bombadil(args, stem + ".log", env);
    console.error("property.mjs: trace " + relative(process.cwd(), outPath) + (mode === "fuzz" ? " (numbered per run)" : "") + ", exit " + code);
    return code;
  });
}

async function reproduceOrShrink(mode, parsed) {
  const trace = traceArg(parsed.positional[0]);
  const { data } = readSidecar(trace);
  const { flags } = parsed;
  if (mode === "shrink" && !flags.property) usage("shrink needs --property NAME");
  const traceRel = relative(FIXTURE, trace);
  const stem = trace.replace(/\.bin$/, "");
  const outPath = freshName(dirname(trace), basename(stem) + (mode === "shrink" ? ".min" : ".repro"), ".bin");
  // Options after -- are appended after the recorded ones (Bombadil takes
  // the last value of a repeated flag), so they can override them.
  const extra = parsed.passthrough;
  // The recorded variant and build, unless overridden after --. Sidecars from
  // before chrome-headless-shell carry no variant: Bombadil's default, full.
  const variant = chromeVariantOf([...(data.replayOptions ?? []), ...extra]);
  if (flags.headed && variant === "headless-shell") usage("this trace was recorded in chrome-headless-shell, which cannot be --headed; pass -- --chrome-variant full to try full Chrome");
  const { chrome, env } = await chromeFor(variant, data.chrome?.build ?? undefined);

  return withServer(flags, data, data.query ?? "", async (origin) => {
    const url = origin + (data.query ?? "");
    const head = data.headless === false || flags.headed ? [] : ["--headless"];
    const recorded = data.replayOptions ?? [];
    const args = mode === "reproduce"
      ? ["browser", "test", ...recorded, ...head, "--reproduce", traceRel,
        "--output-path", relative(FIXTURE, outPath), ...extra, url, data.spec]
      : ["browser", "shrink", ...recorded, ...head, "--trace", traceRel,
        "--property", flags.property, "--output-path", relative(FIXTURE, outPath), ...extra, url, data.spec];
    const outStem = outPath.replace(/\.bin$/, "");
    writeSidecar(outStem + ".args.json", {
      ...data, mode, source: traceRel, url, origin, chrome, bombadil: args,
      port: flags.url ? null : Number(flags.port ?? data.port ?? DEFAULT_PORT),
      started: new Date().toISOString(),
    });
    console.error("property.mjs: bombadil " + args.join(" "));
    const code = await bombadil(args, outStem + ".log", env);
    console.error("property.mjs: " + mode + " wrote " + relative(process.cwd(), outPath) + ", exit " + code);
    return code;
  });
}

// ---------------------------------------------------------------------------

async function main() {
  const [sub, ...rest] = process.argv.slice(2);
  // inspect and trace pass everything after the trace file to Bombadil.
  if (sub === "inspect" || sub === "trace") {
    const [file, ...more] = rest;
    const tail = more[0] === "--" ? more.slice(1) : more;
    const args = sub === "inspect" ? ["browser", "inspect"] : ["trace"];
    return bombadil([...args, relative(FIXTURE, traceArg(file)), ...tail]);
  }
  const parsed = parseArgs(rest);
  switch (sub) {
    case "test":
    case "fuzz":
      return testOrFuzz(sub, parsed);
    case "reproduce":
    case "shrink":
      return reproduceOrShrink(sub, parsed);
    default:
      usage(sub ? "unknown subcommand " + sub : "missing subcommand");
  }
}

main().then(
  (code) => process.exit(code ?? 0),
  (e) => {
    console.error("property.mjs: " + (e?.message ?? e));
    process.exit(1);
  },
);
