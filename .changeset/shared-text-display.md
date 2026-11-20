---
"@nuagrid/grid": patch
---

`@sapporta/shared` exports `textDisplaySchema`, its type `TextDisplay`, and
`isMultiLineTextDisplay`, the one definition of a text column's
`textDisplay`. Table definitions, both wire contracts, ColumnPreset's text
column and the record form use it.

The grid's text column now documents what each value does in a cell: both keep
line breaks and clamp the text to a few lines, and `"markdown"` shows as plain
text. To show rendered markdown in a cell, supply `renderCell`. ColumnPreset's
`TextDisplayMode` type is removed; use `TextDisplay`.
