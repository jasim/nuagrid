#!/usr/bin/env node

// Checks that an app and the @nuagrid/grid it depends on load the same copy of
// React, React DOM and zustand.
//
//   node scripts/check-duplicates.mjs <app-dir>
//   pnpm check:duplicates <app-dir>
//
// When an app links a Nuagrid checkout (`"@nuagrid/grid": "link:..."`), the
// grid's files live in the checkout, and a bare `import "react"` in them
// resolves from the checkout's own node_modules. The app then holds two
// copies of React: hooks throw "Invalid hook call", and a zustand store
// created by one copy is invisible to the other.
//
// For each shared package the script resolves it twice, as Node resolves it:
// from the app's root and from the real (symlink-resolved) directory of the
// app's @nuagrid/grid. It prints both files and their versions. Two different
// files fail the check, unless the app's Vite config lists the package in
// `resolve.dedupe`, which makes Vite load the app's copy for the grid too.
// Such a package is reported as deduplicated by Vite; anything that runs
// outside Vite (a Node script, SSR without Vite, a test runner with its own
// resolution) still sees two copies.
//
// Exit codes: 0 when every package is shared or deduplicated, 1 when a
// package has two copies, 2 on a usage or resolution error.

import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const SHARED_PACKAGES = ["react", "react-dom", "zustand"];
const GRID_PACKAGE = "@nuagrid/grid";

function usage(message) {
  if (message) console.error(message);
  console.error("Usage: node scripts/check-duplicates.mjs <app-dir>");
  process.exit(2);
}

const appArg = process.argv[2];
if (!appArg || appArg === "-h" || appArg === "--help") usage();
const appDir = resolve(appArg);
const appManifest = join(appDir, "package.json");
if (!existsSync(appManifest)) usage(`No package.json in ${appDir}`);

// Resolves `<name>/package.json` from a directory and returns the real path of
// the package directory with its version, or null when it is not installed.
function locate(fromDir, name) {
  const require = createRequire(join(fromDir, "noop.js"));
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch {
    return null;
  }
  const real = realpathSync(manifest);
  const { version } = JSON.parse(readFileSync(real, "utf8"));
  return { dir: dirname(real), version };
}

// The package names listed in `resolve.dedupe` of the app's Vite config. It is
// read as text, so a dedupe list built at runtime is not seen.
function viteDedupe(dir) {
  const configs = readdirSync(dir).filter((file) =>
    /^vite\.config\.(?:[cm]?[jt]s)$/.test(file),
  );
  const names = new Set();
  for (const file of configs) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const match of text.matchAll(/dedupe\s*:\s*\[([^\]]*)\]/g)) {
      for (const name of match[1].matchAll(/["']([^"']+)["']/g)) names.add(name[1]);
    }
  }
  return names;
}

const grid = locate(appDir, GRID_PACKAGE);
if (!grid) {
  console.error(`${GRID_PACKAGE} is not resolvable from ${appDir}. Run the app's install first.`);
  process.exit(2);
}

const linked = !grid.dir.includes("/node_modules/");
console.log(`App:  ${appDir}`);
console.log(`Grid: ${grid.dir} (${grid.version}${linked ? ", linked checkout" : ""})`);
console.log();

const dedupe = viteDedupe(appDir);
let failures = 0;
for (const name of SHARED_PACKAGES) {
  const fromApp = locate(appDir, name);
  const fromGrid = locate(grid.dir, name);
  if (!fromApp || !fromGrid) {
    const where = !fromApp ? "the app" : "the grid";
    console.log(`?  ${name}: not resolvable from ${where}`);
    if (!fromApp) failures++;
    continue;
  }
  if (fromApp.dir === fromGrid.dir) {
    console.log(`ok ${name} ${fromApp.version}: one copy`);
    continue;
  }
  const detail =
    `\n     app:  ${fromApp.dir} (${fromApp.version})` +
    `\n     grid: ${fromGrid.dir} (${fromGrid.version})`;
  if (dedupe.has(name)) {
    console.log(`ok ${name}: two copies on disk, deduplicated by Vite resolve.dedupe${detail}`);
  } else {
    failures++;
    console.log(`!! ${name}: two copies${detail}`);
  }
}

if (failures > 0) {
  console.log(
    `\n${failures} package(s) load twice. Add them to resolve.dedupe in the app's ` +
      `vite.config, or install the grid from the registry instead of linking it. ` +
      `See CONTRIBUTING.md, "Linking a Nuagrid checkout into an app".`,
  );
  process.exit(1);
}
