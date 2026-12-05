// The keys the page's `phantomRows.makeRowKey` gives the grid's drafts
// (src/App.tsx). Pure: no grid, no DOM, so scripts/server-modes-check.mts
// runs it under Node.
//
// - One client (the default): `d-1`, `d-2`, ... counting up for the runtime.
// - `clients=2`: the grid is client 1 and keys its drafts `d1-<n>`; the
//   second client (the server's `peerInsert`, src/sources/server-store.ts)
//   keys its rows `d2-<n>`. The two never collide, so concurrent drafts get
//   different keys and both save.
// - `draftKeys=taken` (with `clients=2`): the grid asks for the key the
//   second client's next insert will take (`peerNextKey`), so the draft
//   meets a taken key as soon as that insert is stored and a fetch brings
//   it: the grid reports the collision (`phantomRowKeyMoved`) and moves the
//   draft. Never a key already held by a loaded row or a draft (`isTaken`),
//   which the grid refuses when the draft is made: then the client's own
//   key.

export type DraftKeyMode = "fixture" | "taken";

export type DraftKeyContext = { readonly isTaken: (rowKey: string) => boolean };

/** A `makeRowKey` for one runtime. `peerNextKey` reads the server's next second-client key (null: no server yet). */
export function makeDraftKeys(
  mode: DraftKeyMode,
  clients: 1 | 2,
  peerNextKey: () => string | null,
): (context: DraftKeyContext) => string {
  let count = 0;
  const own = (): string => (clients === 2 ? `d1-${++count}` : `d-${++count}`);
  return ({ isTaken }) => {
    if (mode === "taken" && clients === 2) {
      const peer = peerNextKey();
      if (peer !== null && !isTaken(peer)) return peer;
    }
    let key = own();
    while (isTaken(key)) key = own();
    return key;
  };
}
