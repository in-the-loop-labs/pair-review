---
"@in-the-loop-labs/pair-review": patch
---

Update the diff renderer dependency `@pierre/diffs` to 1.7.2, pinned to that exact version. The diff pane keeps the browser's own find (Cmd/Ctrl+F) and draws every line whole, long lines included, as before. Refreshing a pull request keeps your place in the diff, and a file or line you jump to while the refresh runs is shown when it ends. With a highlight worker that cannot start, the files are shown at once, uncoloured, instead of after a 15-second wait.
