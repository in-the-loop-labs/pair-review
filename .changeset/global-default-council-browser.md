---
"@in-the-loop-labs/pair-review": patch
---

Use the global default council in the browser too. A default council from Settings or a config file was ignored by `--ai` runs in the browser and by the analysis dialogs, which used a single model instead. A repository's own default council, and `--provider` or `--model`, still win.
