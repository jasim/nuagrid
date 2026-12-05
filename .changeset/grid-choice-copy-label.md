---
"@nuagrid/grid": minor
---

Select, lookup and foreign-key columns now copy one field, the label the cell
shows, with keyboard copy and the copy menu's plain Copy, so keyboard-copied
cells paste back into the grid cell for cell. Before, they copied the stored
value and the label as two fields, so copy then paste shifted every later
column one place to the right. "Copy with headers" still writes both, under
`<id>` and `<id>_label`.

A paste into these columns matches the text to a choice: the option or entry
whose label is the text, else the one whose stored value, written as copy
writes it, is the text (`16` matches the value `16`; `16.0`, `+16` or `0x10`
do not). Empty text clears the cell. Text that names no choice, or a label two
lookup entries share (such as two accounts both labelled `Cash`), leaves the
cell unchanged, and the rest of the paste is still written. Before, the text
was stored as is, so a lookup cell could hold a value that named no entry, and
a pasted label was stored as the value. Paste does not wait for a lookup to
load: labels are matched among the entries the row's search lookup already
holds, and values also through the value lookup's loaded entries. Disabled
entries are not matched. A select option whose value is not a string, number
or boolean is matched only by its label. These parsers also run when a custom
text editor on such a column commits, and through `columnPreset.parse(column)`.

`columnPreset.select` (and `columnPreset.column` with kind `select`) throws
when the column is built if an option's label would not paste back as that
option: two options with the same label, an empty label, or a label with
surrounding whitespace. A column with its own `parse` is not checked.

`GridColumnCopyBehavior` now returns a `GridColumnCopy`: `valueAt`, the
column's one field for a copy without headers, and optional `columns`, its data
columns for "Copy with headers", which default to `valueAt` under the column's
id. Before, it returned a list of clipboard columns used for every copy. The
grid now takes one field per column for a copy without headers whatever the
column gives, so a custom copy that returned several columns gives them only
with headers; without headers it gives its `valueAt`. A custom copy that
returned a list must return `{ valueAt, columns }` instead.
