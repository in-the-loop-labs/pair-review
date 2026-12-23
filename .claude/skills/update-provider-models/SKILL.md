# Update Provider Models

Update the built-in model configurations for pair-review's AI providers. This skill
guides you through checking each provider's CLI for available models, gathering
recommendations, and updating the source code.

## When to Use

Run this skill periodically (e.g., monthly) or when new model releases are announced
for any of the supported AI providers. Skip providers that were recently updated.

## Providers to Update

The providers are defined in `src/ai/` with these files:
- `antigravity-provider.js` - Antigravity CLI (`agy`) models
- `codex-provider.js` - OpenAI Codex CLI models
- `copilot-provider.js` - GitHub Copilot CLI models
- `cursor-agent-provider.js` - Cursor Agent CLI models
- `opencode-provider.js` - OpenCode CLI (no built-in models, config-only)
- `claude-provider.js` - Anthropic Claude CLI models
- `pi-provider.js` - Pi coding agent models
- `omp-provider.js` - OMP / Oh My Pi CLI (`omp`, a Pi fork; only a `default` mode built in, real models are config-only)
- `muse-provider.js` - Meta Muse Code CLI (`muse`) models

Each provider file has a `*_MODELS` array at the top defining models with:
- `id`: The CLI model identifier (passed to `--model` flag)
- `name`: Display name in the UI
- `tier`: One of `fast`, `balanced`, `thorough` (or `free`, `premium`)
- `tagline`, `description`, `badge`, `badgeClass`: UI metadata
- `default: true`: Marks the default model for the provider
- `aliases`: Optional extra ids that resolve to this entry (used to keep saved
  councils/configs working when an id is renamed, and for Claude's bare `opus`/`fable`
  generation aliases, which move to the newest generation on each update)

## Ground Rules for Probing

- **Never trust a CLI's own model listing over a live probe.** Installed binaries lag
  the backend: on 2026-09-06 `agy models` (agy 1.0.16) did not list Gemini 3.8 Flash,
  and Muse's cached catalog did not list Spark 1.3, yet both ids ran fine. Conversely,
  ids a provider file still carries may be dead (gpt-5.4, gemini-3.5-flash). Probe every
  id you keep AND every id you add.
- **Probe every provider's fast-tier entry on every run**, even when nothing else in
  that provider changes. The first `fast` entry serves JSON extraction and hunk
  summaries (`AIProvider.getFastTierModel`; guided tours use the provider default,
  not the fast tier), so a dead one breaks both silently:
  `gpt-5.4-mini` was retired for ChatGPT sign-in on 2026-08-31 while it was Codex's
  only fast entry, and nobody noticed until the 2026-09-22 run.
- **macOS has no `timeout`.** Wrap probes with perl instead:
  ```
  perl -e 'alarm 120; exec @ARGV' <cli> <args...>
  ```
- Run probes from the scratchpad directory (some CLIs treat cwd as a workspace) and
  run slow batches with `run_in_background`.
- Do not print `~/.pair-review/config.json` wholesale — it holds tokens. Grep only the
  `command` lines you need.

## Step-by-Step Process

### 1. Check CLI Overrides

Look at `providers.<id>.command` in `~/.pair-review/config.json` for each provider
(grep for `"command"`; do not dump the file).

### 2. Check CLI Availability

For each provider, run:
```
<cli> --version
```
Using the command from config if overridden. Skip providers whose CLI is not installed.
If a CLI is missing or clearly stale, tell the user which one and let them install or
update it rather than self-updating (`agy update`, `codex update`, muse's launcher
script auto-updates hourly).

### 3. List Available Models

