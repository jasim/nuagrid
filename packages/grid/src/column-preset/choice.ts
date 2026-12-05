/**
 * The text of the choice columns: select, lookup and foreign key. `format`
 * and `parse` here are the column's value codec, so the cell, copy and paste
 * all read a choice through them.
 *
 * A choice's text is its label; a value with no label is written by the
 * column's fallback format. Pasted text is matched to a choice by its label
 * first, then by its stored value written as text, which is what other apps
 * and older copies hold. Text that names no choice is not a value of the
 * column: the parser returns `{ ok: false }` and the paste leaves the cell
 * unchanged. Empty text clears the cell, as `emptyClears` does for every
 * preset parser.
 */

import type { CellTextContext, ParseResult } from "../core/types/schema";
import { cellToCsvString } from "../core/copy/csv-row";
import { emptyClears } from "./parse";
import type { LookupEntry } from "../lookup";
import {
  rowLookupCapabilities,
  type ForeignKeyPreset,
  type LookupPreset,
  type SelectPreset,
} from "./preset";

const NO_MATCH: ParseResult = { ok: false };

export function formatSelectChoice(
  preset: SelectPreset,
  fallback: (value: unknown) => string,
): (value: unknown) => string {
  return (value) =>
    preset.select.options.find((option) => Object.is(option.value, value))
      ?.label ?? fallback(value);
}

/**
 * A lookup label is read from the column's value lookup cache, so the text of
 * a value changes from the fallback to the label once its entry loads. Copy
 * loads the entries it writes first.
 */
export function formatLookupChoice(
  preset: LookupPreset | ForeignKeyPreset,
  fallback: (value: unknown) => string,
): (value: unknown) => string {
  return (value) =>
    preset.lookup.valueLookup.entryForValue(value)?.label ?? fallback(value);
}

/**
 * Copy writes a select value as its option's label, so every label must read
 * back to its option: a label two options share, an empty label, or one with
 * surrounding whitespace would paste back as another value. The parser checks
 * this when the column is built and throws.
 */
export function parseSelectChoice(
  preset: SelectPreset,
): (text: string) => ParseResult {
  const options = preset.select.options;
  const parse = (text: string): ParseResult =>
    emptyClears(text, (wanted) => {
      // A value is matched by its text only when it is a string, number or
      // boolean; any other value has no text a paste could name.
      const option =
        options.find((candidate) => candidate.label === wanted) ??
        options.find(
          (candidate) =>
            isPrimitiveValue(candidate.value) &&
            cellToCsvString(candidate.value) === wanted,
        );
      return option ? { ok: true, value: option.value } : NO_MATCH;
    });
  for (const option of options) {
    const read = parse(option.label);
    if (!read.ok || !Object.is(read.value, option.value)) {
      throw new Error(
        `columnPreset.select: the option label ${JSON.stringify(option.label)} does not paste back as its own value. Give each option a distinct, non-empty label without surrounding whitespace.`,
      );
    }
  }
  return parse;
}

/**
 * A lookup's entries are loaded on demand, and paste does not wait for a
 * load. Labels are matched among the entries the row's search lookup already
 * holds (a static lookup holds them all); values also through the value
 * lookup's loaded entries, and only when the text is the value as copy writes
 * it. Disabled entries are never matched, as the editor never offers them.
 * Text that names two entries matches neither: two accounts named "Cash" are
 * ordinary data, and the paste cannot tell which one was meant.
 */
export function parseLookupChoice(
  preset: LookupPreset | ForeignKeyPreset,
): (text: string, context: CellTextContext) => ParseResult {
  return (text, context) =>
    emptyClears(text, (wanted) => {
      const lookup = rowLookupCapabilities(preset, context.row) ?? preset.lookup;
      const searched = lookup.searchLookup
        ? [
            ...lookup.searchLookup.cachedSearchResults({ searchText: wanted }),
            ...lookup.searchLookup.cachedSearchResults(),
          ]
        : [];
      const offered = choosableByValue(searched);
      const byLabel = offered.filter((entry) => entry.label === wanted);
      if (byLabel.length > 1) return NO_MATCH;
      if (byLabel.length === 1) return { ok: true, value: byLabel[0].value };

      const byValue = choosableByValue([
        ...offered,
        lookup.valueLookup.entryForValue(wanted),
        lookup.valueLookup.entryForValue(Number(wanted)),
      ]).filter((entry) => cellToCsvString(entry.value) === wanted);
      return byValue.length === 1
        ? { ok: true, value: byValue[0].value }
        : NO_MATCH;
    });
}

// The entries that are not disabled, one per value. The two cache reads and
// the value lookup can return the same entry more than once.
function choosableByValue(
  entries: readonly (LookupEntry | undefined)[],
): LookupEntry[] {
  const byValue = new Map<unknown, LookupEntry>();
  for (const entry of entries) {
    if (entry && !entry.disabled) byValue.set(entry.value, entry);
  }
  return [...byValue.values()];
}

function isPrimitiveValue(value: unknown): value is string | number | boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}
