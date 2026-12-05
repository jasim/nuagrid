// The geometry model: row and column offsets for every displayed level,
// held in the runtime and searched without the DOM. Internal for now: the
// package's public entry points do not export it.

export * from "./types";
export {
  createGridGeometry,
  type GridGeometry,
  type GridGeometryOptions,
  type LevelRowsView,
} from "./grid-geometry";
export type { LevelColumnsView } from "./level-columns";
export type { SlotHit } from "./level-rows";
export {
  cachedTextMeasurer,
  createCanvasTextMeasurer,
  SAMPLE_SIZE,
  type TextMeasurer,
} from "./content-width";
export {
  browserIdleScheduler,
  EXACT_PASS_CHUNK_MS,
  type IdleScheduler,
} from "./exact-width-pass";
export {
  bindGridGeometry,
  defaultLevelChrome,
  type LevelChromeContext,
  type RuntimeGeometry,
  type RuntimeGeometryOptions,
} from "./runtime-geometry";
