---
"@nuagrid/grid": patch
---

A virtualized grid follows a child level that goes away and comes back
under the same path (its row's `canHaveChildRows` turns false and then
true, or the row is removed and added again with the same key). Before,
it kept watching the level's first controller, so a row the returned
level asked to reveal while scrolled out of view was not scrolled to.
The grid now stops watching a level's controller when the level's path
unregisters, instead of holding it until the grid unmounts.
