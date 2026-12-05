---
"@nuagrid/grid": minor
---

Text a column cannot parse is never written. Before, typing `abc` into a
number, currency or percentage cell and pressing Enter (or pasting it) stored
the string `"abc"` in the number column.

- Breaking: `CellEditBehavior.parseText`, a column preset's `parse` option,
  and the `parse(column)` accessor now return a `ParseResult` (new type
  export): `{ ok: true, value }`, or `{ ok: false }` for text that is not a
  value of the column. A failure carries no value, so nothing can write it.
  Custom parsers wrap their value: `parse: (text) => ({ ok: true, value })`.
- The number, currency and percentage presets parse with `parseNumericInput`,
  which returns `{ ok: false }` for anything but a number or empty text. The
  text parser accepts the same text as before.
- Paste skips a cell whose text does not parse, without shifting the rest of
  the block. The other cells are written.
- In the text and numeric preset editors, Enter with text the column cannot
  parse keeps the editor open and sets `aria-invalid="true"` on the input
  (drawn with an inset outline, `--nua-grid-editor-invalid-color`); the next
  change clears it. Blur, Tab and the grid's own closes cancel the edit, and
  the cell keeps its old value. Tab still moves on. While the text does not
  parse, the editor withdraws its reported value with `clearValue`.
- In the date preset editor with a custom `parse` that fails, Enter and blur
  cancel the edit; Enter does not move down.
