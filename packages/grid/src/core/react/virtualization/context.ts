import { createContext, useContext } from "react";
import type { VirtualizationHost } from "./host";
import type { RowVirtualizer } from "./row-virtualizer";

/** The grid's virtualization host; null when virtualization is off. */
export const VirtualizationHostContext = createContext<VirtualizationHost | null>(null);

/**
 * The row virtualizer of the grid being rendered, or null when the grid is
 * not virtualized. It belongs to the grid's virtualization host, which the
 * root `GridLevel` creates and nested levels inherit.
 */
export function useRowVirtualizer(): RowVirtualizer | null {
  return useContext(VirtualizationHostContext)?.rows ?? null;
}
