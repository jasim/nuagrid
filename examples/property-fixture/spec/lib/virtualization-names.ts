// The names of the `anchor:*` actions (lib/virtualization-actions.ts),
// in a module with no imports, so rule files can recognise the action without
// registering it (as lib/viewport-names.ts does for the resize).

/** `anchor:toggle-above(which)`: a host-API expand or collapse of the lowest root row wholly above the viewport. */
export const TOGGLE_ABOVE_ACTION = "anchor:toggle-above";

/** `anchor:sort(i)`: a host-API sort of the root. */
export const ANCHOR_SORT = "anchor:sort";

/** `anchor:filter(term)`: a host-API filter of the root. */
export const ANCHOR_FILTER = "anchor:filter";
