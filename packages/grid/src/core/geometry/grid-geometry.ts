// The geometry model of a whole grid: row offsets across nested levels,
// column offsets per level, and scroll anchoring.
//
// Each level path has its own row geometry (`level-rows.ts`) and column
// geometry (`level-columns.ts`). Levels compose through child-level blocks:
// the block under an expanded row is as tall as the child levels shown there,
// each as tall as its chrome plus its rows. When a child level's height
// changes, its parent row's block changes by the same amount, and so on up
// to the root, one O(log n) update per level on the way.
//
// Grid offsets are measured from the top of the root level's box. A level's
// rows start below its `beforeRows` chrome; level-local row offsets are
// measured from there.
//
// The model holds no scroll position. Scrolling never changes it: queries
// take the offsets they need as arguments. It changes only through the
// setters below, and every change that is not a no-op reaches subscribers,
// batched by `batch`.

import type { ColId, GridPath, RowId } from "../types/identity";
import {
  createObserverList,
  type ObserverErrorReporter,
} from "../observer-notification";
import {
  changeCanAffectWidth,
  contentWidth,
  sampleColumn,
  widthSampleRows,
  widthSampleShift,
  type ContentSample,
  type TextMeasurer,
} from "./content-width";
import {
  startExactWidthPass,
  type ExactPassColumn,
  type IdleScheduler,
} from "./exact-width-pass";
import {
  createLevelColumnGeometry,
  type LevelColumnGeometry,
  type LevelColumnsView,
  type ResolvedColumn,
} from "./level-columns";
import {
  createLevelRowGeometry,
  type LevelRowGeometry,
  type RowsDiff,
} from "./level-rows";
import {
  NO_CHROME,
  type AnchorShift,
  type GeometryChange,
  type GeometryRow,
  type GridHit,
  type LevelChrome,
  type LevelColumnsInput,
  type LevelRowsInput,
  type Px,
  type RowAnchor,
  type RowHeightEstimate,
  type RowPlacement,
} from "./types";

/** Read access to one level's rows. */
export type LevelRowsView = Pick<
  LevelRowGeometry,
  | "rowCount"
  | "rows"
  | "totalHeight"
  | "indexOf"
  | "placement"
  | "placementAt"
  | "slotAt"
  | "childLevelsHeight"
>;

export type GridGeometryOptions = {
  readonly rootPath: GridPath;
  /** Height of a row before it is measured. */
  readonly rowHeight: RowHeightEstimate;
  /** Measures text for content-sized columns. */
  readonly textMeasurer: TextMeasurer;
  /** Width the `fill` columns share out. Can change with `setViewportWidth`. */
  readonly viewportWidth?: Px;
  readonly onObserverError?: ObserverErrorReporter;
  /**
   * Runs the exact width pass (exact-width-pass.ts) for levels whose content
   * widths were sampled. Without it, sampled widths stay sampled.
   */
  readonly idle?: IdleScheduler;
};

