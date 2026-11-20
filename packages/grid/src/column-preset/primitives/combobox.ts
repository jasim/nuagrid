export { Combobox } from "@base-ui/react/combobox";

/**
 * Class names for a combobox cell editor. The input fills the cell, so the
 * input group drops the standalone control's height, border, and rounding.
 */
export const editorComboboxClassNames = {
  inputGroup:
    "flex h-full w-full items-center rounded-none border-0 border-input bg-transparent shadow-none transition-colors focus-within:ring-1 focus-within:ring-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
  input:
    "h-full min-w-0 flex-1 bg-transparent px-3 py-0 text-sap-body outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
  positioner: "isolate z-[var(--sap-z-popover)] outline-none",
  popup:
    "w-auto min-w-(--anchor-width) overflow-hidden rounded-lg border bg-popover p-0 text-popover-foreground shadow-sap-elevated outline-none transition-[opacity,transform] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
  empty: "py-6 text-center text-sap-body empty:py-0",
  list: "max-h-64 overflow-x-hidden overflow-y-auto p-1",
  item: "relative flex w-full cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 pr-8 text-sap-menu outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
  itemIndicator: "absolute right-2 text-sap-muted [&_svg]:size-3.5",
} as const;
