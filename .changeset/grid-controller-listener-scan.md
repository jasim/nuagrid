---
"@nuagrid/grid": patch
---

A controller-state change, such as a cursor move, no longer costs each
subscribed cell a scan of every registered level. In a nested grid with many
expanded child levels this was about visible cells × registered levels
comparisons per key press. Listeners from a level that has unregistered still
never fire, including after the same path is registered again.
