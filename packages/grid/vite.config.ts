import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import dts from "vite-plugin-dts";
import { readFileSync } from "node:fs";
import path from "node:path";

// The package publishes built JS through each export's `default` branch and
// records a private `nuagrid:source` branch beside it. The dev server and
// tests resolve the package's public specifiers to source through that branch;
// a repository that links a Nuagrid checkout adds the same condition.
const NUAGRID_SOURCE_CONDITION = "nuagrid:source";
const sourceResolveConditions = [
  NUAGRID_SOURCE_CONDITION,
  "module",
  "browser",
  "development|production",
];
const sourceSsrResolveConditions = [
  NUAGRID_SOURCE_CONDITION,
  "module",
  "node",
  "development|production",
];

type PackageExportValue = string | { [condition: string]: unknown };

// The library entries mirror the public export map, so package.json stays the
// one list of public subpaths. CSS exports stay assets and are not entries.
function libraryEntries(): Record<string, string> {
  const packageJson = JSON.parse(
    readFileSync(path.join(import.meta.dirname, "package.json"), "utf8"),
  ) as { exports?: Record<string, PackageExportValue> };
  const entries: Record<string, string> = {};
  for (const [subpath, exportValue] of Object.entries(
    packageJson.exports ?? {},
  )) {
    if (typeof exportValue === "string") continue;
    const source = exportValue[NUAGRID_SOURCE_CONDITION];
    if (typeof source !== "string" || !/\.tsx?$/.test(source)) continue;
    const name = subpath === "." ? "index" : subpath.slice(2);
    entries[name] = path.resolve(import.meta.dirname, source);
  }
  return entries;
}

export default defineConfig(({ command }) => {
  const useSourcePackages = command === "serve";

  return {
    plugins: [
      react(),
      dts({
        tsconfigPath: "./tsconfig.json",
        entryRoot: "src",
        include: ["src"],
        // Tests are not public surface: emitting their declarations ships
        // junk .d.ts files and type-checks Node-only test code here.
        exclude: ["src/**/*.test.ts", "src/**/*.test.tsx"],
        bundleTypes: false,
        // Keep @nuagrid/* imports as public package subpaths in emitted .d.ts.
        aliasesExclude: [/^@nuagrid\//],
      }),
    ],
    resolve: {
      conditions: useSourcePackages ? sourceResolveConditions : undefined,
    },
    ssr: useSourcePackages
      ? {
          resolve: {
            conditions: sourceSsrResolveConditions,
          },
        }
      : undefined,
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: true,
      cssCodeSplit: false,
      lib: {
        // Build the same JS entrypoints that package.json exports publicly.
        entry: libraryEntries(),
        formats: ["es"],
      },
      rollupOptions: {
        external: (id) => !id.startsWith(".") && !path.isAbsolute(id),
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "chunks/[name]-[hash].js",
          assetFileNames: (asset) => {
            const name = asset.names?.[0] ?? "";
            if (name.endsWith(".css")) return "index.css";
            return "assets/[name]-[hash][extname]";
          },
        },
      },
    },
  };
});
