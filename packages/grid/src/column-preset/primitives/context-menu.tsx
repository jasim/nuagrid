import { forwardRef } from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { cn } from "../../core/react/internal/class-names";

export const ContextMenu = ContextMenuPrimitive.Root;

export const ContextMenuTrigger = forwardRef<
  HTMLDivElement,
  ContextMenuPrimitive.Trigger.Props
>((props, ref) => <ContextMenuPrimitive.Trigger ref={ref} {...props} />);
ContextMenuTrigger.displayName = "ContextMenuTrigger";

interface ContextMenuContentProps extends Omit<
  ContextMenuPrimitive.Popup.Props,
  "className"
> {
  className?: string;
}

export const ContextMenuContent = forwardRef<
  HTMLDivElement,
  ContextMenuContentProps
>(({ className, children, ...props }, ref) => (
  <ContextMenuPrimitive.Portal>
    <ContextMenuPrimitive.Positioner className="isolate z-[var(--sap-z-popover)] outline-none">
      <ContextMenuPrimitive.Popup
        ref={ref}
        className={cn(
          "z-[var(--sap-z-popover)] min-w-36 overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-sap-elevated outline-none transition-[opacity,transform] data-starting-style:opacity-0 data-ending-style:opacity-0 data-starting-style:scale-95 data-ending-style:scale-95 data-[side=bottom]:data-starting-style:-translate-y-2 data-[side=bottom]:data-ending-style:-translate-y-2 data-[side=left]:data-starting-style:translate-x-2 data-[side=left]:data-ending-style:translate-x-2 data-[side=right]:data-starting-style:-translate-x-2 data-[side=right]:data-ending-style:-translate-x-2 data-[side=top]:data-starting-style:translate-y-2 data-[side=top]:data-ending-style:translate-y-2",
          className,
        )}
        {...props}
      >
        {children}
      </ContextMenuPrimitive.Popup>
    </ContextMenuPrimitive.Positioner>
  </ContextMenuPrimitive.Portal>
));
ContextMenuContent.displayName = "ContextMenuContent";

interface ContextMenuItemProps extends Omit<
  ContextMenuPrimitive.Item.Props,
  "className"
> {
  className?: string;
}

export const ContextMenuItem = forwardRef<HTMLElement, ContextMenuItemProps>(
  ({ className, children, ...props }, ref) => (
    <ContextMenuPrimitive.Item
      ref={ref}
      className={cn(
        "relative flex cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sap-menu outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
    </ContextMenuPrimitive.Item>
  ),
);
ContextMenuItem.displayName = "ContextMenuItem";
