---
"@nuagrid/grid": minor
---

A REST level now shows the server's value in every cell after a write, and
the value the user typed while that write is in flight.

- A rejected write shows the last value the server reported. A host that
  restored the value itself on `rejected` must stop, or it sends a second
  write.
- A refetch no longer overwrites an edit in flight, and an `agreed` `value`
  response now writes its value into the row.
- A fetch whose result may predate a server write is discarded and the same
  request is sent again. A caller awaiting that load receives the result of
  the repeated fetch, not `superseded`.
- A fetch the source starts for itself, after a `reload` response or a
  broken response, no longer supersedes a load a caller awaits; a fetch in
  flight is sent again instead. Only sort, filter, page and refetch commands
  supersede a load.
- A missing `patchCell` response object or an invalid `row` response now
  starts a fetch, as the server has probably stored the value.
- A `patch` response that omits the edited column means the server stored
  the submitted value; this is now part of the `PatchCellResponse` contract.
