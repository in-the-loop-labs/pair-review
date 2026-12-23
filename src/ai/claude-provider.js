// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Claude AI Provider
 *
 * Wraps the Claude CLI for use with the AI provider abstraction.
 */

const path = require('path');
const { spawn } = require('child_process');
const { AIProvider, registerProvider, quoteShellArgs, resolveCliModelConfig } = require('./provider');
const logger = require('../utils/logger');
const { extractJSON } = require('../utils/json-extractor');
const { CancellationError, isAnalysisCancelled } = require('../routes/shared');
const { StreamParser, parseClaudeLine } = require('./stream-parser');
const { wireAbortToChild, makeAbortError, killChildSafely } = require('./abort-signal-wiring');

// Directory containing bin scripts (git-diff-lines, etc.)
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');

/**
 * Claude model definitions with tier mappings.
 *
 * Effort is set via the CLAUDE_CODE_EFFORT_LEVEL env var (highest-precedence way
 * to control reasoning effort; takes precedence over the --effort CLI flag and is
 * not deprecated). Extended thinking is forced on globally via `--thinking enabled`
 * in the constructor's base args; individual models can override this via extra_args
 * (e.g., Haiku uses adaptive thinking for efficiency).
 *
 * Effort support by model (newest CLIs): Fable 5.2, Fable 5.1, Opus 5.6,
 * Opus 5.5, Sonnet 5.6, Sonnet 5.5, and Haiku 5.5 support
 * low|medium|high|xhigh|max; Haiku 4.5 has no effort levels.
 * The CLI's own default effort for Fable 5.2, Opus 5.6, Opus 5.5, Sonnet 5.6,
 * Sonnet 5.5, and Haiku 5.5 is `medium` (and a top-level `effortLevel` in user
 * settings does not apply to Opus 5.5 or later models), so their entries rely on
 * the env var, which the CLI treats as an explicit choice at the top of its
 * effort precedence.
 *
 * Thinking cannot be turned off on Fable (every generation), Opus 5.6, Opus 5.5,
 * Sonnet 5.6, Sonnet 5.5, or Haiku 5.5, so those entries pin `--thinking adaptive`.
 *
 * Opus 5.6 and Sonnet 5.6 need Claude Code 2.1.354 or later, and are off on
 * Enterprise plans until an administrator enables them. Opus 5.6 also requires
 * 30-day data retention unless the organization is eligible for zero data
 * retention. The default, the first balanced entry, and the first fast entry
 * therefore stay off 5.6: an inaccessible model would fail automatic analyses.
 *
 * The picker keeps the latest two versions of each model line. Dropped ids stay
 * as `aliases` on the same line's next version at the same effort:
 * opus-5-xhigh / -high -> opus-5.5-xhigh / -high; sonnet-5-xhigh / -high ->
 * sonnet-5.5-xhigh / -high; sonnet-4.6 -> sonnet-5.5-high (it ran at its default
 * effort, high); fable-5-xhigh / -high -> fable-5.1-xhigh / -high. To run a
 * dropped model itself, define it under `providers.claude.models` with its raw
 * CLI id (e.g. `claude-opus-5`), effort env, and thinking args. Naming the raw id
 * alone is not enough: the browser replaces an unlisted model with the default,
 * and the CLI gets no effort level and `--thinking enabled`.
 */
