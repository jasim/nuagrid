import type { GridPath } from "../core/types/identity";
import { decomposePath } from "../core/types/identity";
import { shouldRenderEmpty } from "../core/react/EmptyLevel";
import type { GridStatusContext } from "../core/react/GridLevel";
import { levelStatusBandModel } from "../core/react/LevelStatusBand";
import {
  useDisplayedRowSequence,
  useGridRuntime,
  useLevelSourceState,
} from "../core/react/GridRuntimeProvider";
import styles from "./column-preset.module.css";

export function PresetLevelStatusBand({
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
  const depth = gridPathDepth(path);

  if (model.kind === "loading") {
    return (
      <div
        className={styles.levelStatus}
        data-grid-depth={depth}
        data-grid-part="level-status"
        data-grid-path={path}
        data-grid-status="loading"
        role="status"
        aria-live="polite"
      >
        <span
          className={styles.levelStatusText}
          data-grid-part="level-status-text"
        >
          {model.text}
        </span>
      </div>
    );
  }

  return (
    <div
      className={styles.levelStatus}
      data-grid-depth={depth}
      data-grid-part="level-status"
      data-grid-path={path}
      data-grid-status="error"
      role="alert"
    >
      <span
        className={styles.levelStatusText}
        data-grid-part="level-status-text"
      >
        {model.text}
      </span>
      <button
        className={styles.levelStatusRetry}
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

export function PresetEmptyLevel({ path }: { path: GridPath }) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const state = useLevelSourceState(path);
  const displayed = useDisplayedRowSequence(path);
  if (!shouldRenderEmpty(state, displayed.rows.length)) return null;
  const levelName = level.schema.name;

  return (
    <div
      className={styles.levelEmpty}
      data-grid-depth={gridPathDepth(path)}
      data-grid-part="level-empty"
      data-grid-path={path}
      role="status"
      aria-live="polite"
    >
      No {levelName}.
    </div>
  );
}

function gridPathDepth(path: GridPath): number {
  return decomposePath(path).edges.length;
}
