// Hand cases for the in-memory replacements (`window.__nuagridFixtureReplace`,
// src/sources/memory.ts): which rows each kind drops, renames and adds, that
// they start from the rows as stored (not as the grid's level source shows
// them sorted or filtered), and that the grid's level sources see them (the
// in-memory adapter tells the grid its rows changed, and the grid fetches
// them). Run
// from examples/property-fixture:
//
//   node --experimental-strip-types scripts/replace-nodes-check.mts
//
// memory.ts imports the grid's source, so it is loaded through Vite (the
// fixture's own config). Exits 1 if any case disagrees.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { GridSchema, LevelDataSource, TreeNode } from "@nuagrid/grid";
import type { Dataset } from "../src/dataset.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "..");
const gridIndex = path.resolve(fixture, "../../packages/grid/src/index.ts");

const vite = await createServer({
  root: fixture,
  configFile: path.join(fixture, "vite.config.ts"),
  resolve: { alias: [{ find: /^@nuagrid\/grid$/, replacement: gridIndex }] },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  appType: "custom",
  logLevel: "error",
});
const memory = (await vite.ssrLoadModule("/src/sources/memory.ts")) as typeof import("../src/sources/memory.ts");
const params = (await vite.ssrLoadModule("/src/params.ts")) as typeof import("../src/params.ts");
const grid = (await vite.ssrLoadModule(gridIndex)) as typeof import("@nuagrid/grid");
await vite.close();

const g = globalThis as Record<string, unknown>;
g.window = globalThis;

let bad = 0;
let cases = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  cases++;
  if (!ok) {
    bad++;
    console.log("FAIL", name, detail === undefined ? "" : JSON.stringify(detail));
  }
}

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  compare: (a: unknown, b: unknown) => String(a ?? "").localeCompare(String(b ?? "")),
});
const columns = [column("id"), column("name"), column("parent_id")];
// `nested`: `items` (root) > `lines` > `notes`.
const nestedSchema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: { name: "items", rowHeaderColumn: "none", columns, options: {}, childLevels: ["lines"] },
    lines: { name: "lines", rowHeaderColumn: "none", columns, options: {}, childLevels: ["notes"] },
    notes: { name: "notes", rowHeaderColumn: "none", columns, options: {}, childLevels: [] },
  },
};
// A tree level linked by `parent_id`.
const treeSchema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: { name: "items", rowHeaderColumn: "none", columns, options: {}, childLevels: [], tree: { parentKeyField: "parent_id" } },
  },
};
const node = (levelName: string, rowKey: string, name: string, children?: Record<string, TreeNode[]>, extra: Record<string, unknown> = {}): TreeNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, name, ...extra },
  ...(children ? { children } : {}),
});
const nested: Dataset = {
  nodes: [
    node("items", "r-0", "beta", {
      lines: [
        node("lines", "r-0-0", "l0", { notes: [node("notes", "r-0-0-0", "n0")] }),
        node("lines", "r-0-1", "l1"),
        node("lines", "r-0-2", "l2"),
      ],
    }),
    node("items", "r-1", "alpha", { lines: [node("lines", "r-1-0", "l0")] }),
    node("items", "r-2", "gamma"),
  ],
};
const tree: Dataset = {
  nodes: [
    node("items", "t-0", "a", undefined, { parent_id: null }),
    node("items", "t-0-0", "b", undefined, { parent_id: "t-0" }),
    node("items", "t-0-0-0", "c", undefined, { parent_id: "t-0-0" }),
    node("items", "t-0-1", "d", undefined, { parent_id: "t-0" }),
    node("items", "t-1", "e", undefined, { parent_id: null }),
  ],
};

const items = grid.rootPath("items");

/** A fresh source over `dataset`, the grid's root level source and the view. */
function start(schema: GridSchema, dataset: Dataset, query = "") {
  delete g.__nuagridFixtureReplace;
  const scenario = params.readScenario("?replace=1" + (query ? "&" + query : ""));
  const source = memory.memorySource(schema, dataset, scenario, () => {}, undefined);
  const view = window.__nuagridFixtureReplace!;
  const root = source.rootSource();
  return { source, view, root };
}
const keys = (level: LevelDataSource) => level.state().snapshot.nodes.map((n) => n.rowKey).join();
const nameOf = (level: LevelDataSource, rowKey: string) => level.state().snapshot.nodes.find((n) => n.rowKey === rowKey)?.columns.name;
const parentOf = (level: LevelDataSource, rowKey: string) => level.state().snapshot.nodes.find((n) => n.rowKey === rowKey)?.columns.parent_id;

