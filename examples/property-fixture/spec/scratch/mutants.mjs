// Scratch helper shared by the mutant scripts (`*-mutants.mjs`): the one
// rule that a mutant's anchor (the text an edit replaces) occurs exactly
// once in its file. Fewer and the mutant patches nothing and reports
// MISSED; more and it patches the wrong place.
import fs from "node:fs";
import path from "node:path";

/** How many times `from` occurs in `file`. */
function occurrences(file, from) {
  return fs.readFileSync(file, "utf8").split(from).length - 1;
}

/** Whether `from` is a usable anchor in `file`: it occurs exactly once. */
function anchoredOnce(file, from) {
  return occurrences(file, from) === 1;
}

/** Throws unless mutant `name`'s anchor `from` occurs exactly once in `file`; run before applying an edit. */
export function requireAnchor(name, file, from) {
  if (!anchoredOnce(file, from)) throw new Error(`${name}: "${from}" not found exactly once in ${file}`);
}

/**
 * `--check`: counts every mutant's anchors, prints each one that does not
 * occur exactly once, and exits 1 if any does not (else 0). Builds, runs
 * and writes nothing. `fixture` only shortens the printed paths.
 */
export function checkAnchors(mutants, fixture) {
  let broken = 0;
  let anchors = 0;
  for (const m of mutants) {
    for (const [file, from] of m.edits) {
      anchors++;
      if (!anchoredOnce(file, from)) {
        broken++;
        console.log(`BROKEN ${m.name}: anchor matches ${occurrences(file, from)} times in ${path.relative(fixture, file)}: ${JSON.stringify(from.slice(0, 80))}`);
      }
    }
  }
  console.log(broken ? `${broken} of ${anchors} anchors broken` : `every anchor matches exactly once (${anchors} anchors, ${mutants.length} mutants)`);
  process.exit(broken ? 1 : 0);
}
