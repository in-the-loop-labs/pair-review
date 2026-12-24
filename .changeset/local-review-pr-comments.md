---
"@in-the-loop-labs/pair-review": minor
---

A local review shows the review comments of its GitHub PR, read-only, when `external_comments` is on.

- A comment is on its line only if the diff shows the version of the file it was written on. Otherwise it is at the top of the file, with a note.
- Clicking a comment on a file outside the diff opens that file as a context file.
- The header says how many commits the checkout is ahead of or behind the PR.
- Choosing another base branch in a local review keeps your comments and the AI suggestions in the diff.
