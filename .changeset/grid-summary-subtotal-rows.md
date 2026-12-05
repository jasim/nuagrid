---
"@nuagrid/grid": minor
---

Subtotal and rollup cells are summaries, as group row cells are: they hold
totals of other rows, not values of their own. Behaviour changes for these
existing row kinds:

- **Range sums.** The preset's selection summary no longer adds a subtotal's
  or a rollup's cells. Before, a range that crossed them counted their totals
  alongside the values they total.
- **Column actions.** A column's `activation` (a link or button column, for
  example) no longer runs on a subtotal or rollup cell, and
  `level.cellActivation` returns `null` for one. Enter, a click or a
  double-click on such a cell now goes on to row activation, when the
  interaction configures it for that gesture; Space does nothing. Before,
  each ran the column's activation.

**Breaking:** `activationStartsOn` takes the activation instead of the
column: write `activationStartsOn(column.activation, gesture)` where you
wrote `activationStartsOn(column, gesture)`.
