---
"@nuagrid/grid": patch
---

Collapsing a row whose child level had keyboard focus no longer drops focus
on `<body>`. Before, when the cursor was elsewhere (focus had moved into the
child level by a click on its header, say), the collapse unmounted the
focused level and the arrow keys stopped reaching the grid. Now, as a child
level leaves the page with focus inside it, focus moves to the level that
holds the cursor, else to the collapsed row's level. This covers a caret
click, `childLevels.collapse` and `collapseAll`, nested child levels, and a
filter that removes the parent row.

A child-level collapse or filter that moves the cursor out of the removed
child levels onto the parent row no longer moves DOM focus by itself. Focus
that was inside the removed level still follows the cursor, as above; focus
outside the grid, such as in a search box or on a toolbar button that called
`collapse`, now stays where it is. So does focus in a sibling child level:
with the cursor in one child level and focus in another, collapsing the
cursor's parent row moves the cursor onto that row and leaves focus in the
sibling level, where before it moved focus to the row's level.
