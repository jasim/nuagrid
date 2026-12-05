import type { RefObject } from "react";

// A combobox editor ends its edit when focus has left it. Focus can leave its
// input for a moment and come back: the list is portalled, and the combobox
// returns focus to the input after a press on it. So the check waits a task
// for focus to land.
export function cancelOnBlur(
  rootRef: RefObject<HTMLElement | null>,
  cancel: () => void,
): void {
  window.setTimeout(() => {
    if (!rootRef.current?.contains(document.activeElement)) cancel();
  }, 0);
}
