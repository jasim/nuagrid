// Throughput with the shared readers (core and debug) loaded. The budget:
// within 20% of throughput-empty.ts on the same page and query.
import "../extract/core.ts";
import "../extract/debug.ts";
export { throughputActions, keepRunning } from "./throughput-actions.ts";
