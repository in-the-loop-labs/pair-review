---
"@in-the-loop-labs/pair-review": patch
---

Fix several small bugs of the diff pane, the chat panel and the review dialog:

- Context files now appear in the diff pane in the same order as in the file navigator. Before, a context file in a nested folder, one with a number in its name (`file3.js` between `file2.js` and `file10.js`) or one whose name starts with a capital letter could be drawn at another place in the pane than in the navigator. Names that sort as equal (`v1` and `v01`, `file1.js` and `file01.js`) now have one fixed order in both, so the files of two such folders are no longer mixed in the pane.
- A chat file link written as `./src/index.js` or `/src/index.js` now goes to `src/index.js`. Before, such a link to a changed file added a second copy of that file to the pane as a context file, and a link to another file stored it under the `./` path. A comment posted for `./src/index.js` (for example by an agent through the chat API) is now saved on `src/index.js`: before, it was drawn on a context copy of the file, listed as `./src/index.js`, and submitted to GitHub under a path GitHub does not know. New context files, including the ones added for such a comment, are stored under their repository-relative path, and context files a review already holds under a `./` path are shown as the file they name: one entry, not two.
- "Insert a suggestion" in an empty comment form now enables Save, so the suggestion can be saved without typing anything else.
- The review dialog no longer takes the focus back to the summary box a moment after it opens, when you have already moved it to a review type with the keyboard (a Space meant for the option was typed into the summary).
- The analysis dialog no longer takes the focus back to the instructions box once its providers have loaded, when you have already clicked or tabbed into the dialog, and closing it (or opening it again) while it loads no longer lets the earlier opening finish.
- After collapsing the last file at the end of the pane, the pane is no longer held at its end for up to 15 seconds in a browser that reports the end a fraction of a pixel short of it (a browser with fractional scroll positions; Chromium at 100% to 200% does not). In that case a scroll to the end also no longer keeps re-writing the position for two seconds.
