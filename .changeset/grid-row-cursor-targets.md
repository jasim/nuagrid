---
"@nuagrid/grid": patch
---

The row cursor only lands on rows that can be selected:

- In a row list, clicking a subtotal or other structural row with click
  activation no longer moves the row cursor onto it or fires `rowActivated`.
  Before, the cursor landed on a row that keyboard navigation always skips.
- `moveRowCursorTo` and `extendRowSelectionToCursor` from `cursorManagerFor`
  throw for a row that is not displayed or cannot be selected. Before, they
  silently put the row cursor on it.
