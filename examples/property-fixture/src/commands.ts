// Test-only host commands on `window.__nuagridFixture`, for the specs'
// custom actions: the calls an application makes on the runtime that no
// click or key reaches (commit a draft, write into a draft, refetch a
// level). They go through the grid's public level API, as a host's code
// would. The page sets this up; the grid knows nothing about it.
//
// No command throws or leaves a rejected promise behind: each returns a
// short status string, and the last few results are kept in `log()` so a
// reader can see what a command answered.

import type { GridRuntime } from "@nuagrid/grid";

type GridPath = Parameters<GridRuntime["level"]>[0];

export type FixtureCommandResult = {
  seq: number;
  command: string;
  result: string;
  /**
   * On a "commitDraft settled" entry only: the level's status
   * (`data.state().status`) read just before `drafts.commit` was called.
   */
  levelAtCall?: string;
};

export type FixtureCommands = {
  /**
   * `level(path).drafts.commit(rowKey)`; how it settled lands in `log()` as
   * "commitDraft settled <path>#<rowKey>": "saved" or "rejected: <message>",
   * with the level's status when the commit was called (`levelAtCall`).
   */
  commitDraft(path: string, rowKey: string): string;
  /** `level(path).drafts.setCell(...)`: "true", "false" or "threw: ...". */
  setDraftCell(path: string, rowKey: string, colId: string, value: unknown): string;
  /** `level(path).data.query.refetch()`, when the level has one. */
  refetch(path: string): string;
  /** The most recent results, oldest first. */
  log(): FixtureCommandResult[];
};

declare global {
  interface Window {
    __nuagridFixture?: FixtureCommands;
  }
}

const LOG_SIZE = 20;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function installFixtureCommands(runtime: () => GridRuntime | null): void {
  const entries: FixtureCommandResult[] = [];
  let seq = 0;
  const record = (command: string, result: string, levelAtCall?: string): string => {
    entries.push(levelAtCall === undefined ? { seq: ++seq, command, result } : { seq: ++seq, command, result, levelAtCall });
    if (entries.length > LOG_SIZE) entries.shift();
    return result;
  };
  const level = (path: string) => {
    const current = runtime();
    if (!current) return null;
    try {
      return current.level(path as GridPath);
    } catch {
      return null;
    }
  };

  window.__nuagridFixture = Object.freeze({
    commitDraft(path, rowKey) {
      const target = level(path);
      if (!target) return record("commitDraft", "no level");
      try {
        // The settled entry names the draft: "commitDraft settled <path>#<rowKey>".
        const settled = "commitDraft settled " + path + "#" + rowKey;
        const levelAtCall = target.data.state().status;
        target.drafts.commit(rowKey).then(
          () => record(settled, "saved", levelAtCall),
          (error: unknown) => record(settled, "rejected: " + message(error), levelAtCall),
        );
        return record("commitDraft", "started");
      } catch (error) {
        return record("commitDraft", "threw: " + message(error));
      }
    },
    setDraftCell(path, rowKey, colId, value) {
      const target = level(path);
      if (!target) return record("setDraftCell", "no level");
      try {
        return record("setDraftCell", String(target.drafts.setCell(rowKey, colId, value)));
      } catch (error) {
        return record("setDraftCell", "threw: " + message(error));
      }
    },
    refetch(path) {
      const target = level(path);
      const refetch = target?.data.query?.refetch;
      if (!target || !refetch) return record("refetch", "no refetch");
      try {
        refetch().catch(() => {});
        return record("refetch", "started");
      } catch (error) {
        return record("refetch", "threw: " + message(error));
      }
    },
    log: () => entries.map((entry) => ({ ...entry })),
  });
}
