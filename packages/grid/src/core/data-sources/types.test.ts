import { describe, expectTypeOf, it } from "vitest";
import { rootPath } from "../types/identity";
import type {
  CommitOp,
  LevelDataSource,
  LevelSnapshot,
  LevelWrites,
  WriteEvent,
} from "./types";

describe("LevelDataSource capability surface", () => {
  it("keeps write verbs behind the optional write capability", () => {
    expectTypeOf<LevelDataSource["write"]>().toEqualTypeOf<
      LevelWrites | undefined
    >();
  });

  it("does not expose write verbs on the source itself", () => {
    // @ts-expect-error — callers must go through source.write.
    type _ApplyChanges = LevelDataSource["applyChanges"];
    // @ts-expect-error — callers must go through source.write.
    type _CreateNode = LevelDataSource["createNode"];
    // @ts-expect-error — callers must go through source.write.
    type _Edit = LevelDataSource["edit"];
  });
});

describe("WriteEvent discriminated union", () => {
  it("kind switch exhaustively narrows the two variants", () => {
    function check(e: WriteEvent): string {
      switch (e.kind) {
        case "saved":
          expectTypeOf(e.op).toEqualTypeOf<CommitOp>();
          expectTypeOf(e.value).toBeUnknown();
          return "saved";
        case "failed":
          expectTypeOf(e.op).toEqualTypeOf<CommitOp>();
          expectTypeOf(e.mark).toEqualTypeOf<
            "rejected" | "unconfirmed" | "mayHaveBeenSaved"
          >();
          expectTypeOf(e.reason).toBeString();
          return "failed";
        default: {
          // If a new variant is added without updating this switch, the
          // assignment to `never` is a compile-time error.
          const _exhaustive: never = e;
          return _exhaustive;
        }
      }
    }
    check({
      kind: "saved",
      path: rootPath("rows"),
      op: { kind: "remove", rowKey: "r" },
    });
  });
});

describe("LevelSnapshot", () => {
  it("requires only the renderable nodes payload and its epoch", () => {
    type NodesKey = "nodes" | "epoch";
    type SnapshotRequiredKeys = {
      [K in keyof LevelSnapshot]-?: undefined extends LevelSnapshot[K]
        ? never
        : K;
    }[keyof LevelSnapshot];
    expectTypeOf<NodesKey>().toEqualTypeOf<SnapshotRequiredKeys>();
  });

  it("does not carry query or pagination metadata", () => {
    // @ts-expect-error — server/local query policy belongs to capabilities.
    type _ServerManaged = LevelSnapshot["serverManaged"];
    // @ts-expect-error — page state belongs to the source or host.
    type _Pagination = LevelSnapshot["pagination"];
  });
});
