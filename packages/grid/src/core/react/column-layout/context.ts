import { createContext, useContext, useSyncExternalStore, type CSSProperties } from "react";
import type { LevelColumnLayout } from "./level-column-layout";
import type { CellPlacement, ColumnLayoutSnapshot } from "./types";

/**
 * The column layout of the nearest level. Each level provides its own (or
 * null), so a child level never reads its parent's.
 */
export const LevelColumnLayoutContext = createContext<LevelColumnLayout | null>(null);

const noSubscribe = () => () => {};
const nullSnapshot = () => null;

/** The level's column layout snapshot, or null when it has none. */
export function useColumnLayout(): ColumnLayoutSnapshot | null {
  const layout = useContext(LevelColumnLayoutContext);
  return useSyncExternalStore(
    layout ? layout.subscribe : noSubscribe,
    layout ? layout.getSnapshot : nullSnapshot,
    layout ? layout.getSnapshot : nullSnapshot,
  );
}

export function useLevelColumnLayout(): LevelColumnLayout | null {
  return useContext(LevelColumnLayoutContext);
}

/** DOM attributes a placed cell or header cell carries. */
export type PlacementAttrs = {
  style?: CSSProperties;
  "aria-colindex"?: number;
  "data-frozen"?: "true";
  "data-frozen-edge"?: "true";
  "data-frozen-start"?: "true";
};

const NO_ATTRS: PlacementAttrs = {};
const attrsCache = new WeakMap<CellPlacement, PlacementAttrs>();

export function placementAttrs(
  placement: CellPlacement | null | undefined,
): PlacementAttrs {
  if (!placement) return NO_ATTRS;
  const cached = attrsCache.get(placement);
  if (cached) return cached;
  const style: CSSProperties = {};
  if (placement.explicit) style.gridColumn = String(placement.track);
  if (placement.frozenIndex !== null) {
    style.left = `var(--nua-grid-frozen-left-${placement.frozenIndex}, 0px)`;
  }
  const attrs: PlacementAttrs = {
    style,
    "aria-colindex": placement.explicit ? placement.track : undefined,
    "data-frozen": placement.frozenIndex !== null ? "true" : undefined,
    "data-frozen-edge": placement.frozenEdge ? "true" : undefined,
    "data-frozen-start": placement.frozenIndex === 0 ? "true" : undefined,
  };
  attrsCache.set(placement, attrs);
  return attrs;
}
