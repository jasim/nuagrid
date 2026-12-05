// Scratch spec for the data-correctness rules (properties/data.ts) alone,
// with the edit mix. The broken-page variants are in data-broken.ts.
//
//   pnpm property:test spec/scratch/data.ts "?shape=flat" --port 4710 --time-limit 2m
export { noActionErrors } from "../lib/formulas.ts";
export { noNewUncaughtExceptions } from "../lib/09-extra.ts";
export {
  commitShowsTyped, dateCommitStoresShownValue, escapeKeepsStored, rejectedRestoresStored, pasteShowsPastedText, pasteAgainChangesNothing,
  displayMatchesStored, serverMatchesGrid, dataReaderSeesGrid,
} from "../properties/data.ts";
export { editActions } from "../edit.ts";
