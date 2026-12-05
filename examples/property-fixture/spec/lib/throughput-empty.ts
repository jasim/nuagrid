// Throughput baseline: the throughput action mix with none of our readers.
//   node scripts/property.mjs test spec/lib/throughput-empty.ts "?rows=200" --url URL --time-limit 30s --keep-going
export { throughputActions, keepRunning } from "./throughput-actions.ts";
