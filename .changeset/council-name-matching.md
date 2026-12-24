---
"@in-the-loop-labs/pair-review": patch
---

Fix `--council` picking the wrong council. Names in non-Latin scripts, or made only of symbols, no longer match each other, and an exact name now wins over another council's id that starts with the same characters. Name-slugs now keep accented letters: `Café Review` is `café-review`, no longer `caf-review`.
