// Per-path loading/error chrome.
//
// Subscribes only to the source's state — re-renders fire on status and
// error changes; row-data churn does NOT wake this
// component because the source emits one notification per snapshot
// transition and React bails out via `useSyncExternalStore` when the
// snapshot reference is unchanged. This is the chief reason the band
// exists as its own component instead of a fragment inside `<Grid>`.
//
// Renders nothing for `ready` / `refreshing`. Loading and error variants
// (initial and refresh errors) are one-line bands above the body. Errors include a "Retry" button wired
// to the level's `retry` (`GridStatusContext.retry`), which keeps focus in the
// grid when the button leaves; backend error text is surfaced verbatim per
// `packages/ui/CLAUDE.md`.

import type { LevelSourceState } from "../data-sources/types";
import type { GridPath } from "../types/identity";
import type { GridStatusContext } from "./GridLevel";
import { useGridRuntime, useLevelSourceState } from "./GridRuntimeProvider";

export type StatusBandModel =
  null | { kind: "loading"; text: string } | { kind: "error"; text: string };

// Pure decision logic. Tested directly so the component itself can stay
// a trivial wrapper around the model + the retry callback.
export function levelStatusBandModel(
  state: LevelSourceState,
  levelName: string,
): StatusBandModel {
  switch (state.status) {
    case "ready":
    // A refresh keeps the stale rows on screen. The busy cue lives on the
    // grid root (`aria-busy`), not in a text band.
    case "refreshing":
      return null;
    case "initialLoading":
      return { kind: "loading", text: `Loading ${levelName}…` };
    // Backend error message, verbatim. The framing prefix is the UI's job;
    // the message after the colon is the server's words untouched.
    case "initialError":
      return {
        kind: "error",
        text: `Failed to load ${levelName}: ${state.error?.message ?? ""}`,
      };
    // The previous rows stay on screen, so the band says the refresh failed
    // rather than that nothing loaded.
    case "refreshError":
      return {
        kind: "error",
        text: `Couldn't refresh ${levelName}: ${state.error?.message ?? ""}`,
      };
  }
}

export function LevelStatusBand({
  path,
  retry,
}: {
  path: GridPath;
  retry: GridStatusContext["retry"];
}) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const state = useLevelSourceState(path);
  const levelName = level.schema.name;
  const model = levelStatusBandModel(state, levelName);
  if (!model) return null;

  if (model.kind === "loading") {
    return (
      <div
        data-grid-part="level-status"
        data-grid-status="loading"
        role="status"
        aria-live="polite"
        data-grid-path={path}
      >
        {model.text}
      </div>
    );
  }

  return (
    <div
      data-grid-part="level-status"
      data-grid-status="error"
      role="alert"
      data-grid-path={path}
    >
      <span>{model.text}</span>
      <button
        type="button"
        data-grid-part="level-status-retry"
        onClick={() => {
          void retry?.();
        }}
      >
        Retry
      </button>
    </div>
  );
}
