---
title: "Install and render the first grid"
description:
  "Install @nuagrid/grid and render a typed local React grid with copy
  behavior."
---

Build a local typed grid before adding a remote source or application-specific
workflow.

## Agent approach

```text
In a React application, install @nuagrid/grid and build a small local task grid with typed title and status columns, stable row identity, keyboard navigation, and the standard copy menu. Use only public package exports. Run the app build and report the changed files and checks.
```

## Review the agent's work

- The package and CSS import use public export paths.
- The schema has one stable root level and every source row has a stable
  `rowKey`.
- The runtime is disposed with the React lifecycle.
- The copy menu returns stored values and labels in deterministic column order.

## Code approach

The steps below start from a new Vite app with React and TypeScript. In an
existing React app, skip the first command.

```bash
pnpm create vite my-grid --template react-ts
cd my-grid
pnpm add @nuagrid/grid react react-dom zustand
```

`@nuagrid/grid` needs React 19 and Zustand 5, which it lists as peer
dependencies.

Import the grid's stylesheet once, in `src/main.tsx`. The stylesheet is plain
CSS, so the app needs no CSS framework:

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@nuagrid/grid/index.css";
import { TaskGrid } from "./TaskGrid";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskGrid />
  </StrictMode>,
);
```

The Vite template's `src/index.css` and `src/App.css` style the template's
own page; remove their imports, or keep them if the page needs them.

Then create `src/TaskGrid.tsx` with a schema, rows, a runtime, and a React
surface:

```tsx
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  chrome,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "tasks",
  levels: {
    tasks: {
      name: "tasks",
      rowHeaderColumn: "none",
      childLevels: [],
      columns: [
        text({ id: "title", name: "Task", edit: "default", width: "fill" }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: [
            { value: "todo", label: "To do" },
            { value: "doing", label: "Doing" },
            { value: "done", label: "Done" },
          ],
        }),
      ],
      options: {},
    },
  },
};

const presetChrome = chrome();

const tree: TreeNode[] = [
  {
    rowKey: "1",
    levelName: "tasks",
    columns: { title: "Review import workflow", status: "doing" },
  },
  {
    rowKey: "2",
    levelName: "tasks",
    columns: { title: "Ship keyboard polish", status: "todo" },
  },
];

export function TaskGrid() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            tasks: {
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
```

`chrome()` gives the level ColumnPreset's header, column widths, and styling;
without it `GridLevel` renders no header row and no column layout.
`GridCopyContextMenu`, from `@nuagrid/grid/column-preset`, gives the grid the
standard right-click copy menu. Right-click the active cell
or a selected range, choose `Copy` to write CSV values, or choose
`Copy with headers` to include stable column ids. The `status` select column
copies its label, and with headers both the stored value and the label, so
copying it with headers produces `status,status_label`.

In a cell grid, the keyboard also copies and pastes: Cmd/Ctrl+C copies the
active cell or selected range as tab-separated text that a spreadsheet pastes as
cells, and Cmd/Ctrl+V pastes cells copied from a spreadsheet into the grid.

This grid has no date columns. Before you add a `date` or `timestamp` column,
publish the time zone the grid shows dates in. Call `setDisplayTimeZone()` once,
before the first grid renders, for example in `src/main.tsx` before
`createRoot`:

```ts
import {
  deviceTimeZone,
  setDisplayTimeZone,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone());
```

Without that call, the first `date` or `timestamp` column to render throws an
error. `deviceTimeZone()` uses the browser's own zone; use
`parseTimeZone("Europe/Berlin")` for a fixed zone.

That first grid is intentionally local. It proves the visible surface, column
model, row identity, and keyboard behavior before you connect a backend.

When the grid should read or write server data, keep the schema and React
surface. Replace the in-memory data source with your own source or save
handlers.

## Observe and verify

`pnpm dev` serves the grid, and `pnpm build` passes. Arrow keys move the active cell, editing updates the local
row, and Copy with headers writes the expected task columns.

## What you built

The grid owns its schema, runtime, local data source, interactions, and React
surface. Continue by choosing the correct layer for the next requirement.
[Next: Choose a grid layer](/start/choose-a-grid-layer/)
