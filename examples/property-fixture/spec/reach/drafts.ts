// Reach run of `drafts`: its rules and mix (../drafts.ts) plus the evidence
// that the saving, failed and empty-level guards fired on queries that call
// for them (lib/reach.ts):
//
//   pnpm property:test spec/reach/drafts.ts "?drafts=1&source=rest&latency=400&failRate=0.3" --port 4720 --time-limit 4m
//   pnpm property:test spec/reach/drafts.ts "?shape=nested&drafts=1&source=rest&latency=400&failRate=0.3" --port 4720 --time-limit 4m
export * from "../drafts.ts";
import * as rules from "../properties/drafts.ts";

export const reachDraftSaving = rules.reachDraftSaving();
export const reachDraftHostWritePending = rules.reachDraftHostWritePending();
export const reachDraftFailed = rules.reachDraftFailed();
export const reachDraftEmptyLevel = rules.reachDraftEmptyLevel();
