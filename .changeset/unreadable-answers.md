---
"@in-the-loop-labs/pair-review": patch
---

An analysis that failed, or failed in part, no longer looks like a clean review.

- An AI answer that can't be read no longer counts as an analysis that found nothing. The level or council reviewer shows as failed, the others keep their findings, and the analysis fails if none could be read.
- When a part of the analysis failed and the rest found nothing, the side panel says so instead of "No issues found". The headless output warns about it, with a new `incomplete` field in the `--json` document, and the MCP list of analysis runs has the same field.
- After a reload, the side panel says that the latest analysis failed instead of "No issues found". If the latest analysis failed or was canceled and an earlier one has findings, the page opens on those, and the history button is highlighted for a failed one.
