---
"@in-the-loop-labs/pair-review": patch
---

Fix the built-in Antigravity models failing with `invalid model selection ... is not recognized`. Antigravity renamed its display names (`Gemini 4 Neon (High)` is now `Gemini Neon (High)`), and pair-review passed those names to `agy --model`. It now passes the model ids (`gemini-4-neon-high`), which did not change.

Fix Antigravity reviews failing with `No input was received from standard input`. `agy` ignores standard input when it also gets `-p`, so the model never saw the review prompt. pair-review now sends everything on standard input, without `-p`. It also logs a warning when a prompt is over 182 KB, because `agy` can cut off the end of longer messages.

Gemini 3.8 Flash is now Enterprise only, so it leaves the picker. The Antigravity default changes from 3.8 Flash (High) to Hydrogen (High), which every plan can run, and Hydrogen (Low) is new. These ids are now aliases, so saved councils and configs keep running:

- `gemini-3.8-flash-high` and `gemini-3.5-flash-high` run `gemini-4-hydrogen-high`.
- `gemini-3.8-flash-medium` runs `gemini-4-hydrogen-medium`.
- `gemini-3.8-flash-low`, `gemini-3.8-flash`, `gemini-3.5-flash-low`, and `gemini-3.5-flash` run `gemini-4-hydrogen-low`.

If you pay per token, Hydrogen costs $1.50/$7.50 per 1M input/output tokens. 3.8 Flash costs $0.75/$3.75 through December 31, 2026, and the same as Hydrogen after that.

A `disabled_models` entry naming one of these ids no longer hides anything and logs a warning. A `providers.antigravity.models` entry keyed by one of them now overrides the Hydrogen model it points to. If your config also has an entry for that Hydrogen model, the Hydrogen entry is used, and the other is ignored with a warning. This applies to every built-in provider: two `models` entries for the same model no longer list it twice. Providers you define with `type` keep every entry they list.

Enterprise users who want 3.8 Flash itself can define a custom model under `providers.antigravity.models`, with an `id` that is not one of the ids above. `tier` is required:

```json
{
  "id": "agy-3.8-flash-high",
  "cli_model": "gemini-3.8-flash-high",
  "tier": "thorough"
}
```