Each CLI has different model listing commands:
- **Antigravity**: `agy models` lists what the *installed binary* knows (e.g.
  `gemini-4-neon-high	Gemini Neon (High)` — slug, tab, display name), which
  reflects the account's plan. **Pass ids, never display labels**: labels get
  renamed (on 2026-12-22 `Gemini 4 Neon (High)` was rejected as `not recognized`
  because it had become `Gemini Neon (High)`; the ids did not change).
  Backend models can appear here with no CLI changelog entry (Gemini 4 Hydrogen,
  2026-11-12). agy **updates itself silently on first use** (1.3.5 → 1.5.7 mid-run on 2026-11-12), so re-check
  `agy --version` after your first real call, then compare against `agy changelog`.
  Probe an id directly:
  ```
  agy -p 'Reply with your exact model name and nothing else' --model <id> --dangerously-skip-permissions --print-timeout 2m
  ```
  A valid id answers with the model name and exits 0. An unknown id exits 1 and prints
  the available-model listing (agy no longer falls back to its default silently). The
  provider's clean ids (`gemini-4-hydrogen-low`) are what built-ins pass.
  This only proves the id. The provider sends its prompt on stdin without `-p`, because
  agy ignores stdin when `-p` is given (1.6.2), so also pipe a prompt in:
  `echo 'Reply with OK' | agy --model <id> --print-timeout 2m`.
  The model's reply never states its effort. To see which variant actually ran, add
  `--log-file <path>` and grep it for `model alias ... resolved to` or
  `Propagating selected model override ... label=`. Bare slugs resolve to the
  model's server-default effort, which varies by model: **Medium** for Argon
  (`gemini-4-argon` → `gemini-4-argon-medium`), **High** for Neon (`gemini-4-neon`
  → `gemini-4-neon-high`, agy 1.5.12; Google's docs gave Medium for Neon on
  2026-12-22). Probe a bare slug before aliasing it onto an entry, and keep the
  effort in every built-in id.
  A plan-gated model answers differently from an unknown one: on 2026-10-14 (agy
  1.3.5) `--model 'Gemini 4 Argon'` failed with `"Gemini 4 Argon" is unavailable:
  Gemini 4 Argon is currently available to Ultra plan subscribers`, while other
  forms failed with `is not recognized`. The "unavailable" message proves the id is
  real; keep such an entry even though our account cannot run it. agy also has `--effort`, but it is
  rejected (`--effort is not supported for model ...`) for display names and
  plan-gated slugs, so built-ins keep effort in the id.
- **Codex**: No `--list-models` flag, but the CLI caches the backend catalog at
  `~/.codex/models_cache.json` (`models[]` with `slug`, `display_name`, `description`,
  `visibility` (`list`/`hide`), `supported_reasoning_levels[].effort`,
  `default_reasoning_level`, `context_window`; top-level `fetched_at`, `client_version`).
  That file is the best local source of new slugs. Confirm with a probe:
  ```
  codex exec -m <slug> -c model_reasoning_effort=low --skip-git-repo-check 'Reply with the single word OK'
  ```
  A retired slug fails with a 400 `The '<slug>' model is not supported when using Codex
  with a ChatGPT account`; a valid one prints OK. Before trusting that 400, compare
  `codex --version` with `client_version` in the cache and the latest Codex CLI
  release: on an older CLI a brand-new slug fails with the same 400 (GPT-6.2 on
  0.160.0, 2026-11-18, fine on 0.170.0). Ask the user to update the CLI and probe
  again before concluding a slug is retired or not rolled out. `codex exec` also prints a
  `reasoning effort: <level>` header line — grep it to confirm each effort level you
  ship actually took effect. Pricing is not in the cache — use web search
  (learn.chatgpt.com/docs/models, learn.chatgpt.com/docs/changelog).
- **Copilot**: No native list command. `copilot help config` lists `--model` choices
  but is frozen at the installed version; compare `copilot --version` with
  `npm view @github/copilot version` to spot a stale install. Authoritative sources:
  github/docs `data/tables/copilot/model-supported-clients.yml` (`cli:` column) and
  `model-deprecation-history.yml` (read with
  `gh api repos/github/docs/contents/data/tables/copilot/<file>`); exact ids and prices
  are in github/gh-aw `pkg/cli/data/models.json` under `providers["github-copilot"]`.
  An account denied by policy prints `Access denied by policy settings` for every id,
  including made-up ones, so that probe says nothing about an id.
