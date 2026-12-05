import { cellToCsvString } from "./csv-row";

// Tab-separated text is what spreadsheets put on the clipboard and what they
// read back when we paste. A field that holds a tab, a line break or a double
// quote is wrapped in double quotes, with inner quotes doubled, the same way
// Excel and Google Sheets write such a field.

function tsvEscape(value: string): string {
  return /[\t"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function tsvRow(values: readonly unknown[]): string {
  return values.map((value) => tsvEscape(cellToCsvString(value))).join("\t");
}

// Copied text ends every row with a line break, the header line included, as
// spreadsheets do, and reading drops one trailing line break, so text from an
// app that does not end its last row reads the same. Together they keep a
// copied range whose last row is empty: two rows "xy" and "" copy as
// "xy\n\n" and read back as two rows. Joining rows with line breaks would copy
// them as "xy\n", which reads as one row.
export function clipboardLines(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

/**
 * Splits clipboard text into rows of fields. For example,
 * `"a\tb\n1\t2\n"` becomes `[["a", "b"], ["1", "2"]]`. See `clipboardLines`
 * for the trailing line break.
 */
export function parseClipboardTable(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  // A quoted field can only start at the beginning of a field.
  let atFieldStart = true;

  while (i < text.length) {
    const char = text[i];
    if (atFieldStart && char === '"') {
      const end = closingQuoteIndex(text, i + 1);
      if (end !== -1) {
        field = text.slice(i + 1, end).replace(/""/g, '"');
        i = end + 1;
        atFieldStart = false;
        continue;
      }
    }
    atFieldStart = false;
    if (char === "\t") {
      row.push(field);
      field = "";
      atFieldStart = true;
      i += 1;
    } else if (char === "\r" || char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      atFieldStart = true;
      i += char === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += char;
      i += 1;
    }
  }
  if (!atFieldStart || row.length > 0 || field !== "") {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Returns the index of the quote that closes a quoted field, provided the
// field ends right after it. Returns -1 when the text is not a well-formed
// quoted field, in which case the quote is read as an ordinary character.
function closingQuoteIndex(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] !== '"') {
      i += 1;
      continue;
    }
    if (text[i + 1] === '"') {
      i += 2;
      continue;
    }
    const next = text[i + 1];
    const endsField =
      next === undefined || next === "\t" || next === "\r" || next === "\n";
    return endsField ? i : -1;
  }
  return -1;
}
