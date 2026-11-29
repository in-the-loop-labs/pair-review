---
"@in-the-loop-labs/pair-review": patch
---

Update the diff renderer dependency `@pierre/diffs` from 1.6.2, the version in the last release (5.6.0), to 1.7.2, pinned to that exact version. The diff pane keeps the browser's own find (Cmd/Ctrl+F) and draws every line whole, long lines included, as before. Refreshing a pull request keeps your place in the diff, and a file or line you jump to while the refresh runs is shown when it ends. With a highlight worker that cannot start, the files are shown at once, uncoloured, instead of after a 15-second wait.

What looks or behaves differently:

- While you drag to select text in the diff, the + (comment) and chat buttons next to the line numbers are hidden; they come back when you move the pointer after letting go.
- A hidden gap of 1,000 lines or more reads with a thousands separator, for example "1,234 unmodified lines".
- A file of more than 5,000 lines (counting deleted lines too in unified layout) takes a little longer to show: its first rows appear about a tenth later at 6,000 lines in unified layout and about a fifth later in split layout, and about a third later at 19,000 lines in split layout. Scrolling it is as smooth as before, and a jump to its middle is as fast or faster.
- In a file of more than 6,668 lines, fewer of its lines are on the page at a time than before, so the browser's find (Cmd/Ctrl+F) and a text selection reach fewer of them: in its middle about two thirds as many as before, and at its end sometimes only about a third (at the end of a 10,003-line file, 3,335 lines are on the page where there were 10,000). In such a long file that shows only part of its lines (a context file with a few ranges, or a changed file whose hidden lines you expanded) and shows between 3,335 and 6,668 of them, once you scroll past the first 3,334 lines shown only the lines after them are on the page. Shorter files that show all their lines, up to 6,668 lines counted as above, are now kept on the page whole (5,000 before).
