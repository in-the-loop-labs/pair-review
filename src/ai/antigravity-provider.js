// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Antigravity AI Provider
 *
 * Implements the AI provider interface for Google's Antigravity CLI (`agy`),
 * the official successor to the Gemini CLI.
 *
 * ============================================================================
 * HOW THIS ADAPTER DRIVES `agy` (verified against agy 1.6.3)
 * ============================================================================
 * The Antigravity CLI's non-interactive "print" mode (prompt piped on stdin, no
 * `-p`) IS a real agentic loop — it reads files, searches the tree, and runs
 * shell commands to gather context, then prints a final answer. Verified
 * empirically: given a high-entropy random token written to a file (and NEVER
 * shown in the prompt), it locates and reads that file and returns the exact
 * token. So this is a full agentic review harness, on par with what the Gemini
 * adapter offered.
 *
 * Practical consequences we design around:
 *   - STREAMED OUTPUT. Analysis runs with `--output-format stream-json` (agy
 *     1.1.8+): one JSON event per line, which feeds the live progress display.
 *     The closing `result` event carries the whole answer as text; we parse that
 *     with extractJSON() and fall back to the inherited LLM-extraction path.
 *     Event format: https://antigravity.google/docs/cli/headless/. A real review
 *     streamed progress and returned suggestions at all three levels.
 *     Known agy bug: events can stop while a backgrounded command still runs
 *     (https://github.com/google-antigravity/antigravity-cli/issues/2541);
 *     --print-timeout and the backstop in execute() end such a run.
 *   - PROMPT VIA STDIN, WITHOUT `-p`. `agy` ignores stdin when `-p` is given
 *     (verified on 1.6.2), so a directive on `-p` hides the real prompt. With
 *     piped stdin and no `-p` it runs in print mode on the stdin text. We
 *     therefore send directive and prompt together over stdin. Argv is no
 *     alternative: it hits the per-argument limit (E2BIG, ~128 KB on Linux).
 *   - MESSAGE LIMIT. agy cuts the end off a message somewhere above 182 KB, on
 *     stdin and on `-p` alike, and still exits 0. execute() logs a warning.
 *   - THE AGENTIC LOOP TAKES TIME. A single level commonly runs ~40-90s (tree
 *     search + file reads + reasoning). Short timeouts cut the loop off
 *     mid-flight and surface as "Error: timeout waiting for response"; we give
 *     it the caller's full timeout budget via --print-timeout.
 *   - TOOL APPROVAL. Without --dangerously-skip-permissions, shell/write tool
 *     requests can block on an approval prompt that never arrives
 *     non-interactively and eventually time out. We pass that flag on the
 *     analysis path so the loop runs unattended. This mirrors the Gemini
 *     adapter's posture: `agy` exposes no read-only tool allowlist, so we rely
 *     on prompt engineering (the analysis prompts instruct read-only,
 *     no-mutation behaviour) and on running inside the throwaway git worktree
 *     (cwd) to bound blast radius.
 *   - CHAT IS SEPARATE. Interactive chat runs `agy acp` (agy 1.5+) through the
 *     `antigravity-acp` chat provider (src/chat/chat-providers.js), which borrows
 *     this catalog for its model picker. ACP takes the kebab `id` as its session
 *     model id, the same string print mode passes to `--model`.
 *
 * The JSON-extraction fallback (getExtractionConfig) does NOT enable tools or
 * skip permissions — it is a pure text->JSON reformat that needs no repo access.
 */

const path = require('path');
const { StringDecoder } = require('string_decoder');
const { spawn } = require('child_process');
const { AIProvider, registerProvider, quoteShellArgs } = require('./provider');
const logger = require('../utils/logger');
const { extractJSON } = require('../utils/json-extractor');
const { CancellationError, isAnalysisCancelled } = require('../routes/shared');
const { StreamParser, createAntigravityLineParser } = require('./stream-parser');
const { wireAbortToChild, makeAbortError, killChildSafely } = require('./abort-signal-wiring');

// Directory containing bin scripts (kept on PATH for parity with other providers)
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');

/**
 * Fixed directive sent ahead of the analysis prompt on stdin. It frames the
 * task, permits read-only agentic exploration of the worktree, and constrains the
 * output shape. Coming first, it also keeps agy from parsing a prompt that starts
 * with `/` as a slash command.
 */
const ANALYSIS_DIRECTIVE =
  'Perform the code-review task described below. You are ' +
  'running non-interactively in the repository at the current working directory; you MAY use ' +
  'your tools (reading files, searching, and running git/shell commands) to gather the context ' +
  'the instructions call for. Follow the access and leave-no-trace rules stated in the task ' +
  'instructions. When finished, output ONLY the exact result the instructions request (for ' +
  'example, a single JSON object when JSON is requested), with no extra commentary and no ' +
  'surrounding markdown code fences.';

// Largest message seen to reach the model whole (agy 1.6.2: 182 KB does, 197 KB
// loses its last 5.6 KB). The exact limit lies between, so warn from here.
const MAX_MESSAGE_BYTES = 182000;

// agy self-terminates print mode at --print-timeout; extraction is capped at
// LLM_EXTRACTION_TIMEOUT_MS (300s) in the base class, so ask agy to give up
// just before that.
const EXTRACTION_PRINT_TIMEOUT_SECS = 295;

// The JS-side execute() timeout is a backstop: it fires this many ms AFTER agy's
// own --print-timeout budget, so agy self-terminates first (with its own error
// and cleanup) and this only intervenes if agy ignores its own timeout.
const TIMEOUT_BACKSTOP_GRACE_MS = 15000;

/**
 * Antigravity model definitions with tier mappings.
 *
 * `id` is a clean, URL/attribute/config-safe slug used everywhere internally
 * (UI picker, config keys, disabled_models, query params) and is also what
 * built-ins pass to `agy --model`. Never pass a display label ("Neon (High)"):
 * agy renames them ("Gemini 4 Neon" became "Gemini Neon") and then rejects the
 * old string, while the ids stay. Each id carries its effort, because a bare
 * slug runs at a server-chosen default.
 *
 * Only Gemini models are built in, ordered thorough -> balanced -> fast.
 * Provider-switch paths (AnalysisConfigModal.selectProvider, RepoSettingsPage)
 * map the previous model's tier onto the first model of that tier here, and
 * getFastTierModel() picks the first `tier: 'fast'` model for JSON extraction,
 * so each tier must be LED by a model every plan can run. That is Gemini
 * Hydrogen ($1.50/$7.50 per 1M tokens), with High as the default.
 *
 * Gemini Neon ($3/$15) needs a paid plan, so it is never the default or a tier
 * leader. The bare `gemini-4-neon` id stays an alias of the High entry so saved
 * selections do not change (agy 1.5.12 ran the bare slug at High; Google's docs
 * now give Medium as its default).
 *
 * Gemini Argon is Enterprise only. Its original id `gemini-4-argon` ran at High
 * and stays an alias of that entry.
 *
 * Not built in: Gemini Helium, Gemini Carbon, and the Orchestrator
 * entries (a planner plus implementer, built for editing code, not for a
 * read-only review pass).
 *
 * Gemini 3.8 Flash is now Enterprise only. Its ids, and the older 3.5 Flash
 * ones, are aliases of Hydrogen at the same effort, so saved selections keep
 * working. The 3.1 Pro ids are deliberately not aliased: the browser falls back
 * to the provider default for them; headless, MCP, and saved-council runs pass
 * the id through and agy fails with an unknown-model error.
 *
 * `agy` also exposes Claude and GPT-OSS models. They, and any unlisted Gemini
 * model, are reachable via a `providers.antigravity.models` config override
 * with `cli_model`; they stay out of the picker to keep the cross-provider
 * model-mismatch guard and the UX unambiguous.
 */
const ANTIGRAVITY_MODELS = [
  {
    id: 'gemini-4-hydrogen-high',
    aliases: ['gemini-3.8-flash-high', 'gemini-3.5-flash-high'],
    name: 'Hydrogen (High)',
    tier: 'thorough',
    tagline: 'Fast Deep Review',
    description: 'Gemini Hydrogen at its default high effort, available on every agy plan. $1.50/$7.50 per 1M tokens. Uses the thorough prompt set.',
    badge: 'Recommended',
    badgeClass: 'badge-recommended',
    default: true
  },
  {
    id: 'gemini-4-neon-xhigh',
    name: 'Neon (XHigh)',
    tier: 'thorough',
    tagline: 'Deepest Review — Paid Plan',
    description: 'Gemini Neon (Nov 2026), Google\'s mid-tier model, at extra-high effort — Terminal-Bench 4.1 65.2 vs Hydrogen\'s 57.0. $3/$15 per 1M tokens, twice Hydrogen; needs a paid Google AI Pro, Ultra, or Enterprise plan, or a paid API key. Uses the thorough prompt set.',
    badge: 'Newest',
    badgeClass: 'badge-power'
  },
  {
    id: 'gemini-4-neon-high',
    aliases: ['gemini-4-neon'],
    name: 'Neon (High)',
    tier: 'thorough',
    tagline: 'Deep Review — Paid Plan',
    description: 'Gemini Neon at high effort, which balances depth and efficiency between Hydrogen and Carbon. $3/$15 per 1M tokens; needs a paid Google AI Pro, Ultra, or Enterprise plan, or a paid API key. Uses the thorough prompt set.',
    badge: 'Paid Plan',
    badgeClass: 'badge-power'
  },
  {
    id: 'gemini-4-hydrogen-xhigh',
    name: 'Hydrogen (XHigh)',
    tier: 'thorough',
    tagline: 'Deepest Everyday Review',
    description: 'Gemini Hydrogen (Nov 2026) at extra-high effort — Terminal-Bench 4.1 57.0. $1.50/$7.50 per 1M tokens; available on every agy plan. Uses the thorough prompt set.',
    badge: 'XHigh Effort',
    badgeClass: 'badge-power'
  },
  {
    id: 'gemini-4-argon-high',
    aliases: ['gemini-4-argon'],
    name: 'Argon (High)',
    tier: 'thorough',
    tagline: 'Frontier — Enterprise',
    description: 'Gemini Argon (Oct 2026), Google\'s efficient-frontier model, at high effort — DeepSWE v1.1 77.9. Available on Enterprise plans only; on other plans agy refuses it. Uses the thorough prompt set.',
    badge: 'Enterprise Only',
    badgeClass: 'badge-power'
  },
  {
    id: 'gemini-4-hydrogen-medium',
    aliases: ['gemini-3.8-flash-medium'],
    name: 'Hydrogen (Medium)',
    tier: 'balanced',
    tagline: 'Standard Review',
    description: 'Gemini Hydrogen at medium effort — a faster, lighter pass for routine PRs',
    badge: 'Balanced',
    badgeClass: 'badge-balanced'
  },
  {
    id: 'gemini-4-neon-medium',
    name: 'Neon (Medium)',
    tier: 'balanced',
    tagline: 'Deeper Standard Review',
    description: 'Gemini Neon at medium effort — more depth than Hydrogen for routine PRs. $3/$15 per 1M tokens, twice Hydrogen; needs a paid Google AI Pro, Ultra, or Enterprise plan, or a paid API key.',
    badge: 'Paid Plan',
    badgeClass: 'badge-balanced'
  },
  {
    id: 'gemini-4-hydrogen-low',
    aliases: ['gemini-3.8-flash-low', 'gemini-3.8-flash', 'gemini-3.5-flash-low', 'gemini-3.5-flash'],
    name: 'Hydrogen (Low)',
    tier: 'fast',
    tagline: 'Rapid Sanity Check',
    description: 'Cheapest, fastest pass — quick scans and the JSON-extraction fallback model',
    badge: 'Cheapest',
    badgeClass: 'badge-speed'
  }
];

class AntigravityProvider extends AIProvider {
  /**
   * @param {string} model - Model identifier (clean id from ANTIGRAVITY_MODELS)
   * @param {Object} configOverrides - Config overrides from providers config
   * @param {string} configOverrides.command - Custom CLI command
   * @param {string[]} configOverrides.extra_args - Additional CLI arguments
   * @param {Object} configOverrides.env - Additional environment variables
   * @param {Object[]} configOverrides.models - Custom model definitions
   */
  constructor(model = AntigravityProvider.getDefaultModel(), configOverrides = {}) {
    super(model);

    // Command precedence: ENV > config > default
    const envCmd = process.env.PAIR_REVIEW_ANTIGRAVITY_CMD;
    const configCmd = configOverrides.command;
    this.agyCmd = envCmd || configCmd || 'agy';
    this.configOverrides = configOverrides;

    // For multi-word commands, use shell mode (same pattern as the other providers)
    this.useShell = this.agyCmd.includes(' ');

    // Env for the analysis model (provider env + selected-model env), resolved
    // alias-aware through the shared helper so a model referenced by an alias
    // picks up the same override as its canonical id.
    this.extraEnv = this._resolveModelConfig(model).env;
  }

  /**
   * Resolve a model id (or alias) to everything a CLI invocation needs, in ONE
   * place. Consolidates the built-in and config-override lookups so the
   * constructor, _composeArgs(), and getExtractionConfig() resolve a model
   * identically. Mirrors claude-provider's _resolveModelConfig — the alternative
   * is silent divergence where the same id picks up a cli_model in one lookup but
   * drops its env/extra_args in another.
   *
   * @param {string} model - The requested model id or alias.
   * @returns {{builtIn: (Object|undefined), configModel: (Object|undefined),
   *   cliModel: string, extraArgs: string[], env: Object}}
   * @private
   */
  _resolveModelConfig(model) {
    const configOverrides = this.configOverrides || {};

    const builtIn = ANTIGRAVITY_MODELS.find(
      m => m.id === model || (m.aliases || []).includes(model)
    );

    // A config override may target the built-in by any of its ids/aliases, or
    // declare its own aliases; match on the union so no lookup diverges. An exact
    // id wins: a provider defined with `type` can list an id and its alias as two
    // models, each with its own settings.
    const modelKeys = new Set([model, builtIn?.id, ...(builtIn?.aliases || [])].filter(Boolean));
    const configModel = configOverrides.models?.find(m => m.id === model) ||
      configOverrides.models?.find(
        m => modelKeys.has(m.id) || (m.aliases || []).some(a => modelKeys.has(a))
      );

    // Exact `agy --model` string. Config overrides honor the shared `cli_model`
    // contract used across providers (documented in config.example.json) and
    // fall back to `cliName`. Built-ins pass their canonical id (never the
    // requested alias), which agy accepts verbatim; an unknown id passes
    // through, and agy exits 1 with its model listing.
    const cliModel =
      configModel?.cli_model ||
      configModel?.cliName ||
      builtIn?.id ||
      model;

    // Merge order (lowest -> highest precedence): built-in, provider, per-model.
    const extraArgs = [
      ...(builtIn?.extra_args || []),
      ...(configOverrides.extra_args || []),
      ...(configModel?.extra_args || [])
    ];
    const env = {
      ...(builtIn?.env || {}),
      ...(configOverrides.env || {}),
      ...(configModel?.env || {})
    };

    return { builtIn, configModel, cliModel, extraArgs, env };
  }

  /**
   * Translate a model id (or alias) into the exact string `agy --model` expects.
   * Thin wrapper over _resolveModelConfig for call sites that only need the name.
   * @param {string} model
   * @returns {string}
   */
  _resolveCliModel(model) {
    return this._resolveModelConfig(model).cliModel;
  }

  /**
   * Build the argument list (before any shell wrapping) for a single agy print
   * invocation. There is no `-p`: agy would then ignore the prompt on stdin.
   * @param {Object} opts
   * @param {string} opts.model - Model id
   * @param {number} opts.printTimeoutSecs - Value for --print-timeout
   * @param {boolean} [opts.agentic=false] - If true (analysis path), stream events
   *   and pass --dangerously-skip-permissions so the tool loop runs unattended.
   *   Extraction leaves both off and gets plain text.
   * @returns {string[]}
   */
  _composeArgs({ model, printTimeoutSecs, agentic = false }) {
    const { cliModel, extraArgs } = this._resolveModelConfig(model);
    const baseArgs = ['--print-timeout', `${printTimeoutSecs}s`, '--model', cliModel];
    if (agentic) {
      // agy has no fine-grained tool allowlist; auto-approve so read-only
      // exploration (and git-diff-lines / git reads the prompts rely on) does
      // not block non-interactively. Blast radius is bounded by the worktree.
      baseArgs.push('--dangerously-skip-permissions', '--output-format', 'stream-json');
    }
    return [...baseArgs, ...extraArgs];
  }

  /**
   * Wrap args for shell vs direct spawn, mirroring the Claude provider pattern:
   * multi-word commands run through a shell with fully quoted args.
   * @param {string[]} args
   * @returns {{command: string, args: string[]}}
   */
  _wrapCommand(args) {
    if (this.useShell) {
      return { command: `${this.agyCmd} ${quoteShellArgs(args).join(' ')}`, args: [] };
    }
    return { command: this.agyCmd, args };
  }

  /**
   * Read the answer out of an analysis run's stdout.
   * @param {string} stdout - stream-json events, one per line
   * @returns {{text: string, error: string}} `text` is the `result` event's
   *   response. If a run that did not fail has none, it is the text of the last
   *   response step, even if blank, and empty if a tool step follows it (text
   *   before a tool call is a remark, not an answer); without any events
   *   (`extra_args` can ask for another output format), stdout itself.
   *   `error` says why the run failed, and is empty when it did not.
   */
  readAnalysisOutput(stdout) {
    let sawEvent = false;
    let result = null;
    let lastStep;
    let lastText = '';
    for (const line of stdout.split('\n')) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof event?.event !== 'string') continue;
      sawEvent = true;
      const step = event.step_update;
      if (event.event === 'result') {
        result = event.result;
      } else if (step?.step_type === 'agent_response') {
        if (step.step_index !== lastStep) lastText = '';
        lastStep = step.step_index;
        if (typeof step.text_delta === 'string') lastText += step.text_delta;
      } else if (step?.step_type === 'tool' && !(step.step_index < lastStep)) {
        // Text written before a tool call is a remark, not the answer. A lower
        // index is a late update of a tool step that started before the text.
        lastText = '';
      }
    }
    if (!sawEvent) return { text: stdout, error: '' };

    const failed = Boolean(result?.error) || (typeof result?.status === 'string' && result.status !== 'SUCCESS');
    const reason = typeof result?.error === 'string' ? result.error : JSON.stringify(result?.error);
    const response = typeof result?.response === 'string' ? result.response : '';
    return {
      text: response || (failed ? '' : lastText),
      error: failed ? (reason || `run ended with status ${result.status}`) : ''
    };
  }

  /**
   * Execute Antigravity CLI with a prompt.
   * @param {string} prompt - The full analysis prompt (delivered via stdin)
   * @param {Object} options - Optional configuration
   * @returns {Promise<Object>} Parsed response or raw fallback
   */
  async execute(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      const {
        cwd = process.cwd(),
        timeout = 600000,
        level = 'unknown',
        analysisId,
        registerProcess,
        onStreamEvent,
        logPrefix,
        abortSignal
      } = options;

      const levelPrefix = logPrefix || `[Level ${level}]`;
      // The caller's (council/advanced) configured timeout is the budget: agy
      // receives it as its own --print-timeout and self-terminates there. The JS
      // timer below is only a backstop for a process that ignores its own timeout.
      const budgetMs = timeout || 600000;
      const printTimeoutSecs = Math.max(1, Math.ceil(budgetMs / 1000));
      const composed = this._composeArgs({ model: this.model, printTimeoutSecs, agentic: true });
      const { command, args } = this._wrapCommand(composed);

      logger.info(`${levelPrefix} Executing Antigravity CLI...`);
      const input = this.getAnalysisInput(prompt);
      const inputBytes = Buffer.byteLength(input);
      logger.info(`${levelPrefix} Writing prompt: ${inputBytes} bytes`);
      if (inputBytes > MAX_MESSAGE_BYTES) {
        logger.warn(`${levelPrefix} Prompt is ${inputBytes} bytes; Antigravity CLI can cut off messages over ${MAX_MESSAGE_BYTES} bytes, so the end may not reach the model`);
      }

      const agy = spawn(command, args, {
        cwd,
        env: {
          ...process.env,
          ...this.extraEnv,
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: this.useShell,
        detached: this.useShell
      });

      const pid = agy.pid;
      logger.info(`${levelPrefix} Spawned Antigravity CLI process: PID ${pid}`);

      if (analysisId && registerProcess) {
        registerProcess(analysisId, agy);
        logger.info(`${levelPrefix} Registered process ${pid} for analysis ${analysisId}`);
      }

      // Wire AbortSignal -> SIGTERM for tour/summary cancellation.
      const abortWiring = wireAbortToChild(agy, abortSignal, { logPrefix: levelPrefix, shell: this.useShell });

      let stdout = '';
      let stderr = '';
      let timeoutId = null;
      let settled = false;

      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timeoutId) clearTimeout(timeoutId);
        abortWiring.detach();
        fn(value);
      };

      const backstopMs = budgetMs + TIMEOUT_BACKSTOP_GRACE_MS;
      timeoutId = setTimeout(() => {
        logger.error(`${levelPrefix} Process ${pid} exceeded its ${budgetMs}ms timeout budget (backstop fired at ${backstopMs}ms)`);
        killChildSafely(agy, { logPrefix: levelPrefix, shell: this.useShell });
        settle(reject, new Error(`${levelPrefix} Antigravity CLI timed out after ${budgetMs}ms`));
      }, backstopMs);

      // Side channel for live progress; the answer is read from stdout at the end.
      const parseLine = createAntigravityLineParser();
      const streamParser = new StreamParser((line, parseOptions) => {
        logger.streamDebug(`${levelPrefix} ${line.substring(0, 300)}`);
        return onStreamEvent ? parseLine(line, parseOptions) : null;
      }, onStreamEvent, { cwd });

      // A character can be split across chunks.
      const decoder = new StringDecoder('utf8');
      agy.stdout.on('data', (data) => {
        const chunk = decoder.write(data);
        stdout += chunk;
        streamParser.feed(chunk);
      });

      agy.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      agy.on('close', (code) => {
        if (settled) return;

        streamParser.flush();
        const { text, error: runError } = this.readAnalysisOutput(stdout);

        // BackgroundQueue-driven cancellation — see claude-provider for rationale.
        if (abortWiring.cancelled()) {
          logger.info(`${levelPrefix} Antigravity CLI terminated by user cancel (exit code ${code})`);
          settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
          return;
        }

        // Check for cancellation signals (SIGTERM=143, SIGKILL=137)
        const isCancellationCode = code === 143 || code === 137;
        if (isCancellationCode && analysisId && isAnalysisCancelled(analysisId)) {
          logger.info(`${levelPrefix} Antigravity CLI terminated due to analysis cancellation (exit code ${code})`);
          settle(reject, new CancellationError(`${levelPrefix} Analysis cancelled by user`));
          return;
        }

        if (stderr.trim()) {
          if (code !== 0) {
            logger.error(`${levelPrefix} Antigravity CLI stderr (exit code ${code}): ${stderr}`);
          } else {
            logger.warn(`${levelPrefix} Antigravity CLI stderr (success): ${stderr}`);
          }
        }

        if (code !== 0) {
          // agy prints "Error: timeout waiting for response" here if the
          // agentic loop exceeded --print-timeout before producing an answer.
          logger.error(`${levelPrefix} Antigravity CLI exited with code ${code}`);
          settle(reject, new Error(`${levelPrefix} Antigravity CLI exited with code ${code}: ${[stderr.trim(), runError].filter(Boolean).join('; ')}`));
          return;
        }

        logger.info(`${levelPrefix} Antigravity CLI completed: ${text.length} characters in the answer`);
        if (runError) {
          logger.warn(`${levelPrefix} Antigravity CLI reported an error: ${runError}`);
        }
        if (!text.trim()) {
          settle(reject, new Error(`${levelPrefix} Antigravity CLI returned no answer${runError ? `: ${runError}` : ''}`));
          return;
        }

        // After an error, keep only an answer that is one JSON object: before 1.5.13,
        // agy could report ERROR for a run that succeeded on a retry. Searching a
        // partial answer for JSON could turn a failed run into an empty review.
        if (runError) {
          let answer = null;
          try {
            answer = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n\s*```$/, '$1'));
          } catch { /* not JSON as a whole */ }
          if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
            settle(reject, new Error(`${levelPrefix} Antigravity CLI failed: ${runError}`));
            return;
          }
        }

        const extracted = extractJSON(text, level, levelPrefix);
        if (extracted.success) {
          logger.success(`${levelPrefix} Successfully parsed JSON response`);
          const dataPreview = JSON.stringify(extracted.data, null, 2);
          logger.debug(`${levelPrefix} [parsed_data] ${dataPreview.substring(0, 3000)}${dataPreview.length > 3000 ? '...' : ''}`);
          if (extracted.data?.suggestions) {
            const count = Array.isArray(extracted.data.suggestions) ? extracted.data.suggestions.length : 0;
            logger.info(`${levelPrefix} [response] ${count} suggestions in parsed response`);
          }
          settle(resolve, extracted.data);
          return;
        }

        // Regex extraction failed — try the LLM-based extraction fallback.
        logger.warn(`${levelPrefix} Regex extraction failed: ${extracted.error}`);
        logger.info(`${levelPrefix} LLM fallback input length: ${text.length} characters`);
        logger.info(`${levelPrefix} Attempting LLM-based JSON extraction fallback...`);

        // agy exited cleanly; the process backstop has nothing left to supervise.
        // Disarm it before the LLM fallback (which spawns and supervises its own
        // child) so a slow extraction can't trip an "agy timed out" rejection
        // after agy already succeeded.
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }

        // agy has already exited, so a cancel arriving now only makes the abort
        // wiring kill something already dead. Nothing else on this path consults
        // it, so without the checks below a cancelled analysis would settle as a
        // normal result. The signal is read alongside the wiring flag as the
        // source of truth.
        const cancelledDuringExtraction = () =>
          abortWiring.cancelled() || abortSignal?.aborted === true;

        (async () => {
          try {
            // `abortSignal` lets the extraction spawn be killed rather than
            // merely abandoned until its own 60s timeout.
            const llmExtracted = await this.extractJSONWithLLM(text, { level, analysisId, registerProcess, logPrefix: levelPrefix, abortSignal });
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
              logger.info(`${levelPrefix} Raw response preview: ${text.substring(0, 500)}...`);
              settle(resolve, { raw: text, parsed: false });
            }
          } catch (llmError) {
            // An abort that kills the extraction spawn surfaces here as a thrown
            // error; it is a cancellation, not a parse failure.
            if (cancelledDuringExtraction()) {
              logger.info(`${levelPrefix} Cancelled by user during LLM extraction fallback`);
              settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
              return;
            }
            logger.warn(`${levelPrefix} LLM extraction fallback error: ${llmError.message}`);
            settle(resolve, { raw: text, parsed: false });
          }
        })();
      });

      agy.on('error', (error) => {
        if (error.code === 'ENOENT') {
          logger.error(`${levelPrefix} Antigravity CLI not found. Please ensure the Antigravity CLI is installed.`);
          settle(reject, new Error(`${levelPrefix} Antigravity CLI not found. ${AntigravityProvider.getInstallInstructions()}`));
        } else {
          logger.error(`${levelPrefix} Antigravity process error: ${error}`);
          settle(reject, error);
        }
      });

      // Handle stdin errors (e.g., EPIPE if the process exits before the write completes)
      agy.stdin.on('error', (err) => {
        logger.error(`${levelPrefix} stdin error: ${err.message}`);
      });

      // Deliver directive and prompt via stdin (avoids argv length limits)
      agy.stdin.write(input, (err) => {
        if (err) {
          logger.error(`${levelPrefix} Failed to write prompt to stdin: ${err}`);
          // A failed spawn (ENOENT) EPIPEs stdin and lands here with a pidless
          // child; killChildSafely skips the self-directed kill(0).
          killChildSafely(agy, { logPrefix: levelPrefix, shell: this.useShell });
          settle(reject, new Error(`${levelPrefix} Failed to write prompt to stdin: ${err}`));
        }
      });
      agy.stdin.end();
    });
  }

  /**
   * Build the exact { command, args } that execute() spawns for analysis.
   * Exposed so out-of-band callers (e.g. the security verifier) can reproduce
   * the real analysis invocation — including the shell-wrapping branch and the
   * --dangerously-skip-permissions flag — without reaching into `_`-internals.
   * This covers argv only; pass getAnalysisInput(prompt) on stdin.
   * @param {number} [printTimeoutSecs=60] - Value for --print-timeout.
   * @returns {{command: string, args: string[]}}
   */
  getAnalysisSpawnConfig(printTimeoutSecs = 60) {
    const composed = this._composeArgs({
      model: this.model,
      printTimeoutSecs,
      agentic: true
    });
    return this._wrapCommand(composed);
  }

  /**
   * Build the text execute() sends on stdin for an analysis prompt.
   * @param {string} prompt - The full analysis prompt
   * @returns {string}
   */
  getAnalysisInput(prompt) {
    return `${ANALYSIS_DIRECTIVE}\n\n${prompt}`;
  }

  /**
   * Get CLI configuration for LLM extraction. The base class writes the
   * extraction prompt, which carries its own output instructions, to stdin.
   * @param {string} model - The model to use for extraction
   * @returns {Object} Configuration for spawning the extraction process
   */
  getExtractionConfig(model) {
    const args = this._composeArgs({
      model,
      printTimeoutSecs: EXTRACTION_PRINT_TIMEOUT_SECS
    });
    const { command, args: wrappedArgs } = this._wrapCommand(args);
    // The answer is free text, so the LLM-extraction fallback is common here and
    // must run with the same env analysis uses. Resolve env for the EXTRACTION
    // model — which may be a different fast-tier model than this.model — rather
    // than reusing this.extraEnv (the analysis model's env).
    const { env } = this._resolveModelConfig(model);
    return {
      command,
      args: wrappedArgs,
      useShell: this.useShell,
      promptViaStdin: true,
      env
    };
  }

  /**
   * Test if the Antigravity CLI is available (respects ENV > config > default).
   * @param {number} [timeoutMs=10000] - Timeout for the probe.
   * @returns {Promise<boolean>}
   */
  async testAvailability(timeoutMs = 10000) {
    return new Promise((resolve) => {
      const useShell = this.useShell;
      const command = useShell ? `${this.agyCmd} --version` : this.agyCmd;
      const args = useShell ? [] : ['--version'];

      const fullCmd = useShell ? command : `${command} ${args.join(' ')}`;
      logger.debug(`Antigravity availability check: ${fullCmd}`);

      const agy = spawn(command, args, {
        env: {
          ...process.env,
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: useShell
      });

      let stdout = '';
      let settled = false;

      const availabilityTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        logger.warn(`Antigravity CLI availability check timed out after ${Math.round(timeoutMs / 1000)}s`);
        // Not `shell: useShell`: the probe spawn is not `detached`, so
        // group-kill would ESRCH and leave the child running.
        killChildSafely(agy, { logPrefix: '[availability]' });
        resolve(false);
      }, timeoutMs);

      agy.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      agy.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        if (code === 0 && stdout.includes('.')) {
          logger.info(`Antigravity CLI available: ${stdout.trim()}`);
          resolve(true);
        } else {
          logger.warn('Antigravity CLI not available or returned unexpected output');
          resolve(false);
        }
      });

      agy.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        logger.warn(`Antigravity CLI not available: ${error.message}`);
        resolve(false);
      });
    });
  }

  static getProviderName() {
    return 'Antigravity';
  }

  static getProviderId() {
    return 'antigravity';
  }

  static getModels() {
    return ANTIGRAVITY_MODELS;
  }

  static getInstallInstructions() {
    return 'Install the Antigravity CLI: curl -fsSL https://antigravity.google/cli/install.sh | bash\n' +
           'Or visit: https://antigravity.google/docs';
  }
}

// Register this provider
registerProvider('antigravity', AntigravityProvider);

module.exports = AntigravityProvider;