- **Cursor Agent**: `cursor-agent --list-models`. Do not use the bare `agent` name:
  other tools install an `agent` binary too (on 2026-11-12 the Grok CLI's `agent`
  shadowed Cursor's on PATH). It needs `cursor-agent login` first; an unauthenticated
  CLI prints `No models available for this account`. Probe with
  `cursor-agent -p --output-format text --model <id> '...'`. cursor.com/docs/models
  lists names and prices but almost no CLI ids
- **OpenCode**: `opencode models` — lists all models in `provider/model-id` format (shows bundled + provider models)
- **Claude**: `claude --help` or check docs at code.claude.com/docs/en/cli-reference.
  Probing `--thinking enabled` is non-discriminating on CLI ≥ 2.1.280: the CLI
  normalizes it and answers cleanly even for adaptive-only models like Fable 5.1, so
  a clean answer does not prove older CLIs are safe. Decide the `--thinking adaptive`
  override from the API contract instead (code.claude.com/docs/en/model-config says
  which models cannot turn thinking off). Confirm effort precedence on the same page:
  `CLAUDE_CODE_EFFORT_LEVEL` is an explicit choice at the top of the precedence, so it
  applies to every model; Opus 5.5 defaults to `medium` in the CLI and ignores a
  top-level user `effortLevel`.
- **Pi**: `pi --list-models` — shows comprehensive table with provider, model, context, max-out, thinking, images columns.
- **OMP**: `omp models` (or `omp models --json`) — lists the catalog grouped by provider with context, max-out, thinking, images columns. `omp models find <substring>` searches; `omp models refresh` forces a fresh catalog fetch.
- **Muse**: No `models list` subcommand — and no models subcommand at all. Do not run
  `muse models`: with no matching subcommand, muse treats `models` as a prompt and tries to
  launch the interactive TUI. The locally cached catalog is a starting point but is
  **not authoritative** — it is only refreshed by the launcher on login and can lag a
  release by weeks (it still listed only 1.2 after 1.3 shipped):
  ```
  cat ~/.local/share/muse/model-catalog/*.json
  ```
  Each file is JSON with a `rows` array; the fields that matter are `model_id` (the value for
  `--model`), `display_label`, `is_default`, `context_limit`, and `cost`. Only the underlying
  CLI model ids appear here (`muse-spark-1.3`, `muse-spark-1.3-contributor`, older
  `muse-spark-1.2*`, `muse-wonder-1.0`) — not pair-review's reasoning-effort variants
  (see the note below). `muse-image-1.0` (no cost, no context) is an image-generation
  model; never add it as a review model.

  To confirm a specific id is valid, pass it with the prompt as a **positional
  argument** and an explicit, supported effort. An unknown id fails fast with exit 1 and
  ``model `X` does not exist or you lack access``:
  ```
  muse exec --model <ID> --reasoning-effort low "Reply with the single word OK"
  ```
  Do **not** pass `--reasoning-effort none` — the meta provider rejects it with exit 2
  and a usage dump, which looks like a bad model id but is not. Do **not** probe with
  `--prompt-file /dev/null` either: muse validates the prompt file before the model, so
  that form always dies on `--prompt-file /dev/null is not a regular file` and tells you
  nothing about the id.

  Also probe the effort levels you intend to ship. On 2026-09-06 `max` ran normally,
  while `ultra` printed `reasoning effort ultra is not available (gate
  ultra_reasoning_effort is closed); using xhigh` and silently ran at xhigh — an
  `-ultra` built-in would be a disguised `-xhigh`.

### 4. Get Model Recommendations for Code Review

For CLIs that are authenticated, ask them directly:
```
<cli> -p 'Given these available models: [list], recommend the best for each code review tier:
1. FAST: Quick surface-level review (cheap, fast)
2. BALANCED: Standard PR review (quality/cost ratio)
3. THOROUGH: Deep architectural review (most capable)
Recommend 1 model per tier and explain WHY for code review specifically.'
```

Also use web search to check:
- Latest benchmark results (DeepSWE v1.1 and Terminal-Bench are what vendors now publish; SWE-bench Verified is rarely reported)
- Model release announcements
- Pricing changes and retirement dates (Codex's changelog lists retirements per sign-in type)

### 5. Update the Provider Files

For each provider, update:
1. The `*_MODELS` array with new/changed model definitions. Change a default by
   moving the `default: true` flag — `getDefaultModel()` and the constructors derive
   from it (the base class returns the flagged id)
2. The JSDoc comments describing the models
3. Keep the tier structure: fast, balanced (default), thorough — every tier must keep at
   least one live entry after removals
4. Retired ids: remove the entry and list it in the JSDoc "Deprecated" line. Add an
   `aliases` entry pointing at a successor only when the successor is the same model
   line at the same price and effort (e.g. `gemini-3.5-flash-low` → `gemini-3.8-flash-low`,
   `muse-spark-1.2-high` → `muse-spark-1.3-high`; a "Two generations per line" trim,
   below, needs only the same line and effort); never alias a dead id onto a
   different model family, an explicit unknown-model error is better than a silent swap.
   For a same-line point release the provider decides: Claude and Codex keep the
   latest two versions of each line (see "Two generations per line" below), so a
   council or config naming the previous version keeps it; lightly used providers
   such as Muse may replace the entries and alias the old ids onto the new generation
   in place. Bare generation aliases (Claude's `opus`, `fable`) are the exception to
   pinning: on each update, move every one to the newest generation's entry at its
   **High** twin (changed from XHigh on 2026-11-12: stock configs resolve through
   these aliases, so they should run at the same sensible-cost effort as the
   default) — so configs naming the alias upgrade a generation without changing effort. The old generation
   stays available under its explicit ids
5. Sweep every other place that lists built-in ids: `config.example.json` `_comment`
   strings, the README provider tables, `src/main.js` `--model` help text, and the unit
   tests (`tests/unit/<provider>-provider.test.js`, `llm-extraction.test.js`,
   `shared.test.js`, `provider-model.test.js`, `stack-analysis-provider-model.test.js`)
6. Add a changeset under `.changeset/` per provider touched, bump level `patch` — adding, retiring, or re-tiering built-in models has always shipped as a patch (Opus 5, GPT-5.6, Fable 5.1 all did); reserve `minor` for a new provider, or for moving a bare alias that existing configs resolve through (installs change model without editing their config)

### 6. Verify Changes

After updating, run the test suite to ensure no regressions:
```
pnpm test
```

Leave changes uncommitted for the user to review.

## Model Tier Guidelines

- **fast**: Cheapest/fastest option. Good enough for lint-level issues, typos, obvious bugs.
  Examples: haiku, flash, mini variants
- **balanced**: Best quality-to-cost ratio. Default for most reviews. Should handle
  standard PR review well.
  Examples: sonnet, pro, standard codex variants
- **thorough**: Most capable regardless of cost. For deep architectural analysis,
  security review, complex multi-file changes.
  Examples: opus, pro-preview, codex-high/max variants

A new flagship does not automatically become the default. If it costs several times
the current default (GPT-6 Astra at $10/$50 vs Sol), add it to thorough and keep the
default where it is.

The counterpoint: a new model that is both newer and cheaper than the current
default's model takes the default, on its `-high` variant, but only once every
account the provider serves can run it. Opus 5.5 qualified ($4/$20 over Opus 5 at
$5/$25). The bare generation aliases (`opus`, `fable`) are separate from the
default: they move to the newest generation's High variant (step 5, item 4), not to
the default, so `opus` is `opus-5.6-high` while the default is `opus-5.5-high`.

Opus 5.6 ($4/$20) and Sonnet 5.6 ($2/$10) were added on 2026-12-21 at their 5.5
prices: 1M context, effort low to max (default medium), thinking cannot be turned
off (pin `--thinking adaptive`), Claude Code 2.1.354 or later. On Enterprise plans
both are off until an administrator enables them, and Opus 5.6 requires 30-day data
retention unless the organization is eligible for zero data retention. So Claude
keeps `opus-5.5-high` as the default, `sonnet-5.5-xhigh` as the first balanced
entry, and `haiku-5.5-medium` as the first fast entry, with the Recommended badges
on the first two. Move the default and first balanced entry to 5.6 once Enterprise
no longer requires admin enablement, the data retention condition no longer
excludes accounts, and Claude Code 2.1.354 is widely installed.

GPT-6 Sol/Luna did not qualify for the default either (2026-09-22): access was
still rolling out and required Enterprise administrator enablement. The GPT-6.1 Sol update (2026-10-03) also
keeps the new model opt-in: Enterprise and Edu administrators must enable it,
and selecting it locally does not grant access. See
[workspace model availability](https://learn.chatgpt.com/docs/enterprise/workspace-model-availability).
Codex's `testAvailability()` only runs `codex --version`, and model rejection
does not trigger a fallback, so an inaccessible default fails automatic analyses.
Codex keeps `gpt-5.6-sol-high` as the default, `gpt-5.6-terra-xhigh` as the first
balanced entry (provider-switch selection and resolver fallback), and
`gpt-5.6-luna-low` as the first fast entry (JSON extraction and hunk summaries).
GPT-6, GPT-6.1, GPT-6.2, and GPT-6.3 entries remain explicit choices with access
requirements in their descriptions. The same access bar applies to the first
balanced and fast entries. GPT-6.1 Terra (2026-10-26, $1/$5) is likewise an
explicit balanced choice: it is not offered on Free or Go, and Enterprise access
depends on workspace administrator controls. GPT-6.2 Sol ($2/$10) and GPT-6.2
Astra ($8/$40) were added on 2026-11-17 as explicit thorough entries; they need
Codex CLI 0.170.0 or later (see the Codex probe step for the old-CLI 400). The
next default is
`gpt-6.2-sol-high`: it is newer than and as cheap as GPT-6.1 Sol, and cheaper
than GPT-5.6 Sol ($4/$20). Move it once the workspace-availability page no longer
requires admin enablement AND Codex CLI 0.170.0 is widely installed, since an old
CLI rejects the default and breaks automatic analyses. If admin enablement is
lifted but that CLI floor is still too high, `gpt-6.1-sol-high` is the fallback
target. GPT-6.3 Astra was added on 2026-12-11 as explicit thorough entries; it
needs Codex CLI 0.177.3 or later. That CLI makes it Codex's own default, but
pair-review does not follow: Astra is the expensive line, and the default plan
above stands. Its price was not recorded when it was added (GPT-6.2 Astra is
$8/$40); add it on the next run. GPT-5.5 was retired from Codex with ChatGPT
sign-in on 2026-10-14 (API keys unaffected); its entries were removed on 2026-11-12.

**Two generations per line.** The Codex and Claude pickers keep the latest two
generations of each model line (Sol, Astra, Terra, Luna; Opus, Sonnet, Fable,
Haiku), plus GPT-5.6 Sol while it is Codex's default. When a new generation
lands, drop the line's oldest entries and add their ids as `aliases` on the
matching effort of the next generation's entry, so saved councils and configs keep
running. The price may differ between the two (Opus 5 was $5/$25, Opus 5.5 is
$4/$20). Name the access trade-off in the changeset: an alias runs the newer model
under its access bar and CLI version floor. On 2026-12-21 GPT-6 Sol went to GPT-6.1 Sol (same CLI floor; admin
enablement now in Enterprise and Edu) and GPT-6 Astra to GPT-6.2 Astra (adds
the Codex CLI 0.170.0 floor and Enterprise and Edu admin enablement). Alias only
within a line: a retired model whose successor is another line (the GPT-5.4 and
GPT-5.5 retirements above) is never aliased. On 2026-12-21 Claude's
Opus 5, Sonnet 5, Fable 5 and Sonnet 4.6 entries were trimmed the same way
(`sonnet-4.6` to `sonnet-5.5-high`, since it ran at its default effort, high).

## Notes

- OpenCode has no built-in models. Its models are configured entirely via
  `~/.pair-review/config.json` under `providers.opencode.models`
- Pi also relies on config for models. Its built-in "models" are actually analysis
  modes (default, multi-model, review-roulette) rather than specific models
- Copilot CLI may have limited model availability depending on subscription tier
- Some CLIs may need authentication before they can list models or respond to queries
- Antigravity only ships Gemini models in the built-in picker; agy also exposes Claude
  and GPT-OSS models, reachable via config override only (Antigravity dropped Claude
  Opus/Sonnet 4.6 on 2026-11-18; agy 1.5.12 lists Claude Opus 5.5, Sonnet 5.5, and
  still `gpt-oss-120b-medium`). Gemini 3.1 Pro remains in agy for
  Enterprise only. Built-ins pass their kebab `id` to `--model`, never a display
  label: on 2026-12-22 the labels lost the "4" (`Gemini Neon (High)`) and every
  label we passed failed. Availability by plan that day
  (https://antigravity.google/docs/models): Hydrogen and Helium on every plan, Free
  included; Neon and Carbon on paid Google AI Pro, Ultra, or Enterprise; Argon and
  3.8 Flash on Enterprise only. Only a model every plan can run may be the default
  or lead a tier, so Hydrogen does. The 3.8 and 3.5 Flash ids are its aliases, a
  deliberate exception to step 5's same-line, same-price rule: Flash was the default
  and the extraction model, so without them saved councils and configs would fail on
  every plan but Enterprise. Keep them on the next update.
  Neon ($3/$15) stays an explicit choice. Helium, Carbon, and the Orchestrator rows
  (a planner plus implementer, an editing workflow, not a review model) are not
  built in.
  agy 1.5.x also added `acp` and `--effort`; `--output-format json|stream-json` is from 1.1.8.
  The review provider drives agy in print mode with `--output-format stream-json`; `agy acp` backs the
  `antigravity-acp` chat provider, which borrows this catalog and sends the kebab `id`
  as the ACP session model id (agy 1.5.19 lists the same kebab ids in
  `newSession().models.availableModels`). When adding a model, check it appears there too
- Codex retires models per sign-in type: a slug can be dead for ChatGPT accounts while
  still documented for API keys. Probe with the account the user actually uses
- Muse's built-in model ids are **not** raw CLI model ids. Each one pairs an underlying CLI
  model (`muse-spark-1.3` or `muse-spark-1.3-contributor`) with a `--reasoning-effort` level
  (`minimal|low|medium|high|xhigh|max|ultra`; `none` is rejected by the meta provider and
  `ultra` is gated, see step 3), so several app-level ids map onto the same CLI
  model. When updating, check whether the underlying model list changed *and* whether the effort
  levels still make sense for each tier
- The `muse-spark-*-contributor` models are much cheaper because Meta may use their content for
  product improvement. **Keep the default on a non-contributor model** so opting into data
  sharing stays an explicit user choice; do not promote a `-contributor` id to default.
  Note that the cached catalog marks the `-contributor` model with `is_default: true` —
  that is muse's own default, and pair-review overrides it on purpose. Do not copy the
  catalog's `is_default` across when refreshing the model list
- Muse Wonder (2026-10-12) adds `muse-wonder-1.0` (API + Muse Code) and
  `muse-wonder-full-1.0` (Muse Code Power/Maximum Usage subscriptions only, never the
  API, and absent from the cached catalog). On an account without that plan the Full
  id fails with ``does not exist or you lack access`` — that is a plan gate, not a dead
  id, so do not remove it on that evidence alone. Wonder has no contributor model id;
  its entries pass `--contributor-mode off` (re-verified on muse 1.4.18, 2026-11-12,
  along with the closed `ultra` gate) because subscriptions default contributor mode on
- Muse Glimmer (open-weight 30B, Aug 2026) and Muse Spark Open (open-weight, Oct 2026)
  are not Muse Code backends: `muse-glimmer-1.0` and `muse-spark-open[-1.0]` do not
  resolve. Do not add them
