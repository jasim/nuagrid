---
"@nuagrid/grid": minor
---

In a cell grid the column preset tints the cell under the pointer, a step
stronger than the row hover, so the grid reads as a cell grid before the
first click. Row-list grids keep the row hover alone. The color is the new
`--nua-cell-hover` token, a translucent wash drawn over the cell, with light
and dark defaults; set it to a translucent color, since an opaque one hides
the row's color and the rejected-write mark. The grid root carries
`data-grid-interaction="cell-grid"` or `"row-list"`, now listed in the DOM
contract's level attributes.
