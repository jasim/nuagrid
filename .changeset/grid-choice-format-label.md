---
"@nuagrid/grid": patch
---

A select, lookup or foreign-key column's value codec now writes a value as its
choice's label: `presetRuntime(column).valueCodec.format` returns the option's
or loaded entry's label, and the column's `format` (or the preset's default) is
used only for a value with no choice. Before, `valueCodec.format` returned the
stored value as text, while the cell and copy looked the label up on their
own. What cells show and what copy writes do not change.
