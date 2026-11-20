import { useEffect, useRef, useState } from "react";
import {
  GridCopyContextMenu,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type CellEditorProps,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  column,
  columnPreset,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);

// #region excerpt
// A custom editor is a React component. The grid positions it over the cell
// and passes it the value and two callbacks. The editor handles its own keys.
function RatingEditor({ value, editStart, commit, cancel }: CellEditorProps) {
  const typed =
    editStart.trigger === "type" ? Number(editStart.typedSeed) : NaN;
  const [rating, setRating] = useState(
    typed >= 1 && typed <= 5 ? typed : Number(value ?? 0),
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);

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
        if (event.key === "Tab")
          commit(rating, event.shiftKey ? "prev" : "next");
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
        column({
          kind: "rating",
          id: "rating",
          name: "Rating",
          width: { min: 120, max: 140 },
          compare: (a, b) => Number(a ?? 0) - Number(b ?? 0),
          edit: {
            editor: RatingEditor,
            startsOn: ["enter", "type", "doubleClick"],
          },
          renderCell: ({ value }) => (
            <span style={{ color: "#b7791f" }}>
              {stars(Number(value ?? 0))}
            </span>
          ),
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
      <GridCopyContextMenu>
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
