---
title: "Sorting and search"
description:
  "Sort and filter rows in the browser or on your server, and filter a level
  from a search box."
---

The data source sorts and filters each level's rows. An in-memory level does
this in the browser, as its `sortMode` and `filterMode` options say. A REST
level sends the sort and filter in its query to your endpoint, and your server
does the work.

## Search and filter

A search box filters a level by setting the filter value of the level's query.
With `filterMode: "client"`, the in-memory source passes that value to the
level's `compileFilter` function, which returns a test for each row's columns.
When `compileFilter` returns `undefined`, every row shows.

<!-- grid-demo: search -->

The page sets the value with `runtime.root.data.query.filter.set(text)`, and the
same call works on any level runtime. On a tree level, a match can also keep its
parent rows visible. [Filter a tree](/guides/hierarchical-grids/#filter-a-tree)
describes that option.

## Server-side sorting

With a REST data source, clicking a header changes the sort in the level's
query. The source then calls the level's `fetchPage` again with the new `sort`,
and the grid shows the rows in the order the server returns them.

<!-- grid-demo: server-sort -->

## Verify

Typecheck the example and exercise its visible loading, ready, interaction, and
failure states. Use only public `@nuagrid/grid` export paths. Continue with
[Data sources](/guides/data-sources/).
