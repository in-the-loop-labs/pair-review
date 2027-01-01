---
"@in-the-loop-labs/pair-review": patch
---

When a reopened pull request gets a different folder than before, its tour and change summaries now run in that folder. Before, they ran in the old one, which a worktree pool can have given to another pull request, so the tour could describe the wrong code. The Diff options menu now shows the current folder too.
