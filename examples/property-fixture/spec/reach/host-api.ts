// Reach run of `host-api`: its rules and mix (../host-api.ts) plus the
// evidence that the host rules' guards fired on queries that call for them
// (lib/reach.ts). Run it on the host-api profile's queries:
//
//   pnpm property:test spec/reach/host-api.ts "?shape=ledger&rollups=1" --port 4760 --time-limit 4m
//   pnpm property:test spec/reach/host-api.ts "?drafts=1&source=rest&latency=400" --port 4760 --time-limit 4m
export * from "../host-api.ts";
import * as rules from "../properties/host-api.ts";

export const reachHostSavingDraftWrite = rules.reachHostSavingDraftWrite();
export const reachHostFooterCursor = rules.reachHostFooterCursor();
export const reachHostLedgerWriteThrows = rules.reachHostLedgerWriteThrows();
export const reachHostRollupWriteThrows = rules.reachHostRollupWriteThrows();
