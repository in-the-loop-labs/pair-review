---
"@in-the-loop-labs/pair-review": patch
---

Set the timeout of each AI call of a single-model analysis (each level and the consolidation) with the new `level_timeout_ms` setting, in milliseconds up to a day: in config, in the AI Defaults section of the settings page, or with the `PAIR_REVIEW_LEVEL_TIMEOUT_MS` environment variable. Until now these calls always got the provider's own timeout (15 minutes for Pi and OMP, 10 for the other built-in providers), so a slow headless run had no way to give a level longer. `0`, the default, keeps the provider's timeout. An in-app setting outranks the environment variable, which outranks the config files, and the value applies on the next start. Council reviewers and consolidations keep the timeouts set in the council, and executable providers keep their own.
