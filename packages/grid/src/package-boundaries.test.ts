// Import boundaries of the package, checked by reading the files themselves.
//
// The package must install and build on its own: it may not import a
// `@sapporta/*` package, declare one as a dependency, or reach outside its own
// directory through a relative import. Inside the package, GridCore
// (`src/core`) is the base layer: it does not import ColumnPreset or lookup,
// and it renders plain DOM without a UI library. Lookup's caches
// (`src/lookup`) do not depend on React; only `src/lookup/react` does.
//
// Every path below is relative to this package's own directory, so the check
// keeps working when the package lives in a repository of its own.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distDir = path.join(packageRoot, "dist");

const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|css)$/;
const IGNORED_DIRS = new Set(["node_modules", "dist", "coverage", ".turbo"]);

// Relative imports that leave the package today, each with the reason it is
// allowed. The test fails when an entry no longer matches an import, so the
// list cannot outlive the code it excuses.
const ALLOWED_ESCAPING_IMPORTS: ReadonlyArray<{
  readonly file: string;
  readonly specifier: string;
  readonly reason: string;
}> = [
  {
    file: "vite.config.ts",
    specifier: "../../scripts/sapporta-source-resolution",
    reason:
      "build tooling shared with the monorepo; it is not part of the published package",
  },
];

type ImportRef = {
  /** Path relative to the package root, with `/` separators. */
  readonly file: string;
  readonly specifier: string;
};

function filesUnder(dir: string, include: (file: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return IGNORED_DIRS.has(entry.name) ? [] : filesUnder(full, include);
    }
    return entry.isFile() && include(full) ? [full] : [];
  });
}

const SPECIFIER_PATTERNS: readonly RegExp[] = [
  // import x from "y"; import type { x } from "y"; export * from "y"
  /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g,
  // import "y";
  /\bimport\s*["']([^"']+)["']/g,
  // import("y"), require("y"), vi.mock("y")
  /\b(?:import|require|vi\.mock|vi\.doMock)\s*\(\s*["']([^"']+)["']/g,
  // CSS: @import "y"; @import url("y"); @source "y"; @plugin "y"
  /@(?:import|source|plugin|reference|config)\s+(?:url\(\s*)?["']([^"']+)["']/g,
];

function importsOf(absFile: string): ImportRef[] {
  const text = readFileSync(absFile, "utf8");
  const file = path.relative(packageRoot, absFile).split(path.sep).join("/");
  const refs: ImportRef[] = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) refs.push({ file, specifier });
    }
  }
  return refs;
}

function isRelative(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === ".."
  );
}

/** Absolute target of a relative import, or `null` for a package import. */
function resolvedTarget(ref: ImportRef): string | null {
  if (!isRelative(ref.specifier)) return null;
  return path.resolve(packageRoot, path.dirname(ref.file), ref.specifier);
}

function isInside(target: string, dir: string): boolean {
  const relative = path.relative(dir, target);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function isSapportaPackage(specifier: string): boolean {
  return specifier.startsWith("@sapporta/") || specifier === "sapporta";
}

function isTestFile(file: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(file);
}

function describeRef(ref: ImportRef): string {
  return `${ref.file} imports "${ref.specifier}"`;
}

const packageFiles = filesUnder(packageRoot, (file) =>
  SOURCE_EXTENSIONS.test(file),
);
const packageImports = packageFiles.flatMap(importsOf);

function importsIn(dir: string): ImportRef[] {
  return packageImports.filter(
    (ref) =>
      isInside(path.join(packageRoot, ref.file), path.join(packageRoot, dir)) &&
      !isTestFile(ref.file),
  );
}

function matchesPackage(specifier: string, packageName: string): boolean {
  return specifier === packageName || specifier.startsWith(`${packageName}/`);
}

describe("package boundaries", () => {
  it("finds the package's own source files", () => {
    // Guards the checks below against passing because nothing was scanned.
    expect(packageImports.some((ref) => ref.file === "src/index.ts")).toBe(
      true,
    );
  });

  it("imports no @sapporta package", () => {
    expect(
      packageImports
        .filter((ref) => isSapportaPackage(ref.specifier))
        .map(describeRef),
    ).toEqual([]);
  });

  it("declares no @sapporta package as a dependency", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    const declared = [
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
      "devDependencies",
    ].flatMap((field) => {
      const deps = manifest[field];
      if (typeof deps !== "object" || deps === null) return [];
      return Object.keys(deps)
        .filter(isSapportaPackage)
        .map((name) => `${field}: ${name}`);
    });
    expect(declared).toEqual([]);
  });

  it("keeps relative imports inside the package", () => {
    const allowed = (ref: ImportRef) =>
      ALLOWED_ESCAPING_IMPORTS.some(
        (entry) => entry.file === ref.file && entry.specifier === ref.specifier,
      );
    const escaping = packageImports.filter((ref) => {
      const target = resolvedTarget(ref);
      return target !== null && !isInside(target, packageRoot);
    });

    expect(escaping.filter((ref) => !allowed(ref)).map(describeRef)).toEqual(
      [],
    );
    for (const entry of ALLOWED_ESCAPING_IMPORTS) {
      expect(
        escaping.some(
          (ref) => ref.file === entry.file && ref.specifier === entry.specifier,
        ),
        `stale allowance: ${entry.file} no longer imports "${entry.specifier}"`,
      ).toBe(true);
    }
  });

  it("keeps GridCore free of ColumnPreset, lookup, and UI libraries", () => {
    const forbiddenDirs = ["src/column-preset", "src/lookup"].map((dir) =>
      path.join(packageRoot, dir),
    );
    const forbiddenPackages = ["@base-ui/react", "lucide-react"];
    const violations = importsIn("src/core").filter((ref) => {
      const target = resolvedTarget(ref);
      if (target !== null) {
        return forbiddenDirs.some((dir) => isInside(target, dir));
      }
      return forbiddenPackages.some((name) =>
        matchesPackage(ref.specifier, name),
      );
    });
    expect(violations.map(describeRef)).toEqual([]);
  });

  it("keeps lookup caches free of React outside lookup/react", () => {
    const reactDir = path.join(packageRoot, "src/lookup/react");
    const forbiddenPackages = [
      "react",
      "react-dom",
      "@base-ui/react",
      "lucide-react",
    ];
    const violations = importsIn("src/lookup").filter((ref) => {
      if (isInside(path.join(packageRoot, ref.file), reactDir)) return false;
      const target = resolvedTarget(ref);
      if (target !== null) {
        return [
          reactDir,
          path.join(packageRoot, "src/column-preset"),
          path.join(packageRoot, "src/core/react"),
        ].some((dir) => isInside(target, dir));
      }
      return forbiddenPackages.some((name) =>
        matchesPackage(ref.specifier, name),
      );
    });
    expect(violations.map(describeRef)).toEqual([]);
  });

  it.skipIf(!existsSync(distDir))(
    "builds output that imports no @sapporta package and stays inside dist",
    () => {
      const builtImports = filesUnder(distDir, (file) =>
        /\.(?:js|d\.ts|css)$/.test(file),
      ).flatMap(importsOf);
      const violations = builtImports.filter((ref) => {
        if (isSapportaPackage(ref.specifier)) return true;
        const target = resolvedTarget(ref);
        return target !== null && !isInside(target, distDir);
      });
      expect(violations.map(describeRef)).toEqual([]);
    },
  );
});
