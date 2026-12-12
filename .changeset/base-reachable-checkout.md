---
"@in-the-loop-labs/pair-review": patch
---

Review setup now checks that git can read the history of the PR's base commit, not just that the commit is present. A fetch that stopped part-way can leave the base commit on disk without its parents; setup then went on, and a checkout script's `git merge-base` failed with "Could not read <sha>" on every retry. Now setup runs `git merge-base` on the base and `<remote>/<base branch>`. Only when that fails (the base's history is incomplete, or the base is absent), or `<remote>/<base branch>` does not exist locally, does setup fetch the base branch, then the base SHA, and it fails with git's own error if git still cannot read the base's history. A base whose history git reads is used as it is, even when the local `<remote>/<base branch>` is behind it or the branch was force-pushed, so no fetch is added in that case. This also applies to a pool worktree switch, which before never fetched the base branch.