// The view is set on a `source=memory&replace=1` page.
{
  const s = start(nestedSchema, nested);
  check("view: set", typeof s.view?.replaceLevel === "function");
  check("view: grid root ready, stored order", s.root.state().status === "ready" && keys(s.root) === "r-0,r-1,r-2");
}

// replaceLevel on the root starts from the stored rows: the grid's root is
// sorted and filtered, and the rows it hides stay.
{
  const s = start(nestedSchema, nested);
  await s.root.query!.sort!.set([{ colId: "name", direction: "desc" }]);
  await s.root.query!.filter!.set("a");
  check("level: grid root sorted and filtered first", keys(s.root) === "r-2,r-0,r-1", keys(s.root));
  const lines = s.source.resolveChild(items, "r-1", "lines");
  check("level: r-1's lines shown", keys(lines) === "r-1-0");
  const r = s.view.replaceLevel("items", "r-1");
  check("level: answer", r.ok && r.path === "items" && r.removed!.join() === "r-1" && r.renamed!.join() === "r-0" && r.added!.length === 1, r);
  const added = r.ok ? r.added[0]! : "";
  // The grid's root still sorts by name, descending: "replaced 2" (the new
  // row), "replaced 1" (r-0), "gamma".
  check("level: dropped row gone, first stored row renamed, row added", keys(s.root) === [added, "r-0", "r-2"].join(), keys(s.root));
  check("level: renamed", String(nameOf(s.root, "r-0")).startsWith("replaced "));
  // The grid closes a level whose master row left its parent's rows; one
  // built again for it has no rows to show.
  const again = s.source.resolveChild(items, "r-1", "lines");
  check("level: the dropped row's child level is gone", keys(again) === "" && again.state().status !== "ready", again.state().status);
  await s.root.query!.filter!.set(undefined);
  check("level: the filtered-out row stayed", keys(s.root).split(",").includes("r-2"));
  check("level: new row copies columns, id is its key", s.root.state().snapshot.nodes.find((n) => n.rowKey === added)?.columns.id === added);
}

// replaceLevel with no row to drop, on a child level.
{
  const s = start(nestedSchema, nested);
  const lines = s.source.resolveChild(items, "r-0", "lines");
  const r = s.view.replaceLevel("items.r-0.lines", null);
  check("level child: answer", r.ok && r.removed!.length === 0 && r.renamed!.join() === "r-0-0" && r.added!.length === 1, r);
  check("level child: the grid's child level sees it", keys(lines) === ["r-0-0", "r-0-1", "r-0-2", r.ok ? r.added[0] : undefined].join(), keys(lines));
  const keptNotes = lines.state().snapshot.nodes[0]!.children?.notes;
  check("level child: kept rows keep their children", Array.isArray(keptNotes) && keptNotes.length === 1);
}

// replaceChildren on a nested row: its first child level.
{
  const s = start(nestedSchema, nested);
  const lines = s.source.resolveChild(items, "r-0", "lines");
  const r = s.view.replaceChildren("items", "r-0");
  check("children: answer", r.ok && r.path === "items.r-0.lines" && r.removed!.join() === "r-0-0" && r.renamed!.join() === "r-0-1", r);
  check("children: first gone, new last", keys(lines) === ["r-0-1", "r-0-2", r.ok ? r.added[0] : undefined].join(), keys(lines));
  check("children: second renamed", String(nameOf(lines, "r-0-1")).startsWith("replaced "));
  check("children: the parent level untouched", keys(s.root) === "r-0,r-1,r-2" && nameOf(s.root, "r-0") === "beta");
  // A row without children gets one, its columns copied from the parent.
  const r2 = s.view.replaceChildren("items", "r-2");
  check("children: none before", r2.ok && r2.removed!.length === 0 && r2.renamed!.length === 0 && r2.added!.length === 1, r2);
  check("children: a leaf level has none", s.view.replaceChildren("items.r-0.lines.r-0-0.notes", "r-0-0-0").ok === false);
}

