// Every documented run URL (the `pnpm property:*` lines in the spec headers
// under spec/ and in README.md), read by the page's own `readScenario`: a URL
// that sets a parameter the scenario does not act on (`Scenario.inert`, for
// example a REST fault without `source=rest`) is listed. Run from
// examples/property-fixture:
//
//   node --experimental-strip-types scripts/url-check.mts
//
// params.ts imports the grid's presets, so it is loaded through Vite (the
// fixture's own config). Exits 1 if any URL has an inert parameter.
import { createServer } from "vite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
await vite.close();

function specFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return specFiles(full);
    return /\.(ts|mjs)$/.test(entry.name) ? [full] : [];
  });
}

const RUN = /pnpm property:\w+ (spec\/\S+) "(\?[^"]*)"/g;
const files = [...specFiles(path.join(fixture, "spec")), path.join(fixture, "README.md")];
let urls = 0;
let bad = 0;
for (const file of files) {
  for (const match of readFileSync(file, "utf8").matchAll(RUN)) {
    urls++;
    const inert: readonly string[] = params.readScenario(match[2]).inert;
    if (inert.length === 0) continue;
    bad++;
    console.log(`${path.relative(fixture, file)}: ${match[1]} "${match[2]}": inert ${inert.join(", ")}`);
  }
}

console.log(bad === 0 ? `url check: all ${urls} documented URLs take effect` : `url check: ${bad} of ${urls} documented URLs have inert parameters`);
process.exit(bad === 0 ? 0 : 1);