export type GridGeometry = {
  readonly rootPath: GridPath;

  // --- Row structure ---------------------------------------------------
  /** Replaces a level's displayed rows. Adds the level if it is new. */
  setLevelRows(path: GridPath, input: LevelRowsInput): void;
  /** Records a row's measured height. */
  setRowHeight(path: GridPath, rowId: RowId, height: Px): void;
  /** Sets the height of a level's chrome above and below its rows. */
  setLevelChrome(path: GridPath, chrome: LevelChrome): void;
  /**
   * Names the child levels shown under a row, in render order. An empty
   * list means the row is collapsed. Paths named here that have no rows yet
   * count as their chrome alone.
   */
  setChildLevels(
    parentPath: GridPath,
    rowId: RowId,
    childPaths: readonly GridPath[],
  ): void;
  /** Forgets a level that was released. */
  removeLevel(path: GridPath): void;

  // --- Columns ---------------------------------------------------------
  setLevelColumns(path: GridPath, input: LevelColumnsInput): void;
  /** Sets one column to a pixel width, as a resize does. */
  setColumnWidth(path: GridPath, colId: ColId, width: Px): void;
  /** Width shared by `fill` columns, the scroll viewport's width. */
  setViewportWidth(width: Px): void;

  // --- Row reads -------------------------------------------------------
  hasLevel(path: GridPath): boolean;
  levelRows(path: GridPath): LevelRowsView | null;
  levelChrome(path: GridPath): LevelChrome;
  /** Height of a level's box: chrome above, rows, chrome below. */
  levelHeight(path: GridPath): Px;
  /** Grid offset of a level's box. Null when the level is not shown. */
  levelTop(path: GridPath): Px | null;
  /** Child levels shown under a row, in render order. */
  childLevelsOf(parentPath: GridPath, rowId: RowId): readonly GridPath[];
  /** A row's placement in its level, in level-local offsets. */
  rowPlacement(path: GridPath, rowId: RowId): RowPlacement | null;
  /** Grid offset of a row. Null when the row or its level is not shown. */
  rowTop(anchor: RowAnchor): Px | null;
  /** What is at a grid offset: a row or a level's chrome. */
  hitAt(offset: Px): GridHit | null;
  /**
   * Every row and chrome part that overlaps `[top, bottom)`, in display
   * order, descending into child levels. O(depth * log n + items).
   */
  itemsInRange(top: Px, bottom: Px): GridHit[];
  /** Height of the whole grid. */
  totalHeight(): Px;

  // --- Column reads ----------------------------------------------------
  levelColumns(path: GridPath): LevelColumnsView | null;

  // --- Scroll anchoring ------------------------------------------------
  /**
   * The row whose screen position a renderer keeps steady. Each change that
   * moves rows reports how far it moved in `GeometryChange.anchorShift`.
   * Setting it is not a change.
   */
  setScrollAnchor(anchor: RowAnchor | null): void;
  scrollAnchor(): RowAnchor | null;

  // --- Notification ----------------------------------------------------
  /** Runs `updates` and notifies once, with their combined change. */
  batch(updates: () => void): void;
  subscribe(listener: (change: GeometryChange) => void): () => void;
  /** Increases by one with each notified change. */
  version(): number;
  /** Cancels idle work (the exact width passes). Reads keep working. */
  dispose(): void;
};

type ContentColumnState = {
  sample: ContentSample;
  /** The `widthSampleShift` the sample was taken at. */
  shift: number;
  dirty: boolean;
};

type LevelNode = {
  readonly path: GridPath;
  readonly rows: LevelRowGeometry;
  chrome: LevelChrome;
  readonly columns: LevelColumnGeometry;
  columnsInput: LevelColumnsInput | null;
  readonly content: Map<ColId, ContentColumnState>;
  /**
   * Rows written since the level loaded: a changed value, or a row added a
   * few at a time. Always in the width sample, so an edit never clips.
   * Kept when the row is removed (`recordWrites`).
   */
  readonly written: Set<RowId>;
  /** Shown child levels by parent row, in render order. */
  readonly childLevels: Map<RowId, readonly GridPath[]>;
  /**
   * Widths the exact pass found wider than the sampled ones, by column. A
   * content width is never below its entry; cleared when the level's
   * columns are set again.
   */
  readonly exactFloors: Map<ColId, Px>;
  /** The running exact pass, and the rows and columns the last one read. */
  exactPass: ExactPassRun | null;
  exactDone: { rows: readonly GeometryRow[]; input: LevelColumnsInput } | null;
};

type ExactPassRun = {
  readonly rows: readonly GeometryRow[];
  readonly input: LevelColumnsInput;
  cancel: () => void;
};

/** Where a child level hangs: its parent level and row. */
type LevelParent = RowAnchor;

type AnchorReading = {
  anchor: RowAnchor;
  /** Grid offset of `anchor` when the batch started; null if not shown. */
  top: Px | null;
  replaced: RowAnchor | null;
  /** Ancestor rows of the anchor, nearest first, with their offsets. */
  readonly ancestors: readonly { anchor: RowAnchor; top: Px | null }[];
};

// Above this many changed rows, a content column is recomputed outright
// rather than checking each change against its sample.
const CHANGE_CHECK_LIMIT = 1024;

// Rows added to a level that has rows, at most this many in one batch,
// count as written (a draft committed, a host insert); more is a load (a
// page from a paged source) and is sampled like the rest.
const WRITTEN_ADD_LIMIT = 16;

const NO_PATHS: readonly GridPath[] = Object.freeze([]);

