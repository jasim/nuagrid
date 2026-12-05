// REST-backed `GridDataSource`. Each level's endpoint factory closes over
// the resolved ancestor chain so URL templates can read like the URLs
// (`/api/orders/${orderId}/lines/${lineId}/notes`).
//
// Shape diverges from `inMemoryGridDataSource` deliberately. In-memory
// data is structurally indexed — `resolveChild` is a tree walk and the
// per-level config is static. REST data needs URLs, and URLs contain
// parent IDs that vary per parent. The factory shape with an `ancestors`
// parameter is the seam where those IDs land in the right order.
// Hosts that genuinely need per-parent in-memory variation write a custom
// `GridDataSource` instead of forcing in-memory through a factory shape
// with an `ancestors` parameter that the impl never reads.
//
// Ancestor reconstruction. The runtime calls
// `resolveChild(parentPath, parentRowKey, childLevelName)`; `parentPath`
// already encodes every (levelName, rowKey) pair from root down through
// the parent's parent, and `parentRowKey` adds the parent's own rowKey.
// Walking the path segments yields the chain leading down to (but not
// including) the level being resolved — exactly what the design prescribes
// for the factory's `ctx.ancestors`. The chain does NOT include the level
// being resolved because that level's rowKey is not yet known at
// resolveChild time (no rows have been fetched). No memoization needed:
// the walk is O(depth), and the runtime caches the resolved source
// itself so we are invoked at most once per `(parentPath, parentRowKey,
// childLevelName)`.
//
// Lifecycle. Every level is the REST adapter's level for its path, and the
// grid reads them through one kernel (`../../sync`): one log, one clock and
// one commit in flight for the whole grid. A level's queued changes are sent
// through the endpoint the factory builds for the path when the commit goes
// out, so a path renamed to a saved key gets an endpoint built with that key.

import { decomposePath, rootPath, trailingEdge } from "../../types/identity";
import type { GridPath, RowKey } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import type { AncestorChain, AncestorEntry } from "./ancestor";
import { restLevelAdapter, type RestLevelSourceOpts } from "./rest-level-source";
import type { AdapterLevel, GridAdapter, GridDataSource } from "../types";
import { syncGridDataSource } from "../../sync/level";

// Called for each level built, including a level built again for a path,
// and to commit to a path whose level isn't open.
export type RestEndpointFactory<F = unknown> = (ctx: {
  ancestors: AncestorChain;
}) => RestLevelSourceOpts<F>;

export type RestGridDataSourceOpts<F = unknown> = {
  schema: GridSchema;
  endpoints: { [levelName: string]: RestEndpointFactory<F> };
  // How long a level waits after its writes go quiet to fetch again
  // (default 5000 ms), and at most after it fell behind (default 30000 ms).
  refreshDelay?: number;
  refreshMaxWait?: number;
  // A host that can check a write whose answer was lost, in place of a fetch.
  resolveUnknown?: GridAdapter["resolveUnknown"];
  onObserverError?: (error: unknown) => void;
};

export function restGridDataSource<F = unknown>(
  opts: RestGridDataSourceOpts<F>,
): GridDataSource {
  const adapter = restGridAdapter(opts);
  const data = syncGridDataSource(adapter, {
    ...(opts.onObserverError ? { onObserverError: opts.onObserverError } : {}),
  });
  return {
    rootSource: data.rootSource,
    resolveChild(parentPath, parentRowKey, childLevelName) {
      chainFor(parentPath, parentRowKey, opts.schema);
      return data.resolveChild(parentPath, parentRowKey, childLevelName);
    },
    canHaveChildRows: data.canHaveChildRows,
    hasUnsavedWork: data.hasUnsavedWork!,
    onWrite: data.onWrite!,
    onRename: data.onRename!,
    dispose: data.dispose,
  };
}

// The REST adapter: the host's endpoints, level by level. `restGridDataSource`
// is the kernel over it; a wrapper that delays or records the adapter's
// calls wraps this, and hands it to `syncGridDataSource`.
export function restGridAdapter<F = unknown>(
  opts: RestGridDataSourceOpts<F>,
): GridAdapter {
  const { schema, endpoints } = opts;

  if (!schema.levels[schema.rootLevel]) {
    throw new Error(
      `restGridDataSource: schema.rootLevel '${schema.rootLevel}' not found in schema.levels (available: ${Object.keys(schema.levels).join(", ") || "<none>"})`,
    );
  }

  function buildLevel(path: GridPath, levelName: string, ancestors: AncestorChain): AdapterLevel {
    const factory = endpoints[levelName];
    if (!factory) {
      throw new Error(
        `restGridDataSource: endpoints has no entry for level '${levelName}'`,
      );
    }
    const levelSchema = schema.levels[levelName];
    if (!levelSchema) {
      throw new Error(
        `restGridDataSource: schema.levels has no entry for level '${levelName}'`,
      );
    }
    void path;
    const levelOpts = factory({ ancestors });
    return restLevelAdapter<F>({
      ...levelOpts,
      ...(levelSchema.tree && levelOpts.parentKeyField === undefined
        ? { parentKeyField: levelSchema.tree.parentKeyField }
        : {}),
    });
  }

  return {
    rootPath: rootPath(schema.rootLevel),
    level(path) {
      const edge = trailingEdge(path);
      if (!edge) return buildLevel(path, schema.rootLevel, []);
      return buildLevel(path, edge.childLevelName, chainFor(edge.parentPath, edge.parentRowKey, schema));
    },
    // A child level's rows are unknown until it is fetched.
    canHaveChildRows: () => true,
    ...(opts.refreshDelay !== undefined ? { refreshDelay: opts.refreshDelay } : {}),
    ...(opts.refreshMaxWait !== undefined ? { refreshMaxWait: opts.refreshMaxWait } : {}),
    ...(opts.resolveUnknown ? { resolveUnknown: opts.resolveUnknown } : {}),
  };
}

// Decode the chain that leads down to (but does not include) the level
// being resolved. The parent's own rowKey arrives separately as
// `parentRowKey`, paired with the path's tail level name. All path
// parsing is delegated to `decomposePath` in `identity.ts`.
function chainFor(
  parentPath: GridPath,
  parentRowKey: RowKey,
  schema: GridSchema,
): AncestorChain {
  const decomp = decomposePath(parentPath);
  if (decomp.rootLevelName !== schema.rootLevel) {
    throw new Error(
      `restGridDataSource: parentPath '${parentPath}' root segment '${decomp.rootLevelName}' does not match schema.rootLevel '${schema.rootLevel}'`,
    );
  }
  if (parentRowKey === "") {
    throw new Error(
      "restGridDataSource: parentRowKey must be a non-empty string",
    );
  }
  const chain: AncestorEntry[] = [];
  let levelName = decomp.rootLevelName;
  for (const edge of decomp.edges) {
    chain.push({ levelName, rowKey: edge.rowKey });
    levelName = edge.levelName;
  }
  chain.push({ levelName, rowKey: parentRowKey });
  return chain;
}
