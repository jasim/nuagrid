---
"@nuagrid/grid": minor
---

`@nuagrid/grid` now exports the level-source builders `restLevelSource`,
`inMemoryLevelSource` and `inMemoryReadonlyLevelSource`, each of which builds
one level on its own, with its own queue of writes, and the types
`RestLevelSourceOpts`, `InMemoryLevelSourceOpts`, `InMemoryLevelSource`,
`InMemoryAggregator` and the REST commit types (`CommitOp`, `CommitResult`,
`CommitEndpoint`, `WriteAnswer`, `CommitEachEndpoints`), with `commitEach`.
`useLevelSourceState` is exported from the main entry as well.
