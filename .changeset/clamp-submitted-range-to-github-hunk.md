---
"@in-the-loop-labs/pair-review": patch
---

Submitting a review no longer drops part of a comment's line range. Some ranges do not fit in one of GitHub's diff hunks: for example, a selection that ends on a context line the viewer shows but GitHub's diff does not, or a range across two hunks. Before, such a range was posted on its `line_start` line alone with no note, or posted as a file-level comment. Now it is posted inline on its lines inside one hunk (the hunk holding `line_start` when there is one), with a `(Ref Lines a-b)` note naming the full range.

A comment that may contain a suggestion block is never posted inline on fewer lines than the block was written for, because committing it on GitHub would then duplicate or drop lines. Such a comment is posted as a file-level comment with the note instead. This covers any fenced block whose info string starts with `suggestion`, in any case, with backticks or tildes, including inside a quote or a list item.

Editing a comment refuses to add a suggestion block to it when the comment is posted inline on fewer lines than its range. File-level comments and comments posted on exactly their range can still be edited to include one.

The `(Ref Line N)` / `(Ref Lines a-b)` note now stands on its own line, followed by a blank line, for file-level comments too. Before, it shared a line with the start of the comment, which broke a comment that began with a suggestion block, list, heading, quote or table. Editing a posted comment sends the note in this format. An edit of a comment that was posted on `line_start` alone before this release adds the note.

Diffs now pin git's default hunk settings (`--inter-hunk-context=0`, `--diff-algorithm=myers`, `--indent-heuristic`; git 2.11 or later). A user's `diff.interHunkContext`, `diff.algorithm` or `diff.indentHeuristic=false` setting can no longer fuse or shift hunks, which could make GitHub reject the whole review.

If your git config sets `diff.algorithm`, `diff.interHunkContext` or `diff.indentHeuristic=false`, then after upgrading:
- each existing Local review reports "changes detected" once, even though no file changed, because its stored digest was made with your settings;
- hunk summaries and tour summaries regenerate once.

With git's default settings you see none of this.
