---
"@in-the-loop-labs/pair-review": patch
---

With a worktree pool, starting a second review of the same pull request no longer takes away the folder another review is reading:

- A pool worktree that switches to a pull request no longer deletes the temporary worktree that pull request already has. The normal stale clean-up removes it later (`worktree_retention_days`, 7 by default).
- A temporary worktree always keeps a record, so the clean-up can find it. Before, a new pool worktree for the same pull request could delete that record, and the folder stayed on disk for good.
- When refreshing a pool worktree fails, it goes back to the review that held it. Before, a second failure could free it for another pull request while the first review was still reading it.