export function createGridGeometry(options: GridGeometryOptions): GridGeometry {
  const { rootPath, rowHeight, textMeasurer } = options;
  const levels = new Map<GridPath, LevelNode>();
  // A child level's parent. Kept apart from `LevelNode` so it is known
  // before the child level has rows.
  const parents = new Map<GridPath, LevelParent>();
  const observers = createObserverList<[GeometryChange]>(
    options.onObserverError,
  );
  let viewportWidth = options.viewportWidth ?? 0;
  let anchor: RowAnchor | null = null;
  let currentVersion = 0;
  let disposed = false;

  // Batch state.
  let batchDepth = 0;
  let rowsChangedAt = new Set<GridPath>();
  let columnsChangedAt = new Set<GridPath>();
  let reading: AnchorReading | null = null;
  // A sort, a filter or a reorder changed rows in this batch: no anchor
  // shift, the view keeps its offset.
  let keepOffsetInBatch = false;
  const columnsToResolve = new Set<GridPath>();

  function levelFor(path: GridPath): LevelNode {
    let node = levels.get(path);
    if (!node) {
      node = {
        path,
        rows: createLevelRowGeometry(rowHeight),
        chrome: NO_CHROME,
        columns: createLevelColumnGeometry(),
        columnsInput: null,
        content: new Map(),
        written: new Set(),
        childLevels: new Map(),
        exactFloors: new Map(),
        exactPass: null,
        exactDone: null,
      };
      levels.set(path, node);
    }
    return node;
  }

  // --- Heights and composition ------------------------------------------

  function levelHeightOf(node: LevelNode | undefined): Px {
    if (!node) return 0;
    return node.chrome.beforeRows + node.rows.totalHeight() + node.chrome.afterRows;
  }

  function blockHeight(node: LevelNode, rowId: RowId): Px {
    let height = 0;
    for (const child of node.childLevels.get(rowId) ?? NO_PATHS) {
      height += levelHeightOf(levels.get(child));
    }
    return height;
  }

  // Recomputes the block under a row and carries any change up.
  function refreshBlock(node: LevelNode, rowId: RowId): void {
    if (node.rows.setChildLevelsHeight(rowId, blockHeight(node, rowId))) {
      levelHeightChanged(node.path);
    }
  }

  function levelHeightChanged(path: GridPath): void {
    rowsChangedAt.add(path);
    const parent = parents.get(path);
    if (!parent) return;
    const parentNode = levels.get(parent.path);
    if (!parentNode) return;
    if (!(parentNode.childLevels.get(parent.rowId) ?? NO_PATHS).includes(path)) {
      return;
    }
    refreshBlock(parentNode, parent.rowId);
  }

  // --- Offsets across levels --------------------------------------------

  // Grid offset of a level's box, or null when it is not shown.
  function levelTopOf(path: GridPath): Px | null {
    if (path === rootPath) return levels.has(rootPath) ? 0 : null;
    const parent = parents.get(path);
    if (!parent) return null;
    const parentNode = levels.get(parent.path);
    if (!parentNode) return null;
    const siblings = parentNode.childLevels.get(parent.rowId);
    if (!siblings || !siblings.includes(path)) return null;
    const row = parentNode.rows.placement(parent.rowId);
    if (!row) return null;
    const parentTop = levelTopOf(parent.path);
    if (parentTop === null) return null;
    let top =
      parentTop + parentNode.chrome.beforeRows + row.top + row.height;
    for (const sibling of siblings) {
      if (sibling === path) break;
      top += levelHeightOf(levels.get(sibling));
    }
    return top;
  }

  function rowTopOf(target: RowAnchor): Px | null {
    const node = levels.get(target.path);
    if (!node) return null;
    const row = node.rows.placement(target.rowId);
    if (!row) return null;
    const top = levelTopOf(target.path);
    return top === null ? null : top + node.chrome.beforeRows + row.top;
  }

  // Appends what overlaps [top, bottom) in the level whose box starts at
  // `levelTop`, in display order.
  function collectRange(
    node: LevelNode,
    levelTop: Px,
    top: Px,
    bottom: Px,
    out: GridHit[],
  ): void {
    const { beforeRows, afterRows } = node.chrome;
    if (beforeRows > 0 && overlaps(levelTop, beforeRows, top, bottom)) {
      out.push({
        kind: "chrome",
        path: node.path,
        part: "beforeRows",
        top: levelTop,
        height: beforeRows,
      });
    }
    const rowsTop = levelTop + beforeRows;
    const rowsHeight = node.rows.totalHeight();
    if (node.rows.rowCount() > 0 && overlaps(rowsTop, rowsHeight, top, bottom)) {
      const first = node.rows.slotAt(Math.max(0, top - rowsTop));
      for (let index = first?.index ?? 0; index < node.rows.rowCount(); index++) {
        const row = node.rows.placementAt(index);
        const rowTop = rowsTop + row.top;
        if (rowTop >= bottom) break;
        if (overlaps(rowTop, row.height, top, bottom)) {
          out.push({
            kind: "row",
            path: node.path,
            rowId: row.rowId,
            index,
            top: rowTop,
            height: row.height,
          });
        }
        if (row.childLevelsHeight === 0) continue;
        let childTop = rowTop + row.height;
        for (const child of node.childLevels.get(row.rowId) ?? NO_PATHS) {
          const childNode = levels.get(child);
          const childHeight = levelHeightOf(childNode);
          if (childNode && overlaps(childTop, childHeight, top, bottom)) {
            collectRange(childNode, childTop, top, bottom, out);
          }
          childTop += childHeight;
        }
      }
    }
    const afterTop = rowsTop + rowsHeight;
    if (afterRows > 0 && overlaps(afterTop, afterRows, top, bottom)) {
      out.push({
        kind: "chrome",
        path: node.path,
        part: "afterRows",
        top: afterTop,
        height: afterRows,
      });
    }
  }

  function hitIn(node: LevelNode, levelTop: Px, offset: Px): GridHit | null {
    const { beforeRows, afterRows } = node.chrome;
    const rowsTop = levelTop + beforeRows;
    const rowsHeight = node.rows.totalHeight();
    if (offset < rowsTop && beforeRows > 0) {
      return { kind: "chrome", path: node.path, part: "beforeRows", top: levelTop, height: beforeRows };
    }
    if (offset >= rowsTop + rowsHeight && afterRows > 0) {
      return { kind: "chrome", path: node.path, part: "afterRows", top: rowsTop + rowsHeight, height: afterRows };
    }
    const slot = node.rows.slotAt(offset - rowsTop);
    if (!slot) return null;
    if (slot.part === "row") {
      return {
        kind: "row",
        path: node.path,
        rowId: slot.rowId,
        index: slot.index,
        top: rowsTop + slot.top,
        height: slot.height,
      };
    }
    let childTop = rowsTop + slot.top;
    const children = node.childLevels.get(slot.rowId) ?? NO_PATHS;
    for (const child of children) {
      const childNode = levels.get(child);
      const childHeight = levelHeightOf(childNode);
      if (childNode && offset < childTop + childHeight) {
        return hitIn(childNode, childTop, offset);
      }
      childTop += childHeight;
    }
    return null;
  }

  // --- Anchoring --------------------------------------------------------

  function readAnchor(): AnchorReading | null {
    if (!anchor) return null;
    const ancestors: { anchor: RowAnchor; top: Px | null }[] = [];
    for (let parent = parents.get(anchor.path); parent; parent = parents.get(parent.path)) {
      ancestors.push({ anchor: parent, top: rowTopOf(parent) });
    }
    return { anchor, top: rowTopOf(anchor), replaced: null, ancestors };
  }

  // Called before a level's rows are replaced: when the anchored row is
  // leaving, move the anchor to the next surviving row of the level (else
  // the previous one), and carry its offset from before the change.
  function reanchorBeforeRowsLeave(
    node: LevelNode,
    nextIndex: ReadonlyMap<RowId, number>,
  ): void {
    if (!reading || reading.anchor.path !== node.path) return;
    const leaving = reading.anchor;
    if (nextIndex.has(leaving.rowId)) return;
    const from = node.rows.indexOf(leaving.rowId);
    if (from === undefined) return;
    const rows = node.rows.rows();
    let to = -1;
    for (let i = from + 1; i < rows.length && to < 0; i++) {
      if (nextIndex.has(rows[i].id)) to = i;
    }
    for (let i = from - 1; i >= 0 && to < 0; i--) {
      if (nextIndex.has(rows[i].id)) to = i;
    }
    if (to < 0) return;
    const next: RowAnchor = { path: node.path, rowId: rows[to].id };
    const shift =
      node.rows.placementAt(to).top - node.rows.placementAt(from).top;
    reading.top = reading.top === null ? null : reading.top + shift;
    reading.replaced ??= leaving;
    reading.anchor = next;
    anchor = next;
  }

  function settleAnchor(start: AnchorReading): AnchorShift {
    const now = rowTopOf(start.anchor);
    if (now !== null) {
      return {
        anchor: start.anchor,
        delta: start.top === null ? 0 : now - start.top,
        replaced: start.replaced,
      };
    }
    const replaced = start.replaced ?? start.anchor;
    for (const ancestor of start.ancestors) {
      const top = rowTopOf(ancestor.anchor);
      if (top === null) continue;
      anchor = ancestor.anchor;
      return {
        anchor: ancestor.anchor,
        delta: ancestor.top === null ? 0 : top - ancestor.top,
        replaced,
      };
    }
    anchor = null;
    return { anchor: null, delta: 0, replaced };
  }

  // --- Columns ----------------------------------------------------------

  function resolveColumns(node: LevelNode): void {
    const input = node.columnsInput;
    if (!input) return;
    const resolved: { colId: ColId; width: Px; fillMin: Px | null }[] = [];
    let fixedTotal = 0;
    let fillCount = 0;
    const shift = widthSampleShift(node.rows.rows().length);
    let sampleRows: readonly GeometryRow[] | null = null;
    let sampled = false;
    for (const column of input.columns) {
      const source = column.width;
      if (source.kind === "fill") {
        resolved.push({ colId: column.colId, width: 0, fillMin: source.minPx });
        fillCount++;
        continue;
      }
      let width: Px;
      if (source.kind === "px") width = source.px;
      else {
        let state = node.content.get(column.colId);
        if (!state || state.dirty) {
          sampleRows ??= widthSampleRows(node.rows.rows(), shift, node.written);
          state = {
            sample: sampleColumn(sampleRows, column.colId, source.rule.format),
            shift,
            dirty: false,
          };
          node.content.set(column.colId, state);
        }
        width = contentWidth(state.sample, source.rule, textMeasurer);
        const floor = node.exactFloors.get(column.colId);
        if (floor !== undefined) width = Math.max(width, floor);
        if (shift > 0) sampled = true;
      }
      fixedTotal += width;
      resolved.push({ colId: column.colId, width, fillMin: null });
    }
    if (fillCount > 0) {
      const share = Math.max(0, viewportWidth - fixedTotal) / fillCount;
      for (const column of resolved) {
        if (column.fillMin !== null) column.width = Math.max(column.fillMin, share);
      }
    }
    const columns: ResolvedColumn[] = resolved.map(({ colId, width }) => ({
      colId,
      width,
    }));
    if (node.columns.setColumns(columns, input.frozenCount)) {
      columnsChangedAt.add(node.path);
    }
    if (sampled) scheduleExactPass(node);
  }

  // The exact width pass of a level whose content widths were sampled:
  // started once its sampled widths are applied, again when its rows or
  // columns change before it finishes, not again for rows and columns it
  // already read.
  function scheduleExactPass(node: LevelNode): void {
    const idle = options.idle;
    const input = node.columnsInput;
    if (!idle || disposed || !input) return;
    const rows = node.rows.rows();
    const run = node.exactPass;
    if (run && run.rows === rows && run.input === input) return;
    const done = node.exactDone;
    if (done && done.rows === rows && done.input === input) return;
    run?.cancel();
    node.exactPass = null;
    if (widthSampleShift(rows.length) === 0) return;
    const columns: ExactPassColumn[] = [];
    for (const column of input.columns) {
      if (column.width.kind === "content") {
        columns.push({ colId: column.colId, format: column.width.rule.format });
      }
    }
    if (columns.length === 0) return;
    const pass: ExactPassRun = { rows, input, cancel: () => {} };
    node.exactPass = pass;
    pass.cancel = startExactWidthPass({
      rows,
      columns,
      idle,
      current: () =>
        !disposed &&
        levels.get(node.path) === node &&
        node.rows.rows() === rows &&
        node.columnsInput === input,
      stale: () => {
        if (node.exactPass !== pass) return;
        node.exactPass = null;
        if (!disposed && levels.get(node.path) === node) scheduleExactPass(node);
      },
      done: (samples) => {
        if (node.exactPass !== pass) return;
        node.exactPass = null;
        node.exactDone = { rows, input };
        widenToExact(node, input, samples);
      },
    });
  }

  // Widens the columns whose exact width is wider than the width shown.
  // Only widens: a narrower exact width changes nothing. Runs from an idle
  // callback, never inside a batch, so never inside a sort's update.
  function widenToExact(
    node: LevelNode,
    input: LevelColumnsInput,
    samples: ReadonlyMap<ColId, ContentSample>,
  ): void {
    if (batchDepth > 0) return;
    let wider = false;
    for (const column of input.columns) {
      if (column.width.kind !== "content") continue;
      const sample = samples.get(column.colId);
      if (!sample) continue;
      const exact = contentWidth(sample, column.width.rule, textMeasurer);
      const shown = node.columns.placement(column.colId)?.width ?? 0;
      if (exact <= shown + 0.5) continue;
      node.exactFloors.set(column.colId, exact);
      wider = true;
    }
    if (wider) batch(() => columnsToResolve.add(node.path));
  }

  function cancelExactPass(node: LevelNode): void {
    node.exactPass?.cancel();
    node.exactPass = null;
    node.exactDone = null;
  }

  // Records the rows a change wrote (`LevelNode.written`), whether or not a
  // content width has been computed yet: a level's columns may register, or
  // become content-sized, after the edit. With no columns registered yet, a
  // change in any value counts.
  //
  // Removed rows keep their mark. A filter that hides an edited row and
  // shows it again brings it back in a batch larger than WRITTEN_ADD_LIMIT,
  // which would not mark it again, and its wide value would clip. The set is
  // bounded by the edits made; a row id that never comes back costs one
  // entry.
  function recordWrites(
    node: LevelNode,
    diff: RowsDiff,
    hadRows: boolean,
    contentColumns: LevelColumnsInput["columns"] | null,
  ): void {
    for (const { before, after } of diff.changed) {
      if (valuesDiffer(before, after, contentColumns)) node.written.add(after.id);
    }
    if (hadRows && diff.added.length <= WRITTEN_ADD_LIMIT) {
      for (const row of diff.added) node.written.add(row.id);
    }
  }

  // Marks content columns whose width a rows change may have moved, and
  // records the rows the change wrote.
  function invalidateContentWidths(
    node: LevelNode,
    diff: RowsDiff,
    hadRows: boolean,
  ): void {
    const touched = diff.added.length + diff.removed.length + diff.changed.length;
    if (touched === 0) return;
    const input = node.columnsInput;
    const contentColumns = input
      ? input.columns.filter((column) => column.width.kind === "content")
      : null;
    recordWrites(node, diff, hadRows, contentColumns);
    if (!input || !contentColumns || node.content.size === 0) return;
    const shift = widthSampleShift(node.rows.rows().length);
    for (const column of contentColumns) {
      if (column.width.kind !== "content") continue;
      const state = node.content.get(column.colId);
      if (!state || state.dirty) continue;
      const { format } = column.width.rule;
      state.dirty =
        touched > CHANGE_CHECK_LIMIT ||
        state.shift !== shift ||
        contentChangeMatters(state.sample, column.colId, format, diff);
      if (state.dirty) columnsToResolve.add(node.path);
    }
  }

  // --- Batching and notification ---------------------------------------

  function batch(updates: () => void): void {
    if (batchDepth === 0) reading = readAnchor();
    batchDepth++;
    try {
      updates();
    } finally {
      batchDepth--;
      if (batchDepth === 0) finishBatch();
    }
  }

  function finishBatch(): void {
    for (const path of columnsToResolve) {
      const node = levels.get(path);
      if (node) resolveColumns(node);
    }
    columnsToResolve.clear();
    const start = reading;
    reading = null;
    const keepOffset = keepOffsetInBatch;
    keepOffsetInBatch = false;
    if (rowsChangedAt.size === 0 && columnsChangedAt.size === 0) return;
    const change: GeometryChange = {
      rowsChangedAt,
      columnsChangedAt,
      anchorShift:
        start && rowsChangedAt.size > 0 && !keepOffset
          ? settleAnchor(start)
          : null,
    };
    rowsChangedAt = new Set();
    columnsChangedAt = new Set();
    currentVersion++;
    observers.notify(change);
  }

  // --- The model --------------------------------------------------------

  // Whether the rows that stay change their relative order: a sort, or a
  // refetch that comes back in another order (a sorted REST level after a
  // write). Inserts and removals alone keep the order.
  function reorders(
    before: readonly GeometryRow[],
    nextIndex: ReadonlyMap<RowId, number>,
  ): boolean {
    let last = -1;
    for (const row of before) {
      const at = nextIndex.get(row.id);
      if (at === undefined) continue;
      if (at < last) return true;
      last = at;
    }
    return false;
  }

  function setLevelRows(path: GridPath, input: LevelRowsInput): void {
    batch(() => {
      const node = levelFor(path);
      if (input.rows === node.rows.rows()) return;
      const hadRows = node.rows.rows().length > 0;
      const indexById = input.indexById ?? indexRows(input.rows);
      // The index the level already holds: the same rows in the same places,
      // with new contents (a cell write). None moved and none left, so the
      // scan of every row for a reorder and the anchor's check are skipped.
      const samePlaces = indexById === node.rows.indexById();
      if (
        input.queryChanged ||
        (!samePlaces && reorders(node.rows.rows(), indexById))
      ) {
        keepOffsetInBatch = true;
      } else if (!samePlaces) {
        reanchorBeforeRowsLeave(node, indexById);
      }
      const diff = node.rows.setRows({ rows: input.rows, indexById });
      for (const row of diff.removed) node.childLevels.delete(row.id);
      // A row can name child levels before it is displayed.
      for (const row of diff.added) {
        if (node.childLevels.has(row.id)) refreshBlock(node, row.id);
      }
      if (diff.offsetsChanged) levelHeightChanged(path);
      invalidateContentWidths(node, diff, hadRows);
    });
  }

  return {
    rootPath,
    setLevelRows,
    setRowHeight(path, rowId, height) {
      batch(() => {
        const node = levels.get(path);
        if (node?.rows.setRowHeight(rowId, height)) levelHeightChanged(path);
      });
    },
    setLevelChrome(path, chrome) {
      batch(() => {
        const node = levelFor(path);
        if (
          node.chrome.beforeRows === chrome.beforeRows &&
          node.chrome.afterRows === chrome.afterRows
        ) {
          return;
        }
        node.chrome = chrome;
        levelHeightChanged(path);
      });
    },
    setChildLevels(parentPath, rowId, childPaths) {
      batch(() => {
        const node = levelFor(parentPath);
        const current = node.childLevels.get(rowId) ?? NO_PATHS;
        if (
          current.length === childPaths.length &&
          current.every((path, i) => path === childPaths[i])
        ) {
          return;
        }
        if (childPaths.length === 0) node.childLevels.delete(rowId);
        else node.childLevels.set(rowId, childPaths.slice());
        for (const child of childPaths) {
          parents.set(child, { path: parentPath, rowId });
        }
        if (node.rows.setChildLevelsHeight(rowId, blockHeight(node, rowId))) {
          levelHeightChanged(parentPath);
        } else if (node.rows.indexOf(rowId) !== undefined) {
          // Same total height, but levels below moved within the block.
          rowsChangedAt.add(parentPath);
        }
      });
    },
    removeLevel(path) {
      batch(() => {
        const removed = levels.get(path);
        if (removed) cancelExactPass(removed);
        if (!levels.delete(path)) return;
        const parent = parents.get(path);
        parents.delete(path);
        rowsChangedAt.add(path);
        const parentNode = parent && levels.get(parent.path);
        if (!parent || !parentNode) return;
        const siblings = parentNode.childLevels.get(parent.rowId);
        if (!siblings?.includes(path)) return;
        const rest = siblings.filter((sibling) => sibling !== path);
        if (rest.length === 0) parentNode.childLevels.delete(parent.rowId);
        else parentNode.childLevels.set(parent.rowId, rest);
        refreshBlock(parentNode, parent.rowId);
        rowsChangedAt.add(parent.path);
      });
    },

    setLevelColumns(path, input) {
      batch(() => {
        const node = levelFor(path);
        node.columnsInput = input;
        // New rules: the exact pass reads the columns again.
        cancelExactPass(node);
        node.exactFloors.clear();
        // Content samples survive a reorder or a hide: keep those of
        // columns still content-sized, drop the rest.
        const contentIds = new Set(
          input.columns
            .filter((column) => column.width.kind === "content")
            .map((column) => column.colId),
        );
        for (const colId of node.content.keys()) {
          if (!contentIds.has(colId)) node.content.delete(colId);
        }
        columnsToResolve.add(path);
      });
    },
    setColumnWidth(path, colId, width) {
      batch(() => {
        const node = levels.get(path);
        const input = node?.columnsInput;
        if (!node || !input) return;
        const at = input.columns.findIndex((column) => column.colId === colId);
        if (at < 0) return;
        const columns = input.columns.slice();
        columns[at] = { colId, width: { kind: "px", px: width } };
        node.columnsInput = { ...input, columns };
        node.content.delete(colId);
        node.exactFloors.delete(colId);
        columnsToResolve.add(path);
      });
    },
    setViewportWidth(width) {
      batch(() => {
        if (width === viewportWidth) return;
        viewportWidth = width;
        for (const node of levels.values()) {
          if (node.columnsInput?.columns.some((c) => c.width.kind === "fill")) {
            columnsToResolve.add(node.path);
          }
        }
      });
    },

    hasLevel: (path) => levels.has(path),
    levelRows: (path) => levels.get(path)?.rows ?? null,
    levelChrome: (path) => levels.get(path)?.chrome ?? NO_CHROME,
    levelHeight: (path) => levelHeightOf(levels.get(path)),
    levelTop: levelTopOf,
    childLevelsOf: (parentPath, rowId) =>
      levels.get(parentPath)?.childLevels.get(rowId) ?? NO_PATHS,
    rowPlacement: (path, rowId) => levels.get(path)?.rows.placement(rowId) ?? null,
    rowTop: rowTopOf,
    hitAt(offset) {
      const root = levels.get(rootPath);
      if (!root) return null;
      const height = levelHeightOf(root);
      if (height === 0) return null;
      return hitIn(root, 0, Math.min(Math.max(0, offset), height - 1e-9));
    },
    itemsInRange(top, bottom) {
      const out: GridHit[] = [];
      const root = levels.get(rootPath);
      if (root && bottom > top) collectRange(root, 0, top, bottom, out);
      return out;
    },
    totalHeight: () => levelHeightOf(levels.get(rootPath)),

    levelColumns: (path) => {
      const node = levels.get(path);
      return node?.columnsInput ? node.columns : null;
    },

    setScrollAnchor(next) {
      anchor = next;
      if (batchDepth > 0) reading = readAnchor();
    },
    scrollAnchor: () => anchor,

    batch,
    subscribe: (listener) => observers.subscribe(listener),
    version: () => currentVersion,
    dispose() {
      disposed = true;
      for (const node of levels.values()) cancelExactPass(node);
    },
  };
}

