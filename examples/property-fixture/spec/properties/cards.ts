// Rules for the cards presentation (`presentation=cards`).
//
// In cards the grid draws each row as a card whose title field
// (`meta.cardRole: "title"`, `name` in the test page) comes first. Keyboard
// traversal walks that rendered order (`presentationColumnOrder`,
// core/types/presentation.ts: "walks what the user sees"); the `ix` reader
// measures it as `cols`. The rule here holds a paste to it too: a block
// pasted at the cursor lands on the fields that follow the cursor on screen.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `ix` reader
// (extract/interaction.ts) and `epoch`.
import { next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { ix, winRows, type Ix } from "../extract/interaction.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { reached } from "../lib/reach.ts";
import { blockSize, cellKeyReady, changedCells, judgeableStep, step } from "./interaction.ts";

function cur(): Ix {
  return ix.current as unknown as Ix;
}

type CardsPaste = {
  /** The cursor's level and field. */
  path: string;
  colId: string;
  /** Level index of the cursor's row, and the block's height in rows and width in fields. */
  top: number;
  h: number;
  w: number;
  /** The fields the block covers on screen: its width in `ix.cols` from the cursor's field. */
  run: string[];
};

/**
 * The paste the step from `b` to `a` made from the cell cursor in cards, or
 * null when the step was not one: the action was not a `paste`; the level
 * was not in cards, held no cell cursor with focus on its root, or held a
 * cell range (ranges are left out); or the cursor's row or field cannot be
 * placed.
 */
function cardsPaste(b: Ix, a: Ix, act: NormalAction): CardsPaste | null {
  if (b.presentation !== "cards" || act.kind !== "Custom" || act.name !== "paste") return null;
  const c = cellKeyReady(b);
  if (!c || !b.win || !a.win || a.win.path !== c.path || b.win.path !== c.path) return null;
  if (b.ranges[c.path] || b.fullRanges[c.path]) return null;
  const row = winRows(b.win).find((r) => r.id === c.rowId);
  const cols = (b.cols[c.path] || "").split(",");
  const screen = cols.indexOf(c.colId);
  if (!row || screen < 0) return null;
  const blk = blockSize(String(act.args[0] ?? ""));
  return { path: c.path, colId: c.colId, top: row.idx, h: blk.h, w: blk.w, run: cols.slice(screen, screen + blk.w) };
}

/**
 * @rule In cards, a paste at the cursor changes only the fields that follow
 *   the cursor on screen.
 * @why A card shows its title first; a paste that follows the schema instead
 *   writes into fields the user did not paste over, such as the title.
 *
 * In `presentation=cards`, a `paste` from the cell cursor with no cell
 * range in its level changes no cell outside the block's height in rows,
 * from the cursor's row down, by the block's width in fields, from the
 * cursor's field on along the rendered order (`ix.cols`: the order Tab
 * walks). Ranges are left out. Cells compared are those `changedCells`
 * reports (the rows the `ix` reader hashes around the cursor, matched by
 * row id). `pasteBounds` leaves cards to this rule.
 */
export const cardsPasteFollowsScreen = step((b, a, act) => {
  const p = cardsPaste(b, a, act);
  if (!p) return true;
  return changedCells(b, a).every((x) => x.idx >= p.top && x.idx < p.top + p.h && p.run.indexOf(x.col) >= 0);
});

// ---------------------------------------------------------------------------
// Evidence (spec/reach/cards.ts; see lib/reach.ts)

/**
 * `cardsPasteFollowsScreen` met a paste whose run of fields on screen differs
 * from the run of the same width from the same field in schema order
 * (`ix.schemaCols`), on a cards page: a paste that can tell the two orders
 * apart.
 */
export function reachCardsPasteOrdersDiffer(): Formula {
  return reached((x) => x.presentation === "cards", () => {
    const b = cur();
    const e0 = epoch.current;
    return next(() => {
      if (!judgeableStep(b, e0)) return false;
      const p = cardsPaste(b, cur(), currentAction());
      if (!p) return false;
      const dom = (b.schemaCols[p.path] || "").split(",");
      const schema = dom.indexOf(p.colId);
      const schemaRun = dom.slice(schema, schema + p.w);
      if (schema < 0) return false;
      return schemaRun.some((col) => p.run.indexOf(col) < 0) || p.run.some((col) => schemaRun.indexOf(col) < 0);
    });
  });
}
