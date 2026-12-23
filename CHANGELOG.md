# Changelog

## 5.6.5

### Patch Changes

- 3d67569: Fix the built-in Antigravity models failing with `invalid model selection ... is not recognized`. Antigravity renamed its display names (`Gemini 4 Neon (High)` is now `Gemini Neon (High)`), and pair-review passed those names to `agy --model`. It now passes the model ids (`gemini-4-neon-high`), which did not change.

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

- 49d7d65: Add Claude Opus 5.6 (`opus-5.6-xhigh`, `-high`, `-medium`, `-low`) and Sonnet 5.6 (`sonnet-5.6-xhigh`, `-high`) to the Claude provider. They require Claude Code 2.1.354 or later, and Enterprise administrators must enable them. Opus 5.6 also requires 30-day data retention unless your organization is eligible for zero data retention.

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

- 7abfd3c: Add GPT-6.3 Astra (`gpt-6.3-astra-high`, `gpt-6.3-astra-xhigh`) as explicit thorough choices in the Codex provider. They require Codex CLI 0.177.3 or later, and Enterprise access depends on workspace administrator controls. GPT-6.2 Astra is relabeled as the previous generation. GPT-5.6 Sol High stays the recommended default.

  The Codex picker now keeps the latest two generations of each model line. GPT-6 Sol and GPT-6 Astra leave the picker, and their ids stay as aliases, so saved councils and configs keep working:

  - `gpt-6-sol-high`/`-xhigh` now run GPT-6.1 Sol. The Codex CLI floor is unchanged; Enterprise and Edu administrators must enable GPT-6.1 Sol.
  - `gpt-6-astra-high`/`-xhigh` now run GPT-6.2 Astra, which needs Codex CLI 0.170.0 or later and Enterprise and Edu administrator enablement.

  To keep running GPT-6 Sol or Astra itself, name the raw model id (`gpt-6-sol`, `gpt-6-astra`).

- e5c5fc3: Fix the council progress window losing track of a reviewer whose saved model is an alias, such as `opus` or a retired id. That reviewer showed no live status and, if it failed, could be shown as complete. The analysis itself was not affected.

## 5.6.4

### Patch Changes

- edc7186: Add a per-repository `api_headers` setting for alternate Git hosts: an object of extra HTTP headers that pair-review sends on every API request to the repo's `api_host`. A configured header replaces any value pair-review would send under the same name; `Authorization` cannot be set. Entries with an invalid header name or a value that is not printable ASCII are dropped with a warning when the config loads. A dual-host repo's github.com requests do not get these headers.

## 5.6.3

### Patch Changes

- 97b2344: The server now listens on `127.0.0.1` by default instead of every network interface, so other machines can no longer connect to it. Set the new `host` config key, or the `PAIR_REVIEW_HOST` environment variable, to listen on another address (for example `0.0.0.0` to listen on every interface); it shows read-only on the settings page and applies on the next start. The server also rejects, with `403`, any HTTP request or WebSocket connection whose `Host` header names anything but `localhost`, `127.0.0.1`, `[::1]` or the configured `host`, so a web page cannot reach it through DNS rebinding, and it accepts a WebSocket connection from a browser page only when the page is pair-review's own (its `Origin` matches the `Host` header). To reach pair-review from other machines as before, set `host` to `0.0.0.0` (or `::`): with a wildcard `host` the server also accepts any IP address in `Host`, so LAN access by IP works and pair-review's own `localhost` clients keep working. To reach it by a LAN hostname, set `host` to that name. Neither change adds authentication: any program on the same machine can still call the API, and with a non-loopback `host` so can any machine that reaches it.
- 91bec54: The WebSocket `Origin` check now accepts pair-review's own page when it is served through a local HTTPS reverse proxy: an `https://` `Origin` with the same host and port as the `Host` header is accepted when the proxy sends `X-Forwarded-Proto: https`. Without that header the check still accepts only an `http://` `Origin`, and the `Host` check is unchanged.

## 5.6.2

### Patch Changes

