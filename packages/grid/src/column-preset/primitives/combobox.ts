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
