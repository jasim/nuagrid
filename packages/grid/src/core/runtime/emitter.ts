// Emitters — how the grid talks to host code.
//
// `RuntimeArgs.on` installs initial listeners before root-source acquisition.
// `runtime.on(...)` installs listeners during the runtime lifetime. Runtime
// disposal clears both sets of listeners. React props are not the core event
// carrier.
//
// UI-framework adapters may expose callback props, but they only subscribe to
// these events. Gesture policy and event production remain in the runtime.
//
// `saved` and `failed` are the two events the host gets about a write. A
// write fires nothing when it is made: `saved` when it becomes answered (by
// the server's answer, a fetch that confirms it, or, for a new row, a fetch
// that shows its key), and `failed` when it gets a mark that asks the user
// to act (rejected, couldn't confirm, may have been saved). A `saved` can
// follow a `failed` for the same write. A write whose answer was lost fires
// nothing until the grid has read again.

// Selection events report stored controller transitions. They are distinct
// from the runtime's derived, identity-stable selection snapshots. Displayed
// rows or the active row can change `selectedRows()`, `selectedRowIds()`, or
// `rowInteractionSnapshot()` without producing a stored-selection event.

import type { Coord, GridPath, RowKey } from "../types/identity";
import type { CommitOp, LevelStatus } from "../data-sources/types";
import type { TreeNode } from "../types/level-row";
import type { CellSelectionState } from "../types/selection";
import type { RowSelection } from "../types/row-selection";
import type { ExpansionChange } from "./displayed-tree-expansion";
import type { CellActivationTrigger } from "../types/schema";
import type { RowActivationTrigger } from "../types/interaction";
import type { GridActiveRow } from "./grid-active-row";
import {
  createObserverList,
  type ObserverErrorReporter,
  type ObserverList,
} from "../observer-notification";

// Events emitted by the runtime to host code.
export type GridEvents = {
  // A write became answered. A set carries the value the server holds (the
  // submitted one when its answer carried none); an insert carries the saved
  // row, under its saved key, and the draft's key.
  saved: {
    readonly path: GridPath;
    readonly op: CommitOp;
    readonly value?: unknown;
    readonly node?: TreeNode;
    readonly draftKey?: RowKey;
  };
  // A write got a mark that asks the user to act.
  failed: {
    readonly path: GridPath;
    readonly op: CommitOp;
    readonly mark: "rejected" | "unconfirmed" | "mayHaveBeenSaved";
    readonly reason: string;
  };
  cellSelectionChanged: {
    readonly path: GridPath;
    readonly selection: CellSelectionState | null;
  };
  rowSelectionChanged: {
    readonly path: GridPath;
    readonly selection: RowSelection;
  };
  /** A configured keyboard or pointer gesture activated the current row. */
  rowActivated: {
    readonly activeRow: GridActiveRow;
    readonly trigger: RowActivationTrigger;
  };
  // Each source status transition observed by the runtime. This event is not
  // a general source-state invalidation.
  levelStatusChanged: {
    readonly path: GridPath;
    readonly status: LevelStatus;
    readonly error?: Error;
  };
  // A key collision: a blank row, or a draft the grid has not sent, moved
  // off a key a loaded row holds, which only a `makeRowKey` that breaks the
  // keys-are-unique obligation causes.
  // The row keyed `from` is now keyed `to`, with the same values.
  phantomRowKeyMoved: {
    readonly path: GridPath;
    readonly from: RowKey;
    readonly to: RowKey;
  };
  cellActivationError: {
    readonly path: GridPath;
    readonly coord: Coord;
    readonly trigger: CellActivationTrigger;
    readonly error: unknown;
  };
  // A row of a tree level (`LevelSchema.tree`) was expanded or collapsed.
  // `rowId` is `null` when every row changed at once (`expandAll` or
  // `collapseAll`). Hosts that persist expansion listen to this.
  treeExpansionChanged: { readonly path: GridPath } & ExpansionChange;
  // A group row of a grouped level (`LevelSnapshot.grouping`) was expanded
  // or collapsed, by a command or by the grid opening the groups around the
  // cursor's row. `rowId` is `null` when every group changed at once
  // (`expandAll` or `collapseAll`). Hosts that persist expansion listen to
  // this.
  groupExpansionChanged: { readonly path: GridPath } & ExpansionChange;
};

type EventName = keyof GridEvents;
type Handler<E extends EventName> = (payload: GridEvents[E]) => void;

export type GridEmitter = {
  on: <E extends EventName>(event: E, handler: Handler<E>) => () => void;
  emit: <E extends EventName>(event: E, payload: GridEvents[E]) => void;
  clear: () => void;
};

type AnyHandler = (payload: GridEvents[EventName]) => void;
type EventObserverList = ObserverList<[payload: GridEvents[EventName]]>;

// `deliver` runs the telling of the listeners: the runtime runs it once the
// step that emitted is done (`Mailbox.effect`).
export function createEmitter(
  onObserverError?: ObserverErrorReporter,
  deliver: (tell: () => void) => void = (tell) => tell(),
): GridEmitter {
  // Storage is keyed loosely; the public `on`/`emit` methods preserve
  // event-name typing through their generic parameter, and the per-event
  // observer list holds homogeneous payloads.
  const handlers = new Map<EventName, EventObserverList>();
  return {
    on<E extends EventName>(event: E, handler: Handler<E>): () => void {
      let observers = handlers.get(event);
      if (!observers) {
        observers = createObserverList(onObserverError);
        handlers.set(event, observers);
      }
      return observers.subscribe(handler as AnyHandler);
    },
    emit<E extends EventName>(event: E, payload: GridEvents[E]): void {
      const observers = handlers.get(event);
      if (observers) deliver(() => observers.notify(payload));
    },
    clear() {
      for (const observers of handlers.values()) observers.clear();
      handlers.clear();
    },
  };
}
