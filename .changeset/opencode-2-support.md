---
"@in-the-loop-labs/pair-review": minor
---

The OpenCode provider now works with OpenCode 2 as well as OpenCode 1. It reads `opencode --version` and builds the `opencode run` arguments for that version. On OpenCode 2 the reasoning effort goes in the model string (`provider/model#high`), and a configured `--variant high` is moved there; on OpenCode 1 a `#high` model id is sent as `--variant high`. OpenCode 2 runs also get `--standalone` (a private server that sees the provider's `env`) and `--archived` (keeps review sessions out of the session list), unless `extra_args` already chooses a server. When OpenCode 2 exits with an error, the error message it prints on stdout is now included in the failure. OpenCode (ACP) chat now sets its model on OpenCode 2, whose `opencode acp` has no `session/set_model`: when an agent answers that method with "Method not found", the model is set through the session's model config option instead.
