---
"@nuagrid/grid": patch
---

Collapsing a tree row no longer drops keyboard focus on `<body>` when focus
was on a control inside one of the rows the collapse hides, such as a row's
selection checkbox reached with Tab. Now, as a row leaves the page with focus
inside it because its level hid it (a tree collapse from the chevron or from
`tree.collapse`, a filter, a refetch), focus moves to that level's grid, so
the keyboard keeps working. Focus outside the hidden rows stays where it is.

In development under React's StrictMode, a row that mounts during an update
(an expand, an insert) with a control that focuses itself through `autoFocus`
can lose that focus to the grid when StrictMode detaches and re-attaches the
new row; production builds are not affected.
