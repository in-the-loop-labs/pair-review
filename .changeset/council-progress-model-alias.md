---
"@in-the-loop-labs/pair-review": patch
---

Fix the council progress window losing track of a reviewer whose saved model is an alias, such as `opus` or a retired id. That reviewer showed no live status and, if it failed, could be shown as complete. The analysis itself was not affected.
