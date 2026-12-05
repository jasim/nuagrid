---
"@nuagrid/grid": minor
---

The cards presentation now draws, pastes, copies and selects in one order:
the title field first, then the other fields in schema order, the order Tab
already walked.

- A card draws its title field first. Before, the fields were drawn in schema
  order while Tab started at the title, so Tab could move back up the card.
  Cards whose title is first in the schema look the same.
- A paste walks the fields in that order. A block pasted on the title goes on
  into the field drawn after it.
- A cell range covers the fields drawn between its ends, in the highlight, the
  selection summary, copy and paste alike. Before, a range whose ends lay on
  both sides of the title in the schema was highlighted and copied over
  different fields than the ones drawn between its ends.

Tabular grids behave as before.

The functions that read a level's column order now take the presentation the
level is drawn in, the one passed to `GridLevel`:

- `level.pasteCells(block, presentation)`
- `prepareGridCopyTarget(runtime, eventTarget, presentation)`; the returned
  `GridCopyTarget` carries it as `presentation`, and the serializers read it
- `useCellSelectionRectangle(path, presentation)`
- `GridCopyContextMenu` takes a `presentation` prop

```diff
-level.pasteCells(parseClipboardTable(text));
+level.pasteCells(parseClipboardTable(text), presentation);
-<GridCopyContextMenu>
+<GridCopyContextMenu presentation={presentation}>
```