const CLAUDE_MODELS = [
  // ── Thorough tier ───────────────────────────────────────────────────────
  {
    id: 'fable-5.2-xhigh',
    cli_model: 'claude-fable-5-2',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Fable 5.2 XHigh',
    tier: 'thorough',
    tagline: 'Newest Fable',
    description: 'Fable 5.2 (newest, most capable tier) with extra-high effort',
    badge: 'Extra-High Effort',
    badgeClass: 'badge-power',
    // Every Fable generation is adaptive-thinking-only: an explicit
    // "enabled"/"disabled" thinking mode is rejected by the API, so override the
    // global `--thinking enabled` base arg (last occurrence wins in commander).
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'fable-5.2-high',
    // The bare generation aliases ('fable' here, 'opus' on opus-5.6-high) track
    // the newest generation at High: a config, council, or --model naming the
    // alias moves up a generation on each update without changing effort. Older
    // generations and the XHigh variants stay reachable by their explicit ids.
    // The provider DEFAULT is a separate setting, chosen by the `default: true`
    // flag (it happens to be opus-5.5-high today).
    aliases: ['fable'],
    cli_model: 'claude-fable-5-2',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Fable 5.2 High',
    tier: 'thorough',
    tagline: 'Newest Fable',
    description: 'Fable 5.2 with high effort — quicker than XHigh',
    badge: 'High Effort',
    badgeClass: 'badge-power',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'fable-5.1-xhigh',
    aliases: ['fable-5-xhigh'],
    cli_model: 'claude-fable-5-1',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Fable 5.1 XHigh',
    tier: 'thorough',
    tagline: 'Previous Fable',
    description: 'Fable 5.1 (previous Fable) with extra-high effort',
    badge: 'Extra-High Effort',
    badgeClass: 'badge-power',
    // Adaptive-thinking-only, as with Fable 5.2 above.
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'fable-5.1-high',
    aliases: ['fable-5-high'],
    cli_model: 'claude-fable-5-1',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Fable 5.1 High',
    tier: 'thorough',
    tagline: 'Previous Fable',
    description: 'Fable 5.1 with high effort — quicker than XHigh',
    badge: 'High Effort',
    badgeClass: 'badge-power',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.6-xhigh',
    cli_model: 'claude-opus-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Opus 5.6 XHigh',
    tier: 'thorough',
    tagline: 'Newest Opus',
    description: 'Opus 5.6 (newest) with extra-high effort — deepest thorough reviews. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'Extra-High Effort',
    badgeClass: 'badge-power',
    // Adaptive-thinking-only: the API rejects an explicit "enabled".
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.6-high',
    // Generation alias 'opus'; see fable-5.2-high above.
    aliases: ['opus'],
    cli_model: 'claude-opus-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Opus 5.6 High',
    tier: 'thorough',
    tagline: 'Newest Opus',
    description: 'Opus 5.6 (newest) with high effort — quicker than XHigh. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'High Effort',
    badgeClass: 'badge-power',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.5-xhigh',
    // The Opus 4.x and Opus 5 entries were dropped; their ids resolve to the
    // Opus 5.5 entry at the matching effort so saved configs, councils, and
    // --model flags keep working.
    aliases: ['opus-4.8-xhigh', 'opus-4.7-xhigh', 'opus-5-xhigh'],
    cli_model: 'claude-opus-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Opus 5.5 XHigh',
    tier: 'thorough',
    tagline: 'Previous Opus',
    description: 'Opus 5.5 (previous Opus) with extra-high effort',
    badge: 'Extra-High Effort',
    badgeClass: 'badge-power',
    // Opus 5.5, like every Fable generation, is adaptive-thinking-only. Current
    // CLIs normalize `--thinking enabled`, but pin adaptive so an older CLI never
    // sends an explicit thinking mode the API rejects.
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.5-high',
    // The default stays here rather than on opus-5.6-high (see the JSDoc above).
    aliases: ['opus-4.8-high', 'opus-4.7-high', 'opus-4.6-high', 'opus-4.6-1m', 'opus-4.5', 'opus-5-high'],
    cli_model: 'claude-opus-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Opus 5.5 High',
    tier: 'thorough',
    tagline: 'Recommended Default',
    description: 'Opus 5.5 (previous Opus) with high effort — the recommended default for thorough reviews',
    badge: 'Recommended',
    badgeClass: 'badge-recommended',
    default: true,
    extra_args: ['--thinking', 'adaptive']
  },
  // ── Balanced tier ───────────────────────────────────────────────────────
  {
    // Sonnet 5.5 is listed ahead of 5.6 on purpose: the first balanced entry is
    // the provider-switch and resolver fallback pick (see the JSDoc above).
    id: 'sonnet-5.5-xhigh',
    aliases: ['sonnet-5-xhigh'],
    cli_model: 'claude-sonnet-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Sonnet 5.5 XHigh',
    tier: 'balanced',
    tagline: 'Best Balance',
    description: 'Sonnet 5.5 (previous Sonnet) with extra-high effort — recommended for most reviews',
    badge: 'Recommended',
    badgeClass: 'badge-recommended',
    // Thinking cannot be turned off on Sonnet 5.5, so pin adaptive as with
    // Opus 5.5 and Fable.
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'sonnet-5.5-high',
    aliases: ['sonnet-5-high', 'sonnet-4.6'],
    cli_model: 'claude-sonnet-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Sonnet 5.5 High',
    tier: 'balanced',
    tagline: 'Faster',
    description: 'Sonnet 5.5 with high effort — quicker than XHigh, still sharp',
    badge: 'Quick & Sharp',
    badgeClass: 'badge-speed',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'sonnet-5.6-xhigh',
    cli_model: 'claude-sonnet-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' },
    name: 'Sonnet 5.6 XHigh',
    tier: 'balanced',
    tagline: 'Newest Sonnet',
    description: 'Sonnet 5.6 (newest) with extra-high effort. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'Extra-High Effort',
    badgeClass: 'badge-balanced',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'sonnet-5.6-high',
    cli_model: 'claude-sonnet-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    name: 'Sonnet 5.6 High',
    tier: 'balanced',
    tagline: 'Newest Sonnet',
    description: 'Sonnet 5.6 (newest) with high effort — quicker than XHigh. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'High Effort',
    badgeClass: 'badge-balanced',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.6-medium',
    cli_model: 'claude-opus-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'medium' },
    name: 'Opus 5.6 Medium',
    tier: 'balanced',
    tagline: 'Newest Opus',
    description: 'Opus 5.6 (newest) with medium effort — strong everyday reviews. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'Medium Effort',
    badgeClass: 'badge-balanced',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.5-medium',
    aliases: ['opus-4.6-medium'],
    cli_model: 'claude-opus-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'medium' },
    name: 'Opus 5.5 Medium',
    tier: 'balanced',
    tagline: 'Everyday Opus',
    description: 'Opus 5.5 with medium effort — strong everyday reviews at lower cost and latency',
    badge: 'Medium Effort',
    badgeClass: 'badge-balanced',
    extra_args: ['--thinking', 'adaptive']
  },
  // ── Fast tier ───────────────────────────────────────────────────────────
  {
    // First fast-tier entry: getFastTierModel() picks it for JSON extraction and
    // hunk summaries. Haiku 5.5 is newer and far cheaper than Haiku 4.5, and runs
    // at medium effort (its own default) so extraction keeps its accuracy.
    id: 'haiku-5.5-medium',
    cli_model: 'claude-haiku-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'medium' },
    name: 'Haiku 5.5 Medium',
    tier: 'fast',
    tagline: 'Lightning Fast',
    description: 'Haiku 5.5 (newest) with medium effort — quick analysis for simple changes',
    badge: 'Fastest',
    badgeClass: 'badge-speed',
    // Thinking cannot be turned off on Haiku 5.5.
    extra_args: ['--thinking', 'adaptive']
  },
  {
    // 'haiku' stays pinned to Haiku 4.5: it is a canonical id, not a generation
    // alias, so configs naming it keep the model they were written against.
    id: 'haiku',
    cli_model: 'claude-haiku-4-5-20251001',
    name: 'Haiku 4.5',
    tier: 'fast',
    tagline: 'Previous Haiku',
    description: 'Haiku 4.5 (previous Haiku) — quick analysis for simple changes',
    badge: 'Previous Gen',
    badgeClass: 'badge-speed',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    // Kept after the Haiku entries: getFastTierModel() takes the first enabled
    // fast-tier entry for extraction and hunk summaries, which should stay on
    // Haiku. Listed ahead of 5.6 on purpose: with both Haikus disabled, that work
    // must land on a model every account can run (see the JSDoc above).
    id: 'opus-5.5-low',
    aliases: ['opus-4.6-low'],
    cli_model: 'claude-opus-5-5',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' },
    name: 'Opus 5.5 Low',
    tier: 'fast',
    tagline: 'Quick Opus',
    description: 'Opus 5.5 with low effort — fast passes over simple changes',
    badge: 'Low Effort',
    badgeClass: 'badge-speed',
    extra_args: ['--thinking', 'adaptive']
  },
  {
    id: 'opus-5.6-low',
    cli_model: 'claude-opus-5-6',
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' },
    name: 'Opus 5.6 Low',
    tier: 'fast',
    tagline: 'Newest Opus',
    description: 'Opus 5.6 (newest) with low effort — fast passes over simple changes. Requires Claude Code 2.1.354 or later; Enterprise administrators must enable it.',
    badge: 'Low Effort',
    badgeClass: 'badge-speed',
    extra_args: ['--thinking', 'adaptive']
  }
];

