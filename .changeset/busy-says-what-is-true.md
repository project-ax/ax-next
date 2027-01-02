---
'@ax/core': patch
---

When an agent can't start a run because one is still going, it's now told something true. It used to hear "This repeat job already has three active runs", also about a task, which only ever has one.
