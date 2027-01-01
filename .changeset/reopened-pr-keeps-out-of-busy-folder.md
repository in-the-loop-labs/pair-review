---
"@in-the-loop-labs/pair-review": patch
---

With a worktree pool, opening a pull request again while its old folder is being prepared for another one no longer mixes the two up:

- The review that takes the folder keeps its own files. Before, the reopened pull request could check its files out there, and the other review then reported on the wrong code.
- The reopened pull request gets another folder. Before, its page could restart setup again and again, or setup failed with a `UNIQUE constraint failed` error.
- When preparing a folder for another pull request fails, the folder no longer counts as the old pull request's. Before, that pull request could open over files that were not its own.
- A folder named after the pull request is safe too, also once the other pull request has it: with a `worktree_name_template` that has `{pr_number}` but no `{id}`, or an old `owner-repo-number` folder. Before, the reopened pull request could take the folder back by its name.
- A pull request with two folders, because two pair-review processes opened it at once, still opens after one of them goes to another pull request. Before, its page could restart setup again and again.
