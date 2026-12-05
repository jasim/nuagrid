---
"@nuagrid/grid": patch
---

A cell write on an in-memory level costs time proportional to the rows it
writes, on tree levels too. On a 10,000-row tree level, one `writeCell` took
about 15 ms and now takes well under 1 ms; on a flat level a write near the
end of the rows no longer scans them for the old value.

`level.data.state()` of an in-memory level now hands on the source's own
frozen nodes instead of a copy of each, so every row is kept once less. Every
source's row keys are still checked whenever its rows change other than by a
cell write.