class ClaudeProvider extends AIProvider {
  /**
   * @param {string} model - Model identifier
   * @param {Object} configOverrides - Config overrides from providers config
   * @param {string} configOverrides.command - Custom CLI command
   * @param {string[]} configOverrides.extra_args - Additional CLI arguments
   * @param {Object} configOverrides.env - Additional environment variables
   * @param {Object[]} configOverrides.models - Custom model definitions
   */
  constructor(model = ClaudeProvider.getDefaultModel(), configOverrides = {}) {
    super(model);

    // Command precedence: ENV > config > default
    const envCmd = process.env.PAIR_REVIEW_CLAUDE_CMD;
    const configCmd = configOverrides.command;
    const claudeCmd = envCmd || configCmd || 'claude';

    // Store for use in getExtractionConfig, buildArgsForModel, and testAvailability
    this.claudeCmd = claudeCmd;
    this.configOverrides = configOverrides;

    // For multi-word commands like "devx claude", use shell mode
    this.useShell = claudeCmd.includes(' ');

    // Check for budget limit environment variable
    const maxBudget = process.env.PAIR_REVIEW_MAX_BUDGET_USD;

    // Resolve model config using shared helper
    const { builtIn, configModel, cliModelArgs, extraArgs, env } = this._resolveModelConfig(model);

    // Build args: base args + provider extra_args + model extra_args
    // Use --output-format stream-json for JSONL streaming output (better debugging visibility)
    //
    // IMPORTANT: --verbose is MANDATORY when combining --output-format stream-json with -p (print mode).
    // Without --verbose, the stream-json output is incomplete or malformed in print mode.
    // This is a known requirement of the Claude CLI - do not remove --verbose from these args.
    let permissionArgs;
    if (configOverrides.yolo) {
      // In yolo mode, skip all fine-grained tool permissions
      permissionArgs = ['--dangerously-skip-permissions'];
    } else {
      // SECURITY: Claude CLI with -p (print mode) requires explicit tool permissions.
      // We use --allowedTools to grant only read-only operations needed for code review:
      // - Read: Read file contents
      // - Bash(git *): Git commands (read operations like diff, log, show, status)
      // - Bash(*git-diff-lines*): Our annotated diff script
      // - Bash(cat *), Bash(ls *), Bash(grep *), Bash(find *): Read-only shell commands
      //
      // Dangerous operations (Write, Edit, Bash(rm *), Bash(git push*), etc.) are NOT allowed.
      const allowedTools = [
        'Read',
        'Bash(git diff*)',
        'Bash(git log*)',
        'Bash(git show*)',
        'Bash(git status*)',
        'Bash(git branch*)',
        'Bash(git rev-parse*)',
        'Bash(git sparse-checkout*)',
        'Bash(*git-diff-lines*)',
        'Bash(cat *)',
        'Bash(ls *)',
        'Bash(head *)',
        'Bash(tail *)',
        'Bash(grep *)',
        'Bash(find *)',
        'Bash(rg *)',
        'Bash(gh *)',              // GitHub CLI (fetch previous findings for dedup)
        'Bash(curl *)',            // HTTP requests (fetch previous findings for dedup)
      ].join(',');
      permissionArgs = ['--allowedTools', allowedTools];
    }
    // Suppress user hooks in analysis subprocesses to avoid side-effects
    // (notifications, confirmations, etc.) firing on every tool call during review.
    // Uses --settings '{"disableAllHooks":true}' since Claude has no --no-hooks flag.
    // Skills and extensions are left enabled so the subprocess has access to the
    // user's configured environment. To disable skills, add --disable-slash-commands
    // to extra_args in provider/model config.
    const hooksArgs = ['--settings', '{"disableAllHooks":true}'];
    // Force extended thinking on for every analysis call. The Claude CLI's
    // `--thinking` flag accepts enabled|adaptive|disabled; we always want
    // reasoning engaged for code review. User config extra_args appended later
    // win over this (commander uses the last occurrence) if an override is set.
    const thinkingArgs = ['--thinking', 'enabled'];
    const baseArgs = ['-p', '--verbose', ...cliModelArgs, '--output-format', 'stream-json', ...thinkingArgs, ...hooksArgs, ...permissionArgs];
    if (maxBudget) {
      const budgetNum = parseFloat(maxBudget);
      if (isNaN(budgetNum) || budgetNum <= 0) {
        logger.warn(`Warning: PAIR_REVIEW_MAX_BUDGET_USD="${maxBudget}" is not a valid positive number, ignoring`);
      } else {
        baseArgs.push('--max-budget-usd', String(budgetNum));
      }
    }

    // Three-way merge for env: built-in model → provider config → per-model config
    this.extraEnv = env;

    if (this.useShell) {
      const allArgs = [...baseArgs, ...extraArgs];
      this.command = `${claudeCmd} ${quoteShellArgs(allArgs).join(' ')}`;
      this.args = [];
    } else {
      this.command = claudeCmd;
      this.args = [...baseArgs, ...extraArgs];
    }
  }

