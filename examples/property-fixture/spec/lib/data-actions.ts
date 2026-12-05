// Actions for the data-correctness rules (properties/data.ts).
//
// `pasteAgain`: right after a paste, the same paste again, so
// `pasteAgainChangesNothing` can compare two runs of one paste. Offered
// only when the last action was a paste and the cursor is still in the
// focused level (the paste needs a focused level root).
import { actions } from "@antithesishq/bombadil/browser";
import { lastAction } from "../extract/core.ts";
import { pasteText } from "./actions.ts";
import { actionOf } from "./formulas.ts";

export const pasteAgain = actions(() => {
  const a = actionOf(lastAction.current);
  if (a.kind !== "Custom" || a.name !== "paste") return [];
  return [pasteText(String(a.args[0] ?? ""))];
});
