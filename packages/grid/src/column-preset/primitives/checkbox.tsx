import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { cn } from "../../core/react/internal/class-names";
import styles from "./primitives.module.css";

interface CheckboxProps extends Omit<
  CheckboxPrimitive.Root.Props,
  "className" | "render"
> {
  className?: string;
  render?: CheckboxPrimitive.Root.Props["render"];
  type?: ButtonHTMLAttributes<HTMLButtonElement>["type"];
}

export const Checkbox = forwardRef<HTMLElement, CheckboxProps>(
  ({ className, render, type = "button", ...props }, ref) => (
    <CheckboxPrimitive.Root
      ref={ref}
      nativeButton
      render={render ?? <button type={type} />}
      className={cn(styles.checkbox, className)}
      {...props}
    >
      <CheckboxPrimitive.Indicator className={styles.checkboxIndicator}>
        <Check className={styles.checkboxIcon} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  ),
);
Checkbox.displayName = "Checkbox";
