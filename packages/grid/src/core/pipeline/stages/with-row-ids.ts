import type { GridPath } from "../../types/identity";
import { makeLevelRowId } from "../../types/identity";
import { capabilitiesFor } from "../../types/capabilities";
import type { LevelRow } from "../../types/level-row";
import type { ProtoRow } from "../types";

// Resolve final RowIds. Identity is a tagged function of (path, kind, rowKey),
// so reordering the array does not move RowIds and generated row kinds cannot
// collide with application data keys.
export function withRowIds(rows: ProtoRow[], path: GridPath): LevelRow[] {
  const out: LevelRow[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) out[i] = levelRowOf(rows[i], path);
  return out;
}

// The displayed row one proto row becomes at `path`.
export function levelRowOf(r: ProtoRow, path: GridPath): LevelRow {
  const id = makeLevelRowId(path, r.kind, r.rowKey);
  const rowSelectable = capabilitiesFor(r.kind).rowSelectable;
  switch (r.kind) {
    case "data":
      return {
        kind: "data",
        id,
        rowSelectable,
        columns: r.columns,
        source: r.source,
        ...(r.tree ? { tree: r.tree } : {}),
      };
    case "rollup":
      return {
        kind: "rollup",
        id,
        rowSelectable,
        columns: r.columns,
        source: r.source,
      };
    case "opening":
    case "closing":
    case "subtotal":
      return {
        kind: r.kind,
        id,
        rowSelectable,
        columns: r.columns,
        source: r.source,
      };
    case "footer":
      return {
        kind: "footer",
        id,
        rowSelectable,
        columns: r.columns,
        source: r.source,
      };
    case "phantom":
      return {
        kind: "phantom",
        id,
        rowSelectable,
        columns: r.columns,
        source: r.source,
        ...(r.tree ? { tree: r.tree } : {}),
      };
    case "group":
      return {
        kind: "group",
        id,
        rowSelectable,
        columns: r.columns,
        group: r.group,
        tree: r.tree,
      };
  }
}
