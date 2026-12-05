---
"@nuagrid/grid": patch
---

The grid's default draft keys (no `phantomRows.makeRowKey`) are now UUIDv7
strings, unique across clients. A new draft no longer takes the key of a row
just saved from a draft, or of a loaded data row such as one keyed `draft-1`;
before, its save was refused as a duplicate key and failed on every retry.
The default key used to be `draft-N`, with N counting up per level.

Keys are no longer reused: the blank entry row gets a new key (so a new row
id) each time the grid makes it again, for example after a refresh removed
it. Hosts with their own `makeRowKey` are unaffected.
