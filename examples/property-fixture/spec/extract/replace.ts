// The in-memory replacements made so far (lib/replace-actions.ts), one cell
// `replaceApplied`: how many each `<name>:<role>` made, for example
// `memory:replace-level:open-parent`. The actions count them in
// `window[REPLACE_APPLIED]` on the page; this reads a copy. Reach rules
// (properties/replace.ts) use it to show each kind and role landed.
//
// Same rules as the other readers (see core.ts): never throws, bound to a
// top-level const, `window` only inside the function.
import { extract } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";

/** The page global the replacement actions count in, by `<name>:<role>`. */
export const REPLACE_APPLIED = "__nuagridReplaceApplied";

export const replaceApplied = extract((state): JSON => {
  try {
    const counts = (state.window as unknown as Record<string, Record<string, number> | undefined>)[REPLACE_APPLIED];
    return counts ? { ...counts } : {};
  } catch {
    return {};
  }
});
