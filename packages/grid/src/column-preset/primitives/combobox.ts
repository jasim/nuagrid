import { cn } from "../../core/react/internal/class-names";
import styles from "./primitives.module.css";

export { Combobox } from "@base-ui/react/combobox";

/**
 * Class names for a combobox cell editor. The input fills the cell, so the
 * input group drops the standalone control's height, border, and rounding.
 */
export const editorComboboxClassNames = {
  inputGroup: styles.comboboxInputGroup,
  input: styles.comboboxInput,
  positioner: styles.positioner,
  popup: cn(styles.floatingSurface, styles.animatedPopup, styles.comboboxPopup),
  empty: styles.comboboxEmpty,
  list: styles.comboboxList,
  item: cn(styles.menuItem, styles.comboboxItem),
  itemIndicator: styles.comboboxItemIndicator,
} as const;

/**
 * Root props every combobox cell editor uses. A hover is never a choice: the
 * pointer resting on an option does not highlight it, so the highlight (what
 * Enter commits, and what the editor reports as its pending value) only ever
 * comes from typing or the arrow keys. A click still chooses the option.
 */
export const editorComboboxRootProps = {
  highlightItemOnHover: false,
} as const;
