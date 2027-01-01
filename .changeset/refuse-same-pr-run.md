---
"@in-the-loop-labs/pair-review": patch
---

With a worktree pool (`pool_size` above 0), a second pair-review process no longer takes over the pool worktree that another running process is using for the same pull request. It stops before changing anything and names the other process's pid. Before, it could reset the folder while the first review was still reading it.

A server that prepared the worktree keeps it while the pull request is open in one of its browser tabs or being analyzed, plus 30 seconds. During that time, `--ai-draft`, `--ai-review`, `--headless --no-server` and `--headless --yolo` are now refused for that pull request. If the tab closes before the pull request is ready, the server gives the worktree up 30 seconds after it finishes preparing it. A plain `--headless` run that is handed to the running server works as before.
