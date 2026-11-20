---
"@nuagrid/grid": minor
---

`@nuagrid/grid` no longer depends on `@sapporta/shared`; it depends on
`@js-temporal/polyfill` instead. Where the grid followed a Sapporta rule, it
now takes an option with a default of its own:

- `StaticSearchLookup` takes a second argument, `{ matches }`, the rule that
  decides which entries a search returns:
  `(entry, searchText, fields) => boolean`. The default,
  `lookupEntryContainsText`, matches the text, ignoring case, inside the
  label or inside one of the named `meta` fields. The type is exported as
  `LookupEntryMatcher`, and the options as `StaticSearchLookupOptions`.
- A text column's `display` is now `TextColumnDisplay`, `"singleLine"` (the
  default) or `"multiLine"` (breaking). `"markdown"` is no longer accepted;
  pass `"multiLine"`, and supply `renderCell` to render markdown.
- `chrome()` takes `levelLabel(context: { path, levelName }) => string`, the
  text of a nested level's label. The default, `defaultLevelLabel`, takes the
  part of the level name after its last dot, reads underscores and hyphens
  as spaces, and capitalizes the first letter: `orders.order_lines` reads
  `Order lines`. Before, the label was title-cased (`Order Lines`).

`TimeZone`, `parseTimeZone` and `deviceTimeZone` from
`@nuagrid/grid/column-preset` are now the grid's own. A `TimeZone` from
`@sapporta/shared/temporal` is a different type; check the id again with the
grid's `parseTimeZone` to pass it to `setDisplayTimeZone`.

`@sapporta/frontend` passes Sapporta's rules in, so its grids look as before:
`textDisplay` maps to the grid's text display, and nested level labels stay
title-cased. Account token dates now use the grid's timestamp formatter.
