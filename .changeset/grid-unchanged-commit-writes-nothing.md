---
"@nuagrid/grid": patch
---

Committing an edit whose value equals the cell's value when the edit opened
now writes nothing to that cell: nothing reaches the data source (no commit
on a REST source) and no `saved` fires. This holds for every way an edit commits: Enter,
Tab, blur, a cursor move off the edit, and the grid's own closes. Values are
compared with `Object.is`, and `null`, `undefined` and `""` all count as an
empty cell, so text typed back as it was, "1,000" in a number cell holding
1000, or an untouched text editor on an empty cell counts as unchanged.

Before, opening an editor and committing it untouched wrote the old value back.
A host `level.writeCell` to the cell made while the editor was open was then
overwritten by the value the editor had opened with. The host's value now
stays. A value the user typed still replaces it, and Escape still shows the
value the source holds. One exception: a user who retypes exactly the value
the edit opened with, after a host write, also writes nothing, so the host's
value stays.

Committing an unchanged value inside a single-column cell range still fills
the range's other cells; only the edited cell is not written.

Other effects of not writing the edited cell:

- An untouched commit on a draft whose save failed is not an edit of it, so
  leaving the row does not retry the save.
- An untouched commit after the source stopped being writable no longer
  throws.
- A number or date editor committing an empty value on a cell holding `""`
  no longer writes `null` there.

`EditingState` has a new field, `startValue`: the cell's value when the edit
opened.
