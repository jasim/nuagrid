import { forwardRef } from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "../../core/react/internal/class-names";
import styles from "./primitives.module.css";

export const Popover = PopoverPrimitive.Root;

export const PopoverTrigger = forwardRef<
  HTMLButtonElement,
  PopoverPrimitive.Trigger.Props
>((props, ref) => <PopoverPrimitive.Trigger ref={ref} {...props} />);
PopoverTrigger.displayName = "PopoverTrigger";

interface PopoverContentProps
  extends
    Omit<PopoverPrimitive.Popup.Props, "className">,
    Pick<
      PopoverPrimitive.Positioner.Props,
      "align" | "alignOffset" | "side" | "sideOffset"
    > {
  className?: string;
}

export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(
  (
    {
      className,
      align = "center",
      alignOffset,
      side,
      sideOffset = 4,
      ...props
    },
    ref,
  ) => (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={styles.positioner}
      >
        <PopoverPrimitive.Popup
          ref={ref}
          className={cn(
            styles.floatingSurface,
            styles.animatedPopup,
            styles.slidingPopup,
            styles.popoverContent,
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  ),
);
PopoverContent.displayName = "PopoverContent";
