---
"@nuagrid/grid": patch
---

A `timestamp` column's editor opens on the text the cell shows, the column's
format on the display time zone (`2026-11-30 16:38` by default), instead of
the stored UTC instant (`2026-11-30T11:08:00Z`). The column's parser reads
text without an offset on the display time zone, so deleting the `Z` from
the old starting text stored a time shifted by the zone's offset. Edited text
goes through the column's parser as before: text with `Z` or an offset is
read as that instant, and text without one on the display time zone. A typed
character still seeds the editor.

Two further changes in behaviour:

- Every preset text editor (text, number, currency, percentage, timestamp)
  committed with the text that the cell's value opened as, untouched or typed
  back, now commits the value the cell held when the editor opened, so
  nothing is written. This keeps a timestamp's
  seconds, which its text leaves out, and a value the host wrote while the
  editor was open. Before, the opened text went through the parser: a text
  cell holding the number `5` was rewritten as the string `"5"`, a number
  cell holding the string `"1,000"` as `1000`, and a number cell holding
  text its parser refuses was marked invalid on Enter.
- Building a `timestamp` column with a custom `format` and no `parse` now
  throws, unless it has `edit: "none"` or its own editor. The editor opens on
  the formatted text, which the default parser either refuses or reads on the
  display time zone's wall clock.
