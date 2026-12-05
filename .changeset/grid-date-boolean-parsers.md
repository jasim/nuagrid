---
"@nuagrid/grid": minor
---

Date, timestamp and boolean columns no longer write text they cannot read.
Before, pasting `tomorrow`, a name or `2026-02-30` into a date or timestamp
cell stored the text, and pasting `maybe` into a boolean cell stored `true`.

- The `date` preset's parser accepts a calendar date that exists,
  `YYYY-MM-DD`, and returns `{ ok: false }` for anything else. The
  `timestamp` preset's parser accepts an ISO date-time with `Z` or an offset,
  and a date-time with no offset (`2026-08-23 16:38`) read on the wall clock
  of the display time zone. Either is stored as the canonical UTC instant,
  `2026-08-23T11:08:00Z`: pasting `2026-08-23T16:38+05:30` stores
  `2026-08-23T11:08:00Z`, not the text as pasted. It refuses a plain date, a
  bracketed annotation (`[Asia/Tokyo]`) and a wall-clock time the zone skips.
  Empty text still clears either cell. Paste skips refused text, and an
  editor holding it cancels its edit.
- Empty text is read the same way by every preset parser but text's: it
  clears the cell to `null`. The select, lookup and foreign-key parsers
  already did; their behaviour is unchanged.
- The `boolean` preset's parser returns `{ ok: false }` for text that is
  neither a yes word (`true`, `1`, `yes`, `y`, `on`) nor a no word (`false`,
  `0`, `no`, `n`, `off`). Empty text clears the cell to `null`; it used to
  store `false`, so a cleared boolean copied and pasted back became `false`.
- Typing a character on a date cell opens the date editor on the cell's
  value, as Enter does, and the character is not entered. Before, the editor
  started with the character, which its date input could not show, and Tab
  or Enter stored it. A stored value that is not a date stays as it is when
  the editor is committed unchanged.
