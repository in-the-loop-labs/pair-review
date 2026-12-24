---
"@in-the-loop-labs/pair-review": patch
---

Keep one record per GitHub review, and fix how drafts and failed submissions are tracked:

- Overlapping page loads could store one GitHub draft twice. A database migration merges existing duplicates and keeps their posting history.
- A draft that could not be looked up on GitHub (a rate limit, an outage) stays a draft and is checked again later. It could be recorded as dismissed when a newer draft existed.
- A draft check that finishes after you submit no longer turns the submitted review back into a draft.
- Submitting the same review twice at once, for example from two tabs, no longer posts the comments twice. The second submit is refused.
