// Phase 09: the KNOWN FAILURE properties only (decision 11, owner question
// 10), kept out of the main profiles. Each names its bug; when the bug is
// fixed, move the property into the profiles and delete it here. Runs with
// `all.ts`'s action mix, so a run shows which ones still fail.
//
//   node scripts/property.mjs test spec/known-properties.ts "?shape=flat" --port 4691 --time-limit 3m --keep-going
//
// | Property                                   | Bug                                 |
// | `perfArrowKeyRendersOnlyChangedCells` (10) | 08 full-row re-render performance   |
// | `perfNoRemounts`                           | 28 rows rebuilt from scratch (held  |
// |                                            | back from all.ts by the policy in   |
// |                                            | known-viewport-under-structure.ts)  |
//
// Promoted once their bugs were fixed: the column parsers (17, 18 and 22:
// `dateHoldsCalendarDate`, `pasteSkipsInvalidDates`,
// `pasteSkipsUnreadableBooleans`, `dateCommitStoresShownValue`), the draft
// rows (23 to 26: `draftsOneBlankPerLevel`, `draftHostWriteNeverThrows`,
// `draftShowingValueNotBlank`, `hostDraftAddShown`) and the row-selection
// Shift anchor (21: `extendKeepsEarlierTicks`).
export { perfArrowKeyRendersOnlyChangedCells, perfNoRemounts } from "./properties/performance.ts";

export { allActions } from "./all.ts";
