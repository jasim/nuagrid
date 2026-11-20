import { forwardRef } from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "../../core/react/internal/class-names";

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
        className="isolate z-[var(--sap-z-popover)] outline-none"
      >
        <PopoverPrimitive.Popup
          ref={ref}
          className={cn(
            "z-[var(--sap-z-popover)] w-72 rounded-xl border bg-popover p-4 text-popover-foreground shadow-sap-elevated outline-none transition-[opacity,transform] data-starting-style:opacity-0 data-ending-style:opacity-0 data-starting-style:scale-95 data-ending-style:scale-95 data-[side=bottom]:data-starting-style:-translate-y-2 data-[side=bottom]:data-ending-style:-translate-y-2 data-[side=left]:data-starting-style:translate-x-2 data-[side=left]:data-ending-style:translate-x-2 data-[side=right]:data-starting-style:-translate-x-2 data-[side=right]:data-ending-style:-translate-x-2 data-[side=top]:data-starting-style:translate-y-2 data-[side=top]:data-ending-style:translate-y-2",
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  ),
);
PopoverContent.displayName = "PopoverContent";
