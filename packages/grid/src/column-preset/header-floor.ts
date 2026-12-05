// How wide a column's header needs it to be, and the floor that gives
// `fill` columns (no column is ever 0 px wide; a `fill` column
// is floored at its header's width, with virtualization on and off).
//
// One definition for both paths: with virtualization on, the chrome's
// `levelColumnWidths` hook floors the geometry model's columns with it;
// with it off, the chrome's CSS track list floors each `fill` track with it.

import type { Px } from "../core/geometry";
import type { ColId } from "../core/types/identity";
import type { ColumnSchema } from "../core/types/schema";
import { preset, presetRuntime } from "./preset";
import type { ColumnWidth } from "./types";

/** Room the header menu button takes beside a label. */
export const HEADER_MENU_BUTTON_PX = 24;

/** Only whether the chrome gives every column a header menu matters here. */
type HeaderMenuOption = { readonly renderColumnHeaderMenu?: unknown };

/**
 * The width a column's header needs: its label (from `headerWidth`, which
 * counts the padding and the sort indicator) plus, when the column has one,
 * the menu button. Rounded up to a whole pixel.
 */
export function headerFloorPx(
  column: ColumnSchema,
  options: HeaderMenuOption,
  headerWidth: (text: string) => Px,
): Px {
  const menu =
    options.renderColumnHeaderMenu ??
    presetRuntime(column)?.headerBehavior.renderColumnHeaderMenu;
  return Math.ceil(headerWidth(column.name) + (menu ? HEADER_MENU_BUTTON_PX : 0));
}

/** Whether a preset width shares the leftover width (`1fr`): a `fill` track. */
export function isFillWidth(width: ColumnWidth | undefined): boolean {
  if (width === undefined || width === "fill") return true;
  if (typeof width !== "object" || "track" in width) return false;
  return (width.max ?? width.ideal) === undefined;
}

/**
 * The header floor of each `fill` column, by column id, for the CSS track
 * list. Other columns are left out: their tracks have floors of their own.
 */
export function fillFloors(
  schema: readonly ColumnSchema[],
  options: HeaderMenuOption,
  headerWidth: (text: string) => Px,
): Readonly<Record<ColId, Px>> {
  const floors: Record<ColId, Px> = {};
  for (const column of schema) {
    if (!isFillWidth(preset(column)?.layout.width)) continue;
    floors[column.id] = headerFloorPx(column, options, headerWidth);
  }
  return floors;
}
