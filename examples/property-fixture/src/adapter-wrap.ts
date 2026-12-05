// Helpers for the fixture's wrappers of a grid adapter (src/source-faults.ts,
// src/insert-log.ts, src/host.ts, and the in-memory latency of
// src/sources/memory.ts). Each wraps the adapter's calls, a level's `fetch`
// and `commit`, and hands everything else on unchanged, so a wrapped
// in-memory adapter keeps its `replaceNodes`. An answer given at once stays
// one given at once: the in-memory adapter's writes are answered, refreshed
// and released in the task they are made in, wrapped or not.

import type {
  AdapterLevel,
  CommitOp,
  CommitResult,
  FetchAnswer,
  GridAdapter,
  GridPath,
} from "@nuagrid/grid";

/** An adapter the page reads through the grid's kernel. */
export type FixtureAdapter = GridAdapter & { readonly rootPath: GridPath };

/** `adapter` with each level it builds passed through `wrap`. */
export function wrapLevels<A extends FixtureAdapter>(
  adapter: A,
  wrap: (level: AdapterLevel, path: GridPath) => AdapterLevel,
): A {
  return { ...adapter, level: (path: GridPath) => wrap(adapter.level(path), path) };
}

/** Runs `fn` on a value given at once or later, and keeps it given at once. */
export function andThen<T, U>(value: T | Promise<T>, fn: (t: T) => U | Promise<U>): U | Promise<U> {
  if (value !== null && typeof value === "object" && typeof (value as Promise<T>).then === "function") {
    return (value as Promise<T>).then(fn);
  }
  return fn(value as T);
}

/**
 * A commit's results as the grid reads them: the wrong number of results,
 * or a commit that throws or rejects, makes every op unknown.
 */
export function readCommit(
  ops: readonly CommitOp[],
  results: readonly CommitResult[] | Promise<readonly CommitResult[]>,
): readonly CommitResult[] | Promise<readonly CommitResult[]> {
  const unknownAll = (reason: unknown): readonly CommitResult[] => ops.map(() => ({ status: "unknown", reason }));
  const check = (r: readonly CommitResult[]): readonly CommitResult[] =>
    Array.isArray(r) && r.length === ops.length ? r : unknownAll(new Error("the commit returned the wrong number of results"));
  if (results !== null && typeof results === "object" && typeof (results as Promise<unknown>).then === "function") {
    return (results as Promise<readonly CommitResult[]>).then(check, unknownAll);
  }
  return check(results as readonly CommitResult[]);
}

/** Calls a level's commit, reading a throw as the grid does. */
export function callCommit(
  commit: NonNullable<AdapterLevel["commit"]>,
  ops: readonly CommitOp[],
): readonly CommitResult[] | Promise<readonly CommitResult[]> {
  let results: readonly CommitResult[] | Promise<readonly CommitResult[]>;
  try {
    results = commit(ops);
  } catch (error) {
    return ops.map(() => ({ status: "unknown", reason: error }));
  }
  return readCommit(ops, results);
}

/** Runs `fn` on a fetch's rows when they come, and hands them on. */
export function onRows(
  answer: FetchAnswer | Promise<FetchAnswer>,
  fn: (rows: FetchAnswer) => void,
): FetchAnswer | Promise<FetchAnswer> {
  return andThen(answer, (rows) => {
    fn(rows);
    return rows;
  });
}
