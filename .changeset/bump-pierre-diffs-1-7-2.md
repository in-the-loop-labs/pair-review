---
"@in-the-loop-labs/pair-review": patch
---

Update the diff renderer dependency `@pierre/diffs` to 1.7.2, pinned to that exact version. The diff pane keeps the browser's own find (Cmd/Ctrl+F), and with a highlight worker that cannot start the files are shown at once, uncoloured, instead of after a 15-second wait. Lines longer than 1,000 characters are now shown cut, with a button that shows the rest.
