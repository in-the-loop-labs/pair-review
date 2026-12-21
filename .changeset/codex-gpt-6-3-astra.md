---
"@in-the-loop-labs/pair-review": patch
---

Add GPT-6.3 Astra (`gpt-6.3-astra-high`, `gpt-6.3-astra-xhigh`) as explicit thorough choices in the Codex provider. They require Codex CLI 0.177.3 or later, and Enterprise access depends on workspace administrator controls. GPT-6.2 Astra is relabeled as the previous generation. GPT-5.6 Sol High stays the recommended default.

The Codex picker now keeps the latest two generations of each model line. GPT-6 Sol and GPT-6 Astra leave the picker, and their ids stay as aliases, so saved councils and configs keep working:

- `gpt-6-sol-high`/`-xhigh` now run GPT-6.1 Sol. The Codex CLI floor is unchanged; Enterprise and Edu administrators must enable GPT-6.1 Sol.
- `gpt-6-astra-high`/`-xhigh` now run GPT-6.2 Astra, which needs Codex CLI 0.170.0 or later and Enterprise and Edu administrator enablement.

To keep running GPT-6 Sol or Astra itself, name the raw model id (`gpt-6-sol`, `gpt-6-astra`).
