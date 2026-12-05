// Gates for the cards specs: hold an action generator to the states where
// the cell cursor's field sits at a different place, or the same place, on
// screen (`ix.cols`, rendered order) and in the schema (`ix.schemaCols`).
//
// Runs in Bombadil's engine (plain ES2021, no DOM).
import type { ActionGenerator } from "@antithesishq/bombadil";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import { ix, parseCur, type Ix } from "../extract/interaction.ts";

type Gen = ActionGenerator<ActionTemplate>;

/** The cell cursor's field: its index on screen and in the schema of its level; null without a cell cursor. */
function cursorField(): { screen: number; schema: number } | null {
  const x = ix.current as unknown as Ix | null;
  const c = x && x.ready ? parseCur(x.cur) : null;
  if (!x || !c) return null;
  const screen = (x.cols[c.path] || "").split(",").indexOf(c.colId);
  const schema = (x.schemaCols[c.path] || "").split(",").indexOf(c.colId);
  return screen < 0 || schema < 0 ? null : { screen, schema };
}

/** `gen`, only while the cell cursor sits on a field at a different place on screen and in the schema. */
export function ordersDiffer(gen: Gen): Gen {
  return gen.when(() => {
    const f = cursorField();
    return !!f && f.screen !== f.schema;
  });
}

/** `gen`, only while the cell cursor sits on a field at the same place on screen and in the schema. */
export function ordersAgree(gen: Gen): Gen {
  return gen.when(() => {
    const f = cursorField();
    return !!f && f.screen === f.schema;
  });
}
