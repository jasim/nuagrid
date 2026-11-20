---
"@nuagrid/grid": minor
---

`GridCopyContextMenu` moves from `@nuagrid/grid` to
`@nuagrid/grid/column-preset` (breaking); its props are unchanged. Import it
from the new path.

`prepareGridCopyTarget(runtime, eventTarget)` is now public. It returns the
cells a copy command opened on a DOM target takes, which
`serializeGridCopyTargetToCsv` then writes, so an app can build its own copy
menu without the column presets.

The package no longer depends on `@sapporta/ui`. The column presets build
their checkbox, combobox, popover, tooltip, and context menu directly on
`@base-ui/react`, with the same class names as before.
