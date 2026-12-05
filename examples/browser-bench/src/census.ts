// The fiber census: walks the React tree the stand-in DevTools hook
// (index.html) last received, and counts, per component, its instances, hooks,
// store subscriptions (`useSyncExternalStore`) and effects. Per cell, it sums
// everything under each `GridDataCell`. Reads React's internal fiber fields,
// which is fine for a test page pinned to one React version.

type Hook = { memoizedState: unknown; queue: unknown; next: Hook | null };
type Fiber = {
  tag: number;
  type: unknown;
  elementType: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  memoizedState: unknown;
  memoizedProps: Record<string, unknown> | null;
  dependencies: { firstContext: { next: unknown } | null } | null;
};

const FUNCTION_COMPONENT = 0;
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;
const FORWARD_REF = 11;
const MEMO = 14;
const SIMPLE_MEMO = 15;

export type ComponentCount = {
  instances: number;
  hooks: number;
  stores: number;
  effects: number;
  contextReads: number;
};

export type PerCell = {
    fibers: number;
    components: number;
    hostElements: number;
    textNodes: number;
    hooks: number;
    stores: number;
    effects: number;
    contextReads: number;
    /** Component names under one cell, in tree order, from the first cell. */
    tree: string[];
};

export type Census = {
  fibers: number;
  components: Record<string, ComponentCount>;
  cells: number;
  /** Data cells (every cell but the row-header checkbox cells). */
  perCell: PerCell | null;
  /** Row-header cells (the checkbox column). */
  perRowHeaderCell: PerCell | null;
  /** Every GridDataCell, both kinds. */
  perCellAll: PerCell | null;
};

function nameOf(fiber: Fiber): string {
  const t = (fiber.type ?? fiber.elementType) as
    | { displayName?: string; name?: string; render?: { name?: string }; type?: { name?: string } }
    | string
    | null;
  if (typeof t === "string") return t;
  if (!t) return `#${fiber.tag}`;
  if (typeof t === "function") return (t as { displayName?: string; name?: string }).displayName || (t as { name: string }).name || "anon";
  return t.displayName || t.render?.name || t.type?.name || t.name || `#${fiber.tag}`;
}

function isComponent(fiber: Fiber): boolean {
  return (
    fiber.tag === FUNCTION_COMPONENT ||
    fiber.tag === FORWARD_REF ||
    fiber.tag === SIMPLE_MEMO ||
    fiber.tag === MEMO
  );
}

function hookCounts(fiber: Fiber) {
  let hooks = 0;
  let stores = 0;
  let effects = 0;
  if (fiber.tag !== MEMO) {
    let hook = fiber.memoizedState as Hook | null;
    while (hook && typeof hook === "object" && "next" in hook) {
      hooks++;
      const queue = hook.queue as Record<string, unknown> | null;
      if (queue && typeof queue === "object" && "getSnapshot" in queue) stores++;
      const ms = hook.memoizedState as Record<string, unknown> | null;
      if (ms && typeof ms === "object" && "create" in ms && "tag" in ms && "deps" in ms) effects++;
      hook = hook.next;
    }
  }
  let contextReads = 0;
  let ctx = fiber.dependencies?.firstContext as { next: unknown } | null | undefined;
  while (ctx) {
    contextReads++;
    ctx = ctx.next as { next: unknown } | null;
  }
  return { hooks, stores, effects, contextReads };
}

function* walk(start: Fiber | null, stopAt: Fiber | null): Generator<Fiber> {
  let node = start;
  while (node) {
    yield node;
    if (node.child) {
      node = node.child;
      continue;
    }
    while (node && !node.sibling) {
      node = node.return;
      if (node === stopAt || node === null) return;
    }
    if (!node || node === stopAt) return;
    node = node.sibling;
  }
}

export function takeCensus(): Census | null {
  const root = (window as unknown as { __benchFiberRoot?: { current: Fiber } }).__benchFiberRoot;
  if (!root) return null;
  const components: Record<string, ComponentCount> = {};
  const cellFibers: Fiber[] = [];
  let fibers = 0;
  for (const fiber of walk(root.current, null)) {
    fibers++;
    if (!isComponent(fiber)) continue;
    const name = nameOf(fiber);
    const c = (components[name] ??= { instances: 0, hooks: 0, stores: 0, effects: 0, contextReads: 0 });
    const h = hookCounts(fiber);
    c.instances++;
    c.hooks += h.hooks;
    c.stores += h.stores;
    c.effects += h.effects;
    c.contextReads += h.contextReads;
    if (name === "GridDataCell") cellFibers.push(fiber);
  }
  const isRowHeader = (f: Fiber) => f.memoizedProps?.rowHeader === true;
  return {
    fibers,
    components,
    cells: cellFibers.length,
    perCell: perCellOf(cellFibers.filter((f) => !isRowHeader(f))),
    perRowHeaderCell: perCellOf(cellFibers.filter(isRowHeader)),
    perCellAll: perCellOf(cellFibers),
  };
}

function perCellOf(cellFibers: Fiber[]): PerCell | null {
  if (cellFibers.length === 0) return null;
  const sum = { fibers: 0, components: 0, hostElements: 0, textNodes: 0, hooks: 0, stores: 0, effects: 0, contextReads: 0 };
  let tree: string[] = [];
  cellFibers.forEach((cell, i) => {
    const names: string[] = [];
    const visit = (fiber: Fiber) => {
      sum.fibers++;
      if (fiber.tag === HOST_COMPONENT) sum.hostElements++;
      if (fiber.tag === HOST_TEXT) sum.textNodes++;
      if (isComponent(fiber)) {
        sum.components++;
        const h = hookCounts(fiber);
        sum.hooks += h.hooks;
        sum.stores += h.stores;
        sum.effects += h.effects;
        sum.contextReads += h.contextReads;
        if (i === 0) names.push(`${nameOf(fiber)}(${h.hooks}h/${h.stores}s)`);
      }
    };
    visit(cell);
    if (cell.child) for (const f of walk(cell.child, cell)) visit(f);
    if (i === 0) tree = names;
  });
  const n = cellFibers.length;
  return {
    fibers: sum.fibers / n,
    components: sum.components / n,
    hostElements: sum.hostElements / n,
    textNodes: sum.textNodes / n,
    hooks: sum.hooks / n,
    stores: sum.stores / n,
    effects: sum.effects / n,
    contextReads: sum.contextReads / n,
    tree,
  };
}
