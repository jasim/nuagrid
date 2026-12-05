import type { ReactNode } from "react";
import type { CellRenderActivation } from "../../types/schema";
import { ownPointerInputAttrs } from "../internal/dom-targets";

export function CellActivationButton({
  activation,
  gridPart,
  children,
}: {
  activation: CellRenderActivation;
  gridPart: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-grid-part={gridPart}
      {...ownPointerInputAttrs()}
      aria-label={activation.label}
      title={activation.label}
      disabled={activation.availability.kind === "disabled"}
      // Keeps DOM focus on the grid root instead of the button.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        activation.run();
      }}
    >
      {children}
    </button>
  );
}
