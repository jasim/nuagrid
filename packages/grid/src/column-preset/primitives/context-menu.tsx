import { forwardRef } from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { cn } from "../../core/react/internal/class-names";
import styles from "./primitives.module.css";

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
    <ContextMenuPrimitive.Positioner className={styles.positioner}>
      <ContextMenuPrimitive.Popup
        ref={ref}
        className={cn(
          styles.floatingSurface,
          styles.animatedPopup,
          styles.slidingPopup,
          styles.contextMenuContent,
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
      className={cn(styles.menuItem, className)}
      {...props}
    >
      {children}
    </ContextMenuPrimitive.Item>
  ),
);
ContextMenuItem.displayName = "ContextMenuItem";
