---
"@in-the-loop-labs/pair-review": patch
---

An AI response with unescaped quotes around a setting (`reads "codes", "file": "codes.json", but`) no longer has the setting read as a field of the finding, which cut its text short or replaced its file path so that the finding was dropped. Such a response now counts as unreadable, so the usual fallback runs.
