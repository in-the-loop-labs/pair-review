---
"@in-the-loop-labs/pair-review": patch
---

Submitting a review no longer drops part of a comment's line range. Some ranges do not fit in one of GitHub's diff hunks: for example, a selection that ends on a context line the viewer shows but GitHub's diff does not, or a range across two hunks. Before, such a range was posted on its `line_start` line alone with no note, or posted as a file-level comment. Now it is posted inline on its lines inside one hunk (the hunk holding `line_start` when there is one), with a `(Ref Lines a-b)` note naming the full range.

A comment that may contain a suggestion block is never posted inline on fewer lines than the block was written for, because committing it on GitHub would then duplicate or drop lines. Such a comment is posted as a file-level comment with the note instead. This covers any fenced block whose info string starts with `suggestion`, in any case, with backticks or tildes, including inside a quote or a list item.

Editing a comment refuses to add a suggestion block to it when the comment is posted inline on fewer lines than its range. File-level comments and comments posted on exactly their range can still be edited to include one.

The `(Ref Line N)` / `(Ref Lines a-b)` note now stands on its own line, followed by a blank line, for file-level comments too. Before, it shared a line with the start of the comment, which broke a comment that began with a suggestion block, list, heading, quote or table. Editing a posted comment sends the note in this format. An edit of a comment that was posted on `line_start` alone before this release adds the note.

Diffs now pin git's default hunk settings (`--unified=3`, `--inter-hunk-context=0`, `--diff-algorithm=myers`, `--indent-heuristic`, `--find-renames`; git 2.11 or later). A user's `diff.context`, `diff.interHunkContext`, `diff.algorithm` or `diff.indentHeuristic=false` setting can no longer widen, fuse or shift hunks, and `diff.renames=false` can no longer turn a renamed file into one all-added hunk; either could make GitHub reject the whole review. With `diff.renames=copies` (or `copy`), a copied file is now shown as an added file, as GitHub shows it. The annotated diff the AI reads (`git-diff-lines`, and its copy in the code-critic plugin) now uses the same settings, so the AI sees the hunks that its suggestions and tour stops are checked against; before, it ran plain `git diff` with your settings, and printed no diff at all under `color.diff=always`.

If your git config sets `diff.algorithm`, `diff.interHunkContext`, `diff.indentHeuristic=false`, or `diff.renames` to `false`, `copies` or `copy`, then after upgrading:
- an existing Local review whose staged or unstaged changes those settings shaped reports "changes detected" once, even though no file changed, because its stored digest was made with your settings (for `diff.renames`, only when those changes include a renamed or copied file);
- hunk summaries and tour summaries of the hunks those settings shaped are generated again once.

If your git config sets `diff.context`, an existing Local review whose scope includes staged or unstaged changes to tracked files reports "changes detected" once; no summary is generated again, because the stored diffs always named their context width.

With git's default settings you see none of this.
