// Tests spell out draft keys as `draft-N`, counting up per level for the
// test's grid. The product's default key, a UUIDv7, doesn't change for them:
// this installs a deterministic factory in its place for the test run.
import { beforeEach } from "vitest";
import { setDefaultRowKeyFactory } from "../src/core/runtime/row-keys";

beforeEach(() => {
  const counters = new Map<string, number>();
  setDefaultRowKeyFactory((path) => {
    const n = (counters.get(path) ?? 0) + 1;
    counters.set(path, n);
    return `draft-${n}`;
  });
});
