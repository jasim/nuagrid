---
"@nuagrid/grid": minor
---

`LevelSchema.defaultExpanded` sets whether a level's rows start expanded,
including rows that load later. It replaces `LevelTreeConfig.defaultExpanded`
(breaking): move `tree: { defaultExpanded }` to the level itself. A tree level
reads it with default `true`, as before. A level with child levels reads it
with default `false`; with `true`, every parent row opens its child levels, and
a lazy child level sends one fetch per parent row on each page.

Child-level expansion moves to `level.childLevels` (breaking), which is `null`
on a level without child levels, as `level.tree` is on a level without a tree.
`level.isExpanded`, `expand`, `collapse`, `toggleExpand` and
`subscribeExpansion` become `level.childLevels.isExpanded`, `expand`,
`collapse`, `toggle` and `subscribe`. Before, these verbs were accepted on a
tree level or a leaf level and did nothing visible.

`level.childLevels` also has `expandAll()` and `collapseAll()`, with the same
meaning as on `level.tree`: every row, including rows that load later. A row
that loads into an expanded state now registers its child levels, as the
`expand` command does. When `expandAll` cannot register a row's child levels,
it tries every row and then throws, leaving the expansion unchanged.