  /**
   * Resolve model configuration by looking up built-in and config override definitions.
   * Consolidates the CLAUDE_MODELS.find() and configOverrides.models.find() lookups
   * used across the constructor, buildArgsForModel(), and getExtractionConfig().
   *
   * @param {string} modelId - The model identifier to resolve
   * @returns {Object} Resolved configuration
   * @returns {Object|undefined} .builtIn - Built-in model definition from CLAUDE_MODELS
   * @returns {Object|undefined} .configModel - Config override model definition
   * @returns {string[]} .cliModelArgs - Args array for --model (empty if suppressed)
   * @returns {string[]} .extraArgs - Merged extra_args from built-in, provider, and config model
   * @returns {Object} .env - Merged env from built-in, provider, and config model
   * @private
   */
  _resolveModelConfig(modelId) {
    const configOverrides = this.configOverrides || {};

    // Resolve cli_model via the shared ladder (config model > built-in model > id).
    // cli_model decouples the app-level model ID from the CLI --model argument.
    // See resolveCliModelConfig in provider.js for the undefined/null/'' contract.
    const builtIn = CLAUDE_MODELS.find(m => m.id === modelId || (m.aliases && m.aliases.includes(modelId)));
    const modelKeys = new Set([modelId, builtIn?.id, ...(builtIn?.aliases || [])].filter(Boolean));
    const configModel = configOverrides.models?.find(m => modelKeys.has(m.id));
    const resolvedCliModel = resolveCliModelConfig(builtIn, configModel, modelId);

    // Conditionally include --model in base args (null = suppress, empty string passes through to surface CLI error)
    const cliModelArgs = resolvedCliModel !== null ? ['--model', resolvedCliModel] : [];

    // Three-way merge for extra_args: built-in model → provider config → per-model config
    const builtInArgs = builtIn?.extra_args || [];
    const providerArgs = configOverrides.extra_args || [];
    const configModelArgs = configModel?.extra_args || [];
    const extraArgs = [...builtInArgs, ...providerArgs, ...configModelArgs];

    // Three-way merge for env: built-in model → provider config → per-model config
    const env = {
      ...(builtIn?.env || {}),
      ...(configOverrides.env || {}),
      ...(configModel?.env || {})
    };

    return { builtIn, configModel, cliModelArgs, extraArgs, env };
  }

  /**
   * Execute Claude CLI with a prompt
   * @param {string} prompt - The prompt to send to Claude
   * @param {Object} options - Optional configuration
   * @returns {Promise<Object>} Parsed response or error
   */
  async execute(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      const { cwd = process.cwd(), timeout = 300000, level = 'unknown', analysisId, registerProcess, onStreamEvent, logPrefix, abortSignal } = options;

      const levelPrefix = logPrefix || `[Level ${level}]`;
      logger.info(`${levelPrefix} Executing Claude CLI...`);
      logger.info(`${levelPrefix} Writing prompt: ${prompt.length} bytes`);

      const spawnArgs = [...this.args];
      const claude = spawn(this.command, spawnArgs, {
        cwd,
        env: {
          ...process.env,
          ...this.extraEnv,
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: this.useShell,
        // In shell mode the immediate child is `/bin/sh -c '...claude...'`.
        // Detaching makes the shell its own process-group leader so
        // wireAbortToChild can `process.kill(-pid, SIGTERM)` and reap the
        // CLI grandchild along with the shell. No effect when shell:false.
        detached: this.useShell
      });

      const pid = claude.pid;
      const fullCommand = this.useShell ? this.command : `${this.command} ${spawnArgs.join(' ')}`;
      logger.debug(`${levelPrefix} Claude CLI command: ${fullCommand}`);
      logger.info(`${levelPrefix} Spawned Claude CLI process: PID ${pid}`);

      // Register process for cancellation tracking if analysisId provided
      if (analysisId && registerProcess) {
        registerProcess(analysisId, claude);
        logger.info(`${levelPrefix} Registered process ${pid} for analysis ${analysisId}`);
      }

      // Wire AbortSignal -> SIGTERM. Tour/summary jobs run through the
      // BackgroundQueue which threads its per-job signal here so a user
      // "Cancel" click stops burning tokens on the upstream CLI call.
      // Pass shell: this.useShell so the helper signals the whole process
      // group (group-kill) instead of just the shell wrapper.
      const abortWiring = wireAbortToChild(claude, abortSignal, { logPrefix: levelPrefix, shell: this.useShell });

      let stdout = '';
      let stderr = '';
      let timeoutId = null;
      let settled = false;  // Guard against multiple resolve/reject calls
      let lineBuffer = '';  // Buffer for incomplete JSONL lines
      let lineCount = 0;    // Count of JSONL events for progress tracking

      // Centralize abort-listener cleanup in `settle` so it ALWAYS runs
      // when this execute() returns — including when the timeout path
      // settles before the child exits. Otherwise the abort listener
      // outlives the call and leaks across the loop tour/summary
      // generators run with a shared per-job signal.
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timeoutId) clearTimeout(timeoutId);
        abortWiring.detach();
        fn(value);
      };

