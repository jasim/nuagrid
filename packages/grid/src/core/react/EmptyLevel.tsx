// Empty-state chrome.
//
// Renders once the level has loaded (`ready`, `refreshing`, `refreshError`)
// and it displays no row: no data, group, footer or draft row. Only displayed
// rows count; a draft the level does not display does not hide the empty
// state. A refresh keeps showing what the level showed, so an empty level
// stays empty-labelled while it reloads. Before the first load the
// `<LevelStatusBand>` covers the slot.

import {
  hasLoaded,
  type LevelSourceState,
  type LoadedLevelSourceState,
} from "../data-sources/types";
import type { GridPath } from "../types/identity";
import {
  useDisplayedRowSequence,
  useGridRuntime,
  useLevelSourceState,
} from "./GridRuntimeProvider";

// Pure decision logic. Lifted out so tests can drive the guard conditions
// without a renderer.
export function shouldRenderEmpty(
  state: LevelSourceState,
  displayedRowCount: number,
): state is LoadedLevelSourceState {
  return hasLoaded(state) && displayedRowCount === 0;
}

export function EmptyLevel({ path }: { path: GridPath }) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const state = useLevelSourceState(path);
  const displayed = useDisplayedRowSequence(path);
  if (!shouldRenderEmpty(state, displayed.rows.length)) return null;
  const levelName = level.schema.name;
  return (
    <div data-grid-part="level-empty" role="status" data-grid-path={path}>
      No {levelName}.
    </div>
  );
}
