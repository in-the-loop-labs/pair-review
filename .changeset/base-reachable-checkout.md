---
"@in-the-loop-labs/pair-review": patch
---

Review setup now checks that the PR's base commit is reachable from its base branch, not just present. A fetch that stopped part-way can leave the base commit on disk without its parents; setup then went on, and a checkout script's `git merge-base` failed with "Could not read <sha>" on every retry. Now, when the base is not an ancestor of `<remote>/<base branch>`, setup fetches the base branch, then the base SHA, and fails with git's own error if git still cannot read the base's history. A base that git can read but that is no longer on its branch (the branch was force-pushed) is still used. This also applies to a pool worktree switch, which before never fetched the base branch; it still fetches it only when the base is not reachable.
