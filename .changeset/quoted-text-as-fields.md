---
"@in-the-loop-labs/pair-review": patch
---

When an AI response had unescaped quotes around a setting (`reads "codes", "file": "codes.json", but`), the setting could be read as a field of the finding, which cut its text short or dropped the finding. Such a response now counts as unreadable, so the usual fallback runs.
