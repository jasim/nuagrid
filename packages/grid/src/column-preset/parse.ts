/**
 * Generic commit-time parsers for grid column presets.
 *
 * This package knows editor text grammar, not an app's table metadata or API
 * presence rules. An app's schema-backed table UI can compose the reusable
 * numeric grammar into its own value decoding. A parser returns a
 * `ParseResult`: `{ ok: false }` for text that is not a value of its column.
 */

import type { ParseResult } from "../core/types/schema";
import { parseTimestampText, readPlainDate, type TimeZone } from "./temporal";

export function parseText(value: string): ParseResult {
  return { ok: true, value };
}

/**
 * Empty text, after trimming, clears the cell: `{ ok: true, value: null }`.
 * The `null` is a candidate: the schema-aware caller decides whether clearing
 * means omit, reject, or persist null. Other text is trimmed and read by the
 * column's own grammar. Every preset parser but `parseText` goes through
 * this; a text column stores `""`.
 */
export function emptyClears<Result extends ParseResult>(
  value: string,
  read: (trimmed: string) => Result,
): Result | { ok: true; value: null } {
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, value: null };
  return read(trimmed);
}

export type NumericInputParseResult =
  { ok: true; value: number | null } | { ok: false };

/**
 * Decode the text accepted by the column preset's numeric editors.
 *
 * Commas are editor syntax. Invalid text has no replacement value and remains
 * available to the editor.
 */
export function parseNumericInput(value: string): NumericInputParseResult {
  return emptyClears(value, (trimmed): NumericInputParseResult => {
    const parsed = Number(trimmed.replace(/,/g, ""));
    return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
  });
}

// Yes and no words, ignoring case. Other text is not a boolean.
export function parseBoolean(value: string): ParseResult {
  return emptyClears(value, (trimmed) => {
    const word = trimmed.toLowerCase();
    if (["true", "1", "yes", "y", "on"].includes(word)) {
      return { ok: true, value: true };
    }
    if (["false", "0", "no", "n", "off"].includes(word)) {
      return { ok: true, value: false };
    }
    return { ok: false };
  });
}

// A date column takes a calendar date that exists, `2026-08-23`.
export function parseDate(value: string): ParseResult {
  return emptyClears(value, (trimmed) => {
    const date = readPlainDate(trimmed);
    return date === null ? { ok: false } : { ok: true, value: date.toString() };
  });
}

// A timestamp column takes an instant, `2026-08-23T11:08:00Z` or with an
// offset, and a wall-clock date-time, `2026-08-23 16:38`, on `zone`.
export function parseTimestamp(value: string, zone: TimeZone): ParseResult {
  return emptyClears(value, (trimmed) => {
    const moment = parseTimestampText(trimmed, zone);
    return moment === null ? { ok: false } : { ok: true, value: moment };
  });
}
