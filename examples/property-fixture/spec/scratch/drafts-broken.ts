// Scratch spec for the draft rules (properties/drafts.ts): runs them on a
// page whose data source misbehaves, to show the save rules catch a real
// fault, not a faked reading. The `fault` URL parameter (the test page
// ignores parameters it does not know) is copied to
// `window.__nuagridSourceFault`, which the fixture's insert wrapper
// (src/insert-log.ts) obeys. The grid is unchanged; for rules about the
// grid's own behaviour, see drafts-mutants.mjs, which breaks the grid's code.
//
//   node scripts/property.mjs test spec/scratch/drafts-broken.ts "?drafts=1&fault=<fault>" --port 4720 --time-limit 60s
//
// | fault               | Rule expected to fail  | What the source does                    |
// | `alter`             | `draftCommitAddsOneRow`| stores `name` as "altered"              |
// | `drop`              | `draftCommitAddsOneRow`| answers "saved" but stores nothing      |
// | `double`            | `draftNoDuplicateRows` | stores the row twice                    |
// | `store-then-refuse` | `draftFailedKept`      | stores the row, then answers an error   |
// | `url-off`           | `draftsOnlyWhenEnabled`| (not the source) drops `drafts=1` from  |
// |                     |                        | the URL once a draft row is on screen   |
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { draftActions } from "../drafts.ts";

export {
  draftsOnlyWhenEnabled, draftsOneUntouchedPerLevel, draftOnEmptyLevel, draftMarkMatchesSource, draftCommitAddsOneRow,
  draftBlankNotSaved, draftLeftWithValueIsSent, draftSavingUnchanged, draftHostWriteAnswer,
  draftFailedKept, draftNoDuplicateRows,
} from "../properties/drafts.ts";

const setFault = customAction("source-fault", (_document, window) => {
  const fault = new URLSearchParams(window.location.search).get("fault");
  if (!fault) return false;
  if (fault === "url-off") {
    if (!_document.querySelector("[data-row-phantom-state]")) return false;
    const params = new URLSearchParams(window.location.search);
    params.delete("drafts");
    window.history.replaceState(null, "", "?" + params.toString());
    return true;
  }
  (window as unknown as { __nuagridSourceFault?: string }).__nuagridSourceFault = fault;
  return true;
});

export const brokenDraftActions = weighted([
  [1, actions(() => [setFault()])],
  [30, draftActions],
]);