- 612abab: Review setup now checks that git can read the history of the PR's base commit, not just that the commit is present. A fetch that stopped part-way can leave the base commit on disk without its parents; setup then went on, and a checkout script's `git merge-base` failed with "Could not read <sha>" on every retry. Now setup runs `git merge-base` on the base and `<remote>/<base branch>`. Only when that fails (the base's history is incomplete, or the base is absent), or `<remote>/<base branch>` does not exist locally, does setup fetch the base branch, then the base SHA, and it fails with git's own error if git still cannot read the base's history. A base whose history git reads is used as it is, even when the local `<remote>/<base branch>` is behind it or the branch was force-pushed, so no fetch is added in that case. This also applies to a pool worktree switch, which before never fetched the base branch.

## 5.6.1

### Patch Changes

- ae4eabb: Set the timeout of each AI call of a single-model analysis (each level and the consolidation) with the new `level_timeout_ms` setting, in milliseconds up to a day: in config, in the AI Defaults section of the settings page, or with the `PAIR_REVIEW_LEVEL_TIMEOUT_MS` environment variable. Until now these calls always got the provider's own timeout (15 minutes for Pi and OMP, 10 for the other built-in providers), so a slow headless run had no way to give a level longer. `0`, the default, keeps the provider's timeout. An in-app setting outranks the environment variable, which outranks the config files, and the value applies on the next start. Council reviewers and consolidations keep the timeouts set in the council, and executable providers keep their own.
- 4f1b787: The OpenCode provider now works with OpenCode 2 as well as OpenCode 1. It reads `opencode --version` and builds the `opencode run` arguments for that version. On OpenCode 2 the reasoning effort goes in the model string (`provider/model#high`), and a configured `--variant high` is moved there; on OpenCode 1 a `#high` model id is sent as `--variant high`. OpenCode 2 runs also get `--standalone` (a private server that sees the provider's `env`) and `--archived` (keeps review sessions out of the session list), unless `extra_args` already chooses a server. When OpenCode 2 exits with an error, the error message it prints on stdout is now included in the failure. OpenCode (ACP) chat now sets its model on OpenCode 2, whose `opencode acp` has no `session/set_model`: when an agent answers that method with "Method not found", the model is set through the session's model config option instead. OpenCode chat sends a `provider/model#variant` model id as `provider/model/variant`, the form `opencode acp` takes.

## 5.6.0

### Minor Changes

- 840c0e7: Add Antigravity as a chat provider. The new `antigravity-acp` chat provider runs `agy acp` (requires agy 1.5 or later) and can read files, run commands, and resume conversations like the other ACP chat providers. Its model picker borrows the Antigravity analysis catalog, so the same Gemini models (and any `providers.antigravity.models` you configure) are available in chat. Override the command or arguments under `chat_providers.antigravity-acp`.

## 5.5.0

### Minor Changes

- 63d8ffc: Show the file navigator as a nested folder tree. Folders that only contain a single subfolder are collapsed into one row (e.g. `src/js/utils`), so shared path prefixes are shown once instead of being repeated on every directory group.
- 2b705c0: Sort and filter AI suggestions by severity in the Review panel. The filter menu now has a "Sort AI suggestions" choice (file order or severity, most severe first) and "Show in panel" checkboxes for Critical, Medium, Minor and no-severity suggestions. The filter only affects the panel; inline suggestions in the diff still show. The sort is remembered across reviews, the hidden severities are saved per review, and a notice at the end of the list counts the suggestions hidden from it. The menu now scrolls when it would not fit below its button.

### Patch Changes

- 14719ce: Polish the Review panel's severity sort and filter. The funnel dot now shows only when a review hides severities, not for the browser-wide sort. Changing the sort or the hidden severities in one tab no longer overwrites the other setting saved by another tab. Keyboard focus enters the filter menu on the checked sort option. A provider's "major" severity now counts as Medium.

## 5.4.4

### Patch Changes

- 04a2fe2: Add Gemini 4 Neon to the Antigravity provider: `gemini-4-neon-xhigh` and `gemini-4-neon-high` (thorough; bare `gemini-4-neon` is an alias of High) and `gemini-4-neon-medium` (balanced). Neon needs a paid Google AI Pro, Ultra, or Gemini Enterprise plan or a paid API key, so Gemini 3.8 Flash stays the default and still leads every tier.
- 02e2d23: Fix unstyled toast notifications on the dashboard, and settings-page toasts that never became visible. Toast styles now live in a shared stylesheet loaded by every page that shows them.
- 7d0696d: Add a close button to toast notifications so they can be dismissed without waiting for the timer

## 5.4.3

### Patch Changes

- 1d7e2ba: Stop Anthropic models from refusing review prompts with `Refusal (reasoning_extraction)`: the `reasoning` field now asks for concise code evidence and impact instead of step-by-step reasoning. Pi and OMP analysis failures now show the model error message from the CLI output, not only stderr.
- cc4db32: Add GPT-6.2 Sol (`gpt-6.2-sol-high`, `gpt-6.2-sol-xhigh`) and GPT-6.2 Astra (`gpt-6.2-astra-high`, `gpt-6.2-astra-xhigh`) as explicit thorough choices in the Codex provider. They require Codex CLI 0.170.0 or later, and Enterprise and Edu administrators must enable them during rollout. GPT-5.6 Sol High stays the recommended default.
- 1f53d41: Closing the analysis progress modal with the close button, Escape, or a backdrop click no longer leaves the Analyze button stuck on "Analyzing..." after the analysis finishes. Closing the modal now behaves like "Run in Background": progress keeps updating, the button completes, and reopening the modal shows the current state instead of every level still running.
- 1349fbc: Collapsing a file from its stuck header, by checking "Viewed" or clicking the chevron, keeps the collapsed header where it was stuck, with the next file directly below it, instead of leaving the view at an unrelated spot further down the diff.
- 18d66a5: Pi and OMP analysis now fails with the model error when the CLI exits successfully but the run ended on a model error, instead of running an extra LLM extraction call and reporting a generic parse error. A model error that the CLI later retried successfully is no longer reported for an unrelated failure.

## 5.4.2

### Patch Changes

- 7a8f7d4: Add Gemini 4 Hydrogen to the Antigravity provider (XHigh and High in the thorough tier, Medium in the balanced tier), and fix Gemini 4 Argon, which current agy releases rejected as "not recognized". Argon is now `gemini-4-argon-high` and runs at High effort; the old `gemini-4-argon` id still works as an alias. Argon's description now reflects that it is available on paid Google AI Pro plans as well as Ultra and Enterprise. Gemini 3.8 Flash (High) remains the default.
- fc39b51: The home page now focuses the PR URL input on load (or the directory path input when the Local Reviews tab is restored), so you can paste and press Enter without clicking the field first. Focus is left alone if you have already clicked into something else while the page loads. The help modal now takes focus when it opens and returns it to where it was when it closes, so first-time users no longer type into the input hidden behind it.
- 7a8f7d4: Add Claude Fable 5.2, Sonnet 5.5, and Haiku 5.5 models

  - Fable 5.2 (`fable-5.2-xhigh`, `fable-5.2-high`) joins the thorough tier. The bare
    `fable` alias now resolves to Fable 5.2 High (was Fable 5.1 XHigh), so any config,
    council, `--model`, or saved default that names `fable` moves to the new generation
    at High effort. To keep the previous behavior, name `fable-5.1-xhigh` explicitly, or
    `fable-5.2-xhigh` for the new generation at XHigh.
  - The bare `opus` alias now resolves to Opus 5.5 High (was Opus 5.5 XHigh), the same
    effort as the default. Configs and councils that name `opus` now run at High effort;
    name `opus-5.5-xhigh` explicitly to keep XHigh. Fable 5.2 costs less
    than Fable 5.1 ($8/$40 vs $10/$50 per million tokens) but twice Opus 5.5, so the
    default stays `opus-5.5-high`.
  - Sonnet 5.5 (`sonnet-5.5-xhigh`, `sonnet-5.5-high`) leads the balanced tier, at the
    same price as Sonnet 5. Sonnet 5 stays available by its explicit ids.
  - Haiku 5.5 (`haiku-5.5-medium`) leads the fast tier, so JSON extraction and hunk
    summaries now run on Haiku 5.5 unless `summaries.model` names another model. It is
    about a tenth of Haiku 4.5's per-token price for prompts up to 100K tokens. `haiku` stays
    pinned to Haiku 4.5.

  Requires a Claude Code CLI that recognizes the new model IDs (v2.1.321 or later for
  Fable 5.2). Use a per-model `cli_model` override if you need a different ID.

- 7a8f7d4: Add GPT-6.1 Terra XHigh as an explicit balanced choice in the Codex provider, and remove GPT-5.5 High and XHigh, which Codex retired for ChatGPT sign-in on 2026-10-14. Saved configs that name `gpt-5.5-high` or `gpt-5.5-xhigh` now fail with Codex's unknown-model error instead of silently running another model; API-key users can still name `gpt-5.5` directly. GPT-5.6 Sol High stays the recommended default while GPT-6.1 access rolls out.
- 7a8f7d4: Refresh GitHub Copilot built-in models: Claude 5.5 and GPT-5.6

  - New built-ins: `claude-haiku-5.5` and `gpt-5.6-luna` (fast), `claude-sonnet-5.5`
    (new default) and `gpt-5.6-terra` (balanced), `claude-opus-5.5` and `gpt-5.6-sol`
    (thorough). JSON extraction and hunk summaries now run on Claude Haiku 5.5.
  - Removed retired ids: `claude-sonnet-4.6`, `claude-opus-4.5`, `claude-opus-4.6`,
    `claude-opus-4.6-fast`, `gpt-5.4`, `gpt-5.4-mini`, and `claude-haiku-4.6`.
    `gpt-5.3-codex` is no longer a built-in either. None of these ids is aliased to a
    new model. Copilot still accepts any model id it supports through `--model` or
    `providers.copilot.models`.
  - The new ids need a recent Copilot CLI. Run `copilot update` if a model is rejected.

- 7a8f7d4: Refresh Cursor Agent built-in models around Composer 2.5

  - `composer-2.5` is the new default (balanced) and `composer-2.5-fast` the fast-tier
    model used for JSON extraction and hunk summaries. `gpt-5.3-codex-high` stays
    the thorough-tier model.
  - `composer-2` is now an alias of `composer-2.5`: same model line and same price.
  - Removed superseded ids: `composer-1.5` (the previous default), `composer-2-fast`,
    `gpt-5.3-codex-fast`, `gpt-5.3-codex-xhigh`, `gpt-5.4-high`, `gpt-5.4-medium`,
    `sonnet-4.5-thinking`, `sonnet-4.6-thinking`, `opus-4.5-thinking`,
    `opus-4.6-thinking`, `gemini-3-flash`, and `gemini-3.1-pro`. Any model your Cursor
    account enables can still be named through `--model` or
    `providers.cursor-agent.models` (see `cursor-agent --list-models`).

## 5.4.1

### Patch Changes

- 9e36e8f: Speed up file content loading on large PRs: the file-content endpoints now cache each PR's per-file diff blob info instead of re-parsing the whole stored diff on every request
- 1a23763: Copilot, Cursor Agent and OpenCode now pass provider and per-model `env` config to the LLM JSON-extraction fallback, matching analysis runs and the other providers.
- 300a0e4: Syntax-highlight ERB, Scala and Dockerfile lines in context files and legacy diff rendering by loading their Highlight.js grammars, and drop the `.sass` and `.vim` mappings that never highlighted. Lines in a language whose grammar isn't loaded now fall back to plain text without a console warning per line.
- 7e7ddef: Stop the help modal popping up after deleting the last PR review on the home page. It now appears only on the initial page load for users with no reviews yet; emptying the list shows the empty-state message instead.
- 9e94946: A pair-review process starting up, or going idle, no longer frees or reassigns a pool worktree that another running pair-review process is preparing or using for a different PR.
- 1f826d0: Recover AI responses whose JSON contains an unescaped `"` inside a string value (e.g. a description that quotes a word without escaping it). Previously one such quote made every JSON extraction strategy fail, so a whole consolidation response could be discarded; extraction now escapes the offending quotes at the offsets the JSON parser reports and retries.
- 49f245f: Fix reopening refreshed PR reviews after their worktree has been removed. Preserve PR metadata during refresh and recover missing branch and title fields from stored columns when restoring older reviews.

## 5.4.0

### Minor Changes

- 303bccb: Replace the comment panel's eye toggle with a filter menu: a funnel button opens labeled "Show dismissed" and "Show posted" options, with a dot when either differs from its default. "Show posted" overrides "Hide comments after posting" for the current review only. When filters hide user comments, a line at the end of the list says how many (e.g. "3 posted · 2 dismissed hidden") with a Show button that reveals them.
- efa4492: Record each comment posted to GitHub separately from its active or dismissed lifecycle. Restoring a dismissed posted comment no longer queues it for another submission, and Clear All keeps posted comments. Posted indicators link to the GitHub comment (or review), and drafts submitted or discarded directly on GitHub reconcile on reload.

  Existing posted comments are backfilled with approximate review links. Comments dismissed before this upgrade cannot be backfilled because their old posted status was already lost. Review history browsing and explicit re-posting are coming separately.

- 6739f4c: Browse review history as a list of submissions, then open one to read its summary and posted comments. Use Back or Escape to return to the list while keeping your place.
- d75127e: Editing a posted comment can now update the existing GitHub comment in place, including comments in pending draft reviews. Missing comment identities are recovered only by an exact match; failed updates never create duplicate comments. The submit dialog can also update edited comments after submission. A PR-only review history shows original sent text and subsequent edits.

  Discarded drafts remain non-pending until authoritative deletion provenance is available. Dismissing a posted comment remains local-only.

### Patch Changes

- 86d5460: Make `pnpm-lock.yaml` the only lock file. The generated npm `package-lock.json` (and `scripts/generate-package-lock.sh`) is gone: packagers should build from `pnpm-lock.yaml`, which is what CI tests. Also bump `@pierre/diffs` to `^1.6.2` (with `@pierre/theming` 1.0.2), so the tested diff renderer matches what users install, and keep inline comment and suggestion cards in place when 1.6 re-renders a file (clicking a finding whose range reaches outside the visible hunk now scrolls to its card again).
- 2ff0ec8: Show pending comment counts and edited-comment updates below the review summary, and render review history comments with normal card spacing and code suggestion styling.

## 5.3.7

### Patch Changes

- d6173cd: Submitting a review or saving a draft now tells other open tabs on the same review to reload their comments, so they stop counting the posted comments as pending. Comment reloads triggered from outside the tab (another tab, the chat agent, a hidden tab becoming visible) keep dismissed comments in the panel when "show dismissed" is on.
- 374c9e7: Stop duplicate review comments on GitHub when a submit request fails after GitHub may already have added the comments (a timeout, dropped connection or server error). Pair-review now re-sends a batch of comments only when GitHub cannot have applied it, such as a refused connection or an error GitHub returned before running the request.
- dfab0fa: Mark comments saved to a draft review as posted once that review is submitted, so "Hide comments after posting" hides them too. Let Request Changes go through when the pending draft holds the only comments. Hidden posted comments no longer leave minimize-mode pills, file-header indicators or empty file-comment strips behind. A comment saved while comments are reloading no longer disappears from the diff.
- a4dcf01: Count only pending comments in the review button and submit dialog, and mark posted comments with a small indicator. Add an optional preference to hide comments after posting.

## 5.3.6

### Patch Changes

- 8ea8e9f: Shut down chat agent processes after 10 idle minutes (configurable via `chat.idle_timeout_minutes`, `0` disables) so closed browser tabs no longer leave agents running; the conversation resumes transparently on the next message.
- c786b3f: Add a `pending_review_comments_batch` option for alt-host repositories whose pending-review comments endpoint accepts one comment per request. Setting it to `false` sends each comment in its own request instead of a single `{ "comments": [...] }` batch, which such hosts reject. A comment the host rejects with a 400 or 422 fails on its own; any other error stops the submission and reports the remaining comments as skipped. Batch requests remain the default.

  `pending_review_comments_endpoint` (and the new option) no longer fail startup validation on an alt-host that leaves `pending_review_comments` at its default `"host"` mode.

## 5.3.5

### Patch Changes

- 7ebd8ef: Add Muse Wonder and Muse Wonder Full models to the Muse provider (thorough tier, high and max reasoning effort). Wonder Full requires a Muse Code Power Usage or Maximum Usage subscription. Every Wonder entry runs with contributor mode off.
- d8f7b3b: Update the Antigravity (`agy`) provider's built-in models to match agy 1.3.5: add Gemini 4 Argon (thorough tier; Google AI Ultra and eligible Gemini Enterprise plans only) and Gemini 3.8 Flash (Medium) as the balanced tier, and remove the retired Gemini 3.1 Pro (High/Low) models, which agy no longer offers. Gemini 3.8 Flash (High) remains the default.

  Switching providers in the analysis dialog or repository settings now keeps the new provider's default model when it is in the same tier as the previous selection, instead of taking that tier's first model, which could be one your plan cannot run.

  Cursor's default model is now Composer 1.5 (previously Claude 4.6 Sonnet (Thinking)).

- e37f228: Fix diffs with removed lines starting with `--` or added lines starting with `++` (such as SQL or Lua comments)

  - These lines no longer shift the line numbers after them. Comments on the file are submitted to GitHub as inline comments on the right line, and the annotated diff the AI reads has the right line numbers.
  - Added and deleted line counts now include these lines.
  - A hunk is no longer skipped when the function name shown in its `@@` header contains a carriage return. Its lines are counted and numbered.

- c9e0405: Fix several small review issues. File-level AI suggestion cards from a previous analysis run or level no longer linger when the new results have no file-level findings, reloading user comments leaves the current AI cards in place, and the card of a deleted or dismissed last file-level comment is removed. Starting a new analysis now clears the previous run's file-level AI cards and the suggestion navigator list along with the inline suggestions, in Local mode as well as PR mode. When suggestions are reloaded several times in quick succession, the latest list is the one shown. The suggestion navigator keeps its selection when suggestions refresh (for example after adopting or dismissing one), and shows an error when a finding cannot be shown in the diff instead of doing nothing, but not while suggestions are being reloaded. Headless `--ai-draft` / `--ai-review` submissions now map findings the same way as submitting from the web UI: findings on deleted lines go to the LEFT side of the diff instead of always RIGHT, multi-line findings are posted as ranges, file-level findings are posted as file comments instead of being dropped, and a finding on a line outside the diff hunks is posted as a file comment with a "(Ref Line N)" prefix instead of failing the submission. Headless submissions to a GitHub-compatible alternate host now send the PR head commit with each inline comment, as the web UI does, so the host no longer rejects them with a "commit_id missing" error. A multi-line comment whose ends fall in different diff hunks, or whose lines are given in reverse order, no longer makes GitHub reject the whole review: a reversed range is put in order, and a range that cannot be one thread is posted on its first line, or as a file comment with a "(Ref Lines N-M)" prefix when that line is outside the diff. Multi-line comments on deleted lines now start on the LEFT side instead of GitHub's default RIGHT.
- 154ebdd: Handle non-ASCII and quoted file paths. Files with accented, CJK or emoji names, and files whose names contain quotes or backslashes, now show their real names in the file list and diff, keep their patches, and anchor comments and AI suggestions in both PR and Local reviews, including inline comments submitted to GitHub. Inline comments on files whose names contain a space are no longer turned into file-level comments when the review is submitted. Sparse-checkout directories with non-ASCII names are recognized, so they are no longer re-added on every PR setup or shown escaped to the AI. The code-critic plugin's annotated diff names these files the same way. Renamed files are recorded as renames even when the old and new paths share nothing, and a file literally named like a rename (`a => b.md`) is no longer mistaken for one. Refresh an existing review to respell paths it cached before this fix.
- 0e99d77: Fix the Review, Chat and file navigator panels being unreachable on slim screens

  - Below 900px (1200px for the file navigator) the panels were hidden, but their toolbar
    toggles stayed visible and did nothing. The panels now open as drawers over the diff,
    just below the toolbar, so the toggles keep working and the diff keeps its full width.
  - Wider than 900px, Review and Chat also float over the diff instead of sitting beside it
    when that would leave the diff too narrow to read (for example both panels at ~950px).
  - On very narrow screens, Review and Chat open together stack one above the other instead
    of squeezing side by side, and the layout picker only offers the stacked layouts. Your
    chosen layout is kept and comes back when the window is wide enough.
  - The file navigator drawer closes when you pick a file and doesn't change whether the
    navigator is collapsed on wider screens.
  - With the file navigator collapsed, the Review and Chat panels can now be resized wider.
    The size limit no longer reserves room for the hidden navigator.
  - The toolbar no longer overlaps the guided-tour bar when the bar's text wraps on narrow
    screens.
  - At 768px and narrower the page no longer runs 16px past the bottom of the window, which
    cut off the bottom of the diff and of the panels, including the Chat input.

- 49f18d7: Keep long file paths and AI suggestion titles on one line in narrow panes

  - Long file paths in diff headers no longer wrap onto several lines. They truncate from the front, GitHub-style ("…/deep/folder/file.js"), so the file name stays visible.
  - AI suggestion titles truncate at the end, and shrink before the badges next to them. The "AI Suggestion" badge is no longer clipped and "Nice Work" no longer wraps while the title still has room.
  - Hovering truncated text shows the full text in the browser's tooltip. Text that fits gets no tooltip of its own, so a collapsed suggestion still shows its "Dismissed" or "Adopted" tooltip.

## 5.3.4

### Patch Changes

- 895d7f0: Add GPT-6.1 Sol High and XHigh as explicit choices in the Codex provider for reviews and chat. Keep GPT-5.6 Sol High as the recommended default during rollout, and update model descriptions and badges to reflect the current CLI catalog and workspace access requirements.

## 5.3.3

### Patch Changes

- 3a25c85: Fix OMP chat going silent mid-reply until the page is refreshed

  - OMP sends a non-terminal `agent_end` when it pauses for a background job, a queued advisor
    steer, or a compaction/retry continuation, and then picks the turn back up on its own. Chat
    treated that pause as the end of the reply. It saved a partial answer, closed the bubble,
    and dropped the rest of the reply. The input also stopped taking messages. Chat now waits
    for the terminal `agent_end` and saves the whole reply as one message.
  - A message sent while OMP is paused (for example from a page reloaded mid-reply) is now
    rejected with an explanation, and its text goes back into the input. Before, it started a
    new turn and the paused reply was lost. The chat then shows the reply in progress with a
    Stop button, and the full reply once it finishes. Clicking Stop during a pause ends the
    reply and saves what OMP wrote so far. That text is also saved if OMP exits, or the chat
    tab or server is closed, during a pause.
  - Output from a turn the agent starts on its own, such as an OMP advisor waking it after a
    reply finished, now opens a new chat bubble instead of disappearing. Output still in
    flight after you click Stop is dropped as before. Opening that bubble no longer scrolls
    you to the bottom if you scrolled up.
  - A reply that was already under way when the page loaded now shows in full once it
    finishes, below the loaded history, instead of only the part streamed after the load, or
    nothing at all when none of it streamed to the page.
  - OMP `notice` events are now logged at their level (warnings and errors show in the server
    log). OMP status-line events such as `advisor_yielded` are no longer logged as
    "Unhandled event type".

- 02fc02d: Add Opus 5.5 Medium (balanced tier) and Opus 5.5 Low (fast tier) to the Claude provider, and drop the Opus 4.x models. Saved configs that name an Opus 4.x id (e.g. `opus-4.8-xhigh`, `opus-4.6-high`, `opus-4.6-1m`) now resolve to the Opus 5.5 model at the matching effort.

  `disabled_models` now matches canonical model ids only. An alias entry (such as `opus`, `fable`, or a retired id like `opus-4.7-high`) is ignored with a warning instead of hiding the model it points to, so a list that hid an old Opus 4.x model no longer hides the Opus 5.5 model that inherited its id. If you disabled a model by alias, list its canonical id instead (e.g. `opus-5.5-xhigh` rather than `opus`).

## 5.3.2

### Patch Changes

- fdb92ad: Add Claude Opus 5.5 models (`opus-5.5-xhigh`, `opus-5.5-high`) and make `opus-5.5-high` the default for new installs

  The bare `opus` alias now resolves to Opus 5.5 XHigh (was Opus 4.8 XHigh), and `fable`
  resolves to Fable 5.1 XHigh (was Fable 5 XHigh). Any config, council, `--model`, or
  `disabled_models` entry that names an alias follows it. That includes the stock
  `"default_model": "opus"` that earlier versions wrote to `~/.pair-review/config.json`.
  To stay on the previous generation, name `opus-4.8-xhigh` or `fable-5-xhigh` explicitly.

  Requires a Claude Code CLI that recognizes `claude-opus-5-5`. Use a per-model
  `cli_model` override if you need a different ID.

- fdb92ad: Add GPT-6 Sol and GPT-6 Luna models to the Codex provider and replace the retired `gpt-5.4-mini`

  - GPT-6 Sol (`gpt-6-sol-high`, `gpt-6-sol-xhigh`) and GPT-6 Luna (`gpt-6-luna-max`,
    `gpt-6-luna-low`) can now be picked. OpenAI is still rolling out GPT-6 access, and
    Enterprise workspace admins must enable it, so these entries are opt-in.
  - The Codex default stays `gpt-5.6-sol-high` so default analyses keep working for
    accounts without GPT-6 access.
  - JSON extraction and hunk summaries now run on `gpt-5.6-luna-low` instead of
    `gpt-5.4-mini`. OpenAI retired `gpt-5.4-mini` for ChatGPT sign-in on 2026-08-31,
    and Codex has rejected it with a 400 since then, so extraction failed for ChatGPT
    users.
  - `gpt-5.4-mini` is removed with no alias. API-key users can still name it directly
    (`--model gpt-5.4-mini`) or add it under `providers.codex.models`.
  - The GPT-5.5 entries remain for now; OpenAI retires GPT-5.5 from Codex on 2026-10-14.

- fdb92ad: Guided tours now use the tour provider's default model instead of its fast-tier model

  A tour is an agentic walk through the codebase, so the fast tier was a poor fit.
  When neither `tours.model` nor `summaries.model` is set, tour generation now uses the
  tour provider's built-in default model (for Claude, `opus-5.5-high` instead of
  `haiku`). This applies to every provider with a built-in default: Claude, Codex,
  Antigravity, Copilot, Cursor Agent, Muse, Pi, and OMP. For Pi and OMP this is their
  `default` mode, which uses your Pi or OMP configuration, even when Pi or OMP is the
  global `default_provider` and a different `default_model` is set. OpenCode has no
  built-in default and still falls back to the global `default_model`.

  The provider default is used even when the tour provider is the global
  `default_provider`, so an existing config's saved `default_model` does not decide
  the tour model. The lookup reads the provider's built-in model list, so
  `providers.<id>.default_model` does not change it; set `tours.model` to pick a
  specific model. For Claude, `opus-5.5-high` needs a Claude Code CLI that knows
  `claude-opus-5-5` (2.1.280 or later); on an older CLI, tours fail until you update
  the CLI or set `tours.model`. Hunk summaries are unchanged and still use the fast tier.

  Tours are off by default. If you enabled them, `tours.auto_generate` is on by
  default, so each review load now runs a tour on the default model, which costs
  more and takes longer than the fast tier did.

- 3a22f4d: Upgrade the bundled markdown renderer to markdown-it 14.3.2 to fix a linkify denial-of-service

  markdown-it 13.0.2 bundled `linkify-it` 4.x, whose link matcher has quadratic
  cost (CVE-2026-48801 / GHSA-22p9-wv53-3rq4): a comment or suggestion containing
  tens of kilobytes of email-like text could freeze the review page for seconds
  while it rendered. The PR and Local review pages now load markdown-it 14.3.2,
  which bundles the fixed `linkify-it` 5.0.2. `markdown-it` moved to
  `devDependencies`, since the browser loads it from the CDN and only the unit
  tests use the npm copy.

## 5.3.1

### Patch Changes

- 51d1fdb: Add a per-repo `clone_url` config option

  `repos["owner/repo"].clone_url` declares the canonical git clone URL for a
  repository. It is primarily for alternate hosts whose GitHub-compatible REST
  API omits `base.repo.clone_url` from the pull request response — without it,
  pair-review fell back to `https://github.com/<owner>/<repo>.git`, which
  matched the wrong local remote when fetching the PR and cloned from github.com
  when no local checkout existed.

  When set, the configured value wins over the API's `base.repo.clone_url`, is
  matched against the local checkout's `git remote -v` entries to pick the fetch
  remote, and is the URL used for a fresh clone. Remote resolution now tries the
  clone URL against every remote before falling back to matching the PR's
  `ssh_url`, so a remote matching the API's SSH URL can no longer outrank the
  configured one. Restore mode (reopening a stored review, which never calls the
  API) applies the configured URL to the stored snapshot before setup, so both
  the clone and the remote choice pick it up; for a dual-host repo the
  github.com side is left alone, as with `features`. `fetchPullRequest` now
  tolerates a pull request response with no `base.repo` block at all.

- c513082: Fix worktree remote resolution on partial clones. `git remote -v` appends the object filter (e.g. `[blob:none]`) to a partial-clone remote's fetch line, which caused those remotes to be ignored when matching the PR's base repository. The fallback then fetched from an unrelated remote that might not carry the PR's objects.

## 5.3.0

### Minor Changes

- 953b5e4: Add a model picker to the chat panel, fed by the same per-provider model catalog used for AI review analysis (`providers.<id>.models` and `disabled_models` apply; `default_model` is the analysis default and does not move the chat picker — set `chat_providers.<id>.model` for that). The model is chosen before the first message; picking a different model on a conversation that already has messages opens a new tab after a one-time "Start a new conversation?" dialog with a "Don't ask again" checkbox — pair-review does not switch models mid-conversation, by design.

  The last model you pick for a chat provider is remembered in that browser (`localStorage`, one key per provider, not per review) and seeds the model of every new conversation on that provider — including the tab opened by a provider switch. Picking "Provider default" is remembered too (it clears the key). A remembered model that is no longer in the provider's catalog is discarded silently, and restored, resumed or server-resolved models never overwrite the preference — only an explicit pick does.

  New `chat_providers.<id>.models_from` config key selects which review provider's catalog backs a chat provider's picker (built-in mapping: `copilot-acp`->`copilot`, `opencode-acp`->`opencode`, `cursor-acp`->`cursor-agent`, others use their own id; config-defined providers fall back to `type`).

  `chat.started` and `chat.resumed` hook payloads gain a `cli_model` field (the exact model string handed to the CLI). Note: `model` in those payloads now carries the canonical catalog id rather than the raw selector whenever the selector matches a catalog entry — including when `chat_providers.<id>.model` names a model by alias. Hook scripts comparing against a raw CLI model string should switch to `cli_model`.

  Model catalog entries gain `supports_chat` (default `true`). Pi's analysis-only `multi-model` and `review-roulette` pseudo-models set it to `false`, so they no longer appear in the chat picker or inject their review-skill arguments into a conversation. Catalog rows that mean "provider default" (no CLI model, flags, or env — Pi's and OMP's `default` entries) are also hidden from the chat picker, which already offers its own "Provider default" row.

  Fixed: a partial `providers.<id>.models` override (e.g. renaming `opus-5-high`) no longer strips `cli_model`, `extra_args`, and `env` from a chat session — chat now resolves those fields against the built-in definition and the override separately, exactly as analysis does. `chat_providers.claude.args` / `extra_args` are now actually passed to the Claude chat CLI (they were silently dropped), appended after the generated flags as they are for `pi` and `omp`. The chat session create/resume responses and the session list now carry the canonical `model` id.

- 9815da0: Redesign the Thorough-tier review prompts for frontier reasoning models. All five thorough prompts (Level 1-3, orchestration, consolidation) now require a verification standard — bug findings must state a concrete failure scenario and survive a refutation attempt before being reported, where discarding requires positive refutation evidence: a concrete scenario the reviewer can neither confirm nor refute surfaces as a low-confidence question rather than being silently dropped — and carry an explicit do-not-report list to suppress false positives. Category-definition tutoring and reasoning-encouragement boilerplate are removed, focus areas are compressed into prioritized hunting lists, confidence has one unified meaning across the pipeline (probability the finding is real, set by verification performed, no score arithmetic), Level 1's contradictory scope instructions are resolved, Level 2 treats file conventions as evidence rather than authority, and orchestration scales output to the PR instead of targeting a fixed suggestion count. Security is listed first in every hunt list, and security findings are reported as attack scenarios — who can exploit it, how, and what they gain, with the code-level fix in the suggestion field — with a hardening lane for issues that lack a current attack path; orchestration and consolidation preserve the exploit framing when merging. Over-engineering (single-use abstractions, speculative generality, duplicate mechanisms) is an explicit hunting target at every level, gated by a falsifiability bar: simplicity findings must sketch the concrete simpler equivalent or be dropped as style preference. The thorough tier additionally performs an adversarial verification pass at the final merge stage of every analysis flow — cross-level orchestration for single-reviewer and level-centric council runs, cross-voice consolidation for reviewer-centric councils: the merging model takes a fresh, skeptical look at the collected findings with read-only repository access, dropping findings it can concretely refute against the code (misread claims, existing defenses) while keeping unverifiable findings at their original confidence. Refutation requires evidence, code evidence outranks consensus, and verification runs exactly once per flow, at the point where overlap and conflict between sources are fully visible as evidence.

### Patch Changes

- 9815da0: Harden thorough-tier reviews against narration-prefixed output, and raise the LLM JSON-extraction fallback timeout from 60 seconds to 5 minutes. Every thorough template (Levels 1-3, orchestration, consolidation) now closes with a reply-shape guard — the reply is the JSON object alone, its first character `{` — since agentic models can narrate their process ahead of the JSON and break extraction. The guard deliberately does not quote an example of the forbidden preamble: an earlier version did, and eval showed the model emitting the quoted sentence near-verbatim. The extraction timeout raise keeps large (100KB+) analyses recoverable instead of discarding them mid-extraction; the Antigravity extraction budget (`--print-timeout`) moves in step so agy still self-terminates just before the outer cap, and the Antigravity analysis directive now defers access rules to the task instructions instead of hardcoding its own.
- 558a93f: Enable OMP's built-in `task` subagent tool for both AI review analysis and chat. OMP only loads tools listed in `--tools`, so omitting `task` silently prevented OMP from delegating exploration to subagents. Also fixes chat task badges whose spinner kept running until turn end when the provider reports the tool as lowercase `task`, and shows a summary of OMP's `tasks[]` input in the tool progress line instead of a bare tool name.
- 3ab8b6e: Fix invisible inline suggestions and comments outside diff hunks in PR and local reviews: correctly detect visible context, preserve expanded context across feedback refreshes, and reveal both ends of a range when navigating from the sidebar. Prevent older navigation requests from scrolling over a newer selection while lines are expanding.

  Wait for asynchronously rendered suggestion and comment boxes before finishing navigation, so delayed diff painting cannot leave the selected feedback outside the viewport.

## 5.2.3

### Patch Changes

- c637068: Antigravity: replace the retired Gemini 3.5 Flash models with Gemini 3.8 Flash (Low/High) in the fast tier. The old `gemini-3.5-flash-low`, `gemini-3.5-flash`, and `gemini-3.5-flash-high` ids are kept as aliases that resolve to the matching 3.8 Flash effort level, so saved councils and configs keep working instead of falling through to agy's default model. Gemini 3.8 Flash (High) moves to the thorough tier and becomes the provider's default model — it is now the strongest Gemini that agy exposes (DeepSWE v1.1 73.7, Terminal-Bench 2.1 89.4, on par with GPT-6 Astra and Muse 1.3), so "Flash" describes latency rather than capability. Gemini 3.1 Pro (Low/High) is demoted to the previous-generation Pro line: it keeps its balanced/thorough tiers but is no longer the default. Gemini 3.8 Flash (Low) stays the sole fast-tier model and the JSON-extraction fallback.
- c637068: Claude: make `opus-5-high` (Claude Opus 5, high effort) the provider's
  default model, replacing `opus-4.8-xhigh`. Opus 5 is priced the same as Opus
  4.8, so the default picks up the newer generation at no extra cost; `opus-5-xhigh`
  and Fable 5.1 stay explicit thorough-tier picks. `opus-5-high` now carries the
  "Recommended" badge and `opus-4.8-xhigh` reads as previous generation.

  All Opus 4.8 entries (`opus-4.8-xhigh`, `opus-4.8-high`) remain available and
  the bare `opus` alias still resolves to `opus-4.8-xhigh`, so existing configs,
  saved councils, and `--model opus` invocations are unchanged. Only the
  no-model-specified path and the picker's preselected entry move to Opus 5.

- c637068: Refresh the built-in Codex model list for the GPT-6 launch.

  - Add GPT-6 Astra as `gpt-6-astra-high` and `gpt-6-astra-xhigh` (thorough tier). Astra is OpenAI's new flagship but costs several times more than Sol, so `gpt-5.6-sol-high` remains the default.
  - Remove the retired `gpt-5.4-high`, `gpt-5.4-xhigh`, `gpt-5.4-nano`, and `gpt-5.3-codex` entries (OpenAI retired these models on Aug 31 2026; Codex now rejects them with a 400). They are intentionally not aliased onto other models, so saved councils that reference them fail with an explicit unknown-model error instead of silently running a different model. The legacy `gpt-5.4` alias is gone with them.
  - Move `gpt-5.4-mini` to the fast tier — it is now the model used for lightweight extraction steps.

- 5f3f415: Increase external provider output mapping timeout from one minute to five minutes.
- c637068: Muse: move the built-in models from Muse Spark 1.2 to Muse Spark 1.3 (`muse-spark-1.3-max`, `-xhigh`, `-high`, `-low` and their `-contributor` twins; default `muse-spark-1.3-high`). 1.3 is priced identically to 1.2 and strictly better, so every `muse-spark-1.2-*` id is kept as an alias that resolves to its 1.3 twin at the same reasoning effort — saved councils and configs upgrade in place. The top effort is now `max` (which actually runs) instead of `ultra`, which the CLI gate-closes and silently degrades to `xhigh`; the former `-ultra` ids resolve to the `-max` entries. Docs no longer list the rejected `none` effort.

## 5.2.2

### Patch Changes

- 19062a9: Add Claude Fable 5.1 models to the Claude provider

  Two new thorough-tier entries, `fable-5.1-xhigh` and `fable-5.1-high`, pinned to
  the `claude-fable-5-1` CLI model with `CLAUDE_CODE_EFFORT_LEVEL` set to `xhigh`
  and `high` respectively. Like Fable 5, both are adaptive-thinking-only and
  override the global `--thinking enabled` base argument.

  The Fable 5 entries remain available, and the bare `fable` alias still resolves
  to `fable-5-xhigh` so existing configs and `--model fable` invocations are
  unchanged (mirroring how `opus` stayed on `opus-4.8-xhigh` when Opus 5 landed).
  Fable 5 copy now reads as the previous Fable generation rather than a brand-new
  tier.

  Note: running these models requires a Claude Code CLI build that knows
  `claude-fable-5-1`; older CLIs reject the model name. Use a per-model
  `cli_model` override in `~/.pair-review/config.json` if you need a different ID.

## 5.2.1

### Patch Changes

- da104ec: Show configured repository action links correctly for alternate-host pull requests and recent reviews.

  Dashboard rows now resolve their host, links, and navigation target from one server-side rule, so a row's action icon and its click always open the same system. Recent-review rows reconcile a legacy `NULL` host against the PR's recorded URL, so alternate-host reviews recorded before host stamping no longer show a GitHub-labelled link.

  A monorepo-style `url_pattern` claimed every `owner/repo` it could match, so a pull request that lives on github.com could be bound to — and linked to — an alternate host that has no github.com presence. Host resolution is now applied consistently across dashboard rows, PR setup, the review page, the review header links, comment sync, and stack analysis, matching the rule the URL parser already enforced. The host-filtered configuration key selects the repository's credentials together with its local path, checkout script, worktree pool, and reset script, so an exclusive alternate-host entry's local configuration is never applied to a github.com pull request.

  Also fixes an attribute-escaping hole in the dashboard tables: a pull request title containing a double quote could inject markup into the surrounding `title`/`data-*` attributes.

## 5.2.0

### Minor Changes

- b82fde8: Add OMP (Oh My Pi) as a chat provider. OMP speaks Pi's RPC protocol via `omp --mode rpc`, so chat sessions (including resumption) work like Pi's, with OMP's CLI differences handled: session resumption via `--resume`, OMP's tool names (`read,bash,grep,glob`), a default `omp` command overridable via `PAIR_REVIEW_OMP_CMD` or `chat_providers.omp.command`, and no Pi-specific task extension.
- 022c5a7: Add OMP (Oh My Pi) as an AI analysis provider. OMP is a fork of the Pi coding agent driven headlessly via `omp -p --mode json`. The built-in `default` mode uses your configured OMP default model, and specific models can be added via `providers.omp.models` (model ids are passed to `omp --model` verbatim, supporting fuzzy matches and `provider/model` strings). OMP's advisor runtime is disabled during reviews by default via a bundled config overlay; set `"advisor": true` in `providers.omp` to opt in. The CLI command can be overridden with `providers.omp.command` or `PAIR_REVIEW_OMP_CMD`.
- 260d9fa: Derive the "GitHub or Graphite" copy from config instead of hardcoding it

  The landing-page PR input, its validation errors, and the local-review "that's a URL, not a path" error now name the hosts pair-review is actually configured for, rather than always naming GitHub and Graphite.

  - **Graphite is only named when `enable_graphite` is on.** It defaults to `false`, so a default install no longer advertises a feature the user has not enabled.
  - **Alt hosts are named from `repos[*].links.external.name`.** An alt host configured per `docs/alt-host.md` now appears in the copy automatically — "Enter GitHub, Graphite, or Meteorite PR URL" — with no downstream patching of shipped strings.
  - `GET /api/config` gains `pr_host_names`, `pr_host_list`, and `pr_url_hostnames`.

  Related fixes:

  - A scheme-less alt-host PR URL pasted into the local-path box (`meteorite.example/owner/repo/pull/1`) is now recognised as a URL instead of being resolved as a directory name. Previously only `github.com` and Graphite domains were detected. This also covers an alt host configured with a scheme-less `api_host` (`ghe.example.com`) or pasted with an explicit port (`ghe.example.com:8443/...`).
  - `pair-review --local <alt-host URL>` is re-checked once config is loaded, so the headless and instruction-handoff branches no longer treat a scheme-less alt-host URL as a directory name.
  - Where no configuration is available yet (CLI argument parsing, and the landing page before `/api/config` resolves), the copy is host-neutral — "Pass PR URLs as PR review inputs instead" — rather than naming GitHub alone and implying Graphite/alt-host URLs are unsupported.
  - The "that's a URL" error now carries a stable `code` (`LOCAL_PATH_IS_URL`). Callers that previously compared its message text — which now varies per installation — branch on the code instead.
  - The `enable_graphite` description in Global Settings, the README, and the config defaults now mentions that the flag also controls whether Graphite is named in the PR URL prompts and errors (Graphite URLs are accepted either way).

### Patch Changes

- 022c5a7: Make the Pi/OMP JSON-extraction fallback match the analysis run's configuration: `load_skills: false` now also passes `--no-skills` to the extraction command (previously the fallback silently re-enabled skill auto-discovery), and extraction env vars are resolved for the extraction model instead of reusing the analysis model's cached env.
- 022c5a7: Fix provider-only selections inheriting a foreign model id. Picking a provider without a model (e.g. `--provider pi` or `--provider omp`) previously fell through to the global `default_model` — which is intended to pair with the global `default_provider` — so Pi/OMP were handed a model like `opus` instead of their own `default` mode. Provider/model defaults now resolve as coherent pairs per tier (repo settings, in-app override, config file), with an omitted model falling back to the selected provider's own default. This also applies when only the global default provider is switched on /settings (the inherited model no longer leaks to the new provider), and the provider's own default — including `providers.<id>.default_model` and `disabled_models` overrides — now ranks above the hardcoded `claude`/`opus` fallback, so a fully unconfigured setup resolves Claude's canonical default id (`opus-4.8-xhigh`, of which `opus` is an alias). Summary and tour model resolution gets the same guard when the summary provider differs from the global default provider.

## 5.1.1

### Patch Changes

- 23ce813: Fix consolidation silently dropping all suggestions on JSON parse failure (#560)

  - JSON extraction now repairs unescaped control characters (raw newlines, tabs, etc.) inside string literals before giving up, recovering large consolidation responses that embed code snippets.
  - If a consolidation response still cannot be parsed while the per-level or per-voice input was non-empty, the run now falls back to the unconsolidated suggestions and reports `consolidation: 'failed'` instead of returning success with zero suggestions. This applies to all consolidation paths: cross-level orchestration, cross-voice council consolidation, and intra-level council consolidation.
  - The live progress indicator no longer overwrites a failed consolidation step with "completed" when the run finishes (PR mode, local mode, and council runs).

- 74e8764: pair-loop skill: forbid running review rounds inside a subagent

  A council round is a 15–40 minute background process owned by the session
  that spawned it, so a round launched from a subagent is killed the moment
  that agent returns — the council work is discarded and the JSON result never
  arrives. The skill now carries this as a hard rule, repeats it at the point
  where the round command is launched, and clarifies that delegating the
  implementation and fix steps is still safe because that work completes inside
  the agent.

- d90b8ca: Make the Submit Review modal's summary textarea genuinely resizable. It already
  had `resize: vertical`, but a `max-height: 150px` cap limited it to ~3 visible
  lines with an inner scrollbar, so the drag handle did almost nothing. The cap is
  raised to `60vh` (and the default `min-height` bumped to 90px); the modal body
  scrolls beyond that.

## 5.1.0

### Minor Changes

- 97eb051: Add Meta's Muse Code CLI (`muse`) as an AI review-analysis provider. Override the CLI command with `PAIR_REVIEW_MUSE_CMD`. Analysis runs headlessly via `muse exec --json`, so the CLI must be installed and authenticated once with `muse login`.

  Select Muse from the repository or global settings pages, which pick a provider and a model together. From the CLI or config file, name a model alongside the provider — `--provider muse --model muse-spark-1.2`, or `default_provider` **and** `default_model` in `~/.pair-review/config.json`. Provider and model resolve on separate ladders, so `--provider muse` on its own leaves the model at the global default (`opus` out of the box) and Muse rejects the pair with `` model `opus` is not in the catalog ``. This is long-standing behavior shared by every provider, not something specific to Muse.

  The built-in models are reasoning-effort variants over two underlying CLI models: `muse-spark-1.2-ultra` / `muse-spark-1.2-contributor-ultra` and `muse-spark-1.2-xhigh` / `muse-spark-1.2-contributor-xhigh` (thorough), `muse-spark-1.2-high` (balanced, the default, aliased as `muse-spark-1.2` and `muse-spark`), `muse-spark-1.2-contributor-high` (balanced, aliased as `muse-spark-1.2-contributor`), and `muse-spark-1.2-low` / `muse-spark-1.2-contributor-low` (fast). The `-contributor` models are cheaper because Meta may use their content for product improvement, so the default deliberately stays on the non-contributor model — opting into data sharing is an explicit choice, and naming the bare CLI model `muse-spark-1.2-contributor` makes that choice too.

- 4a97fde: Stop background pool fetches from filling the disk on large monorepos (#552)

  On a large monorepo, a `git fetch` that ran out of the 5-minute idle timeout was
  SIGKILLed after writing its pack but before updating refs. Because
  `last_fetched_at` only advanced on success, the worktree stayed permanently due
  and re-downloaded the same pack every minute — and each killed fetch left an
  orphaned `objects/pack/pack-*.keep` marker, which makes `git repack` silently
  skip that pack so the space is never reclaimed.

  - Background fetches now record every attempt, not just successes, and a failing
    worktree backs off exponentially (one interval, then two, then four, capped at
    six hours) instead of retrying on the next 60-second tick.
  - Orphaned `pack-*.keep` files are cleaned up automatically after every
    background fetch attempt, so `git repack`/`gc` can reclaim the space — even
    when the marker was left by an earlier process that died outright. Only
    markers written by a dead process on this same host are removed; the packs
    themselves are never touched.
  - New per-repo `fetch_timeout_seconds` setting for repositories whose fetches are
    legitimately silent for longer than the 5-minute default.
  - `skip_bulk_fetch` now governs the periodic background pool fetch for that
    repository. It no longer affects the foreground refresh path, which always
    uses targeted fetches now (see the companion targeted-fetch change). The
    orphaned-`.keep` sweep still runs for these repositories — they are the large
    monorepos that strand the most markers.
  - Background fetches pass `--progress`, so git keeps emitting output during long
    quiet phases like delta resolution and the idle timeout no longer kills healthy
    fetches.

### Patch Changes

- 97eb051: Fix the shared LLM JSON-extraction fallback hanging on wrapper commands, and make it respond to cancellation.

  `extractJSONWithLLM` closed the child's stdin only when the prompt was delivered over stdin or via an `@file` argument. A provider that passes the prompt as a plain CLI argument left stdin open, and while the target CLI itself ignores it, a wrapper command (`devx muse --`, `docker exec ... muse`) can block on an open stdin and hang until the 60-second extraction timeout. Stdin is now ended on every delivery path, with an `error` listener attached so a late EPIPE cannot become an unhandled exception.

  The helper also ignored cancellation entirely: a user cancel fired while the extraction fallback was running could neither stop the spawn nor change the outcome. It now accepts an optional `abortSignal`, kills the extraction child when the signal fires, and rejects with an `AbortError`. An already-aborted signal skips the spawn altogether, and the abort listener is detached on every exit path so a long-lived per-job signal does not accumulate listeners. Callers that omit `abortSignal` are unaffected — every failure still resolves as `{ success: false, error }`.

  Every provider now actually passes that signal through. The Claude, Codex, Copilot, Antigravity, Cursor Agent, OpenCode and Pi adapters called the extraction fallback without it, so cancelling a tour or summary during the fallback left the extraction child running to its 60-second timeout. Worse, those handlers turned the resulting cancellation into a plain `{ raw, parsed: false }` response, making a cancelled job look like one that had simply produced unparseable output. All seven now forward `abortSignal` and re-check for cancellation both after the extraction resolves and in the error path, rejecting with an `AbortError` instead of a parse failure — the behaviour the Muse provider already had.

- 97eb051: Fix pair-review terminating itself when an analysis was cancelled while the provider CLI had failed to spawn.

  `wireAbortToChild` called `child.kill('SIGTERM')` unconditionally. When the spawn had failed — a missing or misconfigured CLI command, or an abort arriving before the process was up — the child has no pid, and Node coerces the undefined pid to `0`. `kill(0, SIGTERM)` signals the _caller's own process group_, so cancelling such an analysis delivered SIGTERM to the pair-review server itself. Verified directly: the call returned `true` and the current process received SIGTERM.

  The kill is now skipped when the child has no pid, matching the guard the shell-mode branches already applied. The pending `error`/`close` handler still settles the request, so cancellation continues to reject as before. This affected every CLI provider, since all of them share this wiring.

  Cancellation was not the only way to reach the bad kill. The same guard now covers every place the AI layer terminates a spawned CLI: the per-level timeout handlers, the shared LLM JSON-extraction helper, the availability probes, and — most importantly — the stdin write-error handlers, which a failed spawn reaches directly, since it EPIPEs stdin and then killed a pidless child. In shell mode, timeout and stdin-error kills of the analysis child now signal the whole process group, so a timed-out CLI grandchild stops burning tokens instead of being orphaned behind its shell wrapper.

- 73946b1: Upgrade @pierre/diffs from 1.1.15 to 1.2.12, picking up upstream diff renderer fixes and the new theme package line.
- 4a97fde: Use targeted base-branch fetches with automatic prune recovery when creating and refreshing PR worktrees.

  Refreshing a PR no longer runs a bulk `git fetch --prune <remote>`; worktree creation, update, and refresh all now fetch only the PR's base branch, and the PR-head fetch gets the same treatment. If a fetch hits a ref hierarchy conflict (a stale remote-tracking ref blocking a new one), stale refs are pruned with `git remote prune` and the fetch is retried once — this replaces a retry with `--force` that could never fix the conflict and swallowed the underlying error message. Transient ref lock-file races, which pruning cannot fix, are no longer mistaken for hierarchy conflicts.

  PR payloads that carry the base branch only in nested REST form (`base.ref`) now get the targeted fetch too, instead of falling back to a direct SHA fetch that some Git servers reject.

  A PR whose data carries no base branch at all — only a base SHA — now creates its worktree directly from that SHA instead of failing on an invalid `<remote>/null` start point. When neither a base branch nor a base SHA is present, the error names the PR instead of surfacing as an opaque git failure.

  Because the bulk fetch is gone for everyone, `skip_bulk_fetch` no longer affects the foreground refresh path; it now governs the background worktree pool fetch loop.

## 5.0.3

### Patch Changes

- d87ff78: Fix headless PR analysis silently skipping every consolidation stage.

  On the headless PR paths — `--headless`, `--ai-draft`, and `--ai-review` — the analyzer was handed the raw stored `pr_data` blob as its PR metadata instead of the normalized `pr_metadata` row the web routes pass. In that blob `repository` is an object (`{ full_name, clone_url, … }`) rather than the `"owner/repo"` string, so `buildDedupContext` threw `TypeError: prMetadata.repository?.split is not a function`. Because every consolidation and orchestration stage builds its dedup context first, that single throw was swallowed by the store-everything fallback: the run still reported `status: completed` / `ok: true`, but the final suggestion set became the unmerged union of all three analysis levels — and, for a council, of every voice. A 3-voice council on a ~30-file PR returned 45 suggestions (13 + 13 + 19) with the same issue repeated in up to seven wordings. Every headless PR analysis reaching consolidation had been affected since the exclude-previous-findings feature introduced `buildDedupContext`, including the reviews posted by `--ai-draft`/`--ai-review` workflows.

  Both headless call sites now read PR metadata through `PRMetadataRepository.getByPR`, the same accessor the web routes use, so the analyzer receives one shape from every entry point. Two lower-severity defects on the same path are fixed as a consequence: prompts had been rendering `**Repository:** [object Object]`, omitting the `**PR #:**` line (the number lives under `number` in the blob), and dropping the PR description entirely (it lives under `body`).

  As defense in depth, the analyzer's metadata readers now accept either shape rather than assuming the normalized one, so a future caller passing the raw blob degrades nothing.

  Headless output also surfaces the outcome. `--headless --json` gains a top-level `consolidation` field — `"success"`, `"failed"`, `"skipped"` (nothing to merge: a council that resolved to a single voice or level, which is healthy), or `null` — and the human-readable output prints a warning when consolidation failed. Previously the only evidence was a stderr line and `level_outcomes` on the run row, leaving a machine consumer unable to tell a consolidated review from a duplicate-laden concatenation. Only `"failed"` indicates degraded output, so branch on that value rather than on `!= "success"`.

- a91b4e1: Improve markdown rendering of comments: hide HTML comments (e.g. tracking markers) from the rendered view and render the GitHub-supported inline HTML subset (`<sub>`, `<sup>`, `<kbd>`, `<ins>`, `<del>`, `<mark>`, `<details>`, etc.). Rendered output is now sanitized with DOMPurify against an explicit allowlist, so raw HTML is safe. Raw comment text is still shown when editing a comment.

## 5.0.2

### Patch Changes

- bac48e2: Add Opus 5 model variants to the Claude provider: `opus-5-xhigh` and `opus-5-high`
  (both pinned to the `claude-opus-5` CLI model, thorough tier). Opus 5 is Anthropic's
  newest Opus and is state of the art on coding evaluations.

  The default model is unchanged (`opus-4.8-xhigh`, still aliased by `opus`) and no
  existing models were removed — the Opus 4.8 entries simply no longer describe
  themselves as the newest/latest Claude models.

## 5.0.1

### Patch Changes

- b2adec9: Fix context entries colliding with a same-file diff entry. The diff panel now applies the "diff wins" rule when rendering context files (a stored context row whose file has entered the diff — via Local-mode scope change, new commits, or PR refresh — is suppressed at the view layer, never deleted, and self-heals when the file leaves the diff). As defense-in-depth, context entries keep collapse/viewed state under context-scoped keys so toggling one never re-expands or re-collapses the other, `findFileElement` resolves only real diff wrappers (never a nested comments zone or a same-path context wrapper), and dismissing a context entry scrubs its scoped state keys so stale viewed/collapsed state cannot resurrect on re-add — including when the removal arrives from another tab via a WebSocket refresh.
- 7b615f7: fix: make the dark-mode tour bar opaque so diff content no longer bleeds through the sticky header

## 5.0.0

### Major Changes

- d083d92: Headless analysis now delegates to a running server for live progress. When `pair-review --headless` (including `pair-loop` rounds) detects a compatible pair-review server already running on the configured port — same package version, same SQLite database — it hands the analysis _execution_ to that server instead of running it in-process. The server runs the identical analysis, so its open web UI shows the live council dialog updating in real time, while the CLI waits for completion and prints the byte-identical result (same summary and `--json` document, read from the shared database). With no server, a version mismatch, a different database, or the new `--no-server` flag, the run proceeds in-process exactly as before. New flags: `--no-server` (always run in-process, skip the probe) and `--require-server` (require delegation; fail fast with exit 1 / `{ "ok": false }` when no compatible server is available). During a delegated run, `Ctrl-C` best-effort cancels the analysis on the server before exiting. The delegating CLI never acquires a worktree-pool slot in PR mode — the server owns setup. `--use-checkout` and `--yolo` force in-process execution (a delegated server cannot honor them), and `--require-server` is rejected when combined with either.

  Behavior change: a headless `--local` run whose scope resolves to **no changed files** now FAILS (non-zero exit; `{ "ok": false, "error": ... }` under `--json`) instead of recording a zero-suggestion "completed" run and exiting 0. This matches the web UI's 409 with the same message and prevents `pair-loop` from declaring convergence having reviewed nothing. Scripts that relied on the previous exit-0-on-empty-scope behavior must branch on the error envelope / exit code.

- 5c67add: **Breaking:** Remove the `PAIR_REVIEW_PROVIDER` and `PAIR_REVIEW_MODEL` environment variables.

  The AI provider and model are now selected exclusively through the `--provider` / `--model` CLI flags, saved repo settings, or the `default_provider` / `default_model` config keys (settable per-repo or globally on the settings pages). Setting `PAIR_REVIEW_PROVIDER` or `PAIR_REVIEW_MODEL` in the environment has no effect.

  Previously these env vars doubled as the transport for the `--provider` / `--model` flags; that side channel is gone. The flags are now threaded explicitly from the CLI entry point into the server (`app.get('cliOverrides')`), so per-run intent still outranks repo settings and config defaults, and single-port delegation still carries the override to an already-running server via the auto-analysis URL.

  **Migration:**

  - Replace `PAIR_REVIEW_PROVIDER=codex pair-review 123 --ai-draft` with `pair-review 123 --ai-draft --provider codex`.
  - Replace `PAIR_REVIEW_MODEL=gpt-5.5 …` with `--model gpt-5.5`.
  - For a persistent default with no flag, set `default_provider` / `default_model` in `~/.pair-review/config.json`, in per-repo settings, or on the global settings page.

### Minor Changes

- 47781cc: Add chat prompt snippets: save reusable prompts, insert them from a new button in the chat input (Cmd/Ctrl+click to insert and send), Alt-click any of your previous chat messages to save it as a snippet, and manage snippets from the chat popup or the global settings page.
- 93cab6d: Add a global settings page at `/settings`, reachable from a gear button on the landing page. Global settings can now be viewed and edited in-app: each setting shows its effective value and source (in-app, environment, config file, or default), so it is clear when a setting was never explicitly set. In-app edits persist to the local database — config files are never written — and take precedence over environment variables and config files (repo-scoped settings and explicit per-run CLI flags still win). Most changes apply immediately without a restart; startup-only settings are marked "restart required", and bootstrap values like `port` and tokens are shown read-only. The page also lists configured repositories with links to each repository's settings page, and the repo settings page links back to global settings. A sticky section sidebar provides jump navigation with scrollspy highlighting. Sections and settings can carry "New"/"Beta" badges, config files can hide sections or individual settings from the page via `settings_ui.hidden` (a display preference — hiding never disables a feature), and a `final` config array locks chosen settings to their config-file values, ignoring both in-app overrides and environment variables. Under AI Defaults, a "Default for Analysis" control lets the global default analysis be a saved Review Council instead of only a provider/model pair — chosen from the same rich council dropdown used on the repository settings page (showing each council's name and Standard/Advanced type), with a composition preview of the selected council's reviewers/models beneath it. A global default council applies wherever a repository has not set its own, ranking above the global provider/model default (single-model paths such as hunk summaries, tours, and MCP `start_analysis` still bypass councils). Model fields offer their provider's known models via a datalist while still accepting unlisted ids, read-only config objects (providers, chat providers, hooks, repositories) show their full contents inline with secrets redacted, and the Summaries section is hidden for now.
- 8ae9b34: feat: migrate diff rendering to @pierre/diffs

  Replace custom table-based diff rendering with @pierre/diffs library for:

  - Shiki-powered syntax highlighting for diff content (highlight.js remains
    for legacy/context-file rendering)
  - Built-in hunk separator rendering with expandable context
  - Shadow DOM isolation for diff content
  - Annotation-based inline comments, AI suggestions, code-tour stops, and
    hunk summaries

  The migration is additive — legacy table rendering is preserved as a fallback
  for context file chunks and environments where the @pierre/diffs bundle is
  unavailable. File headers, file tree navigation, theme switching, tours,
  hunk summaries, and all existing interactions continue to work unchanged.

- 3dcafcf: Add split (side-by-side) diff view. A new "Diff view" toggle in the diff options menu switches between unified and split rendering, persists across sessions, and works in both PR and Local modes. Comments, AI suggestions, hunk summaries, external comments, and tour stops re-anchor into the correct column and stretch to full width across both columns (falling back to side-by-side half-width when both sides of a row are annotated), and gutter buttons, line selection, and scroll-to-line are side-aware in split mode. Annotation prose (comment bodies, AI suggestion text, hunk summaries, tour notes) is capped at a readable ~80-character measure on wide displays while cards keep spanning the diff.
- c94f5c7: Add a "system" theme option that follows the OS light/dark setting. The header
  theme toggle now cycles light → dark → system, the system choice tracks OS
  appearance changes live, and a first-time visitor (no saved choice) follows the
  OS by default. Theme logic is consolidated into a shared `public/js/theme.js`
  helper plus a single `public/js/theme-bootstrap.js` pre-paint script, replacing
  the previously duplicated per-page toggle code and six inline bootstraps.

  The now-redundant "Default theme" row is removed from the global settings page —
  the header toggle owns theme entirely. The `theme` config field is unchanged and
  `/api/config` still returns it.

### Patch Changes

- e46c5c6: Render file-level external review comments (GitHub `subject_type: "file"`) in the per-file comments zone above the diff instead of as a bogus line-1 annotation. The GitHub sync adapter now flags these rows `is_file_level` and nulls their line anchors, the sync route no longer discards them as lost anchors, and the Review panel's External segment labels them "(file)" and scrolls to the zone card. A manual refresh repairs previously mis-synced rows. Adds schema migration 49 (`external_comments.is_file_level`).
- fa4ea28: Fix layout shift on diff load: the diff briefly rendered centered with extra padding, then snapped left. The container's loading state flag shared the `.loading` placeholder class (48px padding + centered text, which inherits into the @pierre/diffs shadow DOM). The state flag is now `is-loading`, and the diff container explicitly sets `text-align: start`.
- a96fc08: Fix: in split (side-by-side) view, comments on entirely added or entirely
  removed files rendered as empty cards — the card border and action buttons
  showed, but the header text and comment body were invisible.

  Boxing a one-sided file's lone code column into the split grid made it a real
  box, which activated the vendor's `contain: content` (paint containment). That
  clipped the full-width-stretched annotation card's paint to the column's own
  half, hiding the header and body (which stretch into the adjacent half) while
  the right-aligned buttons stayed visible. The one-sided column CSS now drops
  paint containment (`contain: layout style`) alongside the existing
  `overflow: visible`, so the whole card paints.

- f6224ab: Fix gutter comment/chat buttons floating over unrelated content. The fallback positioner pins the buttons with fixed viewport coordinates, but its clear routine was a no-op (falsy check against an empty-string marker), and nothing cleared the pinned position when the pointer left the diff, the page scrolled, or the diff layout was re-rendered. The buttons now clear when the pointer abandons them and re-anchor after scrolls and view toggles.
- 8c4cf70: Fix in-app global settings (from the `/settings` page) not taking effect after a restart, despite their "restart required" badge.

  The DB-backed settings overlay was folded into config too late at every entry point, so startup consumers had already latched the pre-overlay file values. Overriding `yolo`, `dev_mode`, or `debug_stream` via `/settings` had no effect even after restarting (`applyConfigOverrides` had already snapshotted `config.yolo`, `warnIfDevModeWithoutDbName` and the static-file cache closure had already read `dev_mode`, and the logger stream-debug flag was already set). The overlay now runs immediately after database initialization and before those consumers in both the web server (`src/server.js`) and the CLI (`src/main.js`).

  The stdio MCP server (`src/mcp-stdio.js`) never applied the overlay at all, so `start_analysis` over stdio ignored `/settings` `default_provider`/`default_model` overrides. It now folds the overlay into the config it hands to the MCP tools.

- 1c4d39f: Fix "Minimize comments" mode under the @pierre/diffs renderer. Line-level indicators and card hiding were dead after the diff migration: AI suggestion cards were never hidden at all, and no per-line indicator appeared for comments, suggestions, or external threads. The minimizer now groups annotation cards by the vendor's stable per-line slot and hides suggestion/comment/external cards, collapsing each annotation row to zero height and floating a single clickable indicator pill over the anchor line's right edge (so minimized comments no longer break up the diff). Expansion state is restored across the renderer's rerenders, and indicators are re-injected after diff-style switches, hunk expansion, and highlight streaming. Works in unified and split view, including one-sided (entirely-added/removed) files.
- a28afae: Refresh UI styling to remove generic "AI-generated" visual tells while keeping the amber AI identity as flat color. The Analyze button is now text-only, gradient button/badge/card fills are flattened to solid colors, colored glow box-shadows and pulse-glow animations are removed (focus rings kept), `transition: all` is replaced with explicit properties, a `prefers-reduced-motion` guard is added, and the DM Sans / JetBrains Mono Google Fonts are dropped in favor of the system font stack. The sparkles icon remains the mark for AI suggestions (light-bulb already denotes the improvement category), minus its glow and float animations.
- c03feac: Split view now renders entirely added or removed files at half width on their relevant side (additions right, deletions left) instead of stretching them across both columns. Annotation cards in these files still span the full width, and the line-number gutter stays inside its half so content never crosses the center seam.
- e58b203: Fix UI jank in the @pierre/diffs renderer on large PRs. Diff file bodies now render lazily as they approach the viewport (restoring the lazy-render behavior of the legacy renderer), collapsed and viewed files skip rendering entirely until expanded, comments and AI suggestions apply in one batched rerender per file instead of one per annotation, and each file's patch is parsed once instead of twice.
- bc5333d: fix: shrink install footprint and fix postinstall script for consumers

  - Stop emitting a sourcemap for the bundled `@pierre/diffs` output. The
    sourcemap is only useful for debugging minified pierre internals, which
    end users never do. Cuts unpacked package size by ~13MB (49%).
  - Switch the bundle-build lifecycle hook from `postinstall` to `prepare`.
    `postinstall` ran on end-user installs and tried to invoke `esbuild`,
    which is a devDep and is not present when the package is installed as
    a dependency. `prepare` runs for developers on `pnpm install` in the
    repo and before `npm publish`, but does not run for consumers.

- 9ae7be3: The PR-stack quick-switcher in the header now renders each PR as a real link, so you can right-click, cmd/ctrl-click, or middle-click a stacked PR title to open it in a new tab.
- 25ca513: Add dismissal reasons for AI suggestions. The suggestion status endpoint (`POST /api/reviews/:reviewId/suggestions/:id/status`) now accepts an optional `reason` string (≤2000 chars) that is stored and returned as `status_reason` on suggestion objects. The reason is valid only with status `"dismissed"` (400 if sent with `"active"`), and restoring a suggestion to active clears any stored reason. The loop (pair-loop plugin) and in-app chat agents write a one-sentence explanation when dismissing after discussion, and the UI renders it as a reply-styled note beneath the suggestion. Deleting a comment that was adopted from a suggestion now dismisses the parent suggestion with an auto-generated reason noting the adopted comment was removed. Documented in the chat API reference and cheat sheet (served via `GET /api.md`).
- ca81411: Widen tour stop annotations and always show the full description. Tour stops now span the diff width (matching full-width comments/suggestions) with their prose capped to a readable measure, instead of being narrowed to that measure as a whole card. The description is always shown in full — the truncation and "Show more" toggle have been removed.

## 4.1.1

### Patch Changes

- e74a3c0: Add GPT-5.6 Sol, Terra, and Luna reasoning-effort variants to the Codex provider model picker.

## 4.1.0

### Minor Changes

- 54be4c3: Add a `--provider` CLI flag (and matching `PAIR_REVIEW_PROVIDER` env var) to select the AI provider for headless reviews.

  Previously, headless modes (`--ai-draft` / `--ai-review`) only let you set the model via `--model`, while the provider was always taken from repo/app config (defaulting to `claude`). Passing a non-default provider's model (e.g. `--model gpt-5.5`) would run it through the default provider and fail or misbehave. You can now pin both, e.g. `pair-review 123 --ai-draft --provider codex --model gpt-5.5`. The flag mirrors `--model`: it sets `PAIR_REVIEW_PROVIDER`, which the web/UI analysis paths also honor (the MCP path already did).

  The override now also reaches **browser-driven** analyses. `pair-review <target> --ai --provider codex` changes the provider used by auto-analysis (and seeds the manual, stack, and bulk analysis modals) instead of being silently ignored — the browser previously sourced its default from a channel blind to the CLI flag. `/api/config` now surfaces the override as a dedicated signal that the frontend ranks ahead of saved repo settings (`CLI/env > repo settings`), and the override is carried across single-port delegation to an already-running server via the auto-analysis URL. When the repo default is a Review Council, an active `--provider`/`--model` override forces the single-provider path.

  The override now travels reliably across the full delegation path. Env-only invocations (`PAIR_REVIEW_PROVIDER=codex pair-review <target> --ai`, no `--provider` flag) are normalized into the effective flags at startup, so they ride the single-port delegation URL just like the flag does. And the auto-analyze intent (`analyze`/`analysisConfigId`/`council`/`provider`/`model`) now travels as one bundle through every browser hop — the setup-page redirects and the "Reload PR" retry — so neither the override nor a CLI `--council` selection is dropped when a review has to be set up or re-set-up before analysis runs.

  Two remaining silent-drop paths are also fixed: `pair-review --local --headless --provider <p>` no longer ignores the flag (the local headless analyzer now threads `--provider` into config resolution, so it can't fall through to the default provider — or, when the repo has a default council, silently switch to council mode); and a delegated run that also supplies `--instructions` (`pair-review 123 --ai --provider <p> --instructions "..."`) now carries the provider through the stored-analysis-config handoff instead of dropping it while `--model` was honored.

- 9e00708: Add `--scope` and `--base` CLI options for local reviews. `--scope <start>..<end>`
  sets which changes a local review covers, using the same scope model as the web
  UI — the ordered stops `branch`, `staged`, `unstaged`, `untracked`, restricted to
  the six contiguous ranges that include `unstaged` (default `unstaged..untracked`).
  `branch..*` scopes diff from the merge-base with the base branch, and `--base
<branch>` overrides base-branch auto-detection (Graphite state → GitHub PR base →
  origin default branch → main/master). Both flags are local-mode only. An explicit
  `--scope` is persisted on the review session, so reopening the review in the web UI
  shows the same scope.

  The `pair-loop` skill is updated to use `--scope branch..untracked` when the loop
  commits work between rounds (or the reviewed work already spans commits on a
  branch), so each review round covers the whole branch instead of an empty working
  tree.

- 80a0548: Add the `pair-loop` Claude Code plugin: an agent-orchestrated review loop that
  uses pair-review as the review oracle. The `/pair-loop:loop` skill runs
  multi-model council reviews through the headless CLI
  (`pair-review --headless --json --council <handle>`), triages the findings,
  applies fixes, and repeats with narrowing instructions until a final review
  returns no blockers. When the pair-review server is running, triage is
  written back over HTTP so the web UI reflects the loop's decisions.
  MCP-independent; works in local and PR mode.
- a0f0336: feat: dual-host repositories with per-PR host resolution

  A repo configured with `api_host` can now set `exclusive: false` to indicate
  that its pull requests live on both `github.com` and the configured alternate
  host, rather than exclusively on the alt host. pair-review resolves the host
  per PR instead of per repo.

  - New per-repo config boolean `exclusive` (only valid alongside `api_host`).
    Omitted or `true` keeps today's behavior (the repo lives exclusively on the
    alt host); `false` marks the repo as dual-host.
  - Each PR's host is stored locally and detected from the URL pattern that
    matched a pasted URL, the host a PR was found on during a dashboard
    collections refresh, and setup-time probing for bare PR numbers (alt host
    first, falling back to github.com only on a 404 — auth/network errors fail
    loudly with no fallback).
  - Dashboard collections now also list open PRs from every configured alt host,
    best-effort per host with partial results when a host is unavailable.
  - Links and host-named text render per PR: a dual repo's github-hosted PR shows
    GitHub/Graphite links; its alt-hosted PR shows the configured external link.

  Repos with `api_host` and no `exclusive` key behave exactly as before.

- 80a0548: Remove the `/code-critic:loop` skill from the code-critic plugin. The new
  `pair-loop` plugin's `/pair-loop:loop` skill replaces it, running reviews
  through real pair-review councils instead of a standalone Task-agent
  pipeline. `/code-critic:analyze` is unchanged.

## 4.0.0

### Major Changes

- c6e0eec: Drop support for Node.js 20 and add Node.js 26. The minimum supported version is now Node.js 22. CI tests against Node 22, 24, and 26, and the project now pins pnpm 11 via the `packageManager` field.

  Upgrades `better-sqlite3` from 11.x to 12.x, which ships prebuilt binaries for Node.js 26 (11.x fails to compile against Node 26's V8). The 12.0 major bump only drops EOL Node/Electron build targets — no runtime API changes.

- 43cea01: Remove Gemini provider support; add Antigravity (`agy`) provider.

  The Gemini analysis provider has been removed and replaced by **Antigravity**, the official successor to the Gemini CLI. Antigravity runs as a real agentic reviewer in non-interactive print mode (reading files and running read-only git/shell commands) and is exposed as the `antigravity` provider, backed by the `agy` CLI binary.

  - Install the Antigravity CLI with `curl -fsSL https://antigravity.google/cli/install.sh | bash` (macOS/Linux; it is not an npm package). See https://antigravity.google/docs.
  - The custom-command env var is now `PAIR_REVIEW_ANTIGRAVITY_CMD` (replaces `PAIR_REVIEW_GEMINI_CMD`).
  - Built-in models: `gemini-3.5-flash-low`, `gemini-3.5-flash-high`, `gemini-3.1-pro-low` (default), `gemini-3.1-pro-high`. Run `agy models` to list what's available.

  **Breaking change.** If your config set `default_provider: 'gemini'` (or otherwise selected the `gemini` provider), switch it to `antigravity` — the `gemini` provider no longer exists. Antigravity has **no ACP mode**, so the `gemini-acp` chat provider has been removed with **no replacement**: Antigravity is an analysis-only provider. Remove any `gemini-acp` entry from your `chat_providers` config and pick a different chat provider (`pi`, `claude`, `codex`, `copilot-acp`, `opencode-acp`, or `cursor-acp`).

## 3.9.1

### Patch Changes

- daf41d0: Add Sonnet 5 as a built-in Claude model option, with High and XHigh effort variants in the balanced tier. Sonnet 5 XHigh is now the recommended balanced-tier default; Sonnet 4.6 remains available as the previous-gen balanced option.
- 7fd5a05: Remove the analysis progress dots that appeared to the left of the Analyze button during analysis. The dots tracked the four analysis phases (Level 1/2/3 and consolidation), which only mapped meaningfully onto a single-model run; for a council the four-dot indicator showed an aggregate status across many voices that conveyed nothing useful. The detailed Council Progress modal and the "Analyzing..." button state already communicate progress, so the dots are removed from both PR and Local mode toolbars.

## 3.9.0

### Minor Changes

- 236c20a: The default Claude analysis model is now the explicit `opus-4.8-xhigh` (Opus 4.8 at xhigh effort), with `opus` retained as a convenience alias; Opus 4.7 xhigh remains available as the standalone `opus-4.7-xhigh` model id. The Fable model's canonical id is likewise now `fable-5-xhigh`, with `fable` retained as a convenience alias.

  Provider config selectors (`default_model`, `disabled_models`, and `models` overrides) now match a model by its canonical id OR any of its aliases, so legacy config values naming `opus` or `fable` keep working — a `default_model` or `models` override resolves to the canonical model, and a `disabled_models` entry naming an alias hides the canonical model. Alias-keyed selectors are canonicalized to the built-in id at config-load time, so an alias-keyed `models` override now actually applies at runtime (its `cli_model`/`env`/`extra_args` are no longer silently dropped when the CLI command is built), and an alias-named `default_model` reaches the frontend as the canonical id its model picker can select. This also fixes a latent bug where the bulk-analysis-config server-side guard matched models by id only, silently coercing a valid model alias (e.g. `opus`) to the provider default; aliases are now recognized and preserved.

- c6685a6: Add a headless, analysis-only review mode for scripts and AI coding agents. `--headless` runs an AI analysis (single provider or council), stores the results in the local database as usual, reports them, and exits — without starting the server, opening a browser, or posting to GitHub. It implies analysis (no `--ai` needed) and works with a `<PR-number-or-URL>` or with `--local`. A successful analysis exits `0` regardless of how many findings it surfaces; non-zero is reserved for operational errors.

  `--json` (only valid with `--headless`) emits the completed run plus its consolidated final suggestions as a single JSON document on a clean stdout, with all logs redirected to stderr, so agents can parse it directly. `--instructions "<text>"` adds per-run custom instructions for the analysis; `--instructions-file <path>` reads them from a file instead (5000-character cap, mutually exclusive with `--instructions`). Instructions apply to every mode that runs analysis — the headless and submit modes consume them directly, and the interactive `--ai`/`--council` modes carry them into the browser-triggered analysis. Passing `--instructions` without an analysis mode is now rejected with a clear error instead of being silently dropped.

  Also wires the repository's configured default review config into resolution: when neither `--council` nor `--model` is given, pair-review now uses `repo_settings.default_council_id` (a saved council) if set, otherwise the repo's `default_provider`/`default_model`, otherwise the global config default. This applies to `--headless` and to the web UI's default **Analyze** action, so an interactive analysis with no explicit pick honors a repo's default council too.

- 1ef2e45: Make `--headless --json` an agent-friendly contract. stderr is now quiet by default in this mode (only warnings and errors, not progress narration) since coding agents capture stderr into their context — add `--debug`/`-d` to restore verbose logging. Failures now emit a structured `{ "ok": false, "error": { "message": … } }` envelope on stdout (with a non-zero exit) instead of leaving stdout empty, and the success document gains an `ok: true` field, so a consumer parses one stream and branches on `ok`.
- bb4f3ff: Add provider-level `default_model` and `disabled_models` config options. Set `providers.<id>.default_model` to choose a provider's default model (preferred over the now-deprecated per-model `default: true` flag), and `providers.<id>.disabled_models` to hide specific built-in or custom model IDs from the picker.

## 3.8.0

### Minor Changes

- e898fb6: Add `--council <handle>` to select a saved multi-voice council from the CLI (headless PR, interactive PR, and local modes), plus `--list-councils` to discover council handles. Handles resolve by council name, name-slug, id (prefix), or a partial name fragment (resolving when unique, otherwise listing the candidates).
- bf95d5e: Make the provider availability-check timeout configurable. The probe run at startup (and on availability refresh) was fixed at 10 seconds, which was too short for providers whose check runs a slow build/compile step. Set `availability_timeout_seconds` on an AI analysis provider (`providers.<id>`, including executable and aliased providers) or a chat provider (`chat_providers.<id>`) to raise it. Unset or invalid values fall back to the existing 10-second default. The Gemini, Copilot, and OpenCode availability probes now terminate a hung `--version` check on expiry instead of leaking the child process.

  Also fixes chat-provider availability detection for Pi: a custom `type: "pi"` chat provider (or the built-in Pi overridden with a different `command`) now runs its own `<command> --version` probe — honoring `availability_timeout_seconds` — instead of incorrectly reporting the AI provider's cached Pi status for a different binary.

### Patch Changes

- 39b86ea: Fix AI suggestions and comments on trailing unchanged lines failing to expand and anchor after lazy diff rendering. The end-of-file gap is created with sentinel coordinates and resolved asynchronously as each file body renders; with lazy bodies that resolution no longer completed before `expandForSuggestion` tried to match the gap, so a suggestion targeting an unchanged line after the last hunk silently failed to expand, was not navigatable from the sidebar, and stayed hidden even after manual expansion. The gap-expansion path now awaits that per-file end-of-file validation before matching, so trailing-context suggestions reveal and anchor correctly in both PR and Local modes.

## 3.7.2

### Patch Changes

- 50b1b03: Fix stack analysis ignoring a repo's configured worktree options. Per-PR worktrees created during a stack analysis now honor the repo's full worktree config instead of falling back to the defaults. This covers the `worktree_name_template` / `worktree_directory` naming and location (previously the default `{id}` naming and `~/.pair-review/worktrees`), and also threads through the repo's checkout script, checkout timeout, and sparse-checkout inheritance — matching the behavior of the non-stack PR setup path.

  Also fix stack analysis under-reviewing files in monorepo sparse-checkout repos. Per-PR stack worktrees inherit the trigger worktree's sparse-checkout layout, but the stack setup path never expanded that cone to include the PR's changed directories. The stored diff was unaffected (it is computed from commit objects, not the working tree), but the file-context and codebase-context analysis steps read files from disk and could silently analyze an incomplete checkout. Stack setup now expands the sparse cone for the PR's directories before analysis — except when a `checkout_script` is configured, in which case the script remains the sole owner of sparse-checkout setup (matching the non-stack path).

- d375f11: Label the guided-tour toolbar button "Generate guided tour" (instead of "Start guided tour (none available yet)") when no tour exists yet and auto-generation is off, since clicking it kicks off generation.

## 3.7.1

### Patch Changes

- 4b23bec: Add Claude Fable 5 (XHigh and High effort) as model options for the Claude provider
- 8aa4827: Fix scroll-to landing at the wrong location on the first attempt for tour stops, AI suggestions, comments, and external threads. Lazily rendered file bodies (the large-PR perf change) shift the layout while the smooth scroll is in flight; scrolls now render the target's file body first and re-correct the position once lazy renders settle.

  Also hardens the stable scroll against rapid re-navigation: a newer scroll now supersedes any older in-flight one (latest-scroll-wins) instead of snapping the viewport back to a stale target, rapid Next/Prev suggestion navigation no longer highlights the wrong target across the lazy-render await, scroll-intent keys typed into form fields no longer cancel the correction loop, and file-level comment cards skip the unnecessary full diff-body render.

  Navigation now lands the target at the top of the diff panel (just below the sticky toolbar and file header) instead of the middle, for AI suggestions, findings, comments, external threads, and chat-line links.

## 3.7.0

### Minor Changes

- dec2647: Add support for self-hosted Git platforms that expose a GitHub-compatible REST API. Configure per-repo via `repos["owner/repo"].api_host`, `token` / `token_command`, `url_pattern`, `features`, and `links` keys. See `docs/alt-host.md` for the configuration guide. Existing `github.com` behaviour is unchanged.
- 6ab9517: Show the analysis configuration modal before bulk-analyzing selected PRs from index collection tabs, then apply the chosen model/council and prompt to every opened PR.
- 000f4de: Make the external code host's name, URL, and icon configurable for alt-host
  repos, and use them consistently in the review UI.

  - Add an optional `repos["owner/repo"].links.external.name` (e.g. `"Meteorite"`)
    that replaces the literal "GitHub" in user-facing text: the submit success
    toast, the pending-draft notice/indicator, and the "Save as Draft"
    description. Defaults to "GitHub" when unset.
  - The post-draft-submit browser tab, the pending-draft "Manage" link, and the
    pending-draft indicator now open the URL built from the repo's configured
    `links.external.url_template` (host-correct) instead of the review's
    API-returned `html_url`, which some alt-hosts return as a wrong-host
    `github.com/.../issues/<n>` URL. No URL is ever fabricated as github.com.
  - The configured `links.external.icon` is now also shown on the review-submit
    button.
  - New `window.RepoLinks.hostName()` / `externalUrl()` / `externalIcon()`
    accessors and a server-side `resolveHostName()` helper expose the resolved
    host identity to the rest of the app.

  Behaviour is unchanged for github.com repos with no `links.external` config.

- df0ae80: Render diff file bodies lazily so very large PRs (hundreds of files, many of them large/generated translation files) stay responsive. Previously every changed file's diff lines were built into the DOM and syntax-highlighted on load — even for files collapsed behind a generated/viewed header — which froze the browser on big diffs.

  Now each file renders its header eagerly but builds its `<tbody>` of diff lines on demand: when the body scrolls near the viewport (IntersectionObserver), when the file is expanded, or when a comment, AI suggestion, gap expansion, or navigation needs to anchor into it (via a new `ensureFileBodyRendered` primitive). Collapsed bodies are never rendered until expanded. Hunk-summary anchoring became incremental to match (anchors are wired as each file body renders). Works in both PR and Local modes.

  Note: because off-screen and collapsed file bodies are no longer in the DOM, the browser's native Find (Ctrl/Cmd+F) will not match text in files you haven't scrolled to or expanded.

### Patch Changes

- 000f4de: Fix alt-host review submission failing at "Step 2" with HTTP 422 `{ field: "comments[0].commit_id", code: "missing_field" }` when attaching inline comments to a pending review. The host pending-review-comments path now threads the PR head SHA through to each comment as `commit_id`, which GitHub-compatible alt-hosts require (they validate each comment like `pulls.createReviewComment`). The github.com GraphQL path is unchanged — it pins the commit implicitly and ignores the field.

  Also make review-submission logging transport-accurate: `createReviewGraphQL` / `createDraftReviewGraphQL` no longer hardcode "GraphQL" in user-facing log and error strings when the review actually ran over the alt-host REST/extension transport; they now label messages "alt-host" or "GraphQL" based on the active binding.

- 000f4de: Fix alt-host review submission failing at "Step 1: Creating pending review" with HTTP 400 `{ message: "request body is empty" }`. The REST `addPullRequestReview` now sends an explicit empty `body: ''` when creating a pending review, so the serialized HTTP request body is non-empty (`{"body":""}`). github.com tolerates an empty POST body, but strict GitHub-compatible alt-hosts (repos configured with an `api_host`) reject it. The review still stays PENDING (no `event` is sent), and `github.com` behaviour is unchanged.
- 000f4de: Fix a spurious "N comments lost their anchor" toast when loading a review on an alternate Git host ("alt-host"). Alt-hosts don't implement GitHub's deprecated diff-relative `position` field — they return external review comments with `position: null` but a valid modern `line`. The external-comments sync mapper previously keyed "outdated" off `position`, discarding the good `line` and mis-flagging current comments as lost anchors, which dropped them from the mirror.

  Comment anchoring is now host-aware. For alt-host repos (a binding with `api_host`), `mapComment` anchors by `line`: a comment with a non-null `line` is current (`is_outdated = 0`); only a null `line` marks it outdated (anchored via `original_*`). The github.com path is unchanged and remains position-based.

- 000f4de: Fix external/inline PR review comment sync so it respects per-repo alt-host bindings instead of always calling `api.github.com`. The sync flow now resolves the review's `repository` to its host binding (`api_host` + repo-scoped `token` / `token_command`) before fetching comments, mirroring the binding-aware credential resolution used elsewhere. Alt-host PRs previously 404'd because the sync targeted `api.github.com` with the top-level github.com token; `github.com` repos are unaffected.
- b06e2dc: Fix false "No tour to generate" / "No summary to generate" in local mode. The manual **Start guided tour** and **Generate summaries** buttons reported `no-diff` for local reviews that clearly had changes, because the manual job-start handler read the diff only from the `local_diffs` table — and several paths created/analyzed a local review without ever writing that table (the analysis-push, council, and MCP-analyze flows cached the diff in memory only or in `analysis_runs`).

  Two complementary fixes:

  - The local manual job-start handler now resolves the diff through the same chain the rest of local mode uses — in-memory cache → persisted `local_diffs` row → regenerate from the live working tree (scope-aware) — and persists the regenerated diff. It only reports `no-diff` when the working tree genuinely has no changes in scope, and self-heals reviews created before this fix. The working-tree regeneration is now gated by the same HEAD-snapshot guard as `refresh-diff`: for a non-branch review whose HEAD has moved off its recorded `local_head_sha`, regeneration is skipped and the user is funneled through the explicit `resolve-head-change` flow instead of silently re-snapshotting the moved HEAD onto a pinned review. Branch-scoped reviews (which persist across HEAD changes) keep regenerating as before.
  - The analysis-push (`POST /api/analyses/results`), local council, and MCP `start_analysis` (local) paths now durably persist the diff to `local_diffs`, so the diff survives a restart regardless of which path created the review. Each path persists using the review's recorded scope (`unstaged`/`staged`/`branch`) rather than the default-scope wrapper, so re-using a review that was moved to a different scope no longer overwrites its durable row with a narrower patch, and the MCP path also refreshes the in-memory diff cache alongside the database row.

  PR mode is unaffected: a PR's diff is always persisted in `pr_data` at load time, so its `no-diff` cannot be a false negative.

- ace4731: Surface user-visible toast feedback when the toolbar tour/summary generate button can't kick off a job. Previously, clicking the button when `auto_generate: false` and the review had no diff (or the request failed) silently did nothing — making the button appear broken. Now the user sees:

  - An info toast ("No tour to generate." / "No summaries to generate.") when the diff is empty.
  - An error toast when the HTTP request fails or the server declines for an unknown reason.

- 000f4de: Automatically refresh expired tokens on HTTP 401 for repos whose credential comes from a shell command (`token_command` / `github_token_command`). When a GitHub API request (REST or GraphQL) fails with 401 and the binding's token was produced by a command, pair-review now busts the cached token, re-runs the command to obtain a fresh token, and retries the failed request once. The client uses a single long-lived connection that stamps the current token onto each request as it is dispatched, so a refresh triggered by one request is observed by all in-flight work — including later pages of a paginated fetch and other concurrent requests — instead of leaving them stranded on the stale token. Concurrent 401s are coalesced onto a single refresh rather than each re-running the token command. This keeps alt-host sessions with short-lived tokens working past token expiry without restarting the server. Literal tokens and `GITHUB_TOKEN` are not refreshable (re-running would not change them), and github.com PAT clients behave exactly as before. The retry is at-most-once per request: it never loops, and only 401 (not 403/404/422/5xx) triggers a refresh.

## 3.6.0

### Minor Changes

- dd750c7: Add a user-facing cancel for in-flight tour and hunk-summary generation. Clicking the pulsing tour or summary toolbar button while a job is running now opens a confirmation dialog ("Cancel Tour" / "Cancel Summaries" vs "OK"). On confirm, the background job aborts and the upstream AI CLI call is killed so token spend stops immediately.

  Backend: `BackgroundQueue` jobs now receive an `AbortSignal`, which is plumbed through tour/summary generators into every non-executable provider (Claude, Gemini, Codex, Copilot, Cursor Agent, OpenCode, Pi). A new `POST /api/reviews/:reviewId/jobs/:jobKey/cancel` endpoint (plus a `/api/local/...` mirror) cancels by bare prefix (`tour` | `summaries`) or full composite key. Works in both PR and Local modes.

- c5171f1: Add `hunk_summaries` table (schema v47) and `HunkSummaryRepository` for storing per-hunk natural-language summaries. Foundation for upcoming semantic hunk summaries feature.
- 15c470a: Add semantic hunk-summary backend (gated behind `summaries_enabled` config flag). When enabled, review load triggers a background job that classifies trivial vs non-trivial hunks, batches LLM calls per file via the configured `summary_provider`, and broadcasts `review:hunk_summaries_ready` events as files complete. Non-executable providers only; executable providers (Claude Code etc.) are skipped to avoid contract mismatch. New `GET /api/reviews/:reviewId/hunk-summaries` endpoint returns persisted rows. Frontend rendering arrives in a follow-up.
- 8f7114e: Render semantic hunk summaries inline in the diff (gated behind `summaries_enabled`). Each non-trivial hunk gains a one-line natural-language annotation immediately above its first code row, fetched from `GET /api/reviews/:reviewId/hunk-summaries` on load and updated live via the `review:hunk_summaries_ready` WebSocket event. A toolbar button toggles every annotation at once (persisted per-review in localStorage), and a per-file header button toggles annotations for that file (also persisted per-review). Works in both PR and Local mode.
- 9809ba3: Add `summaries_enabled`, `tours_enabled`, `summary_provider`, and `summary_model` config keys plus `getSummaryProvider` / `getSummaryModel` helpers as foundation for upcoming semantic hunk summaries and tour features.
- dd750c7: Tour-stop descriptions are no longer cut off mid-sentence. The storage cap is raised from 280 to 800 characters and the UI clamps the visible text to ~3 lines, revealing the rest behind a "Show more" toggle on stops that actually overflow. The toggle only appears when needed, and a stop's expanded state is preserved if you scroll past and return to it within the same tour.
- 5c504fc: Add agentic tour generation. When `tours_enabled=true`, an AI agent explores the worktree (using `git-diff-lines` and read-only shell tools) and produces a short guided walkthrough of the change as a list of file/line-range stops anchored on changed lines. New config keys `tour_provider` and `tour_model` (default to summary settings). `summaries_max_lines_added` (default 3000) gates summary and tour generation on large diffs.
- dd750c7: Add a "Chat about" button to every tour-stop annotation so reviewers can pivot from a passive walk-through to an interactive conversation about the current stop. The button opens the chat panel pre-loaded with the stop's title, description, file, and line range as context — mirroring the existing "Chat about" affordances on comments, AI suggestions, and analysis findings.
- f68a309: Guided-tour stops are now always reachable. Previously, a stop whose anchor line was folded out of the rendered diff — or whose file wasn't in the diff at all — silently jumped the bar to "Tour complete" without the user ever seeing that stop (the bar's "of N" count includes those stops but only the mountable ones could actually be navigated to). The navigator now unfolds covering gaps via the existing context-expand path and auto-adds out-of-diff files as transient context files (cleaned up on tour exit), so "Stop 7 of 8" → Next reliably shows Stop 8.

  Also fixes three race conditions in the new async tour-navigation path: (1) exiting during an in-flight `ensureContextFile` POST no longer leaks a context file into the user's persistent list (rolled back directly when the tour is gone); (2) restarting the tour now drains pending context-file DELETEs before the new tour mounts, so a stale teardown can't rip the new tour's wrapper out from under an active stop; (3) the `_advanceTour` re-entrance latch is now generation-scoped, so exiting during a Next press no longer wedges the next reopen.

- f168642: Render generated tours inline in the diff (gated behind `tours_enabled`). A floating toolbar exposes prev/next/restart/exit and a status pulse while the agent works; arrow keys, Home/End, and Escape drive navigation. Each stop mounts an annotation row at its anchor line, auto-expanding collapsed files on entry and restoring the user's collapse state on exit. Works in both PR and Local mode.
- dd750c7: Hunk summaries and tour stops are now independent — both can render simultaneously in the diff. Previously, activating a tour hid all hunk-summary annotations via CSS; now the summary and tour toggles control their own visibility independently, so you can review with both annotation styles on at once (or hide either if the diff feels crowded).
- 5d03773: Add `tours` table (schema v48) and `TourRepository` for storing per-review guided-tour walkthroughs. Tours are cached per diff via a `diff_hash` column. Foundation for the agentic tour-generation pipeline.
- f67f230: Restructure tours and hunk-summaries configuration into nested objects with a
  new `auto_generate` flag, and add click-to-generate toolbar behavior.

  Config shape (replaces the previous flat `tours_enabled` / `summaries_enabled`
  / `tour_provider` / `tour_model` / `summary_provider` / `summary_model` /
  `summaries_max_files` / `summaries_max_lines_added` keys):

  ```json
  {
    "tours": {
      "enabled": false,
      "auto_generate": true,
      "provider": "",
      "model": ""
    },
    "summaries": {
      "enabled": false,
      "auto_generate": true,
      "provider": "",
      "model": "",
      "max_files": 50,
      "max_lines_added": 3000
    }
  }
  ```

  - `enabled` gates whether the feature is available at all (toolbar button
    visibility, per-file toggles).
  - `auto_generate` (new) controls whether generation kicks off automatically
    when a review loads. When `false`, generation is deferred until the user
    clicks the toolbar button.
  - New manual-trigger endpoints back the click-to-generate flow:
    `POST /api/pr/:owner/:repo/:number/jobs/{summary,tour}/start` and
    `POST /api/local/:reviewId/jobs/{summary,tour}/start` (409 when the feature
    is disabled, idempotent when a job is already in flight).
  - Toolbar button states: colorless before anything is generated, a pulsing
    outline while generating, and the active (colored) state once results exist.

  This is a breaking change to the configuration file shape, but the feature is
  unreleased so no existing users are affected.

  Note: manual E2E verification of the toolbar button states (colorless
  pre-generation, pulsing while generating, active when done) in both PR and
  Local mode is still needed.

### Patch Changes

- dd750c7: - Cancel-job helper now only clears the toolbar pulse on HTTP 200 (cancelled) or 404 (already gone); 4xx/5xx/network failures keep the active state and surface an error toast so the user can retry.
  - Guard the tour/summary cancel-confirm dialog against re-entry: a rapid second click on the pulsing toolbar button while the singleton ConfirmDialog is already open is now dropped instead of orphaning the first invocation's Promise.
- 1cfb992: Tour and hunk-summary generation now auto-cancel when the underlying diff
  changes (refresh, scope change, PR HEAD update, HEAD-SHA resolution).
  Cancellation is load-bearing for both cost AND correctness: it stops the
  stale provider call from burning tokens, AND prevents the stale worker
  from persisting summaries for hunks the user has already moved past
  (summary writes are content-hash-keyed and have no upstream staleness
  check). Tour persistence retains its in-generator superseded check as a
  last-chance guard, fixing a race where a cancelled predecessor could
  overwrite a fresh tour after the latest-hash marker had been cleared.
  Whitespace toggle is unaffected — the canonical diff digest is unchanged
  so the in-flight job continues.
- dd750c7: Harden the cancel pipeline for in-flight tour and hunk-summary generation:

  - Cancelling now reliably kills shell-wrapped provider CLIs (e.g. `devx claude`). Previously the SIGTERM only reached the shell wrapper while the CLI grandchild kept burning tokens. Shell-mode spawns are now detached and group-killed via `process.kill(-pid, …)` (`taskkill /T /F` on Windows).
  - Clicking Cancel and immediately clicking Generate again now starts a fresh job. Before, the second click silently inherited the about-to-reject promise because the cancelled key was not evicted from the dedup map.
  - Cancelling a job that was still queued (waiting on concurrency) now rejects it immediately and prevents the worker from being invoked with an already-aborted signal. `hasActiveForReview` also clears right away.
  - Timed-out provider calls no longer leak an abort-event listener on the per-job AbortSignal. Tour and summary jobs reuse one signal across many provider calls, so the leak previously accumulated one listener per timed-out call until the job ended.
  - When a cancelled worker's rejection lands after the same key was re-enqueued, the settling worker no longer clobbers the replacement job's bookkeeping. Previously the replacement became invisible to `hasActiveForReview`, immune to a follow-up cancel, and vulnerable to a duplicate-worker enqueue.

- 1cfb992: Fix stale guided-tour stops surviving a diff-emptying refresh or scope change.
  When `kickOffTourJob` was called with an empty diff, the in-flight worker was
  cancelled and the supersede sentinel was stamped, but the persisted `tours`
  row was left untouched — `GET /api/reviews/:id/tour` serves the stored row
  without comparing `diff_hash`, so the UI kept offering stops pointing at lines
  no longer in the diff (reachable by reverting all unstaged changes or flipping
  scope to a range with no changes). The empty-diff path now unconditionally
  deletes the persisted row and broadcasts `review:tour_ready` so open clients
  re-fetch and see `{tour: null}`. Cleanup runs even on the first kickoff after
  a server restart (when the in-memory supersede map is empty but a pre-restart
  row still exists); `deleteByReview` is idempotent and the broadcast is gated
  on `changes > 0` so fresh reviews stay silent.
- 7c86b5d: Tighten hunk_summaries schema: CHECK constraint requires at least one of `summary_text` or `trivial_reason` to be set; upsertMany validates the same invariant; and conflict updates preserve the original `created_at`.
- ceaf964: Swap the hunk-summary icon to the GitHub Primer `note` octicon so summaries are visually distinct from chat-bubble icons used by comments and chat.
- dd750c7: Cancelling a tour or summary in Local mode now returns a clean 500 error instead of hanging when the database is briefly unavailable. The Local-mode cancel route was the only async handler missing a try/catch, so a transient SQLite lock or a database-closed-during-shutdown rejection escaped Express and left the client waiting until it timed out.
- ded4c23: Move the guided-tour bar from the bottom of the diff panel to the top so it's harder to miss while a tour is active. The bar pins beneath the page header, and the sticky diff toolbar and per-file headers tuck in directly below it as you scroll.
- dd750c7: Chat-about on a tour stop now includes the code snippet even when the stop targets a context file outside the PR diff. Previously the snippet enrichment only worked for stops inside the diff, so stops on auto-added context files were sent to the agent with only title/description/file/line — exactly the case where the snippet is most useful, because the file isn't visible in the diff. The chat panel now falls back to the file-content API and slices a small window (±5 lines) around the stop's line range when no diff hunk is available.
- dd750c7: Two small UI polish changes:

  - The "Chat about" button on a tour stop is now an icon-only button pinned to the upper-right of the stop header (same row as the "Stop N of M" marker), so it no longer competes with the description for vertical space.
  - The summaries toggle button no longer draws a diagonal slash through its icon when summaries are hidden. The off state now matches the tour toggle — just the un-colored base styling — so the two buttons read consistently.

- dd750c7: Raise tour-stop title cap from 60 to 120 characters so AI-generated titles can convey full intent without awkward truncation.

## 3.5.2

### Patch Changes

- f82ed87: Add a team filter to the "Team Review Requests" tab. Enter a team in `org/team` form to narrow the tab to just that team's open review requests (GitHub `team-review-requested:org/team`); leave it blank to keep the default "all my teams" view. The entered team is remembered across sessions, and filtered results are cached separately so they never clobber the all-teams view.
- aa52cb3: Add a "Team Review Requests" tab to the home page. It lists open pull requests where a team you belong to has been asked to review, but you have not been requested directly (GitHub `review-requested:<you> -user-review-requested:<you>`). This complements the existing "My Review Requests" tab, which shows requests addressed to you directly.

## 3.5.1

### Patch Changes

- 93d5296: Update the built-in Claude model list: add Opus 4.8 (XHigh and High effort), keep
  Opus 4.7 (now the default at XHigh) and a single Opus 4.6 High option, drop the
  stale Opus 4.5 / 4.6 Low / 4.6 Medium variants, and fix the Haiku entry to pin the
  latest Haiku 4.5 CLI model. Extended thinking is now forced on for every Claude
  analysis call via the CLI's `--thinking enabled` flag.
- 85356f5: Remove the deprecated `--full-auto` flag from Codex CLI review invocations and allow Codex chat sessions to call the local pair-review API.

## 3.5.0

### Minor Changes

- 6fec83b: GitHub PR review-comment integration is now opt-in via a new `external_comments` flag in `~/.pair-review/config.json`. Defaults to `false`. When enabled, the **External** segment, the refresh button, the background sync, and the `/api/reviews/*/external-comments*` endpoints all light up. When disabled (the new default), they are completely absent — no UI, no requests, no routes mounted.
- 6fec83b: Display existing GitHub PR review comments inline in the diff alongside AI suggestions and user comments, with a distinct blue theme. Threads are preserved and each comment includes a chat-about button so you can discuss it with the AI.
- 2351cf2: Run multiple chat conversations side-by-side. The chat panel now shows a tab strip — use the `+` button to start a new conversation and the `x` on each tab to close one. A status dot on each tab signals idle, streaming, or error at a glance, so background conversations keep working while you read another. Open tabs and the focused conversation are remembered across page reloads, and the session history dropdown marks already-open conversations so picking one focuses its tab instead of duplicating it.
- 6fec83b: Add an **External** segment to the Review panel's navigation bar (AI | User | External | All), listing one entry per external GitHub PR review thread. Clicking an entry scrolls the inline thread into view and briefly highlights it. The External segment is hidden in Local mode. The segment bar now also supports horizontal scrolling via left/right chevrons when its buttons don't all fit in the panel width.

### Patch Changes

- 6fec83b: Consolidate the "Refresh GitHub comments" button to a single location in the Review panel header, and resize its icon to match the adjacent navigation controls. The duplicate button next to **Analyze** has been removed; use the Review panel button or the top-level PR refresh button instead.
- 3ffc486: Honor `availability_command` for chat providers. Built-in providers and dynamic chat providers defined in config can now run a configured probe to determine availability instead of falling back to the generic `<command> --version` check (or, for Pi, the cached AI availability). Also hardens the underlying check: stdout/stderr are discarded to avoid pipe-buffer deadlock on verbose probes, signal-terminated processes are distinguished from non-zero exits, and error messages no longer leak the raw shell command.
- 6fec83b: Polish the inline GitHub PR review comment display: bulleted lists, italics, and blockquotes inside comment bodies now render correctly, and root/reply cards share a clean right edge. The dedicated "Chat about thread" button is gone — the chat icon on the thread's root comment now opens a thread chat, while reply icons still chat about that single reply.
  </content>
  </invoke>

## 3.4.1

### Patch Changes

- 2978e16: Avoid auto-following remote tags during pair-review git fetches for worktree setup and refresh.
- b754e2d: Fix worktree pool setup to honor UI repository pool settings before config-file values and adopt existing non-pool worktrees using the effective pool capacity.
- 88df803: Reject URL inputs immediately when starting a local review.

## 3.4.0

### Minor Changes

- bfa7839: Add syntax highlighting for Elixir `.ex` and `.exs` files in PR and local diff views.
- 3741832: Support `PORT` env var to override the configured port

  Setting `PORT` in the environment now overrides `config.port` from every config layer (managed, global, project, local). Invalid values (non-numeric or outside 1024–65535) fail fast with a clear error.

  This makes pair-review compatible with launchers that dynamically assign a port — notably Claude Code's Preview feature, whose `"autoPort": true` in `.claude/launch.json` picks a free port and injects it via `PORT`.

  Also migrated `console.error`/`console.log` calls in `src/config.js` to the project's `logger`, matching the existing logging convention.

- bf76c2d: Add single-port mode: reuse one pair-review server across invocations

  By default, pair-review now uses a single server on its configured port (7247). A second invocation detects the running server via `/health`, opens the appropriate URL in the browser (PR, local, or landing page), and exits without touching the database or starting a second server. This keeps bookmarks, MCP configs, and user expectations stable instead of picking a new fallback port each time.

  When a newer CLI invocation hits an older running server, the older server surfaces a dismissible corner-card update banner in the web UI — "pair-review vX.Y.Z is available. Restart the server to update." — so users know to restart.

  New config key:

  - `single_port` — defaults to `true`. Set to `false` in `~/.pair-review/config.json` to restore the previous automatic-port-selection behavior (useful for running multiple dev instances simultaneously).

  Headless modes (`--ai-review`, `--ai-draft`) bypass delegation and continue to bind the configured port directly.

## 3.3.7

### Patch Changes

- 7cf8340: Add per-repo `skip_bulk_fetch` option that opts out of the unconditional `git fetch <remote> --prune` step during PR refresh. The targeted base-SHA and PR-head ref fetches still run, so diff inputs remain correct. Useful on very large monorepos where bulk fetching all refs/tags can take tens of minutes.
- d4b86e7: Normalize frontend diff file lookups so AI suggestions and file comment zones can resolve TanStack-style route paths and other equivalent path variants.

## 3.3.6

### Patch Changes

- 29a454c: Add Claude Opus 4.7 High variant and normalize XHigh display name

  - New `opus-4.7-high` model — Opus 4.7 pinned to `claude-opus-4-7` with
    `CLAUDE_CODE_EFFORT_LEVEL=high`, parallel to the existing `opus-4.7-xhigh`.
  - Renamed the `opus-4.7-xhigh` display name from `Opus 4.7 xhigh` to
    `Opus 4.7 XHigh` for consistency with the Codex provider's `XHigh` casing
    and the existing `High`/`Low`/`Medium` capitalization on 4.6 variants.

- 29a454c: Add GPT-5.4 and GPT-5.5 high/xhigh reasoning variants to the Codex provider

  New Codex model options:

  - `gpt-5.4-high` / `gpt-5.4-xhigh` — GPT-5.4 with elevated reasoning effort
  - `gpt-5.5-high` / `gpt-5.5-xhigh` — GPT-5.5 with elevated reasoning effort

  Each variant passes its base model to `codex exec -m` and configures reasoning
  effort via `-c 'model_reasoning_effort="<level>"'`, so a variant ID like
  `gpt-5.5-xhigh` is never sent to Codex as a literal model name. Built-in
  `cli_model` and `extra_args` are honored by both the main analysis path and
  the extraction fallback.

  The bare `gpt-5.4` option (unspecified reasoning effort) has been removed
  from the picker in favor of these explicit variants. `gpt-5.4` still resolves
  as an alias of `gpt-5.4-high`, so previously saved results and councils that
  reference it continue to work.

- b8f6ea0: Prevent Pi reviews from crashing when the CLI emits very large JSONL streams.

## 3.3.5

### Patch Changes

- feef117: Fix Opus 4.6 model variants failing to launch

  The `opus`, `opus-4.6-low`, `opus-4.6-medium`, and `opus-4.6-1m` Claude provider entries were pinned to `opus-4-6` / `opus-4-6[1m]` CLI model IDs in 3.3.4, but the Claude CLI does not accept those bare aliases — only the fully-qualified `claude-opus-4-6` / `claude-opus-4-6[1m]` IDs work. Updated all four entries to use the prefixed IDs so these models actually run.

## 3.3.4

### Patch Changes

- 4fd0672: Add Claude Opus 4.7 (`opus-4.7-xhigh`) as a new built-in model

  Adds `opus-4.7-xhigh`, pinned to the `claude-opus-4-7` CLI model with `CLAUDE_CODE_EFFORT_LEVEL=xhigh` for the deepest analysis. Also pins the existing `opus`, `opus-4.6-low`, `opus-4.6-medium`, and `opus-4.6-1m` entries to explicit `opus-4-6` / `opus-4-6[1m]` CLI model IDs so they no longer drift when the CLI's `opus` alias updates. `opus` (Opus 4.6 High) remains the default.

- 4f9fc46: Add 75m, 90m, 105m, and 120m options to analysis timeout selectors

  The analysis config dialog's timeout dropdowns (used in both Council and Advanced tabs) previously capped at 60m. Four longer options are now available for reviewers running deep analyses that exceed the old ceiling.

- 6af9786: Fix incorrect context expansion above the first PR diff hunk so revealed lines
  and hunk headers stay aligned with the rendered patch.
- 9225625: Persist per-level analysis outcomes and surface them in history

  The analysis-run history now shows which levels actually **succeeded** or **failed**, not just which were configured to run. A new `C` slot reflects the consolidation (orchestration) step, which previously had no indicator at all.

  - Success → green ✓
  - Failure → red ✗
  - Skipped → neutral grey middot (`·`), replacing the old grey ✗

  Outcomes are stored in a new `analysis_runs.level_outcomes` column (migration v44) so the information survives navigation and reloads. Legacy runs fall back to the existing `levels_config`-based rendering (enabled → success, disabled → skipped; no `C` slot, because historical consolidation outcome is unknown).

  Council parent runs display only the `C` slot, since per-level outcomes live on the per-reviewer child runs.

- 9c4cda6: Show "viewed" state for files in the sidebar

  Files marked as viewed (and therefore collapsed in the diff panel) now display a gray filename and an eye-slash icon in the sidebar file list. The indicator updates in-place when viewed state is toggled, so the sidebar stays in sync with the diff panel without a full re-render.

- 08c83b7: Fetch a PR worktree's missing base commit during refresh and update so diff generation keeps working after the worktree is reused.

## 3.3.3

### Patch Changes

- eabc4b6: Skip background fetch for pool worktrees still being created or switched

## 3.3.2

### Patch Changes

- 3ad9226: Stop persisting the `pair-review-base` git remote and prefer existing remotes for PR fetches

## 3.3.1

### Patch Changes

- aa05818: Generate package-lock.json during release for nix source tarball packaging
- 5484b80: Fall back to fetching a pull request head by commit SHA when the configured git remote does not expose GitHub `refs/pull/*` refs.

## 3.3.0

### Minor Changes

- 9a5c8c2: Replace "Start Review" and "Review Local" buttons on the index page with separate "Open" and "Analyze" buttons. "Open" opens the review page as before. "Analyze" opens the review page and automatically starts AI analysis using the repository's default settings.
- c996717: Add per-repository and per-provider `load_skills` configuration to control whether AI providers load skill extensions during analysis. Resolution follows a 4-tier cascade: DB repo settings > repo JSON config > provider-level config > default (enabled). Council mode resolves overrides per-voice so mixed-provider councils respect provider-specific settings. Includes a toggle in the repo settings UI.
- 8d3bb91: Add configurable worktree pool for reusable git worktrees per repository

  Instead of creating and destroying worktrees per PR review, pool worktrees persist and are switched between PRs via incremental fetch + checkout + reset_script. This amortizes the cost of git fetch and sparse-checkout setup for monorepos and large repositories.

  New config keys under `repos.<owner/repo>`:

  - `pool_size` — max pool worktrees for this repo (0 = disabled, current behavior)
  - `reset_script` — command to run when switching a pool worktree to a new PR
  - `pool_fetch_interval_minutes` — background fetch interval for idle pool worktrees

  Also renames the `monorepos` config key to `repos` (old key still works as a silent fallback).

### Patch Changes

- eba3c94: Harden cross-instance pool fetch coordination: replace TOCTOU-prone check-then-claim with atomic SQLite UPSERT lease, add heartbeat refresh after each worktree fetch, normalize repo name casing to match database collation, and make migration 42 idempotent with exception-safe pragma handling.
- 0503afc: Auto-merge case-duplicate repo_settings rows during migration instead of blocking startup. Keeps the most recently updated row and writes a backup of removed rows to ~/.pair-review/.
- cd216da: Prune stale remote-tracking refs during pool worktree fetches to prevent ref hierarchy conflicts from blocking git fetch. Also reset dirty pool worktrees before refresh so unattended leftover state doesn't cause failures.
- 6e50610: Add "Chat" actions for user-created comments in the review panel so they open chat with the comment context, matching adopted comments and inline comment chat behavior.
- fe8c321: Switch dev tooling from npm to pnpm. Internal-only change: the published package and `npx pair-review` usage are unaffected. Contributors should install pnpm and use `pnpm install` / `pnpm test` / `pnpm run dev` going forward.
- 4349cf4: Show the full relative worktree path in the Diff options dropdown instead of only the last path segment. Worktrees with multi-segment name templates (e.g. `{id}/src`) now display correctly.

## 3.2.3

### Patch Changes

- 2a73da1: Keep the selected analysis run stable when reloading analysis history after adopting a suggestion from an older run.
- 497bc87: Structure orchestration and consolidation summaries as markdown with a short overall assessment, bullet points for specific findings, and optional follow-up paragraphs.

## 3.2.2

### Patch Changes

- 4248a72: Respect provider-configured timeouts for single-model and council reviews instead of always defaulting to 10 minutes

## 3.2.1

### Patch Changes

- 79dda36: Fix chat panel table overflow by adding scrollable table styling to assistant message bubbles
- d570c55: Add `load_skills` and `app_extensions` config fields for Pi providers (analysis and chat). When `load_skills` is false, adds `--no-skills` to suppress Pi's skill auto-discovery. When `app_extensions` is false, omits pair-review's task extension (`-e` flag). Replaces the need to manually configure `extra_args: ["--no-skills"]`.
- 07b12eb: Allow stack navigation popover to grow up to 80% of the viewport height instead of a fixed 420px max

## 3.2.0

### Minor Changes

- 6339012: Add notification sounds for analysis and setup completion

  Play a system sound when AI analysis completes or PR setup finishes, so users working in other windows get an audible alert. Sounds are played server-side using platform-native commands (macOS `afplay`, Linux `paplay`, Windows PowerShell) via a new `POST /api/play-sound` endpoint, bypassing browser autoplay restrictions.

  A bell icon in the header toolbar opens a dropdown to toggle sounds per event type. Preferences are stored in localStorage and default to off. The bell icon swaps between bell/bell-slash (Octicons) to indicate state. Setup sounds are PR-mode only (local setup is instant).

- 1a7a911: Add stack review support for analyzing full PR stacks

  - Detect PR stacks via GitHub GraphQL branch-chain walking (works for any reviewer, not just the PR author)
  - Stack navigation dropdown in the PR header to browse between stacked PRs
  - "Analyze Stack" option to run AI analysis across all PRs in a stack sequentially
  - Stack progress modal with per-PR status tracking and background mode
  - Stack analysis dialog for selecting which PRs to include in the analysis
  - Stack-info endpoint returns enriched stack data with analysis status and worktree ownership

### Patch Changes

- ff6f779: Improve Analyze Stack dialog layout and analyzed badge accuracy

  - Two-line PR items: title on first line, branch name (with icon) on second line
  - Wider dialog (680px) with larger scroll area (50vh) for long stacks
  - "analyzed" badge now only shows when analysis matches current head SHA
  - Neutral blue color for analyzed badge instead of green

- fc8878f: Play notification sound when analysis completes in the progress dialog

## 3.1.4

### Patch Changes

- 8ebaf47: Use formattedBody (including suggestion text and code examples) instead of raw body when building suggestion context for chat, and include suggestionId consistently across all chat context call sites
- 628d575: Extend minimize comments mode to file-level comments

  When minimize mode is active, file-level comment cards are now hidden alongside line-level comments. An indicator button is injected into each file header showing icons and counts for user comments, adopted suggestions, and AI suggestions — matching the existing line-level indicator pattern. Clicking the indicator toggles visibility of that file's comments.

  Additional fixes:

  - File-comment indicator hover now uses typed color variants (purple for user/adopted, amber for AI) matching line-level indicators
  - Replace undefined `--ai-accent` CSS variable with canonical `--color-accent-ai` across all indicator styles
  - Fix `scrollToComment` in AIPanel to call `expandForElement` before scrolling, so minimized comments become visible when navigated to
  - Auto-expand newly created or adopted comments in minimize mode so they don't vanish immediately after creation

- 35716b0: Fix missing stream text in council progress dialog for per-voice orchestration step
- e1dd956: Fix Pi 0.65.0 compatibility by switching from stdin to @file syntax for prompt delivery

  Pi analysis prompts are now written to a temp file and passed via `@filepath` positional argument instead of piped through stdin. This fixes an issue where stdin piping caused Pi to fall back to plain text output instead of JSONL, breaking streaming progress updates.

- 1042475: Fix Pi chat provider ignoring extra_args from config overrides

  The `extra_args` field in Pi chat provider config (e.g., `["--no-extensions", "-e", "..."]`) was correctly merged into the provider definition but silently dropped when constructing PiBridge. Now passed through and appended in `_buildArgs()`.

- a137dbe: Update AI provider model configurations for April 2026

  - Codex: Remove deprecated gpt-5.1-codex-mini, add gpt-5.4-nano and gpt-5.4-mini, new default gpt-5.4-mini
  - Copilot: Add gpt-5.4-mini and gpt-5.4, update haiku 4.5 to 4.6, remove stale sonnet-4.5 and gpt-5.2-codex
  - Gemini: Add gemini-3.1-flash-lite-preview fast tier option
  - Claude: Update haiku display name to 4.6, remove stale sonnet-4.5

- ee8659b: Send user action hints to the chat agent when the user adopts/dismisses suggestions or creates/dismisses comments directly in the review UI, so the agent stays informed without the user having to explain what they did.

## 3.1.3

### Patch Changes

- 6933b90: Constrain local review diff scope to always include unstaged changes, ensuring the diff matches the working tree files AI reviewers read
- 1b9dba2: Fix executable provider council analysis: emit completion/failure progress for council dialog, reorder diff generation to prioritize scope-aware path over SHA path for local reviews, and stop passing synthetic title/description to executable providers in local mode
- 174c795: Fix diff scope selector not rendering in the diff options dropdown in local mode
- 1477b3c: Support tilde (~) in the local review path input, expanding it to the user's home directory

## 3.1.2

### Patch Changes

- 5fda142: Support Graphite `/pull/` URL format (e.g. `https://app.graphite.com/github/owner/repo/pull/number`) in addition to the existing `/pr/` format

## 3.1.1

### Patch Changes

- bbc23e0: Make chat agent scope-aware for local reviews: system prompt now reflects the current diff scope with accurate git commands, and scope-change notifications include actionable diff command guidance.
- aaea86f: Add exclude_previous capability for executable providers to disable the Exclude Previous Findings control when the provider does not support it
- 802919b: Handle query strings in Graphite URLs when parsing PR references
- aba74d9: Add `consolidation` capability flag to providers, filtering non-consolidation-capable providers from the consolidation dropdown in council config dialogs
- 103c434: Use provider display name instead of ID in council progress dialog

## 3.1.0

### Minor Changes

- c1f9999: Add aliased provider support: reuse any built-in provider under a new ID with different config overrides via `type` field
- bc4c407: Add configurable Enter behavior for chat input. New `chat.enter_to_send` config option (default: `true`) makes Enter send messages and Shift/Alt+Enter insert newlines. Set to `false` to restore the previous Cmd/Ctrl+Enter behavior.
- 7185c4f: Add exclude-previous-findings feature for AI analysis. When enabled, the AI reviewer is instructed to skip issues already identified in GitHub PR review comments or existing pair-review feedback, reducing duplicate suggestions across iterative analysis runs. Includes configurable checkboxes in the analysis config modal, dedup instructions injected into orchestration and consolidation prompts, and an excludeRunId parameter to prevent self-deduplication during council analysis.
- fa09e8b: Add executable provider support for external CLI review tools. Any command-line tool can now participate as a review voice alongside built-in AI providers, with configurable model, CLI args, environment variables, and icon. Executable providers can also serve as council voices. Additionally, severity guidance (critical/medium/minor) is now included across all prompt tiers, the maximal comment format preset includes severity in parentheses after the title, and council consolidation prompts include per-reviewer context.
- e155437: Add Graphite stack-aware base branch selector. When reviewing a stacked PR (or local branch) in a Graphite-managed repository, a dropdown in the toolbar lets you change the diff base to any ancestor in the stack. This replaces the previous 3-call Graphite detection with a single efficient `gt state` call and reads PR numbers from Graphite's local cache.
- 41e9c28: Add global-instructions.md support for all review prompts. Place a `global-instructions.md` file in `~/.pair-review/` to inject instructions that apply to every review across all repositories, before repo and custom instructions.
- 20c5f9e: Show analysis-in-progress spinners on the index page. Entries on the Pull Requests and Local Reviews tabs now display a rotating indicator when an AI analysis is running in the background, with real-time updates via WebSocket.

### Patch Changes

- b2e93b4: Add comment format template hint to chat sessions so the AI follows the configured format when creating or editing comments
- 35aeb05: Fix `--ai` flag ignoring repository default provider when it is a council or advanced configuration. Auto-analyze now fetches repo settings and honours the configured default tab, provider, and council.
- 3955938: Fix council consolidation producing concatenated summaries and duplicate suggestions. Remove threshold guard that skipped AI consolidation for small suggestion counts, fix summary extraction from raw provider responses, and strengthen consolidation prompts with priority curation and output reduction guidance.
- 0dfc20d: Fix council not being selected in dropdown after saving
- 25fe2f3: Fix analysis run storing merged instructions in the custom_instructions column instead of only user-provided custom instructions.
- 501405d: Add spinner animation to the local mode refresh button, matching the existing PR mode behavior.
- ed6877f: Use provider-specific default timeout for Pi and other providers with custom timeouts in council configuration UI
- 485cb14: Remove unused PATCH /api/config route that was never called by the frontend UI

## 3.0.6

### Patch Changes

- c3cfe3e: Fix slow local review page load for web UI-started sessions by removing blocking GitHub API calls from the metadata endpoint

## 3.0.5

### Patch Changes

- db5480f: Fix slow local review page load by removing blocking GitHub API calls from the critical path. Base branch detection now runs in the background after the page responds and is cached for subsequent scope changes.
- e59b7dc: Fix PR description popover clipped by overflow:hidden on header container. The popover is now appended to document.body with fixed positioning so it renders above all content regardless of ancestor overflow rules.

## 3.0.4

### Patch Changes

- c539e27: Fix edit-and-adopt suggestion flow: correct comment count inflation from pending edit forms, support multi-line suggestion ranges, consistent HTML-attribute escaping in edit form builder, and deduplicate inline SVG icons

## 3.0.3

### Patch Changes

- ee5a3b7: Fix chat providers ignoring model, command, and env from config overrides
- 81bef6f: Fix diff panel scroll getting stuck on file boundaries
- a294552: Fix --ai flag not triggering auto-analysis in local mode
- c21b86d: Fix local mode header elements overlapping right-side actions when branch names are long
- 888d808: Fix chat provider ID "pi" being incorrectly passed as --provider to the Pi CLI, which expects a model provider (e.g. "google", "anthropic"). The provider flag is now only set when explicitly configured by the user.
- 3bbcc0e: Harden all git diff calls against user git config that could alter output format (color.diff, diff.noprefix, diff.mnemonicPrefix, diff.relative)
- 9fe2952: Add `skip_update_notifier` config setting to suppress the "update available" notification on exit. Useful for managed deployments where users cannot update directly.

## 3.0.2

### Patch Changes

- ba4f8e1: Fix branch scope selector not becoming available after committing changes in a local review session

## 3.0.1

### Patch Changes

- bd7d6d7: Fix diff parsing for users with `diff.noprefix=true` git config

  Added `--src-prefix=a/ --dst-prefix=b/` flags to all git diff commands that produce unified diff output. This ensures consistent `a/` and `b/` prefixes regardless of user's git configuration settings like `diff.noprefix` or custom `diff.srcPrefix`/`diff.dstPrefix`.

## 3.0.0

### Major Changes

- ce55a56: Relicense from GPL-3.0 to Apache-2.0

## 2.7.0

### Minor Changes

- 826e880: Add branch review mode: when opening local mode on a branch with no uncommitted changes, detect commits ahead of the base branch and offer to review them
- c37cdf0: Add bulk actions with selection mode on the index page: bulk delete for Pull Requests and Local Reviews tabs, bulk open and analyze for My Review Requests and My PRs tabs
- 3d2e104: Notify the chat agent when diff state changes. Queues invisible context messages on HEAD SHA changes, diff refreshes, and scope changes so the agent stays aware of what it's reviewing.
- ab703a7: Add `chat.started` and `chat.resumed` hook events for tracking chat session usage
- dfaab24: Add hooks system for running external commands on lifecycle events (review.started, review.loaded, analysis.started, analysis.completed). Configure in ~/.pair-review/config.json under the `hooks` key.
- 5087f44: List reviewed PRs from pr_metadata instead of worktrees table, adding storage status and full cascade delete
- 2e0b214: Add stale badge indicator for local reviews on page load, matching PR mode behavior
- a9b2a17: Add "Minimize comments" toggle to diff options that collapses inline comments and AI suggestions to compact indicator buttons on diff lines. Person icon (purple) for user comments, speech-bubble-with-sparkles icon (purple) for adopted suggestions, and sparkles icon (amber) for AI suggestions. Click an indicator to expand that line's comments. Review panel navigation scrolls to the diff line when minimized. Preference persists via localStorage.
- a2f47be: Auto-cleanup stale reviews after configurable retention period (default 21 days)
- ec77ece: Allow updating existing review session when HEAD SHA changes instead of forcing new session

### Patch Changes

- 394310e: Fix local mode session identity to include branch name. Previously, sessions were keyed by (path, HEAD SHA) only, so switching branches at the same commit would reuse the wrong session. Sessions are now keyed by (path, HEAD SHA, branch) and branch-scope sessions also match on branch name.
- 2f8937a: Use Git's dynamic SHA abbreviation length instead of hardcoded 7-char truncation. Calls `git rev-parse --short HEAD` to respect the repository's `core.abbrev` setting and Git's auto-scaling for large monorepos.
- 8997d03: fix: fire review.started hook when PR review is created for the first time

  Previously, the review.started hook never fired for PR reviews because the
  database record was created during CLI/web setup (storePRData), and the GET
  route's getOrCreate then found the existing record and fired review.loaded
  instead. Now storePRData reports whether the review is new, and the setup
  paths (setupPRReview and main.js CLI) fire review.started directly.

- ccef871: Improve browser tab titles to show context (PR number or branch name) instead of generic text. Flash tab title on review completion or failure when the tab is in the background, reverting when the tab regains focus.
- c83d97f: Fix Graphite CLI parent branch detection using correct `gt parent` command

## 2.6.3

### Patch Changes

- cfd5e5d: Add Composer 2 and Composer 2 Fast models to Cursor Agent provider, remove deprecated Composer 1
- ebba158: Fix scrolling to collapsed files in file navigator so the file header is fully visible below the sticky toolbar
- 6e9eec7: Exclude PRs from archived repositories in review requests and my PRs lists
- 61dbfc8: Add --no-ext-diff to all git diff execution sites to prevent external diff tools from corrupting parsed output

## 2.6.2

### Patch Changes

- eb2ec99: Add optional Graphite links alongside GitHub icons on PR and index pages, gated by `enable_graphite` config
- 133204c: Fix worktree cleanup failing when worktrees are outside the parent git repo directory (e.g., bare repo setups). Cleanup now resolves the owning repository via `git rev-parse --git-common-dir` instead of assuming the parent directory or `process.cwd()` is the correct repo.
- 12c2e03: Show STALE badge in header when PR data is outdated vs GitHub. Auto-refreshes silently when no user work exists; otherwise displays a badge indicating staleness. Also shows MERGED/CLOSED state badges.

## 2.6.1

### Patch Changes

- 007ecbf: Display app version in the header on the index page
- 1aca096: Display app version on PR setup page and extract shared .app-version CSS class
- 95e5be8: Skip creating ~/.pair-review/config.json on first run when config.managed.json contains configuration keys

## 2.6.0

### Minor Changes

- 11053e7: Enable user skills and extensions in AI provider subprocesses

  AI analysis and chat subprocesses no longer suppress the user's configured skills and extensions (`--no-skills`, `--no-extensions` removed from Pi provider, Pi chat bridge, and task extension). This lets the user's environment flow through to subprocesses by default. To opt out, add the corresponding flags to `extra_args` in provider/model config.

  Also adds hook suppression (`disableAllHooks`) to the Claude analysis provider, preventing user hooks from firing during review analysis — consistent with the existing chat bridge behavior.

### Patch Changes

- 102cd4b: Add GPT-5.4 models to Codex and Cursor Agent providers
- 6b39fe4: Add managed config layer (`config.managed.json`) for corporate/packaged environments

  Ships an empty `config.managed.json` with the package. When the package is repackaged for corporate environments (e.g., Nix store), this file can be overwritten with company-wide defaults. The config chain is now: defaults -> managed -> global -> global.local -> project -> project.local.

## 2.5.0

### Minor Changes

- 361aadf: Support fully dynamic chat providers defined entirely in config, enabling custom ACP agents without built-in provider definitions
- 61356b0: Add `github_token_command` config option to resolve GitHub tokens from shell commands. Defaults to `gh auth token` for zero-config token resolution with the GitHub CLI. Also supports 1Password CLI, pass, and custom scripts. Successful results are cached per process; failures retry on next call.

### Patch Changes

- 361aadf: Show a transient status pill when starting or resuming ACP provider sessions in the chat panel

## 2.4.4

### Patch Changes

- e1e6b05: Auto-refresh GitHub PR lists when switching to "My Review Requests" or "My PRs" tabs on the index page
- 90107dd: Preserve selected index tab when clicking a PR from collection tabs (My Review Requests, My PRs)
- 0e16d82: Sticky file headers in diff panel so the current file's header stays visible while scrolling

## 2.4.3

### Patch Changes

- bb56a62: Center context file line window around the target line (±10 lines) instead of starting from it. Near the beginning or end of a file, the window shifts to show ~20 lines of content.
- c697187: Fix Claude chat sentences running together when multiple text content blocks are sent in a single response
- ba59e5f: Fix context file header overflow when file paths are long. The header now truncates long paths from the left (showing the filename) instead of pushing badges and buttons outside the container.

## 2.4.2

### Patch Changes

- ce5af8a: Store unified diff snapshot on analysis runs for consistent sharing

  Analysis runs now capture and store the unified diff at the time of analysis. This ensures that when sharing a review, the diff matches the suggestions even if the branch has been force-pushed or updated since the analysis was performed.

  - Added `diff` column to `analysis_runs` table (migration 27)
  - Capture diff snapshot in `analyzeAllLevels` and `runReviewerCentricCouncil`
  - Share endpoint uses run's `head_sha` and `diff` with fallback to current PR data
  - Optimized queries to exclude large diff column by default (`includeDiff` option)

## 2.4.1

### Patch Changes

- e2b789c: fix: use dynamic import() for ESM-only @agentclientprotocol/sdk to fix require() failure on Node 20+

## 2.4.0

### Minor Changes

- eeccb20: Add named ACP chat providers (Copilot, Gemini, OpenCode) with a provider selector dropdown in the chat panel header
- 0046968: Add Claude Code as a chat provider via direct subprocess management (no SDK dependency)
- 17f147a: Add Codex as a chat provider via a new app-server bridge using Codex's JSON-RPC 2.0 protocol over stdio
- ed6528b: feat: add cursor-acp as a chat provider for Cursor's ACP support
- 279d5bc: Add Review Requests and My PRs tabs to index page for browsing GitHub PR collections
- bf415b6: Serve API reference from the running server (GET /api.md) and inject a compact cheat sheet into chat initial context, replacing the static SKILL.md file
- 9ffb668: Add share endpoint for external review viewers

  - New `/api/pr/:owner/:repo/:number/share` endpoint returns review data (PR metadata, AI analysis suggestions) for external consumption
  - Configurable share button in the review UI via `~/.pair-review/config.json`:
    - `share.url`: External viewer URL (callback receives share endpoint URL)
    - `share.label`: Custom button label
    - `share.icon`: Custom icon (supports SVG, emoji)
    - `share.description`: Tooltip text
  - Supports sharing specific analysis runs or falls back to most recently completed run
  - Added `safeParseJson` utility to prevent malformed JSON from crashing endpoints

### Patch Changes

- f692c16: Support model configuration for chat providers. The `model` field in `chat_providers` config is now passed to ACP and Codex bridges via `--model` argument.
- 836e415: Fix invalid JSON error when starting Claude chat with multi-word command overrides (shell mode)
- 70fa5e9: Fix Codex provider PATH inheritance for git-diff-lines

  Configure Codex CLI to disable login shell and whitelist PATH inheritance, ensuring the `git-diff-lines` utility is findable. Previously, Codex's login shell (`zsh -l`) would reconstruct PATH from scratch, losing the BIN_DIR modification that makes `git-diff-lines` available.

  Changes:

  - Add `-c allow_login_shell=false` to prevent login shell PATH reconstruction
  - Add `-c shell_environment_policy.include_only=["PATH", "HOME", "USER"]` to whitelist env var inheritance
  - Apply to both `codex exec` (analysis) and `codex app-server` (chat) modes

- f94252a: Fix consolidation progress disambiguation in review councils

  Per-reviewer orchestration progress updates (with voiceId) no longer pollute the shared
  consolidation state (steps, consolidationStep, streamEvent). This prevents progress from
  individual reviewer's cross-level orchestration from being confused with the overall
  cross-voice or cross-level consolidation in the progress dialog.

- 9a7814b: Fix chat provider dropdown showing only "Pi" (wrong name) on initial load in local mode by listening for late config fetch completion
- 99836eb: Fix broken Gemini analysis by updating model IDs to use the `-preview` suffix required by current Gemini CLI (e.g. `gemini-3-flash-preview`, `gemini-3.1-pro-preview`) and remove the deprecated `gemini-3-pro` model
- b94ad77: Fix user comments disappearing from Review panel after AI analysis completes

  `clearAllFindings()` was clearing both AI suggestions and user comments when a new
  analysis started. Since the analysis completion handler only reloaded AI suggestions,
  user comments were lost until a page refresh. Now `clearAllFindings()` preserves user
  comments, and the analysis completion handler reloads both suggestions and comments.

- 70d22d2: Fix Pi chat session resume by querying `get_state` after startup to discover and persist the session file path
- 3d51b0c: Replace deprecated Gemini CLI `--yolo` flag with `--approval-mode yolo`
- 6fb85ca: Instruct chat agent not to reference internal IDs (comment, suggestion, run IDs) in responses to users
- 9468dec: Add info icon next to PR title that opens a popover showing the rendered PR description, so reviewers can read it without leaving the app
- a595b67: Preserve configured model order on the single model tab in the Analysis Config dialog
- 3dd6302: Add separate `chat_providers` config key for chat provider command overrides, distinct from `providers` which configures AI analysis providers. This prevents confusion when configuring different command overrides for the same provider used in different contexts. Also adds shell mode support for multi-word commands (e.g., "devx claude").
- 34459b7: Sort chat provider dropdown options alphabetically by display name
- 9df45bc: Sort provider and model dropdowns alphabetically in the Analysis config dialog (main, Council, and Advanced tabs)
- b0f073d: Fix session history dropdown being clipped by chat panel overflow
- 918330d: Use `user-review-requested:` instead of `review-requested:` for the Review Requests tab so only PRs where you are personally requested show up (excludes team-based requests). Renamed tab to "My Review Requests".

## 2.3.3

### Patch Changes

- 71d8caa: Fix comment action buttons being pushed off-screen by long title text

## 2.3.2

### Patch Changes

- 8e4fa09: fix: always refresh PR data before auto-analysis

  When navigating to a PR with `?analyze=true` (e.g., from the review-requests skill or
  batch operations), the worktree is now always refreshed before analysis begins. This
  ensures AI analysis runs against the latest PR commits, not stale cached data from a
  previous session.

  Previously, if a worktree already existed for a PR, the auto-analyze flow would skip
  the staleness check and analyze potentially outdated code without warning.

- c625ed7: Start AI review panel collapsed for new reviews to maximize diff view width, with per-review persistence and auto-expand on analysis start

## 2.3.1

### Patch Changes

- e5fcc55: Fix vertical layout group resize handle not responding when chat panel is wider than review panel. The group resize handle now updates both --ai-panel-width and --chat-panel-width in tandem so the CSS max() expression always reflects the user's drag intent.
- 07a2829: Re-expand collapsed file when unchecking the Viewed checkbox to match GitHub behavior

## 2.3.0

### Minor Changes

- 5400f3d: Add configurable comment format for adopted AI suggestions. Supports preset templates (legacy, minimal, plain, emoji-only, maximal) and custom templates via `comment_format` in config. Splits suggestion text into its own database column for structured formatting.
- a036ee6: Add layered config with `config.local.json` support for personal overrides at both global and project levels
- 9b2bb30: Replace SSE connections with a single WebSocket per tab, fixing browser connection limits that caused hangs when 6+ review tabs were open simultaneously

## 2.2.0

### Minor Changes

- ad8a8c0: Add "Review assisted by pair-review" footer toggle to Submit Review dialog
- d36d325: Add `pair-review://` protocol handler registration for macOS (`--register` / `--unregister` CLI flags)

## 2.1.1

### Patch Changes

- e33141a: Improve chat agent behavior: prevent overeager adoption/dismissal of suggestions (only act when user explicitly asks) and guide the agent to add context files when users ask to see code
- 345c7f5: Open the browser immediately to a setup page with visual progress indicators when running `npx pair-review <PR>`, instead of waiting for all setup steps (GitHub API calls, worktree creation, diff generation) to complete in the terminal first.
- f7ced55: Instruct AI reviewers to use GitHub suggestion block syntax for literal code/content changes, making suggestions directly adoptable in GitHub PRs

## 2.1.0

### Minor Changes

- d99addb: Add `checkout_script` option for monorepo sparse-checkout configuration. When configured under `monorepos.<owner/repo>.checkout_script`, the specified script is executed in the new worktree with environment variables (BASE_BRANCH, HEAD_BRANCH, BASE_SHA, HEAD_SHA, PR_NUMBER, WORKTREE_PATH) instead of the built-in sparse-checkout expansion algorithm.

## 2.0.3

### Patch Changes

- c81efaf: Include .pi/ directory in npm package so Pi provider skills and extensions are available after install

## 2.0.2

### Patch Changes

- 692feb2: Reduce default GitHub review comment batch size from 25 to 10 and automatically halve batch size on GraphQL complexity/cost errors
- 45d1a3e: Support Cmd/Ctrl+Enter keyboard shortcut to submit review in the Submit Review dialog
- c0263ad: Fix suggestion restore after adopt-dismiss cycle: clear stale hiddenForAdoption flag when adopted comment is dismissed, allowing re-adoption of restored suggestions (new comment created while preserving old inactive comment)
- 4891018: Add "Hide whitespace changes" option to diff toolbar
- d320b27: Scope context file updateRange to review_id to prevent cross-review modifications
- 335b999: Use `process.execPath` instead of `'node'` when spawning the child process, fixing native module ABI mismatch errors when installed via Nix or other package managers that bundle a specific Node.js version

## 2.0.1

### Patch Changes

- 609bc18: Add --trust flag to Cursor agent CLI to auto-approve working directory without interactive prompt, and use --yolo in yolo mode
- 99b6e46: Fix chat agent comments being submitted as file-level instead of line-level on GitHub
- 6fd379a: Fix chat file links not expanding context when targeting lines outside existing ranges in both context files and diff files
- 0ffb573: Fix context card dismiss button being inaccessible at narrow chat panel widths
- 5308b38: Replace subtle arrow indicator with bold left-border highlight when navigating to lines from chat links
- 643e879: Add tool usage guidance to chat system prompt to reduce unnecessary Task tool delegation
- 4c0d4c9: Make file reference links clickable during chat response streaming instead of only after completion

## 2.0.0

### Major Changes

- fe5f3c9: Refactor API routes: rename and reorganize REST endpoints for reviews, analyses, and suggestions

### Minor Changes

- 3715410: Add "Chat about lines" action to diff panel gutter and comment forms

  - Gutter chat button alongside the existing + comment button, with drag-to-select line range support
  - Chat button in line-level and file-level comment forms to pivot unsaved comments into chat
  - Line context cards with structured metadata for the chat agent (file, lines, provenance)
  - AI suggestion provenance passed through comment context when comments originated from suggestions
  - Editing-mode properly hides action buttons on both line-level and file-level comments

- e393781: Add "Create comment" shortcut button and dismiss control to chat action bar

  - "Create comment" button appears when chat is opened from a diff line gutter icon, sending structured line metadata to the agent
  - Dismiss (×) button on the action bar to hide stale shortcuts mid-conversation
  - `chat.enable_shortcuts` config option to globally disable action bar shortcuts

- 6bb675f: Add copy-to-clipboard button on assistant chat messages for quick copying of raw markdown content
- 9a93ba9: Add chat instructions to repository settings for customizing chat session system prompts
- 506443b: Add session picker dropdown to chat panel

  The chat panel header now includes a dropdown to switch between previous
  conversations for the current review. Each session shows a preview of the first
  message and a relative timestamp, with the active session highlighted. Sessions
  are listed in most-recently-used order.

- dcb5a64: Chat with AI agent about review suggestions via Pi RPC
- 4f12587: Add context files feature: pin non-diff file ranges into the diff panel for review context. Context file headers include viewed checkbox, comment, chat, and collapse controls matching regular diff files. File navigator sidebar renamed and unified diff-file validation covers both PR and local review modes.
- ba5f6de: Add flexible panel group layout for Review and Chat panels with four arrangement options (side-by-side, stacked, and flipped variants)
- 7a2d34a: Add "Chat about this run" button to analysis history popover, allowing users to chat about any previous analysis run — not just the latest
- 62fbf54: Broadcast review events via the existing chat SSE connection so the frontend auto-refreshes comments, suggestions, and analysis results without a manual reload. Eliminates the second EventSource connection and adds background-tab recovery via visibilitychange.

### Patch Changes

- bc2a0be: Fix analysis runs dropdown being overlapped by the review panel resize handle due to CSS stacking context
- 9321adc: Auto-add context file when clicking a chat file link that references a non-diff file
- 52bdf02: Auto-add context file when commenting on a file outside the diff

  When a comment is created on a file not in the PR diff, the server now automatically creates a context file entry so the file appears in the diff panel. Inline comments on context file lines are also rendered correctly. Includes filesystem validation for context file paths and proper handling of multiple context file ranges per file.

- 2995050: Broadcast `review:analysis_started` SSE event so browser UI updates when chat agent triggers analysis
- e393781: Add dismiss (×) button to chat action bar and `chat.enable_shortcuts` config option

  - Small × button on the action bar to hide stale shortcut buttons mid-conversation
  - `chat: { enable_shortcuts: false }` in config globally disables action bar shortcuts
  - One-level deep merge for nested config objects prevents silent loss of defaults

- 83e2748: Enhance chat agent with task extension and review context guidance

  - Load the task extension (`-e .pi/extensions/task`) for chat agent sessions, enabling subagent delegation
  - Add review context to the system prompt so the agent knows the correct `git diff` command for the review type (local vs PR)
  - Pass the absolute path to the pair-review-api SKILL.md in the system prompt to reduce agent fumbling
  - Fix skill file read suppression to check both `path` and `file_path` arg names

- 8e6029b: Fix chat auto-scroll fighting user during streaming responses. The chat panel no longer yanks the viewport to the bottom on every streaming chunk — if the user scrolls up, auto-scroll disengages and a "New content" pill appears. Clicking the pill or scrolling back to the bottom re-engages auto-scroll. User-initiated actions (sending messages, adding context cards) always scroll into view.
- 396bc3b: Add chat buttons to collapsed AI suggestions and Review panel findings for easier access to chat context
- e7b9bd3: Enrich chat context with diff hunks so the AI agent receives actual code when discussing suggestions or comments
- e8e9672: Add domain model to chat system prompt so the agent understands comments, suggestions, and analysis runs on every turn
- a367391: Polish chat panel: rolling transient tool badges, markdown rendering in context cards, and rich hover tooltips for suggestion/comment context
- 52b419b: Add dismiss buttons to chat panel action bar for suggestions and comments
- d725707: Auto-expand collapsed diff hunks when comments target hidden lines, and add a REST endpoint for agents to explicitly expand hunks via SSE
- e14482a: Fix chat agent CWD to use the review's worktree directory instead of the server's working directory. For PR reviews, the worktree path is now resolved from the worktrees table (matching analysis behavior). Previously, the chat agent could not explore the codebase in PR mode because it launched in the wrong directory.
- 6677758: Fix chat showing as unavailable on first load

  Await provider availability check before the server starts listening so the
  `/api/config` endpoint returns accurate `pi_available` status on the very first
  request. Previously the check ran in the background after `app.listen()`,
  causing a race where the frontend would fetch config before the cache was
  populated, making chat appear unavailable until a page reload.

- a047852: Fix chat panel layout issues: file location links now wrap within chat bubbles instead of overflowing, and panel resize constraints are dynamic based on viewport width. In vertical layout, closing the Review panel no longer locks the Chat panel at a fixed width — the per-panel resize handle is restored so the Chat panel can be freely resized.
- 84ff596: Fix review panel comment items being too short to accommodate stacked chat and dismiss buttons. Comment items now match the height of AI suggestion items.
- ec37372: Fix duplicate context file entries in sidebar nav and diff panel when the same file has multiple context ranges. Sidebar now deduplicates by path and yields to diff files; diff panel merges ranges into a single wrapper with per-chunk dismiss buttons.
- a78f818: Fix context files disappearing from the diff panel on review reload by clearing stale in-memory state in `renderDiff()` so that `loadContextFiles()` correctly re-renders them
- 62354d5: Prevent direct status transition to "adopted" and add atomic /adopt endpoint

  - Reject "adopted" in POST /suggestions/:id/status with 400 pointing to proper endpoints
  - Add POST /suggestions/:id/adopt for atomic adopt-as-is (creates linked user comment + sets status in one request)
  - Wrap /adopt and /edit DB operations in transactions for true atomicity
  - Migrate frontend adoption paths to use /adopt endpoint instead of two-request dance
  - Harmonize CATEGORY_EMOJI_MAP across all four locations to match AI prompt schema
  - Update pair-review-api skill documentation

- f4a7ca1: Gate chat panel behind config and Pi availability

  Chat UI is now hidden by default until both `enable_chat` is true in config and
  the Pi AI provider is detected. Three states control visibility: `disabled`
  (chat feature off — everything hidden), `unavailable` (enabled but Pi not
  installed — toggle button shown grayed-out with tooltip), and `available` (fully
  functional). Early inline script in HTML prevents flash of chat UI before config
  loads.

- 887041d: Hide tool badges for internal API calls in chat panel

  Suppress tool_use SSE events when the chat agent curls the pair-review server's own API, so implementation-detail badges don't appear in the chat panel. The regex is port-scoped to avoid accidentally hiding calls to other local services.

- e75ba8c: Hide skill file read from chat UI

  Suppress the Read tool badge when the chat agent loads the pair-review-api skill file, and instruct the agent not to mention it.

- fe6071e: Persist analysis tier on the analysis_runs database record instead of deriving it from the model name at query time
- 868f628: Add personality directives to chat system prompt and prevent direct SQLite access
- 3e9edd5: Fix chat panel suggestion bugs: hide lingering context tooltip when removing a pending suggestion card, and prevent "Chat" on a suggestion from loading the previous session instead of staying in the current new conversation
- e117b99: Update built-in model definitions for Gemini, Copilot, and Cursor Agent providers

  - Gemini: Drop `-preview` suffix from gemini-3-flash and gemini-3-pro (with aliases for backward compat), add gemini-3.1-pro
  - Copilot: Add claude-sonnet-4.6 (new default), gpt-5.3-codex, claude-opus-4.6-fast; demote sonnet-4.5
  - Cursor Agent: Add sonnet-4.6-thinking (new default), gemini-3.1-pro, gpt-5.3-codex-xhigh; demote sonnet-4.5-thinking
  - Extract default model constants to reduce duplication across constructor and getDefaultModel()

## 1.6.2

### Patch Changes

- 37c2bb3: Add Sonnet 4.6 model to Claude provider and fix model definitions

  - Add `sonnet-4.6` entry with pinned `cli_model: 'claude-sonnet-4-6'`
  - Rename `sonnet` entry to `sonnet-4.5` with pinned `cli_model: 'claude-sonnet-4.5'`
  - Move `opus-4.5` to end of model list so Opus 4.6 variants appear together
  - Fix `opus-4.5` tier from `balanced` to `thorough`
  - Fix `sonnet-4.5` badgeClass to `badge-balanced` to match its positioning

- 4287107: Add missing `showInfo()` method to Toast component

  The Toast class only defined `showSuccess`, `showError`, and `showWarning`, but `showInfo` was called in three places, causing runtime errors. Added the method with a GitHub-style info icon and blue styling for both light and dark themes.

- ee88013: Fix consolidation/orchestration streaming text not appearing in the progress modal during analysis
- 135008a: Fix progress modal not appearing on page refresh during single-model analysis

## 1.6.1

### Patch Changes

- c9d8788: Fix council config immediately showing as dirty when selecting a saved council from the dropdown

## 1.6.0

### Minor Changes

- 2b05496: Add configurable database names for per-worktree isolation. Set `db_name` in config or `PAIR_REVIEW_DB_NAME` env var to use a custom database file, preventing schema conflicts when switching branches during development. Also supports local `.pair-review/config.json` overrides.

### Patch Changes

- 633c49f: Add reasoning field to AI suggestions showing step-by-step explanation of why issues were flagged
- 51bd27e: Show reasoning popover button on collapsed AI suggestions alongside the restore button
- a0ee5c1: Add reasoning popover to AI suggestions with brain icon button in header

## 1.5.1

### Patch Changes

- 531d717: Fix cancelled analysis runs incorrectly showing as completed due to race condition
- 6e659d0: Fix council save button incorrectly prompting for a name when saving existing councils. Style save buttons blue to make unsaved changes more visible.
- fe3ccfb: Fix fork PR fetching by resolving the correct git remote for the base repository
- c2e13af: Fix progress dialog not reopening when clicking Analyzing button during single-model analysis

## 1.5.0

### Minor Changes

- 8f300d5: Add review-requests skill to batch-open outstanding GitHub review requests with auto-analysis
- e9d7642: Add Review Council for multi-model analysis with parallel voices, per-level consolidation, and cross-level orchestration. Includes council configuration UI with participant cards, slider toggles, dirty state tracking, auto-save, and a new hierarchical progress dialog showing per-participant status.

### Patch Changes

- 12487f5: Add council card UI and model card improvements to repo settings: council participant cards with speech-bubble arrows, static model display cards, CSS custom properties for theme-consistent styling, and safer model resolution with optional chaining.

## 1.4.4

### Patch Changes

- 3eabc92: Forbid openai/o3-pro from review model selection due to extreme cost

## 1.4.3

### Patch Changes

- e4ee85c: Fix suggestion on modified lines including both old and new line content by making getCodeFromLines always filter by side, defaulting to RIGHT when not provided
- c30b251: Fix _f_ function context markers being lost during upward gap expansion. Stranded markers are now relocated to the nearest remaining gap boundary instead of being removed, preserving function scope context for collapsed code sections.

## 1.4.2

### Patch Changes

- cd4c3ba: Fix shell quoting across all AI providers when using multi-word CLI commands (e.g. `devx claude --`). The original regex in Claude's `_quoteShellArgs()` used `[]` which JavaScript treats as an empty character class matching nothing, so arguments with shell metacharacters like `Bash(git diff*)` were never quoted. Extracted a shared `quoteShellArgs()` utility into the base provider module and applied it to all 7 providers: Claude, Gemini, Copilot, Codex, Pi, OpenCode, and Cursor Agent.
- 83d7c3b: Route index page review starts through the setup page to show step-by-step progress matching the MCP/CLI flow, and fix bfcache form state bug
- 4157d8b: Update AI provider model configurations for Codex, Copilot, Cursor Agent, and Gemini providers

## 1.4.1

### Patch Changes

- d8f8bfb: Fix stale-check fetch blocking dialog by using AbortController

  The stale-check fetch used a simple sequential `await fetch()` with no timeout. If the
  underlying HTTP connection hung (e.g., slow git commands on some machines), it could
  exhaust the browser's per-origin connection limit (~6), blocking subsequent fetches and
  delaying or preventing the analysis config dialog from appearing.

  Switch to AbortController with a 2-second timeout so the fetch is truly cancelled,
  immediately freeing the connection. Additionally, run the stale check in parallel with
  the settings fetches via Promise.all to minimize dialog delay. Applied to both local
  and PR mode.

- 04465a9: Improve GitHub token help in web UI to match CLI quality: direct link to token creation page, required scopes, and GITHUB_TOKEN environment variable option

## 1.4.0

### Minor Changes

- 00f4cb8: Add Pi coding agent as a new AI provider with full feature parity
- b8f3d99: Add local reviews list to index page with browse, inline delete, and session management
- 1b50085: Add Pi task extension and review model guidance skill

  - Task extension (`.pi/extensions/task/`) provides a generic subagent tool for Pi that spawns isolated `pi` subprocess with full tool access, supporting single and parallel execution with per-task model selection
  - Review model guidance skill (`.pi/skills/review-model-guidance/`) teaches Pi when and how to switch models during code review, with model-specific recommendations for different review tasks

- eaad08a: Integrate Pi task extension into pi-provider

  - Pi provider now loads the task extension via `-e`, giving the model a subagent tool for delegating work to isolated subprocesses during analysis
  - Task extension propagates parent's active tool list to subtasks, preserving read-only security restrictions
  - PI_CMD environment variable propagated to subtasks for wrapper compatibility (e.g., `devx pi --`)
  - Auto-discovery disabled (`--no-extensions`, `--no-skills`, `--no-prompt-templates`) for deterministic runs
  - Full CLI command logged at debug level on every pi spawn

- 6ad494c: Add Review Roulette mode for Pi provider

  - New 'review-roulette' analysis mode dispatches reviews to 3 randomly-selected reasoning models in parallel for diverse perspectives
  - Skill instructs Pi to discover available thinking-capable models, pick 3 from different providers, forward the full review prompt, and merge all suggestions with model-attributed summaries
  - PI_TASK_MAX_DEPTH set to 2 for roulette mode so review subtasks can use their own subtasks for large PRs
  - Env merge ordering fixed: PI_TASK_MAX_DEPTH is an overridable default, PI_CMD always wins from the resolved command

## 1.3.3

### Patch Changes

- 894d8f0: Fix JSON extraction from LLM responses that contain preamble text before JSON output

## 1.3.2

### Patch Changes

- d1d43ee: Expand Claude Opus model definitions with granular variants and make Opus the default model

  - Replace single `opus` model with five variants: `opus-4.5`, `opus-4.6-low`, `opus-4.6-medium`, `opus` (high effort, default), and `opus-4.6-1m` (1M context)
  - Add `cli_model` field to decouple app-level model ID from CLI `--model` argument
  - Add `env` and `extra_args` support with three-way merge (built-in → provider config → per-model config)
  - Add alias support (`opus-4.6-high` resolves to `opus`)
  - Extract `_resolveModelConfig()` to consolidate model lookup logic
  - Extract `_quoteShellArgs()` for shell-safe argument quoting with POSIX escaping
  - Update default model from `sonnet` to `opus` across all code paths
  - Remove hardcoded fallback model list from repo-settings frontend

- cb52043: Fix server crash from unhandled EPIPE error when AI provider process exits before stdin write completes

## 1.3.1

### Patch Changes

- db90e67: Fix clearing user comments not working after diff refresh

  After refreshing the diff (in both Local and PR mode), the DOM is cleared by `renderDiff()` but comments and AI suggestions were not re-rendered. This caused `clearAllUserComments()` to find zero DOM elements and bail with "No comments to clear". Now both `refreshDiff()` and `refreshPR()` reload user comments and AI suggestions after re-rendering the diff, preserving the selected analysis run ID.

- e0f7360: Add pagination to the index page worktree list with "Show more" button. Uses cursor-based pagination for stability during background stale cleanup.

## 1.3.0

### Minor Changes

- 52784e1: Add monorepo sparse-checkout support

  - New `monorepos` config option to specify explicit paths for large monorepos with `~` expansion
  - Monorepo paths take highest priority (Tier -1) in repository discovery
  - Auto-detect and expand sparse-checkout to include all PR directories
  - Inject sparse-checkout guidance into Level 3 analysis prompts so AI agents know they can run `git sparse-checkout add` to explore related code

## 1.2.2

### Patch Changes

- 883996c: Fix repository location validation when reviewing PRs from different repositories

  Previously, when running `pair-review <PR-URL>` from a directory containing a different repository, the current working directory was incorrectly registered as the repository location. This caused git operations to fail with errors like "couldn't find remote ref" because the wrong repository was being used.

  Now the current directory is validated against the target PR's owner/repo before use. If there's a mismatch, pair-review falls back to finding an existing checkout or cloning the repository to `~/.pair-review/repos/`.

## 1.2.1

### Patch Changes

- 36ecef0: Fix release script to commit all version-bumped files

  The release script was staging plugin version files but never committing them,
  leaving uncommitted changes after each release. This change disables changeset's
  auto-commit and instead commits all version-related files (package.json,
  package-lock.json, CHANGELOG.md, plugin manifests) in a single explicit commit.

## 1.2.0

### Minor Changes

- 789ea9a: Add Cursor Agent CLI as a new AI provider with streaming JSON output, sandbox mode, and built-in model definitions
- fdad840: Enhance code-critic:loop skill with history tracking and merge readiness

  - Add directory-based history structure (.critic-loop/{id}/) with numbered analysis and implementation files that persist across iterations
  - Aggregate custom instructions into analysis with objective context, iteration tracking, and history references to prevent re-suggesting already-addressed issues
  - Add merge readiness assessment (ready/needs-fixes/blocked) to analysis output for smarter completion logic
  - Update evaluation to stop early when merge readiness is "ready" instead of chasing perfection to max iterations
  - Add implementation summary files documenting what was built/fixed in each iteration
  - Fix iteration naming ambiguity: clarify that `iteration: 0` tracks completed cycles, use glob patterns instead of bash-like notation, and introduce explicit `CURRENT = N + 1` variable to eliminate off-by-one confusion

- c0ee7bc: Add MCP server and Claude Code plugins for AI coding agent integration

  - Expose MCP server via `--mcp` stdio transport and `/mcp` HTTP endpoint with tools for reading review comments, AI suggestions, analysis runs, and prompts, plus triggering new analyses
  - Ship two Claude Code plugins: `code-critic` (standalone three-level analysis and critic-loop skills) and `pair-review` (app-integrated review, feedback, and analysis skills)
  - Add setup UI with SSE progress streaming for PR and local review initialization
  - Add external analysis results import endpoint so standalone analysis can push results into the web UI
  - Change default port from 3000 to 7247 to avoid conflicts with common dev servers

- 8785ab1: Add provider availability checking at server startup

  - Check all AI providers in the background when server starts, caching availability status
  - Default provider is checked first for faster initial availability
  - Claude provider now uses fast `claude --version` check instead of running a prompt
  - Analysis config modal only shows available providers (unavailable ones are hidden)
  - Added refresh button to manually re-check provider availability
  - Provider buttons now wrap to multiple lines when there are many providers
  - Shows helpful message when no providers are available
  - Auto-selects first available provider if currently selected one becomes unavailable

## 1.1.1

### Patch Changes

- 637212a: Fix Markdown syntax highlighting so underscores within words (e.g. `update_policy`) are no longer incorrectly treated as italic/bold markers. Added `fixMarkdownHighlighting()` post-processing that strips mid-word emphasis/strong spans from highlight.js output.
- 523866a: Add hover-to-copy for branch name on the PR page toolbar, mirroring the existing hover-to-copy SHA functionality.

## 1.1.0

### Minor Changes

- b120f82: Add GitHub Action review mode for CI-based code reviews

  - New `--ai-review` flag that runs AI analysis and submits a published review (COMMENT event) to GitHub, designed for CI pipelines
  - Auto-detect PR number, owner, and repo from GitHub Actions environment variables (`GITHUB_REPOSITORY`, `GITHUB_REF`, `GITHUB_EVENT_PATH`)
  - New `--use-checkout` flag to skip worktree creation and use the current working directory (automatic in GitHub Actions)
  - Support `PAIR_REVIEW_MAX_BUDGET_USD` environment variable to cap Claude API spend per review
  - Include a ready-to-use GitHub Actions workflow (`.github/workflows/ai-review.yml`)
  - Drop the `validateToken()` pre-flight call that failed with `GITHUB_TOKEN` in Actions ("Resource not accessible by integration")
  - Show AI suggestions with `submitted` status in the web UI after headless review

- d0ef29b: Add keyboard shortcuts for common operations

  - Press `?` to show keyboard shortcuts help overlay
  - Press `c c` to copy all comments to clipboard as markdown
  - Press `c x` to clear all comments (with confirmation)
  - Press `j`/`k` to navigate between AI suggestions
  - Press `Enter` to confirm dialogs, `Escape` to cancel

  Shortcuts use chord detection (e.g., press `c` then `c` within 500ms) and are disabled when typing in input fields or when modals are open.

- 6284608: Add OpenCode as AI provider with configurable models system

  - Add OpenCode provider for flexible model configuration via CLI
  - Introduce `providers` config section for customizing any provider's models, command, extra_args, and env
  - Rename config keys: `provider` → `default_provider`, `model` → `default_model` (with auto-migration)
  - Add `config.example.json` reference file copied to user's config directory on first run
  - Support model tiers: fast, balanced, thorough (with free/premium as aliases)

- 5c4cada: Add GitHub draft review tracking with `github_reviews` table

  - Track GitHub review submissions in a new `github_reviews` table with full lifecycle management (pending, submitted, dismissed)
  - Detect existing pending drafts on GitHub and add comments to them instead of creating duplicate reviews
  - Sync draft state with GitHub, including drafts created outside pair-review
  - Show pending draft indicator in toolbar and context-aware labels in the Submit Review dialog
  - Unify CLI `--ai-draft` and web UI to use the same GraphQL API and database tracking

- faffdeb: Add option to skip Level 3 codebase-wide analysis

  - Added "Analysis Scope" section to the AI Analysis config modal with a checkbox to skip Level 3 analysis
  - Fast-tier models automatically have Level 3 skipped with an informational banner explaining why
  - Switching between model tiers automatically updates the checkbox state to match
  - Backend properly handles skipped Level 3 by passing empty results to orchestration
  - Reduces analysis time for simple PRs or when using faster models

- 4a56ec7: Show real-time AI activity snippets in the progress modal during analysis

  - Display live assistant text and tool usage under each analysis level while running
  - Side-channel StreamParser reads provider stdout incrementally without affecting existing output handling
  - Support streaming from Claude, Codex, Gemini, and OpenCode providers (Copilot excluded — no JSONL output)
  - Smart filtering: prefer assistant text, show tool calls only after 2s gap
  - Throttled broadcasts (300ms per level) to avoid UI flicker
  - Strip worktree path prefixes from file paths for cleaner display
  - Extract meaningful detail from tool calls: commands, file paths (snake_case and camelCase), and Task descriptions

- bdcdc37: Add `--yolo` flag to skip fine-grained AI provider permission restrictions

### Patch Changes

- 0fb3683: Fix AI suggestions from `--ai-draft` not appearing in web UI

  - Include `'draft'` status in AI suggestions API query filters so suggestions submitted via `--ai-draft` remain visible when viewing the PR in the browser

## 1.0.7

### Patch Changes

- b9a4663: Support .gitattributes generated file detection in local mode, collapsing linguist-generated files in the diff UI to match PR mode behavior

## 1.0.6

### Patch Changes

- 724ecb2: Fix file-level user comment styling to match line-level comments

  - Add purple gradient background, border, and shadow to file-level user comment cards in both light and dark themes
  - Use `var(--file-comment-bg)` as gradient end color so cards blend with their container zone background
  - Set file-comment headers to transparent so the gradient shows through consistently

- 12c8b47: Fix duplicate lines in diff display for new files

  - New files showed all added lines AND an expandable "hidden lines" gap that, when expanded, repeated the entire file content
  - Root cause: `patch.split('\n')` on newline-terminated diff output produces a trailing empty string that gets misclassified as a context line with oldNumber=0, making `prevBlockEnd.old = 0` instead of staying unset — this caused the EOF gap check to pass when it shouldn't
  - Strip trailing empty strings from parsed hunk blocks before rendering
  - Tighten EOF gap guard from `prevBlockEnd.old + 1 > 0` to `prevBlockEnd.old > 0` so files with no old-side content (new files) never get a trailing expand section
  - Also guard EOF validation to immediately remove gaps with startLine <= 0

- 52ef1e1: Sharpen orchestration prompts to focus on synthesis over revalidation. Replace generic line number guidance with orchestration-specific guidance that preserves analysis results while retaining investigative capability. Remove file-line-counts section and dead code chain. Clean up unused fileLineCountMap parameter threading.

## 1.0.5

### Patch Changes

- bf87dc9: Fix AI suggestions not displayed for renamed files and improve rename UI

  - Resolve git rename syntax upstream in `getChangedFiles()` so plain new filenames flow through the DOM consistently
  - Display GitHub-style rename icon in file navigator sidebar with tooltip showing old path
  - Show old → new path in diff file headers for renamed files
  - Distinguish pure renames from renamed+modified files in sidebar status
  - Color additions green and deletions red independently in file navigator
  - Fix leading-slash and double-slash bugs in rename path resolution
  - Support compact rename syntax without spaces around arrow

## 1.0.4

### Patch Changes

- 3aff8c4: Fix dismissing AI suggestions when multiple suggestions exist on the same line

  - Fix `collapseAISuggestion` to target the correct suggestion div instead of always finding the first one via `querySelector('.ai-suggestion')`
  - Move `hiddenForAdoption` tracking from the row element to individual suggestion divs so each suggestion is tracked independently
  - Move `hiddenForAdoption` assignment inside the null guard to prevent errors when the suggestion div is not found
  - Only set `hiddenForAdoption` when the suggestion status is `adopted`, not for other dismiss reasons

- 3a81a20: Fix suggestion line text extraction to use correct side when inserting suggestions on modified lines

## 1.0.3

### Patch Changes

- c4fba4b: Fix panel width CSS variable and layout issues

  - Fix --sidebar-width and --ai-panel-width CSS variables not updating when panels collapse
  - Fix flicker when toggling file navigator sidebar by removing max-width transitions and batching updates in requestAnimationFrame
  - Fix asymmetric spacing on comments and suggestions using margin: auto and reduced max-width padding
  - Extract helper method for sidebar initialization and improve code consistency

- 925d8d3: Fix comment count synchronization issues

  - Fixed ReviewModal.submitReview() and PRManager.submitReview() to count both line-level and file-level comments for validation
  - Added updateSegmentCounts() call in AIPanel.updateComment() to ensure UI updates when comment status changes
  - Added documentation explaining the intentional difference between segment counts (inbox size) and submission counts (active only)

## 1.0.2

### Patch Changes

- e21c103: Fixed large reviews failing to submit to GitHub. Reviews with many comments are now submitted in batches with automatic retry logic, removing the previous limitation on comment count.
- 0488753: Disable hooks when invoking Claude CLI for AI analysis

  When pair-review invokes Claude CLI for AI analysis, it now passes `--settings '{"disableAllHooks":true}'` to prevent project-configured hooks from running during the analysis. This avoids slowdowns or interference from hooks configured in the repository being reviewed.

- c624e5c: Add GitHub-style emoji support in comments

  - Render emoji shortcodes (e.g., `:smile:`) as actual emoji in displayed comments
  - Add autocomplete popup when typing `:` in comment textareas with keyboard navigation

- 22fec3b: Fix unreliable Clear All button in review dropdown menu

  The Clear All button in the split button dropdown was sometimes unresponsive, requiring a page refresh. This was caused by event listeners being orphaned when the dropdown menu was rebuilt during async operations. Fixed by using event delegation so clicks are always handled regardless of DOM updates.

- 336220e: Fix text wrapping in diff panel suggestions and comments

  AI suggestions and user comments now wrap long text properly instead of overflowing the diff panel.

- 2dfda66: Add help modal and improve onboarding experience

  - Add help modal with "?" button in header for accessing help anytime
  - Fix loading state flash where help content briefly appeared before reviews loaded
  - Include local mode instructions (`--local [path]`) in help content
  - Dynamically show correct command based on npx vs npm install
  - Add ARIA attributes for accessibility (role="dialog", aria-labelledby, aria-modal)
  - Add E2E tests for help modal interactions

- fb0e1d7: Added LLM-based JSON extraction fallback for all AI providers. When regex-based JSON extraction fails to parse AI responses, providers now attempt to use a fast-tier LLM to extract the JSON content, improving reliability of AI analysis across all providers.
- 7901880: Pass full suggestion JSON to orchestration level instead of truncated text. Previously, the orchestration AI received only partial data (truncated descriptions, missing line_end, old_or_new, suggestion, and confidence fields), forcing it to re-derive information already computed by lower analysis levels. Now orchestration receives complete suggestion data, enabling accurate deduplication, proper confidence aggregation, and correct line positioning for comments.

## 1.0.1

### Patch Changes

- 12ec0ff: Add first-run welcome message with getting started guidance
- 47a5dd8: Fixed restoring dismissed AI suggestions when multiple suggestions target the same line. Previously, clicking "Restore" on the second suggestion would incorrectly restore the first one.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.0.0 - 2025-01-22

### Added

- Initial release of pair-review
- AI-powered code review assistance for GitHub pull requests
- Local mode for reviewing uncommitted changes
- Support for multiple AI providers: Claude CLI, Gemini CLI, OpenAI Codex
- GitHub-familiar diff view with inline comments
- Three-level AI analysis (isolation, file context, codebase context)
- SQLite database for local storage of reviews and drafts
- Dark and light theme support
- CLI commands: `pair-review <PR>` and `git-diff-lines`
