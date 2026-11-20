// Cuts the part of a demo's source that shows its feature, using markers in
// the source itself, so the excerpt on screen is still the code that runs.
//
//   // #region excerpt      starts a shown region
//   // #endregion           ends it
//   // #elide               inside a region, starts lines shown as `// …`
//   // #endelide            ends them
//
// In JSX children, write the same markers as `{/* #region excerpt */}`; an
// elided JSX block is shown as `{/* … */}`.
// Regions are dedented on their own and joined by a `// …` line.

const markerPattern = /^(?:\/\/|\{\/\*)\s*#(region excerpt|endregion|elide|endelide)\b/;

function marker(line: string): string | undefined {
  return markerPattern.exec(line.trim())?.[1];
}

function dedent(lines: string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => line.length - line.trimStart().length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(cut));
}

/** The source with every marker line removed. */
export function withoutMarkers(source: string): string {
  return source
    .split("\n")
    .filter((line) => marker(line) === undefined)
    .join("\n")
    .trimEnd();
}

/** The marked regions of the source, or the whole source when it has none. */
export function excerpt(source: string): string {
  const regions: string[][] = [];
  let region: string[] | undefined;
  let eliding = false;

  for (const line of source.split("\n")) {
    const kind = marker(line);
    if (kind === "region excerpt") {
      region = [];
    } else if (kind === "endregion" && region) {
      regions.push(dedent(region));
      region = undefined;
    } else if (kind === "elide" && region) {
      const indent = line.slice(0, line.length - line.trimStart().length);
      region.push(indent + (line.trim().startsWith("{/*") ? "{/* … */}" : "// …"));
      eliding = true;
    } else if (kind === "endelide") {
      eliding = false;
    } else if (region && !eliding) {
      region.push(line);
    }
  }

  if (regions.length === 0) return withoutMarkers(source);
  return regions.map((lines) => lines.join("\n").trimEnd()).join("\n\n// …\n\n");
}

export function lineCount(source: string): number {
  return withoutMarkers(source).split("\n").length;
}
