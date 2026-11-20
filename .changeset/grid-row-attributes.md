---
"@nuagrid/grid": minor
---

`LevelSchema.rowAttributes` styles rows by their data. It receives each data
row and returns facts, which the row element carries as `data-app-<key>`
attributes:

```ts
rowAttributes: (row) => ({ status: String(row.columns.status) })
```

```css
[data-grid-part="row"][data-app-status="overdue"] { color: var(--danger); }
```

Footer, subtotal and draft rows are not passed, and an `undefined` value
renders no attribute. A key uses lowercase letters, digits and hyphens; any
other key throws while the row renders.
