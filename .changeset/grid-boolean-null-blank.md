---
"@nuagrid/grid": patch
---

A `boolean` cell whose value is cleared (`null`, `undefined` or `""`) is drawn
blank. Before, it was drawn with the `false` cross, so a cleared boolean looked
like `false` while grouping put it under `(Blank)`.

Two further changes in how the boolean kind reads a value that is not a
boolean, such as `1` or `"t"` from a database. Such a value is now drawn as its
text, muted, as the other kinds draw a value they cannot read; before, it was
drawn as the `false` cross. Toggling a boolean cell now turns only `true` off
and every other value on; before, any truthy value (`1`, `"t"`, `"false"`) was
read as checked and toggled to `false`.
