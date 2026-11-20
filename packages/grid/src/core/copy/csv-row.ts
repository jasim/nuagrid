/**
 * Turns cell values into one line of comma-separated text, the format the
 * grid copies with headers or as CSV. A field that holds a comma, a double
 * quote or a line break is wrapped in double quotes, with inner quotes
 * doubled.
 */

export function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * The text of one cell value: empty for `null` and `undefined`, ISO 8601 for
 * a `Date`, and `String(value)` for everything else.
 */
export function cellToCsvString(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

export function csvRow(values: readonly unknown[]): string {
  return values.map((value) => csvEscape(cellToCsvString(value))).join(",");
}
