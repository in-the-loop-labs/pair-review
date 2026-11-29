---
"@in-the-loop-labs/pair-review": patch
---

Update the diff renderer dependency `@pierre/diffs` from 1.6.2, the version in the last release (5.6.0), to 1.7.2, pinned to that exact version. The diff pane keeps the browser's own find (Cmd/Ctrl+F) and draws every line whole, long lines included, as before. Refreshing a pull request keeps your place in the diff, and a file or line you jump to while the refresh runs is shown when it ends. With a highlight worker that cannot start, the files are shown at once, uncoloured, instead of after a 15-second wait.

What looks or behaves differently:

- While you drag to select text in the diff, the + (comment) and chat buttons next to the line numbers are hidden; they come back when you move the pointer after letting go.
- A hidden gap of 1,000 lines or more reads with a thousands separator, for example "1,234 unmodified lines".
- A file of more than 5,000 lines is slower to show and, in split layout, to scroll: its first rows take a fifth to a quarter longer to appear at 6,000 lines, and up to nearly twice as long at 19,000 lines in split layout, and a scroll through it in split layout drops frames. In exchange, a file of up to 10,000 lines is now kept on the page whole (5,000 before).
