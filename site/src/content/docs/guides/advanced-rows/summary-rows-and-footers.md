---
title: "Summary rows and footers"
description: "Render rollups, boundary rows, subtotals, and scoped footers."
---

Use source-provided row kinds for derived, boundary, and footer output. These
rows belong to the displayed snapshot rather than the runtime's local insertion
state.

## Row kinds

Every rendered row has a `kind`. The grid uses that kind to decide editing,
selection, and keyboard capability. Your renderers and CSS can use it for
display.

| Kind       | Source                   | Cells   | Use it for                                               |
| ---------- | ------------------------ | ------- | -------------------------------------------------------- |
| `data`     | `TreeNode`               | own     | Ordinary source rows.                                    |
| `rollup`   | `TreeNode.rollup`        | summary | A derived summary row attached to a source row.          |
| `opening`  | `TreeNode.kind`          | own     | Opening balance or section-start rows.                   |
| `closing`  | `TreeNode.kind`          | own     | Closing balance or section-end rows.                     |
| `subtotal` | `TreeNode.kind`          | summary | Intermediate subtotal rows.                              |
| `footer`   | `FooterRow`              | own     | Level footers or child-level footers under a parent row. |
| `group`    | `LevelSnapshot.grouping` | summary | A group's row in a [grouped level](/guides/sorting-and-search/#row-grouping), with its count and aggregates. |

The Cells column is `capabilitiesFor(kind).cellValues`. A summary row's cells
hold totals of other rows, not values of their own, so the grid treats them as
summaries:

- A column's cell action (`activation`, for example a link or button column)
  does not run on them, and `level.cellActivation` returns `null` for them.
  A gesture on such a cell goes on as on a cell with no action; see
  [Active rows and row activation](/reference/interactions/active-row-and-activation/).
- The preset's selection summary leaves them out, so a range that spans a
  subtotal and the rows it totals sums each value once.

Only `data` rows and new-entry rows can be edited. The other kinds are output
the source computes or supplies: no editor opens on them, Delete and Backspace
leave them as they are, and a paste or a Delete over a range passes over them
without shifting the rest of the block. Rollup, opening, closing, subtotal and
group rows can still hold the cursor, and rollup, subtotal and group rows can
be part of a cell range, so they can be copied. A group row cannot join a row
selection, but a row list's cursor visits it so the keyboard can expand and
collapse it. Footer rows never hold the cursor: keys pass
over them, and a click on a footer cell or its row header leaves the cursor
where it was. While a level shows only its footer, for example after a filter
that matches nothing, keys create no cursor until a data row is shown again.

In the demo, a bank statement's opening and closing balances are `opening` and
`closing` rows, and the grid styles them differently from data rows.

<!-- grid-demo: summary-rows -->

```ts
const tree: TreeNode[] = [
  {
    rowKey: "cash",
    levelName: "accounts",
    columns: { id: "cash", name: "Cash" },
    rollup: { amount: 1200 },
    children: {
      entries: [
        {
          rowKey: "entry-1",
          levelName: "entries",
          columns: { id: "entry-1", memo: "Deposit", amount: 1200 },
        },
      ],
    },
    childFooterRows: {
      entries: [
        {
          rowKey: "entries-total",
          columns: { memo: "Total", amount: 1200 },
        },
      ],
    },
  },
  {
    rowKey: "assets-total",
    levelName: "accounts",
    kind: "subtotal",
    columns: { id: "assets-total", name: "Assets total", amount: 1200 },
  },
];
```

## Footers

Use level footers when the summary belongs to the whole level. Use
`childFooterRows` when the summary belongs to a specific parent row's child
level. Footer row keys only need to be stable inside their footer scope.

In the demo, the page recalculates a line's Amount when the user edits it, and
the in-memory source's `aggregator` option returns the footer total.

<!-- grid-demo: calculated-columns -->

Footers are display rows. Treat them as read-only summary output unless your
workflow has a specific editing rule for them.

## Next steps

Use
[Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/)
when the row represents an unsaved insertion rather than source-provided summary
output.
