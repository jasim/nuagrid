import type { KeyboardEvent, MouseEvent } from "react";
import type { GridPath } from "../../types/identity";
import type { LevelRow } from "../../types/level-row";
import { useGridRuntime } from "../GridRuntimeProvider";
import { ownPointerInputAttrs } from "../internal/dom-targets";
import { controllerFor } from "../../runtime/runtime-controls";
import { placementAttrs } from "../column-layout/context";
import type { CellPlacement } from "../column-layout/types";

export function EmptyRowHeaderCell({
  row,
  path,
  selected,
  placement,
}: {
  row: LevelRow;
  path: GridPath;
  selected: boolean;
  placement?: CellPlacement | null;
}) {
  const runtime = useGridRuntime();
  const controller = controllerFor(runtime, path);
  // `rowSelectable` is the displayed-row capability used by navigation,
  // operation targeting, and row-selection normalization. Synthetic totals and
  // footers therefore expose the same disabled state in every interaction path.
  const disabled = !row.rowSelectable;

  // The structural control has no cell coordinate. It owns DOM focus while
  // the runtime clears logical cell focus and applies row selection. Its
  // marker keeps the row from treating the same input as a row gesture, and
  // a disabled button fires no click.
  function selectFromPointer(event: MouseEvent<HTMLButtonElement>) {
    controller.handleRowSelectorPointer(row.id, {
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    });
  }

  // Grid's native listener yields to `row-header-control` before this delegated
  // React handler runs. Stopping propagation here then prevents ancestor grids
  // from seeing the same input. The controller consumes plain Space too, so
  // the browser does not turn it into a click on the button.
  function selectFromKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (controller.handleRowSelectorKey(row.id, event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  return (
    <div
      {...placementAttrs(placement)}
      role="rowheader"
      data-grid-part="row-header-cell"
      data-row-header-kind="empty-selectable-cell"
    >
      <button
        type="button"
        aria-label="Select row"
        aria-keyshortcuts="Shift+Space"
        aria-pressed={selected}
        disabled={disabled}
        data-grid-part="row-header-control"
        {...ownPointerInputAttrs()}
        onClick={selectFromPointer}
        onKeyDown={selectFromKeyboard}
      />
    </div>
  );
}
