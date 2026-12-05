import { useEffect, useRef, useState } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntime,
  useGridRuntimeEffect,
  type CellEditorProps,
  type CellRenderProps,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  column,
  columnPreset,
  select,
  text,
} from "@nuagrid/grid/column-preset";

// #region excerpt
// A renderer is a React component too. Clicking a star writes the rating
// through the runtime, the same call the editor's commit makes, so the write
// is saved and shown like a typed edit. The click also moves the cursor to
// the cell, so typing a digit next changes the same rating.
function RatingCell({ value, row, column, path }: CellRenderProps) {
  const runtime = useGridRuntime();
  const rating = Number(value ?? 0);
  return (
    <span style={{ color: "#b7791f" }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          onClick={() =>
            runtime
              .level(path)
              .writeCell({ rowId: row.id, colId: column.id }, n)
          }
          style={{ cursor: "pointer" }}
        >
          {n <= rating ? "★" : "☆"}
        </span>
      ))}
    </span>
  );
}
// #endregion

// #region excerpt
// A custom editor is a React component. The grid positions it over the cell
// and passes it the value and three callbacks. The editor handles its own
// keys, and reports the rating it holds so the grid can commit it if it
// closes the editor itself, as when the row is collapsed out of view.
function RatingEditor({
  value,
  editStart,
  commit,
  cancel,
  setValue,
}: CellEditorProps) {
  const typed =
    editStart.trigger === "type" ? Number(editStart.typedSeed) : NaN;
  const [rating, setRating] = useState(
    typed >= 1 && typed <= 5 ? typed : Number(value ?? 0),
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  useEffect(() => setValue(rating), [rating, setValue]);

  return (
    <div
      ref={ref}
      // #elide
      tabIndex={0}
      role="slider"
      aria-label="Rating"
      aria-valuemin={0}
      aria-valuemax={5}
      aria-valuenow={rating}
      style={{
        background: "var(--bg)",
        color: "#b7791f",
        height: "100%",
        padding: "0 10px",
        display: "flex",
        alignItems: "center",
      }}
      // #endelide
      onBlur={() => commit(rating)}
      onKeyDown={(event) => {
        event.preventDefault();
        if (event.key === "ArrowRight") setRating((r) => Math.min(5, r + 1));
        if (event.key === "ArrowLeft") setRating((r) => Math.max(0, r - 1));
        if (/^[0-5]$/.test(event.key)) setRating(Number(event.key));
        if (event.key === "Enter") commit(rating, "down");
        if (event.key === "Escape") cancel();
      }}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          onMouseDown={() => commit(n)}
          style={{ cursor: "pointer", fontSize: 16 }}
        >
          {n <= rating ? "★" : "☆"}
        </span>
      ))}
    </div>
  );
}
// #endregion

const schema: GridSchema = {
  rootLevel: "candidates",
  levels: {
    candidates: {
      name: "candidates",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "name", name: "Candidate", edit: "none" }),
        select({
          id: "role",
          name: "Role",
          options: ["Backend", "Design", "Support"],
        }),
        // #region excerpt
        // `column` is the preset escape hatch: our renderer and editor, with
        // the preset's alignment, sorting, and copy (the raw number) intact.
        // A click sets the rating directly, so the editor opens only from
        // the keyboard.
        column({
          kind: "rating",
          id: "rating",
          name: "Rating",
          width: { min: 120, max: 140 },
          compare: (a, b) => Number(a ?? 0) - Number(b ?? 0),
          edit: {
            editor: RatingEditor,
            startsOn: ["enter", "type"],
          },
          renderCell: (props) => <RatingCell {...props} />,
        }),
        // #endregion
        text({ id: "notes", name: "Notes", edit: "default" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["1", "Mira Okafor", "Backend", 4, "Strong on queues"],
  ["2", "Jonas Weber", "Design", 3, ""],
  ["3", "Ines Duarte", "Support", 5, "Calm under pressure"],
  ["4", "Tom Becker", "Backend", 2, "Needs SQL depth"],
].map(([rowKey, name, role, rating, notes]) => ({
  rowKey: String(rowKey),
  levelName: "candidates",
  columns: { name, role, rating, notes },
}));

const presetChrome = columnPreset.chrome();

export default function CandidateRatings() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            candidates: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridCopyContextMenu presentation="tabular">
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
