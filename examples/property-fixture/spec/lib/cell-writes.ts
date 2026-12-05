// Which actions may write cells, for the draft reader (extract/drafts.ts)
// and the draft rules (properties/drafts.ts). Written from the gestures the
// grid documents, not from its code. Run in the page and in Boa.
import type { NormalAction } from "./formulas.ts";

/** Delete and Backspace: they clear the cells under the cursor or range. */
export function isClearKey(code: number): boolean {
  return code === 8 || code === 46;
}

/** A `PressKey` code that types a character: Space, a digit or a letter. */
export function isTypingKey(code: number): boolean {
  return code === 32 || (code >= 48 && code <= 90);
}

/**
 * A key that may flip a boolean cell: its editor commits the flipped value
 * as it opens, and it opens on Enter and on typing.
 */
export function mayFlipBoolean(code: number): boolean {
  return code === 13 || isTypingKey(code);
}

/**
 * Custom actions that write cells without recording what: a paste, a copy
 * and paste round trip, a chord.
 */
export function isUnrecordedWrite(name: string): boolean {
  return name === "paste" || name === "roundtrip" || name.indexOf("key:") === 0;
}

/**
 * The column a click or double click was aimed at, from its testId
 * (`...:<colId>`); null for any other action.
 */
export function clickedColumn(a: NormalAction): string | null {
  if (a.kind !== "Click" && a.kind !== "DoubleClick") return null;
  const testId = a.testId ?? "";
  const cut = testId.lastIndexOf(":");
  return cut < 0 ? null : testId.slice(cut + 1);
}
