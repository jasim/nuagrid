---
"@nuagrid/grid": minor
---

Rollup rows are no longer editable. They are summaries the source computes,
so typing, Enter and a double-click open no editor on them, and Delete and
Backspace leave them unchanged. Before, the grid reported them as editable:
an editor opened, and committing it, or pressing Delete on a rollup cell,
threw `GridRuntime.writeCell: row … is rollup, not editable data`.
`level.writeCell` on a rollup row still throws.

Other changes that follow from this:

- Enter or a double-click on a rollup cell now goes on to row activation,
  when the interaction configures it for that gesture, where it used to open
  an editor. Rollup cells run no column action (see the summary-cells change
  in this release).
- A Delete over a one-column range whose cursor cell is on a rollup row now
  clears nothing. Before, it cleared the range's data cells and passed over the
  rollup row. A Delete with the cursor on a data row still clears the range's
  data cells and passes over rollup rows, and a paste still passes over them
  without shifting the block.
- **Breaking:** `RowCapabilities.editable` is replaced by `writeTo`:
  `"source"` for data rows, `"draft"` for the new-entry row, and `null` for
  rows with nowhere to write (rollup, opening, closing, subtotal, footer).
  Read `capabilitiesFor(kind).writeTo !== null` where you read `editable`.
