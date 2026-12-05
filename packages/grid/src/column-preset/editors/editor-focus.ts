import type { CellEditorStart } from "../../core/types/schema";

type EditorInputControl = HTMLInputElement | HTMLTextAreaElement;

const TEXT_SELECTION_INPUT_TYPES = new Set([
  "",
  "email",
  "password",
  "search",
  "tel",
  "text",
  "url",
]);

// Focus an input-like editor for how its edit started: on a typed start the
// caret goes to the end of the input's text, where an editor that takes the
// typed seed holds it; any other start selects the text for overwrite.
export function focusEditorInput(
  node: EditorInputControl,
  editStart: CellEditorStart,
): void {
  node.focus();

  if (editStart.trigger === "type") {
    if (supportsTextSelection(node)) {
      const end = node.value.length;
      node.setSelectionRange(end, end);
    }
    return;
  }

  node.select();
}

function supportsTextSelection(node: EditorInputControl): boolean {
  return (
    node instanceof HTMLTextAreaElement ||
    TEXT_SELECTION_INPUT_TYPES.has(node.type)
  );
}
