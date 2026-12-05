// Reach evidence for the in-memory replacements (lib/replace-actions.ts,
// `source=memory&replace=1`). No rule of its own: the replacements are
// disruptors for other specs' rules; this shows they land.
import type { Formula } from "@antithesishq/bombadil";
import { replaceApplied } from "../extract/replace.ts";
import { reached, type Query } from "../lib/reach.ts";

function made(...keys: string[]): () => boolean {
  return () => {
    const counts = (replaceApplied.current as unknown as Record<string, number> | null) || {};
    return keys.some((k) => (counts[k] ?? 0) > 0);
  };
}

function replacing(x: Query): boolean {
  return x.replace === "1";
}

/**
 * Each replacement mode the piece names was made: a subtree dropped two or
 * more levels above the cursor (every `memory:replace-drop` target is), a
 * row's children replaced, and a level replaced dropping a row whose child
 * level or tree children were open (`open-parent`, or `cursor-parent`: the
 * row above the cursor, whose children the cursor is in).
 */
export function reachReplacements(): Formula {
  return reached(replacing, made("memory:replace-drop:2", "memory:replace-drop:3", "memory:replace-drop:top"))
    .and(reached(replacing, made("memory:replace-children:cursor-parent", "memory:replace-children:cursor", "memory:replace-children:open-parent")))
    .and(reached(replacing, made("memory:replace-level:open-parent", "memory:replace-level:cursor-parent")));
}