// dropSubtree: a row with its child levels.
{
  const s = start(nestedSchema, nested);
  const notes = s.source.resolveChild(grid.childPath(items, "r-0", "lines"), "r-0-0", "notes");
  check("drop: notes shown", keys(notes) === "r-0-0-0");
  const r = s.view.dropSubtree("items", "r-0");
  check("drop: answer", r.ok && r.removed!.join() === "r-0" && r.added!.length === 0 && r.renamed!.length === 0, r);
  check("drop: gone from the root", keys(s.root) === "r-1,r-2");
  check("drop: its grandchild level is empty", keys(notes) === "");
  check("drop: unknown row refused", s.view.dropSubtree("items", "r-9").ok === false);
  check("drop: a level under a dropped row refused", s.view.dropSubtree("items.r-0.lines", "r-0-1").ok === false);
  check("drop: not a level path refused", s.view.dropSubtree("items.r-1", "x").ok === false);
}

// Tree levels: descendants go with a row, children are tree children.
{
  const s = start(treeSchema, tree);
  const r = s.view.dropSubtree("items", "t-0-0");
  check("tree drop: descendants go", r.ok && r.removed!.sort().join() === "t-0-0,t-0-0-0" && keys(s.root) === "t-0,t-0-1,t-1", r);
}
{
  const s = start(treeSchema, tree);
  const r = s.view.replaceChildren("items", "t-0");
  const added = r.ok ? r.added[0]! : "";
  check("tree children: answer", r.ok && r.path === "items" && r.removed!.sort().join() === "t-0-0,t-0-0-0" && r.renamed!.join() === "t-0-1", r);
  check("tree children: rows", keys(s.root) === ["t-0", "t-0-1", "t-1", added].join(), keys(s.root));
  check("tree children: new child under the row", parentOf(s.root, added) === "t-0");
}
{
  const s = start(treeSchema, tree);
  const r = s.view.replaceLevel("items", "t-0");
  const added = r.ok ? r.added[0]! : "";
  check("tree level: drops the subtree, renames the first top row", r.ok && r.removed!.length === 4 && r.renamed!.join() === "t-1", r);
  check("tree level: new top row", keys(s.root) === ["t-1", added].join() && parentOf(s.root, added) === null, keys(s.root));
}

// A grouped root (`shape=grouped`): the replacement starts from the stored
// rows, not the grid's group rows.
{
  delete g.__nuagridFixtureReplace;
  const grouped: GridSchema = {
    rootLevel: "items",
    levels: { items: { ...nestedSchema.levels.items, childLevels: [], columns: [column("id"), { ...column("name"), groupable: true }] } },
  };
  const flat: Dataset = { nodes: [node("items", "r-0", "y"), node("items", "r-1", "x"), node("items", "r-2", "x")] };
  const source = memory.memorySource(grouped, flat, params.readScenario("?replace=1"), () => {}, ["name"]);
  const view = window.__nuagridFixtureReplace!;
  const root = source.rootSource();
  check("grouped: the grid's root shows the groups' order", keys(root) === "r-1,r-2,r-0", keys(root));
  const r = view.replaceLevel("items", "r-2");
  check("grouped: answer", r.ok && r.renamed!.join() === "r-0" && r.removed!.join() === "r-2", r);
}

// With `memoryLatency=1` a replacement is stored at once, and the grid
// shows it once its fetch of the level has waited.
{
  const s = start(nestedSchema, nested, "latency=50&memoryLatency=1");
  await new Promise((resolve) => setTimeout(resolve, 200));
  check("latency: root ready", s.root.state().status === "ready");
  const r = s.view.dropSubtree("items", "r-1");
  check("latency: stored at once, shown after the fetch", r.ok && keys(s.root) === "r-0,r-1,r-2", keys(s.root));
  const again = s.view.dropSubtree("items", "r-1");
  check("latency: a second drop finds the row gone", again.ok === false);
  await new Promise((resolve) => setTimeout(resolve, 200));
  check("latency: the grid shows it", keys(s.root) === "r-0,r-2", keys(s.root));
}

// Without `replace=1` the page sets no view.
{
  delete g.__nuagridFixtureReplace;
  memory.memorySource(nestedSchema, nested, params.readScenario("?"), () => {}, undefined);
  check("no replace=1: no view", g.__nuagridFixtureReplace === undefined);
}

console.log(bad === 0 ? "ok: " + cases + " cases" : bad + " of " + cases + " cases failed");
process.exit(bad === 0 ? 0 : 1);