      // Set up side-channel stream parser for live progress events
      const streamParser = onStreamEvent
        ? new StreamParser(parseClaudeLine, onStreamEvent, { cwd })
        : null;

      // Set timeout
      if (timeout) {
        timeoutId = setTimeout(() => {
          logger.error(`${levelPrefix} Process ${pid} timed out after ${timeout}ms`);
          killChildSafely(claude, { logPrefix: levelPrefix, shell: this.useShell });
          settle(reject, new Error(`${levelPrefix} Claude CLI timed out after ${timeout}ms`));
        }, timeout);
      }

      // Collect stdout with streaming JSONL parsing for debug visibility
      claude.stdout.on('data', (data) => {
        const chunk = data.toString();
        stdout += chunk;

        // Feed side-channel stream parser for live progress events
        if (streamParser) {
          streamParser.feed(chunk);
        }

        // Parse JSONL lines as they arrive for streaming debug output
        lineBuffer += chunk;
        const lines = lineBuffer.split('\n');
        // Keep the last incomplete line in buffer
        lineBuffer = lines.pop() || '';

        for (const line of lines) {
          if (line.trim()) {
            lineCount++;
            this.logStreamLine(line, levelPrefix);
          }
        }
      });

      // Collect stderr
      claude.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      // Handle completion
      claude.on('close', (code) => {
        if (settled) return;  // Already settled by timeout or error

        // Note: abort listener detach is centralized in `settle` so it
        // runs even when the timeout path settled first.

        // Flush any remaining stream parser buffer
        if (streamParser) {
          streamParser.flush();
        }

        // BackgroundQueue-driven cancellation: the user clicked "Cancel
        // Tour"/"Cancel Summaries", which aborted our signal and we sent
        // SIGTERM via wireAbortToChild. Surface it as an AbortError so
        // upstream callers can distinguish "user cancel" from real failure.
        if (abortWiring.cancelled()) {
          logger.info(`${levelPrefix} Claude CLI terminated by user cancel (exit code ${code})`);
          settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
          return;
        }

        // Check for cancellation signals (SIGTERM=143, SIGKILL=137)
        const isCancellationCode = code === 143 || code === 137;
        if (isCancellationCode && analysisId && isAnalysisCancelled(analysisId)) {
          logger.info(`${levelPrefix} Claude CLI terminated due to analysis cancellation (exit code ${code})`);
          settle(reject, new CancellationError(`${levelPrefix} Analysis cancelled by user`));
          return;
        }

        // Always log stderr if present
        if (stderr.trim()) {
          if (code !== 0) {
            logger.error(`${levelPrefix} Claude CLI stderr (exit code ${code}): ${stderr}`);
          } else {
            logger.warn(`${levelPrefix} Claude CLI stderr (success): ${stderr}`);
          }
        }

        if (code !== 0) {
          logger.error(`${levelPrefix} Claude CLI exited with code ${code}`);
          settle(reject, new Error(`${levelPrefix} Claude CLI exited with code ${code}: ${stderr}`));
          return;
        }

        // Log completion with event count
        logger.info(`${levelPrefix} Claude CLI completed: ${lineCount} JSONL events received`);

        // Parse the Claude JSONL stream response
        const parsed = this.parseClaudeResponse(stdout, level, levelPrefix);
        if (parsed.success) {
          logger.success(`${levelPrefix} Successfully parsed JSON response`);
          // Dump the parsed data for debugging.
          // Skip for summary calls — they run per-file and the dump is per-call
          // noise. The `[response]` line below already gives a useful one-liner.
          const isSummaryCall = typeof levelPrefix === 'string' && levelPrefix.startsWith('[Summary');
          if (!isSummaryCall) {
            const dataPreview = JSON.stringify(parsed.data, null, 2);
            logger.debug(`${levelPrefix} [parsed_data] ${dataPreview.substring(0, 3000)}${dataPreview.length > 3000 ? '...' : ''}`);
          }
          // Log suggestion count if present
          if (parsed.data?.suggestions) {
            const count = Array.isArray(parsed.data.suggestions) ? parsed.data.suggestions.length : 0;
            logger.info(`${levelPrefix} [response] ${count} suggestions in parsed response`);
          } else if (isSummaryCall && Array.isArray(parsed.data?.summaries)) {
            const total = parsed.data.summaries.length;
            const withText = parsed.data.summaries.filter((s) => s && typeof s.summary === 'string' && s.summary.length > 0).length;
            const skipped = parsed.data.summaries.filter((s) => s && s.summary === null).length;
            logger.info(`${levelPrefix} [response] ${total} summaries (${withText} with text, ${skipped} null)`);
          }
          settle(resolve, parsed.data);
        } else {
          // Regex extraction failed, try LLM-based extraction as fallback
          logger.warn(`${levelPrefix} Regex extraction failed: ${parsed.error}`);
          // Pass extracted text content to LLM fallback (not raw JSONL stdout).
          // The text content is the actual LLM response text extracted from JSONL
          // events and is much smaller and more relevant than the full JSONL stream.
          const llmFallbackInput = parsed.textContent || stdout;
          logger.info(`${levelPrefix} LLM fallback input length: ${llmFallbackInput.length} characters (${parsed.textContent ? 'text content' : 'raw stdout'})`);
          logger.info(`${levelPrefix} Attempting LLM-based JSON extraction fallback...`);

          // A cancel that lands now still reaches the abort wiring, but the
          // Claude child has already exited — the wiring kills something already
          // dead, and nothing else on this path consults it. Without the checks
          // below a cancelled analysis would settle as a normal result.
          //
          // Reads the signal as well as the wiring flag: `settle` (which detaches
          // the listener) has not run on any path that reaches here, so the flag
          // is live — but the signal is the source of truth.
          const cancelledDuringExtraction = () =>
            abortWiring.cancelled() || abortSignal?.aborted === true;

          // Use async IIFE to handle the async LLM extraction
          (async () => {
            try {
              // `abortSignal` lets the extraction spawn be killed rather than
              // merely abandoned until its own 60s timeout.
              const llmExtracted = await this.extractJSONWithLLM(llmFallbackInput, { level, analysisId, registerProcess, logPrefix: levelPrefix, abortSignal });
              if (cancelledDuringExtraction()) {
                logger.info(`${levelPrefix} Cancelled by user during LLM extraction fallback`);
                settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
                return;
              }
              if (llmExtracted.success) {
                logger.success(`${levelPrefix} LLM extraction fallback succeeded`);
                settle(resolve, llmExtracted.data);
              } else {
                logger.warn(`${levelPrefix} LLM extraction fallback also failed: ${llmExtracted.error}`);
                logger.info(`${levelPrefix} Raw response preview: ${llmFallbackInput.substring(0, 500)}...`);
                settle(resolve, { raw: llmFallbackInput, parsed: false });
              }
            } catch (llmError) {
              // An abort that kills the extraction spawn surfaces here as a
              // thrown error; it is a cancellation, not a parse failure.
              if (cancelledDuringExtraction()) {
                logger.info(`${levelPrefix} Cancelled by user during LLM extraction fallback`);
                settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
                return;
              }
              logger.warn(`${levelPrefix} LLM extraction fallback error: ${llmError.message}`);
              settle(resolve, { raw: llmFallbackInput, parsed: false });
            }
          })();
        }
      });

