#!/usr/bin/env node

// Release commands for this repository, built on Changesets. They follow the
// contract of the release train in sapporta-devtools, which runs the same
// package scripts in every repository it releases:
//
//   pnpm release:status    one JSON object on stdout (format below)
//   pnpm release:version   apply the pending changesets, without prompting
//   pnpm release:publish   build, test, and publish every version not on npm
//
// release:status prints
//
//   {
//     "packages": [{
//       "name": "@nuagrid/grid",
//       "version": "0.10.1",         the version in the checkout
//       "published": true,           whether that version is on npm
//       "dependencies": ["react"],   dependency and peer dependency names
//       "pendingBump": "patch",      what the pending changesets release it as
//       "unnamedChanges": [{ "hash": "031d6ecd", "subject": "..." }]
//     }]
//   }
//
// `unnamedChanges` lists the commits since the last "Version packages" commit
// that touch the package, when no pending changeset names it.
//
// The published packages are the non-private packages under packages/.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const repoDir = process.cwd();
const changesetDir = join(repoDir, ".changeset");
const packageRoot = join(repoDir, "packages");
const registry = "https://registry.npmjs.org/";

// Versioning writes these files itself; a change to them needs no changeset.
const releaseOutputExclusions = [":(exclude,glob)**/CHANGELOG.md"];

function run(command, args, { cwd = repoDir, capture = false, stdin = "ignore" } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: [stdin, capture ? "pipe" : "inherit", capture ? "pipe" : "inherit"],
  });
  if (result.error) throw result.error;
  return result;
}

function runOrThrow(command, args, options) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const detail = options?.capture ? `\n${result.stderr}` : "";
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}${detail}`);
  }
  return result.stdout ?? "";
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function publicPackages() {
  return readdirSync(packageRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = join(packageRoot, entry.name);
      return { dir, packageJson: readJson(join(dir, "package.json")) };
    })
    .filter(({ packageJson }) => !packageJson.private);
}

function pendingChangesets() {
  return readdirSync(changesetDir).filter(
    (file) => file.endsWith(".md") && file !== "README.md",
  );
}

// The plan `changeset version` would apply. Without changesets it is empty;
// `changeset status` is not asked then, because it fails when packages changed
// and no changeset exists, which is the normal state between releases.
function releasePlan() {
  if (pendingChangesets().length === 0) return { changesets: [], releases: [] };
  const outputDir = mkdtempSync(join(tmpdir(), "nuagrid-release-plan-"));
  try {
    const outputFile = join(outputDir, "plan.json");
    runOrThrow("pnpm", ["exec", "changeset", "status", `--output=${outputFile}`], {
      capture: true,
    });
    return readJson(outputFile);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

// The last release is the last commit whose subject starts with "Version
// packages". Returns undefined when there is none.
function lastVersionCommit() {
  return runOrThrow("git", ["log", "--format=%H%x09%s"], { capture: true })
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, subject]) => subject?.startsWith("Version packages"))?.[0];
}

function commitsTouching(since, dir) {
  const range = since ? [`${since}..HEAD`] : [];
  return runOrThrow(
    "git",
    ["log", "--format=%h%x09%s", ...range, "--", dir, ...releaseOutputExclusions],
    { capture: true },
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, subject] = line.split("\t");
      return { hash, subject };
    });
}

function isVersionPublished(packageJson) {
  const result = run(
    "npm",
    ["view", `${packageJson.name}@${packageJson.version}`, "version", "--registry", registry],
    { capture: true },
  );
  if (result.status === 0 && result.stdout.trim()) return true;
  const output = `${result.stdout}\n${result.stderr}`;
  // npm view exits 0 with no output for a missing version of an existing
  // package, and with E404 for a package that does not exist.
  if (result.status === 0 || output.includes("E404") || output.includes("404 Not Found")) {
    return false;
  }
  throw new Error(
    `Could not check ${packageJson.name}@${packageJson.version} on npm:\n${output.trim()}`,
  );
}

function status() {
  const plan = releasePlan();
  const bumps = new Map(
    plan.releases
      .filter((release) => release.type !== "none")
      .map((release) => [release.name, release.type]),
  );
  const named = new Set(
    plan.changesets.flatMap((changeset) =>
      changeset.releases
        .filter((release) => release.type !== "none")
        .map((release) => release.name),
    ),
  );
  const since = lastVersionCommit();
  const packages = publicPackages().map(({ dir, packageJson }) => ({
    name: packageJson.name,
    version: packageJson.version,
    published: isVersionPublished(packageJson),
    dependencies: Object.keys({
      ...packageJson.dependencies,
      ...packageJson.peerDependencies,
    }).sort(),
    pendingBump: bumps.get(packageJson.name) ?? null,
    unnamedChanges: named.has(packageJson.name)
      ? []
      : commitsTouching(since, relative(repoDir, dir)),
  }));
  process.stdout.write(`${JSON.stringify({ packages }, null, 2)}\n`);
}

function version() {
  if (pendingChangesets().length === 0) {
    console.log("No pending changesets; nothing to version.");
    return;
  }
  runOrThrow("pnpm", ["exec", "changeset", "version"]);
  runOrThrow("pnpm", ["install", "--lockfile-only"]);
  console.log(
    '\nReview the diff, commit it as "Version packages for release", then run `pnpm release:publish`.',
  );
}

function publish(dryRun) {
  if (pendingChangesets().length > 0) {
    throw new Error("Pending changesets in .changeset/; run `pnpm release:version` first.");
  }
  const unpublished = publicPackages().filter(
    ({ packageJson }) => !isVersionPublished(packageJson),
  );
  if (unpublished.length === 0) {
    console.log("Every package version is already on npm.");
    return;
  }

  runOrThrow("pnpm", ["build"]);
  runOrThrow("pnpm", ["typecheck"]);
  runOrThrow("pnpm", ["test"]);

  for (const { dir, packageJson } of unpublished) {
    const spec = `${packageJson.name}@${packageJson.version}`;
    console.log(`\nPublishing ${spec}${dryRun ? " (dry run)" : ""}`);
    // Publish from the package directory with the terminal's stdin, so npm can
    // run its browser or passkey login.
    runOrThrow(
      "pnpm",
      ["publish", "--access", "public", "--no-git-checks", ...(dryRun ? ["--dry-run"] : [])],
      { cwd: dir, stdin: "inherit" },
    );
    if (!dryRun) {
      // An annotated tag, so `git push --follow-tags` pushes it.
      const tagged = run("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${spec}`], {
        capture: true,
      });
      if (tagged.status !== 0) runOrThrow("git", ["tag", "-a", spec, "-m", spec]);
    }
  }
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "status") status();
  else if (command === "version") version();
  else if (command === "publish") publish(rest.includes("--dry-run"));
  else throw new Error("Usage: node scripts/release.mjs <status|version|publish [--dry-run]>");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
