---
"@in-the-loop-labs/pair-review": patch
---

Add Claude Opus 5.6 (`opus-5.6-xhigh`, `-high`, `-medium`, `-low`) and Sonnet 5.6 (`sonnet-5.6-xhigh`, `-high`) to the Claude provider. They require Claude Code 2.1.354 or later, and Enterprise administrators must enable them. Opus 5.6 also requires 30-day data retention unless your organization is eligible for zero data retention.

The bare `opus` alias now runs Opus 5.6 High, so configs, councils, and `--model opus` naming it move to Opus 5.6 and its requirements. That includes a config file first created before Opus 5.5 became the default, which saved `"default_model": "opus"`. If you can't run Opus 5.6 yet, name `opus-5.5-high` instead. The recommended default is unchanged: Opus 5.5 High.

The Claude picker now keeps the latest two versions of each model line. These ids leave the picker and stay as aliases, so saved councils, configs, and the chat model remembered in your browser keep working:

- `opus-5-xhigh`/`-high` now run Opus 5.5 XHigh/High.
- `sonnet-5-xhigh`/`-high` now run Sonnet 5.5 XHigh/High.
- `sonnet-4.6` now runs Sonnet 5.5 High.
- `fable-5-xhigh`/`-high` now run Fable 5.1 XHigh/High.

A `disabled_models` entry naming one of these ids no longer hides anything and logs a warning. A `providers.claude.models` entry keyed by one of them now overrides the newer model it points to, which can be the default, and also logs a warning.

To keep running an old model itself, define it under `providers.claude.models` with its raw CLI model id as the `id`. To use another `id`, one that is not a retired id above, set `cli_model` to the raw id. A model defined this way inherits nothing from the built-in ones, so set its effort and thinking too:

```json
{
  "id": "claude-fable-5",
  "tier": "thorough",
  "env": { "CLAUDE_CODE_EFFORT_LEVEL": "high" },
  "extra_args": ["--thinking", "adaptive"]
}
```
