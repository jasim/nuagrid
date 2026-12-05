// Helpers (pure, no DOM; run both in the page, in extractors, and in
// Bombadil's engine, in rules) that relate text to stored values. Used by the
// data, column-type, interaction, edit-under-motion, sort-filter and
// virtualization rules and readers, and the grouped reader (a group label's
// option value, `optionValueOfLabel`): column kinds by id (`COLUMN_KIND`,
// `WIDE_COLUMNS`), "does this cell show the typed or pasted text" (`showsText`), "does this
// cell's text agree with its stored value" (`displayAgrees`), shown text read
// as a number (`numberIn`) and a plain TSV split. Expected outcomes for typed
// or pasted input come from hand labels (typed-values.json,
// paste-texts.json, column-texts.json), not from here.
//
// Two small relations restate the documented contract of the grid's parsers,
// accepted as such (the review of the specs closed them as "documented
// contract"): `numberIn` reads shown text as a number by dropping grouping
// commas, and `showsText`'s choice branch matches a choice by label or by
// value. Neither decides what the grid can parse: they are applied to text
// the grid displayed, to typed text a hand label already calls a number, and
// to paste fields from a fixed list. A fault in the grid's own parsers
// shows in the hand-written outcome tables, which these never replace.
//
// Nothing here formats or parses a value the way the grid does. The rules
// compare things the grid produced with each other: a cell's text with its
// stored value, a cell's text with the text that was typed or pasted. Two
// relations are needed for that and nothing more:
// - Shown text reads back as a number by dropping grouping commas, and
//   agrees with a number within the decimals the text shows. That is how a
//   reader reads "1,234.50" on screen; it is applied to text the grid
//   displayed (and to typed text already labelled a number), never used to
//   decide whether typed text is a number. That decision is a hand label
//   per typed value (`numberTextLabel`, typed-values.json).
// - A select column shows an option's label. The labels and values are the
//   fixture's configuration (shared/columns.json, which the page builds its
//   columns from), not the grid's code.
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import wideJson from "../../shared/wide.json";
import pasteTexts from "./paste-texts.json";
import typedValues from "./typed-values.json";

/** Upper bound on the page's `wide` parameter (src/params.ts `MAX_WIDE`). */
const MAX_WIDE = 1000;

/**
 * The columns `wide=N` generates (src/wide.ts), as [id, kind], for every N
 * the page accepts: ids `w007` ... `w999`, kinds from shared/wide.json. A
 * rule that looks a column's kind up by id finds these too; ids a run does
 * not have are never looked up.
 */
export const WIDE_COLUMNS: ReadonlyArray<readonly [string, string]> = (() => {
  const out: Array<readonly [string, string]> = [];
  for (let i = wideJson.baseColumns; i < MAX_WIDE; i++) {
    out.push(["w" + String(i).padStart(3, "0"), wideJson.kinds[(i - wideJson.baseColumns) % wideJson.kinds.length]!]);
  }
  return out;
})();

/** Column kind by column id (every level shares ids); `row-selection` for the checkbox column. */
export const COLUMN_KIND: Record<string, string> = (() => {
  const out: Record<string, string> = { [columnsJson.rowSelectionColumn]: "row-selection" };
  for (const level of Object.values(columnsJson.levels)) {
    for (const c of level.columns) out[c.id] = c.kind;
  }
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
})();

const OPTIONS = columnsJson.selectOptions as Array<{ value: unknown; label: string }>;

/** The value of the select option a cell or group row shows by `label`, or undefined for a label no option has. */
export function optionValueOfLabel(label: string): unknown {
  const o = OPTIONS.find((x) => x.label === label);
  return o ? o.value : undefined;
}

/**
 * The entries of the lookup columns `columns=extended` adds (owner,
 * status), by column id: a cell there shows an entry's label, as a select
 * cell shows its option's.
 */
const CHOICES: Record<string, Array<{ value: unknown; label: string }>> = extendedJson.entries;

/** Stored values compared as JSON (the bridge reports JSON-safe values; `undefined` is null). */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}

/**
 * Text the grid displayed, read as a number the way a reader does: grouping
 * commas dropped; null when it is not one. Not for deciding whether typed
 * text is a number (`numberTextLabel` does that).
 */
export function numberIn(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}

/** Half a unit of the last decimal `text` shows: how far a number shown as `text` may be from the one it stands for. */
function roundingOf(text: string): number {
  const t = text.trim();
  const dot = t.indexOf(".");
  const decimals = dot < 0 ? 0 : t.length - dot - 1;
  return 0.5 * Math.pow(10, -decimals) + 1e-9;
}

