// The columns `wide=N` generates, from wide.json: shared by the test page
// (src/wide.ts), the fake server (src/sources/server-query.ts) and the specs.
import wideJson from "./wide.json";

export type WideKind = "text" | "number" | "date" | "select" | "currency" | "boolean";
export type WideColumnSpec = { readonly id: string; readonly kind: WideKind };

/**
 * The generated column specs for `wide=N`, in order (empty for N <= 7): ids
 * `w<index>` (index from 7, zero-padded to 3 digits), kinds cycling through
 * `wideJson.kinds`.
 */
export function wideColumnSpecs(wide: number): WideColumnSpec[] {
  const kinds = wideJson.kinds as WideKind[];
  const out: WideColumnSpec[] = [];
  for (let i = wideJson.baseColumns; i < wide; i++) {
    out.push({ id: "w" + String(i).padStart(3, "0"), kind: kinds[(i - wideJson.baseColumns) % kinds.length]! });
  }
  return out;
}
