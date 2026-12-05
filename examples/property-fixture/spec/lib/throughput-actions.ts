// The fixed action mix for measuring how many states per second a run
// reaches, to check what the shared readers cost: arrows and paging keys, a
// click anywhere in a fixed rectangle, and Wait.
// It reads no extractor, so throughput-empty.ts and throughput-full.ts
// differ only in the extractors they load.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { always } from "@antithesishq/bombadil";
import { testIdFingerprint } from "./dom.ts";

export const throughputActions = weighted([
  [8, actions(() => [40, 38, 37, 39, 34, 33].map((code) => ({ PressKey: { code } })))],
  [1, actions(() => [{ Click: { fingerprint: testIdFingerprint("div", null, "area"), point: { x: [100, 900], y: [120, 700] } } }])],
  [1, actions(() => ["Wait"])],
]);

/** Keeps a spec running to its time limit. */
export const keepRunning = always(() => true);
