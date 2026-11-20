---
"@nuagrid/grid": minor
---

`@nuagrid/grid` now exports the level-source builders, so a custom
`GridDataSource` can build each level from an existing one, such as a REST
root level with in-memory child levels: `restLevelSource`,
`inMemoryLevelSource` and `inMemoryReadonlyLevelSource`, with the types
`RestLevelSourceOpts`, `InMemoryLevelSourceOpts`, `InMemoryLevelSource`,
`InMemoryAggregator`, `PatchCellRequest`, `InsertNodeRequest` and
`RemoveNodeRequest`. `useLevelSourceState` is exported from the main entry
as well.
