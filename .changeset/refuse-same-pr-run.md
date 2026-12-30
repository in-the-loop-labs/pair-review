---
"@in-the-loop-labs/pair-review": patch
---

With a worktree pool (`pool_size` above 0), a second pair-review process no longer takes over the pool worktree that another running process is using for the same pull request. It stops before changing anything and names the other process's pid. Before, it could reset the folder while the first review was still reading it.

A server uses the worktree for as long as the pull request is open in a browser tab, plus 30 seconds. So `--ai-draft`, `--ai-review`, `--headless --no-server` and `--headless --yolo` are now refused while the pull request is open in another process's browser tab. A plain `--headless` run that is handed to the running server works as before.
