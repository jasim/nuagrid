---
title: "Advanced rows"
description: "Choose derived summary rows or drafts of new rows."
---

Advanced displayed rows support two separate workflows: source-provided summary
output and drafts of new rows.

- [Summary rows and footers](/guides/advanced-rows/summary-rows-and-footers/)
  covers rollups, opening and closing rows, subtotals, level footers, and
  parent-scoped child footers.
- [Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/)
  covers unsaved insert rows, draft state, persistence, and failure handling.

Both workflows use the displayed-row model, but their ownership differs.
Summary rows arrive in source snapshots. Drafts are new rows the user is
typing: the level shows them, in its snapshot's `drafts`, until the server
saves them, and then they are data rows.

Continue with the [Grid reference](/reference/).
