// Scratch spec: 05-structure.ts plus strict versions ("probes") of the three
// windowed structure rules, to learn whether captured states ever show the
// brief gap those rules allow. A probe* violation is not a grid bug: it only
// shows the rule needs its window. Earlier runs had these probes in
// 05-structure.ts.
//
//   node scripts/property.mjs test spec/scratch/05-probes.ts "?shape=tree-deep" --port 4705
import { always } from "@antithesishq/bombadil";
import { structure, type Structure } from "../extract/structure.ts";
export * from "./05-structure.ts";

const s = () => structure.current as unknown as Structure;

// Strict probes of the windowed rules: do captured states ever show the gap?
export const probeFocusAndEditing = always(() => !s().focusAndEditing);
export const probeEditorMatchesCell = always(() => s().editorMismatch.length === 0);
export const probeEditorOwnsFocus = always(() => !s().editorWithoutFocus);
