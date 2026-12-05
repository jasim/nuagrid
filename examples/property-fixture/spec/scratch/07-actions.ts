// The weighted action mix (keys, typing, copy and paste, clicks) shared by
// the keyboard, selection and editing scratch specs 07-interaction.ts and
// 07-known.ts. Not a spec itself.
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, controlClicks, copy, filter, page,
  paste, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "../lib/actions.ts";
import { roundTrip } from "../lib/07-extra.ts";

export const interactionActions = weighted([
  [10, wait],
  [300, waitWhileBusy],
  [300, plainKeys],
  [60, typeToEdit],
  [150, typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" })],
  [150, chords],
  [25, paste],
  [20, copy],
  [15, roundTrip],
  [150, cellClicks],
  [15, cellDoubleClicks],
  [40, controlClicks],
  [8, cellShiftClick],
  [10, filter],
  [2, page],
]);
