// Names of the row-activation custom actions (lib/row-activated-actions.ts),
// in a module with no imports, so the rule file
// (properties/row-activated.ts) can recognise them without registering the
// actions.

/** A plain press and click on one named data cell. */
export const CLICK_CELL = "activate:click-cell";

/** A plain double click on one named data cell. */
export const DBLCLICK_CELL = "activate:dblclick-cell";