function overlaps(start: Px, size: Px, top: Px, bottom: Px): boolean {
  return size > 0 && start < bottom && start + size > top;
}

function indexRows(rows: readonly GeometryRow[]): Map<RowId, number> {
  const index = new Map<RowId, number>();
  for (let i = 0; i < rows.length; i++) index.set(rows[i].id, i);
  return index;
}

// Whether a changed row's value differs in any content column; with no
// columns known (null), in any column.
function valuesDiffer(
  before: GeometryRow,
  after: GeometryRow,
  columns: LevelColumnsInput["columns"] | null,
): boolean {
  if (before.columns === after.columns) return false;
  const differs = (colId: string) =>
    !Object.is(before.columns?.[colId], after.columns?.[colId]);
  if (columns) return columns.some((column) => differs(column.colId));
  const ids = new Set([
    ...Object.keys(before.columns ?? {}),
    ...Object.keys(after.columns ?? {}),
  ]);
  for (const colId of ids) if (differs(colId)) return true;
  return false;
}

function contentChangeMatters(
  sample: ContentSample,
  colId: ColId,
  format: (value: unknown) => string,
  diff: RowsDiff,
): boolean {
  const textOf = (row: GeometryRow) => format(row.columns?.[colId]);
  for (const row of diff.added) {
    if (changeCanAffectWidth(sample, null, textOf(row))) return true;
  }
  for (const row of diff.removed) {
    if (changeCanAffectWidth(sample, textOf(row), null)) return true;
  }
  for (const { before, after } of diff.changed) {
    if (changeCanAffectWidth(sample, textOf(before), textOf(after))) return true;
  }
  return false;
}
