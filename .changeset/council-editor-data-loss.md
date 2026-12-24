---
"@in-the-loop-labs/pair-review": patch
---

Fix the council editor losing reviewers and edits. Saving a council keeps reviewers whose provider or model is unavailable (shown as "unavailable") and the reviewers of levels that are off. Picking another council asks before discarding unsaved changes, and saving asks before replacing changes made elsewhere. A second click on Analyze no longer starts a second run.