/**
 * Whether a cell showing `shown` shows the text `given` (typed or pasted):
 * the same text after trimming; or both numbers, equal within the rounding
 * the shown text has; or, in a select column, the label of the option
 * `given` names by label or by value.
 */
export function showsText(kind: string, shown: string, given: string, colId = ""): boolean {
  if (shown.trim() === given.trim()) return true;
  const entries = kind === "select" ? OPTIONS : CHOICES[colId];
  if (entries) {
    const o = entries.find((x) => x.label === given.trim() || String(x.value) === given.trim());
    return !!o && shown.trim() === o.label;
  }
  const a = numberIn(shown), b = numberIn(given);
  return a !== null && b !== null && Math.abs(a - b) <= roundingOf(shown);
}

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

/**
 * Whether a cell's text agrees with its stored value: empty for nothing; a
 * number within the rounding its text shows; a select's option label; a
 * boolean `true` or `false` as its icon (`flag`, the icon's `data-value`),
 * and in a boolean column any other value as text, with no icon (the column
 * preset's `BooleanCell`); anything else as stored.
 */
export function displayAgrees(kind: string, raw: unknown, text: string, flag: string | null): boolean {
  if (kind === "boolean" && (raw === true || raw === false)) return flag === String(raw);
  if (kind === "boolean" && flag !== null) return false;
  if (isBlank(raw)) return text === "";
  if ((kind === "number" || kind === "currency") && typeof raw === "number") {
    const shown = numberIn(text);
    return shown !== null && Math.abs(shown - raw) <= roundingOf(text) + Math.abs(raw) * 1e-12;
  }
  if (kind === "select") {
    const o = OPTIONS.find((x) => x.value === raw);
    if (o) return text === o.label;
  }
  return text === String(raw);
}

const NUMBER_TEXT = new RegExp(typedValues.numberLabels.number);
const NOT_NUMBER_TEXT = new RegExp(typedValues.numberLabels.notNumber);

/**
 * The hand label for text in a number or currency editor
 * (typed-values.json `numberLabels`): "number" for digits with an optional
 * minus and decimals, or nothing; "not-number" for letters only; null (no
 * claim) for anything else.
 */
export function numberTextLabel(text: string): "number" | "not-number" | null {
  if (NUMBER_TEXT.test(text)) return "number";
  if (NOT_NUMBER_TEXT.test(text)) return "not-number";
  return null;
}

/**
 * The rows and fields a paste text stands for: the hand-written `records`
 * of paste-texts.json for its own texts; for other fixture texts (the
 * column-type pastes), a split on line breaks and tabs, which is exact only
 * for text without quotes, so text holding a quote gives null (no claim).
 * One trailing line break ends the last row.
 */
export function pasteRecords(text: string): string[][] | null {
  const i = pasteTexts.texts.indexOf(text);
  if (i >= 0) return pasteTexts.records[i];
  return plainRecords(text);
}

/**
 * The rows and fields of a paste text with no quote (`copiedRecords`); null
 * for a text holding a quote, on which the paste rules make no claim.
 */
export function plainRecords(text: string): string[][] | null {
  if (text.indexOf('"') >= 0) return null;
  return copiedRecords(text);
}

/**
 * The rows and fields of a text the grid copied, as the clipboard reference
 * states its TSV ("Copy and paste": a field holding a tab, a line break or a
 * double quote is wrapped in double quotes, inner quotes doubled; one
 * trailing line break ends the last row). Null for text that breaks that
 * format (a quote inside an unquoted field, an unclosed quote).
 */
export function copiedRecords(text: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const body = text.replace(/\r?\n$/, "");
  for (;;) {
    let field = "";
    if (body[i] === '"') {
      i++;
      for (;;) {
        if (i >= body.length) return null;
        if (body[i] === '"' && body[i + 1] === '"') { field += '"'; i += 2; continue; }
        if (body[i] === '"') { i++; break; }
        field += body[i++];
      }
    } else {
      while (i < body.length && body[i] !== "\t" && body[i] !== "\n" && body[i] !== "\r") {
        if (body[i] === '"') return null;
        field += body[i++];
      }
    }
    row.push(field);
    if (i >= body.length) { rows.push(row); return rows; }
    if (body[i] === "\t") { i++; continue; }
    if (body[i] === "\r") i++;
    if (body[i] !== "\n") return null;
    i++;
    rows.push(row);
    row = [];
  }
}