      // Handle errors
      claude.on('error', (error) => {
        // Detach happens inside `settle` below.
        if (error.code === 'ENOENT') {
          logger.error(`${levelPrefix} Claude CLI not found. Please ensure Claude CLI is installed.`);
          settle(reject, new Error(`${levelPrefix} Claude CLI not found. ${ClaudeProvider.getInstallInstructions()}`));
        } else {
          logger.error(`${levelPrefix} Claude process error: ${error}`);
          settle(reject, error);
        }
      });

      // Handle stdin errors (e.g., EPIPE if process exits before write completes)
      claude.stdin.on('error', (err) => {
        logger.error(`${levelPrefix} stdin error: ${err.message}`);
      });

      // Send the prompt to stdin
      claude.stdin.write(prompt, (err) => {
        if (err) {
          logger.error(`${levelPrefix} Failed to write prompt to stdin: ${err}`);
          // A failed spawn (ENOENT) EPIPEs stdin and lands here with a pidless
          // child; killChildSafely skips the self-directed kill(0).
          killChildSafely(claude, { logPrefix: levelPrefix, shell: this.useShell });
          settle(reject, new Error(`${levelPrefix} Failed to write prompt to stdin: ${err}`));
        }
      });
      claude.stdin.end();
    });
  }

  /**
   * Build args for Claude CLI extraction, applying provider and model extra_args.
   * This ensures consistent arg construction for getExtractionConfig().
   *
   * Note: For extraction, we use simple -p mode without --allowedTools since
   * extraction doesn't need tool access.
   *
   * @param {string} model - The model identifier to use
   * @returns {string[]} Complete args array for the CLI
   */
  buildArgsForModel(model) {
    const { cliModelArgs, extraArgs } = this._resolveModelConfig(model);

    // Base args for extraction (simple prompt mode, no tools needed)
    const baseArgs = ['-p', ...cliModelArgs];

    return [...baseArgs, ...extraArgs];
  }

  /**
   * Get CLI configuration for LLM extraction
   * @param {string} model - The model to use for extraction
   * @returns {Object} Configuration for spawning extraction process
   */
  getExtractionConfig(model) {
    // Use the already-resolved command from the constructor (this.claudeCmd)
    // which respects: ENV > config > default precedence
    const claudeCmd = this.claudeCmd;
    const useShell = this.useShell;

    // Single call to _resolveModelConfig for both args and env
    const { cliModelArgs, extraArgs, env } = this._resolveModelConfig(model);
    const args = ['-p', ...cliModelArgs, ...extraArgs];

    if (useShell) {
      const quotedArgs = quoteShellArgs(args);
      return {
        command: `${claudeCmd} ${quotedArgs.join(' ')}`,
        args: [],
        useShell: true,
        promptViaStdin: true,
        env
      };
    }
    return {
      command: claudeCmd,
      args,
      useShell: false,
      promptViaStdin: true,
      env
    };
  }

  /**
   * Log a streaming JSONL line for debugging visibility
   * Claude stream-json format:
   * - stream_event with content_block_delta: text fragments
   * - assistant messages: tool calls and results
   * - result: final result with text content
   *
   * Uses logger.streamDebug() which only logs when --debug-stream flag is enabled.
   *
   * @param {string} line - A single JSONL line
   * @param {string} levelPrefix - Logging prefix
   */
  logStreamLine(line, levelPrefix) {
    // Early exit if stream debugging is disabled (except for result which always logs to info)
    const streamEnabled = logger.isStreamDebugEnabled();

    try {
      const event = JSON.parse(line);
      const eventType = event.type;

      if (eventType === 'stream_event') {
        if (!streamEnabled) return;
        // Streaming text delta
        const delta = event.event?.delta;
        if (delta?.type === 'text_delta' && delta?.text) {
          // Log text fragments at debug level (can be very frequent)
          const preview = delta.text.replace(/\n/g, '\\n').substring(0, 60);
          logger.streamDebug(`${levelPrefix} text: ${preview}${delta.text.length > 60 ? '...' : ''}`);
        }
      } else if (eventType === 'assistant') {
        if (!streamEnabled) return;
        // Assistant turn with tool use or message - extract useful info
        const content = event.message?.content || [];
        for (const block of content) {
          if (block.type === 'tool_use') {
            // Tool use block - show name and input preview
            const toolName = block.name || 'unknown';
            const toolId = block.id || '';
            const toolInput = block.input || {};

            let inputPreview = '';
            if (typeof toolInput === 'object') {
              const keys = Object.keys(toolInput);
              if (toolInput.command) {
                // Command execution
                inputPreview = `cmd="${toolInput.command.substring(0, 50)}${toolInput.command.length > 50 ? '...' : ''}"`;
              } else if (toolInput.file_path || toolInput.path) {
                // File operation
                inputPreview = `path="${toolInput.file_path || toolInput.path}"`;
              } else if (keys.length === 1 && typeof toolInput[keys[0]] === 'string') {
                // Single string field
                const val = toolInput[keys[0]];
                inputPreview = `${keys[0]}="${val.length > 40 ? val.substring(0, 40) + '...' : val}"`;
              } else if (keys.length > 0) {
                inputPreview = `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? '...' : ''}}`;
              }
            }

            const idPart = toolId ? ` [${toolId.substring(0, 8)}]` : '';
            const inputPart = inputPreview ? ` ${inputPreview}` : '';
            logger.streamDebug(`${levelPrefix} tool_use: ${toolName}${idPart}${inputPart}`);
          } else if (block.type === 'text' && block.text) {
            const preview = block.text.replace(/\n/g, '\\n').substring(0, 60);
            logger.streamDebug(`${levelPrefix} assistant_text: ${preview}${block.text.length > 60 ? '...' : ''}`);
          }
        }
      } else if (eventType === 'user') {
        if (!streamEnabled) return;
        // Tool result - extract useful info
        const content = event.message?.content || [];
        for (const block of content) {
          if (block.type === 'tool_result') {
            const toolId = block.tool_use_id || '';
            const isError = block.is_error || false;
            const output = block.content || '';

            let resultPreview = '';
            if (typeof output === 'string' && output.length > 0) {
              resultPreview = output.length > 60 ? output.substring(0, 60) + '...' : output;
              resultPreview = resultPreview.replace(/\n/g, '\\n');
            } else if (Array.isArray(output)) {
              // Content array format
              for (const item of output) {
                if (item.type === 'text' && item.text) {
                  const text = item.text;
                  resultPreview = text.length > 60 ? text.substring(0, 60) + '...' : text;
                  resultPreview = resultPreview.replace(/\n/g, '\\n');
                  break;
                }
              }
            }

            const idPart = toolId ? ` [${toolId.substring(0, 8)}]` : '';
            const statusPart = isError ? ' ERROR' : ' OK';
            const previewPart = resultPreview ? ` ${resultPreview}` : '';
            logger.streamDebug(`${levelPrefix} tool_result${idPart}${statusPart}${previewPart}`);
          }
        }
      } else if (eventType === 'result') {
        // Final result - always log this at info level (not stream debug)
        const cost = event.cost_usd ? `$${event.cost_usd.toFixed(4)}` : 'unknown';
        const tokens = event.usage ? `${event.usage.input_tokens}in/${event.usage.output_tokens}out` : '';

        // Extract text content from result for a preview
        let textPreview = '';
        if (event.result?.content) {
          for (const block of event.result.content) {
            if (block.type === 'text' && block.text) {
              textPreview += block.text;
            }
          }
        }

        // Log the result summary
        logger.info(`${levelPrefix} [result] cost=${cost} tokens=${tokens}`);

        // Show a preview of the actual response content
        if (textPreview) {
          const charCount = textPreview.length;
          const preview = textPreview.replace(/\s+/g, ' ').substring(0, 100);
          logger.info(`${levelPrefix} [response] ${charCount} chars: ${preview}${charCount > 100 ? '...' : ''}`);
        }
      } else if (eventType === 'system') {
        // System messages are not useful for debugging - silently ignore
      } else if (eventType && streamEnabled) {
        // Unknown event type - only log if we have an actual type and stream debug is on
        logger.streamDebug(`${levelPrefix} ${eventType}`);
      }
      // Silently ignore events with no type
    } catch (parseError) {
      if (streamEnabled) {
        // Skip malformed lines
        logger.streamDebug(`${levelPrefix} (malformed: ${line.substring(0, 50)}...)`);
      }
    }
  }

  /**
   * Parse Claude CLI JSONL stream response
   * Claude with --output-format stream-json outputs JSONL with:
   * - stream_event: text deltas during streaming
   * - assistant: tool calls
   * - user: tool results
   * - result: final result with text content
   *
   * We need to extract the text from the result message.
   *
   * @param {string} stdout - Raw stdout from Claude CLI (JSONL format)
   * @param {string|number} level - Analysis level for logging
   * @returns {{success: boolean, data?: Object, error?: string}}
   */
  parseClaudeResponse(stdout, level, logPrefix) {
    const levelPrefix = logPrefix || `[Level ${level}]`;

    try {
      // Split by newlines and parse each JSON line
      const lines = stdout.trim().split('\n').filter(line => line.trim());
      let textContent = '';
      let resultEvent = null;
      let assistantText = '';  // Fallback: collect text from assistant events

      // Parse all events to find result and collect assistant text as fallback
      // Assistant text that matters comes BEFORE the result event
      for (const line of lines) {
        try {
          const event = JSON.parse(line);
          if (event.type === 'result') {
            resultEvent = event;
            break; // Result is the final authoritative event, stop here
          } else if (event.type === 'assistant') {
            // Collect text from assistant events as fallback
            // When Claude uses tools, the final response text may be in assistant
            // events rather than the result event
            const content = event.message?.content || [];
            for (const block of content) {
              if (block.type === 'tool_use') {
                // Clear accumulated text when we see a tool_use block.
                // In multi-turn tool usage, earlier assistant messages contain reasoning
                // or partial responses that aren't the final JSON output. By clearing here,
                // we ensure only text AFTER the last tool interaction is captured,
                // which is most likely to contain the final structured response.
                assistantText = '';
              } else if (block.type === 'text' && block.text) {
                assistantText += block.text;
              }
            }
          }
        } catch (lineError) {
          // Skip malformed lines
          logger.debug(`${levelPrefix} Skipping malformed JSONL line: ${line.substring(0, 100)}`);
        }
      }

      // Extract content from result event (primary source)
      if (resultEvent) {
        // Check for subresult first (structured output takes precedence)
        // When subresult exists, it is the authoritative structured response and
        // any text content from earlier events is intentionally ignored.
        if (resultEvent.result?.subresult) {
          const subresult = resultEvent.result.subresult;
          if (typeof subresult === 'object') {
            return { success: true, data: subresult };
          }
        }

        // Extract text from result.content
        if (resultEvent.result?.content) {
          for (const block of resultEvent.result.content) {
            if (block.type === 'text' && block.text) {
              textContent += block.text;
            }
          }
        }
      }

      // If no text in result event, fall back to accumulated assistant text
      // This handles cases where Claude uses tools and the response is spread
      // across assistant events rather than being in the result event
      if (!textContent && assistantText) {
        logger.info(`${levelPrefix} No text in result event, using accumulated assistant text (${assistantText.length} chars)`);
        textContent = assistantText;
      }

      if (textContent) {
        logger.debug(`${levelPrefix} Extracted ${textContent.length} chars of text content from JSONL`);
        // Try to extract JSON from the accumulated text content
        const extracted = extractJSON(textContent, level, levelPrefix);
        if (extracted.success) {
          return extracted;
        }

        // If no JSON found, return with textContent so the caller can
        // pass it (not raw JSONL stdout) to the LLM extraction fallback
        logger.warn(`${levelPrefix} Text content is not JSON, treating as raw text`);
        return { success: false, error: 'Text content is not valid JSON', textContent };
      }

      // No text content found - don't fall back to raw stdout extraction
      // as that would pick up system events instead of the actual response
      logger.warn(`${levelPrefix} No text content found in JSONL stream`);
      return { success: false, error: 'No text content found in response' };

    } catch (parseError) {
      // stdout might not be valid JSONL at all, try extracting JSON from it
      const extracted = extractJSON(stdout, level, levelPrefix);
      if (extracted.success) {
        return extracted;
      }

      return { success: false, error: `JSONL parse error: ${parseError.message}` };
    }
  }

  /**
   * Test if Claude CLI is available
   * Uses fast `--version` check instead of running a prompt.
   * Uses the command configured in the instance (respects ENV > config > default precedence)
   * @param {number} [timeoutMs=10000] - Timeout in milliseconds for the probe
   * @returns {Promise<boolean>}
   */
  async testAvailability(timeoutMs = 10000) {
    return new Promise((resolve) => {
      // For availability test, we just need to check --version
      // Use the already-resolved command from the constructor (this.claudeCmd)
      // which respects: ENV > config > default precedence
      const useShell = this.useShell;
      const command = useShell ? `${this.claudeCmd} --version` : this.claudeCmd;
      const args = useShell ? [] : ['--version'];

      // Log the actual command for debugging config/override issues
      const fullCmd = useShell ? command : `${command} ${args.join(' ')}`;
      logger.debug(`Claude availability check: ${fullCmd}`);

      const claude = spawn(command, args, {
        env: {
          ...process.env,
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: useShell
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      // Timeout guard: if the CLI hangs, resolve false
      const availabilityTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        logger.warn(`Claude CLI availability check timed out after ${Math.round(timeoutMs / 1000)}s`);
        // Not `shell: useShell`: the probe spawn is not `detached`, so
        // group-kill would ESRCH and leave the child running.
        killChildSafely(claude, { logPrefix: '[availability]' });
        resolve(false);
      }, timeoutMs);

      claude.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      claude.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      claude.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        if (code === 0) {
          logger.info(`Claude CLI available: ${stdout.trim()}`);
          resolve(true);
        } else {
          const stderrMsg = stderr.trim() ? `: ${stderr.trim()}` : '';
          logger.warn(`Claude CLI not available or returned unexpected output (exit code ${code})${stderrMsg}`);
          resolve(false);
        }
      });

      claude.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        logger.warn(`Claude CLI not available: ${error.message}`);
        resolve(false);
      });
    });
  }

  static getProviderName() {
    return 'Claude';
  }

  static getProviderId() {
    return 'claude';
  }

  static getModels() {
    return CLAUDE_MODELS;
  }

  static getInstallInstructions() {
    return 'Install Claude CLI: npm install -g @anthropic-ai/claude-code';
  }
}

// Register this provider
registerProvider('claude', ClaudeProvider);

module.exports = ClaudeProvider;
