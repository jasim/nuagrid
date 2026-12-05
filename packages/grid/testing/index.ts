// Test-only helpers for the property-test page: the peek-inside window
// (`window.__nuagridDebug`) and its recorders. Not published: `testing/` is
// outside the package's `files` and `exports`, so none of this ships to users
// and the grid's public surface is unchanged.
// The fixture imports this file by relative path:
//
//   import { … } from "../../../packages/grid/testing";
//
// Everything here imports only types from the grid.

export * from "./debug-bridge";
export * from "./counting-data-source";
export * from "./clipboard-recorder";
export { jsonSafe } from "./json-safe";
export { messageOf } from "./bridge-contract";
