// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * OpenCode AI Provider
 *
 * Implements the AI provider interface for OpenCode CLI.
 * Uses the `opencode run` command for non-interactive execution.
 *
 * OpenCode outputs JSONL with 'text' parts containing the response.
 *
 * OpenCode 1 and OpenCode 2 differ in their `run` flags, so the provider reads
 * the CLI's major version from `--version` and builds the args for it (see
 * buildOpenCodeArgs). The JSONL events this provider reads have the same
 * shape in both: `text` (part.text), `step_start`/`step_finish`, `tool_use`
 * (part.tool, part.state.input). `error` carries error.message on OpenCode 2
 * and error.data.message on OpenCode 1. OpenCode 2 adds `retry`,
 * `background_wait` and (with --thinking) `reasoning`, which are only logged.
 *
 * NOTE: OpenCode has no built-in models configured. Models must be
 * specified via config.providers.opencode.models in ~/.pair-review/config.json
 */

const path = require('path');
const { spawn } = require('child_process');
const { AIProvider, registerProvider, quoteShellArgs, secondsToTimeoutMs } = require('./provider');
const logger = require('../utils/logger');
const { extractJSON } = require('../utils/json-extractor');
const { CancellationError, isAnalysisCancelled } = require('../routes/shared');
const { StreamParser, parseOpenCodeLine } = require('./stream-parser');
const { wireAbortToChild, makeAbortError, killChildSafely } = require('./abort-signal-wiring');

// Directory containing bin scripts (git-diff-lines, etc.)
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');

/**
 * OpenCode model definitions
 *
 * No built-in models - must be configured via config.json
 * Example config:
 *   "providers": {
 *     "opencode": {
 *       "models": [
 *         { "id": "anthropic/claude-sonnet-4", "tier": "balanced", "default": true }
 *       ]
 *     }
 *   }
 */
const OPENCODE_MODELS = [];

/**
 * CLI versions read from `--version`, per resolved command string. Filled by
 * testAvailability (which already runs `--version`) and by the first execute()
 * that finds none; testAvailability overwrites the entry on every probe, so a
 * re-check after an upgrade picks up the new version, and a run that exits
 * non-zero drops the entry, so the run after it reads the version again. A command that exits 0
 * but prints no version (a wrapper, say) is recorded as `{major: null}`, so
 * runs don't re-probe it; a probe that fails (non-zero exit, timeout, spawn
 * error) records nothing, so the next run probes again.
 * @type {Map<string, {major: number|null, raw: string|null}>}
 */
const cliVersions = new Map();

/**
 * In-flight version probes per command, so analysis levels starting together
 * share one `--version` spawn.
 * @type {Map<string, Promise<{major: number, raw: string}|null>>}
 */
const pendingVersionProbes = new Map();

/**
 * Read the version from `opencode --version` output.
 * OpenCode 1 prints `1.19.5`; OpenCode 2 prints `opencode v2.4.3`.
 *
 * @param {string} output - stdout of `--version`
 * @returns {{major: number, raw: string}|null} null when no version is found
 */
function parseOpenCodeVersion(output) {
  const match = /(?:^|[\s v])(\d+)\.(\d+)\.(\d+)/.exec(String(output || ''));
  if (!match) return null;
  return { major: Number(match[1]), raw: `${match[1]}.${match[2]}.${match[3]}` };
}

/**
 * Find a flag's value in an args array (`--flag value` or `--flag=value`).
 * @param {string[]} args
 * @param {string} flag - e.g. '--variant'
 * @returns {{value: string|undefined, rest: string[]}} the last value given,
 *   and the args with every occurrence of the flag (and its value) removed
 */
function takeFlag(args, flag) {
  const rest = [];
  let value;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag) {
      if (i + 1 < args.length) value = args[i + 1];
      i++;
    } else if (typeof arg === 'string' && arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
    } else {
      rest.push(arg);
    }
  }
  return { value, rest };
}

function hasFlag(args, flag) {
  return args.some(arg => arg === flag || (typeof arg === 'string' && arg.startsWith(`${flag}=`)));
}

/**
 * Build `opencode run` args for the installed CLI's major version.
 *
 * - OpenCode 2 has no `--variant`: the effort goes in the model string,
 *   `provider/model#variant`. A `--variant X` in extra_args is moved there
 *   (a model id that already has a `#variant` keeps it). Each run also gets
 *   `--standalone`, a private server that sees this run's env (the shared
 *   background service keeps the env and config of whatever launch started
 *   it), unless extra_args already pick a server with `--standalone` or
 *   `--server`; and `--archived`, which keeps review sessions out of the
 *   user's session list.
 * - OpenCode 1 has no `#variant` syntax: a model id `provider/model#X` is sent
 *   as `--model provider/model --variant X`, unless extra_args already set
 *   `--variant`.
 * - Unknown version (no `--version` output could be read): the args are sent
 *   exactly as configured.
 *
 * @param {Object} input
 * @param {string} input.model - Model id from config
 * @param {string[]} [input.extraArgs] - Provider extra_args then model extra_args
 * @param {number|null} [input.major] - CLI major version, or null if unknown
 * @returns {string[]} Args for the CLI (prompt goes on stdin)
 */
function buildOpenCodeArgs({ model, extraArgs = [], major = null }) {
  let cliModel = model;
  let args = [...extraArgs];
  const defaults = [];

  if (major >= 2) {
    const { value: variant, rest } = takeFlag(args, '--variant');
    args = rest;
    if (variant && !cliModel.includes('#')) {
      cliModel = `${cliModel}#${variant}`;
    }
    if (!hasFlag(args, '--standalone') && !hasFlag(args, '--server')) defaults.push('--standalone');
    if (!hasFlag(args, '--archived')) defaults.push('--archived');
  } else if (major === 1) {
    const hash = cliModel.lastIndexOf('#');
    if (hash > 0) {
      const variant = cliModel.slice(hash + 1);
      cliModel = cliModel.slice(0, hash);
      if (variant && !hasFlag(args, '--variant')) args.push('--variant', variant);
    }
  }

  return ['run', '--model', cliModel, '--format', 'json', ...defaults, ...args];
}

/**
 * The message of an `error` event in OpenCode's JSONL output. OpenCode 2
 * reports a failed run this way on stdout (exit code 1, nothing on stderr):
 * `{"type":"error","error":{"type":"unknown","message":"..."}}`.
 * OpenCode 1 nests it as `error.data.message`.
 *
 * @param {string} stdout - Raw JSONL stdout
 * @returns {string} The messages joined with '; ', or '' when there are none
 */
function extractOpenCodeErrors(stdout) {
  const messages = [];
  for (const line of String(stdout || '').split('\n')) {
    if (!line.includes('"error"')) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type !== 'error') continue;
      const err = event.error;
      const message = typeof err === 'string'
        ? err
        : err?.message || err?.data?.message || err?.name;
      if (message) messages.push(message);
    } catch {
      // Not JSON; ignore.
    }
  }
  return messages.join('; ');
}

class OpenCodeProvider extends AIProvider {
  /**
   * @param {string} model - Model identifier (e.g., 'anthropic/claude-sonnet-4')
   * @param {Object} configOverrides - Config overrides from providers config
   * @param {string} configOverrides.command - Custom CLI command
   * @param {string[]} configOverrides.extra_args - Additional CLI arguments
   * @param {Object} configOverrides.env - Additional environment variables
   * @param {Object[]} configOverrides.models - Custom model definitions
   */
  constructor(model, configOverrides = {}) {
    // OpenCode has no built-in default model - must be configured
    if (!model) {
      throw new Error(
        'OpenCode requires a model to be configured. ' +
        'Add models to providers.opencode.models in ~/.pair-review/config.json. ' +
        'See config.example.json for examples.'
      );
    }

    super(model);

    // Command precedence: ENV > config > default
    const envCmd = process.env.PAIR_REVIEW_OPENCODE_CMD;
    const configCmd = configOverrides.command;
    const opencodeCmd = envCmd || configCmd || 'opencode';

    // For multi-word commands, use shell mode
    this.useShell = opencodeCmd.includes(' ');

    // SECURITY: OpenCode runs in a worktree with prompt engineering for read-only ops
    // Similar to the Antigravity provider's security model - relies on:
    // 1. Prompt engineering: Analysis prompts instruct AI to only read, never modify
    // 2. Worktree isolation: Analysis runs in a git worktree, limiting blast radius
    //
    // opencode run --model <model> --format json   (prompt on stdin)
    // The exact args depend on the CLI's major version; execute() resolves it
    // and rebuilds them with buildArgsForModel(). baseArgs below are the args
    // as configured (no version known yet).
    const modelConfig = configOverrides.models?.find(m => m.id === model);

    // Merge env: provider env + model env
    this.extraEnv = {
      ...(configOverrides.env || {}),
      ...(modelConfig?.env || {})
    };

    // Store config overrides for getExtractionConfig to use
    this.configOverrides = configOverrides;

    // Store base command and args (prompt goes on stdin in execute)
    this.opencodeCmd = opencodeCmd;
    this.baseArgs = this.buildArgsForModel(model, null);
  }

  /**
   * The CLI's version as last read for this command, or null if never read.
   * `major` is null when the command ran but printed no version.
   * @returns {{major: number|null, raw: string|null}|null}
   */
  getKnownCliVersion() {
    return cliVersions.get(this.opencodeCmd) || null;
  }

  /**
   * Resolve the CLI's version, probing `--version` when none is known.
   * Concurrent callers share one probe. Never rejects: a failed probe gives
   * null, and the args are then sent as configured.
   * @returns {Promise<{major: number|null, raw: string|null}|null>}
   */
  async resolveCliVersion() {
    const known = this.getKnownCliVersion();
    if (known) return known;
    const cmd = this.opencodeCmd;
    let probe = pendingVersionProbes.get(cmd);
    if (!probe) {
      const timeoutMs = secondsToTimeoutMs(this.configOverrides?.availability_timeout_seconds);
      probe = this._runVersionProbe(timeoutMs)
        .then(({ available, stdout }) => {
          if (!available) {
            logger.warn(`OpenCode: \`${cmd} --version\` failed; sending args as configured`);
            return null;
          }
          return this._recordVersion(stdout);
        })
        .catch(() => null)
        .finally(() => pendingVersionProbes.delete(cmd));
      pendingVersionProbes.set(cmd, probe);
    }
    return probe;
  }

  /**
   * Record the version in `--version` output for this command.
   * @param {string} stdout
   * @returns {{major: number|null, raw: string|null}} what was recorded
   */
  _recordVersion(stdout) {
    const version = parseOpenCodeVersion(stdout) || { major: null, raw: null };
    if (version.major === null) {
      logger.warn(`OpenCode: no version in \`${this.opencodeCmd} --version\` output; sending args as configured`);
    }
    cliVersions.set(this.opencodeCmd, version);
    return version;
  }

  /**
   * Execute OpenCode CLI with a prompt
   * @param {string} prompt - The prompt to send to OpenCode
   * @param {Object} options - Optional configuration
   * @returns {Promise<Object>} Parsed response or error
   */
  async execute(prompt, options = {}) {
    const { level = 'unknown', analysisId, logPrefix, abortSignal } = options;
    const version = await this.resolveCliVersion();
    // Nothing is spawned or registered yet, so a cancel that landed during the
    // version probe has nothing to kill: honour it here.
    if (abortSignal?.aborted) {
      throw makeAbortError(`${logPrefix || `[Level ${level}]`} Cancelled by user`);
    }
    if (analysisId && isAnalysisCancelled(analysisId)) {
      throw new CancellationError(`${logPrefix || `[Level ${level}]`} Analysis cancelled by user`);
    }
    // Held on the instance for this run's extraction fallback (getExtractionConfig).
    this._runVersion = version;
    const runArgs = this.buildArgsForModel(this.model, version?.major ?? null);
    const versionLabel = version?.raw ? ` ${version.raw}` : '';

    return new Promise((resolve, reject) => {
      const { cwd = process.cwd(), timeout = 300000, registerProcess, onStreamEvent } = options;

      const levelPrefix = logPrefix || `[Level ${level}]`;
      logger.info(`${levelPrefix} Executing OpenCode CLI${versionLabel}...`);
      logger.info(`${levelPrefix} Writing prompt via stdin: ${prompt.length} bytes`);

      // Use stdin for prompt instead of CLI argument (avoids shell escaping issues)
      // OpenCode reads from stdin when no positional message arguments are provided
      let fullCommand;
      let fullArgs;

      if (this.useShell) {
        fullCommand = `${this.opencodeCmd} ${quoteShellArgs(runArgs).join(' ')}`;
        fullArgs = [];
      } else {
        fullCommand = this.opencodeCmd;
        fullArgs = [...runArgs];
      }

      const opencode = spawn(fullCommand, fullArgs, {
        cwd,
        env: {
          ...process.env,
          ...this.extraEnv,
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: this.useShell,
        detached: this.useShell
      });

      const pid = opencode.pid;
      logger.info(`${levelPrefix} Spawned OpenCode CLI process: PID ${pid}`);

      // Register process for cancellation tracking if analysisId provided
      if (analysisId && registerProcess) {
        registerProcess(analysisId, opencode);
        logger.info(`${levelPrefix} Registered process ${pid} for analysis ${analysisId}`);
      }

      // Wire AbortSignal -> SIGTERM for tour/summary cancellation.
      const abortWiring = wireAbortToChild(opencode, abortSignal, { logPrefix: levelPrefix, shell: this.useShell });

      let stdout = '';
      let stderr = '';
      let timeoutId = null;
      let settled = false;  // Guard against multiple resolve/reject calls
      let lineBuffer = '';  // Buffer for incomplete JSONL lines
      let lineCount = 0;    // Count of JSONL lines received

      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timeoutId) clearTimeout(timeoutId);
        abortWiring.detach();
        fn(value);
      };

      // Set up side-channel stream parser for live progress events
      const streamParser = onStreamEvent
        ? new StreamParser(parseOpenCodeLine, onStreamEvent, { cwd })
        : null;

      // Set timeout
      if (timeout) {
        timeoutId = setTimeout(() => {
          logger.error(`${levelPrefix} Process ${pid} timed out after ${timeout}ms`);
          killChildSafely(opencode, { logPrefix: levelPrefix, shell: this.useShell });
          settle(reject, new Error(`${levelPrefix} OpenCode CLI timed out after ${timeout}ms`));
        }, timeout);
      }

      // Stream and log JSONL lines as they arrive for debugging visibility
      opencode.stdout.on('data', (data) => {
        const chunk = data.toString();
        stdout += chunk;

        // Feed side-channel stream parser for live progress events
        if (streamParser) {
          streamParser.feed(chunk);
        }

        lineBuffer += chunk;

        // Process complete lines (JSONL - each line is a complete JSON object)
        const lines = lineBuffer.split('\n');
        // Keep the last incomplete line in the buffer
        lineBuffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          lineCount++;
          this.logStreamLine(line, lineCount, levelPrefix);
        }
      });

      // Collect stderr
      opencode.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      // Handle completion
      opencode.on('close', (code) => {
        if (settled) return;  // Already settled by timeout or error

        // Detach is centralized in `settle`.

        // Flush any remaining stream parser buffer
        if (streamParser) {
          streamParser.flush();
        }

        // BackgroundQueue-driven cancellation — mirror of claude-provider.
        if (abortWiring.cancelled()) {
          logger.info(`${levelPrefix} OpenCode CLI terminated by user cancel (exit code ${code})`);
          settle(reject, makeAbortError(`${levelPrefix} Cancelled by user`));
          return;
        }

        // Check for cancellation signals (SIGTERM=143, SIGKILL=137)
        const isCancellationCode = code === 143 || code === 137;
        if (isCancellationCode && analysisId && isAnalysisCancelled(analysisId)) {
          logger.info(`${levelPrefix} OpenCode CLI terminated due to analysis cancellation (exit code ${code})`);
          settle(reject, new CancellationError(`${levelPrefix} Analysis cancelled by user`));
          return;
        }

        // Always log stderr if present
        if (stderr.trim()) {
          if (code !== 0) {
            logger.error(`${levelPrefix} OpenCode CLI stderr (exit code ${code}): ${stderr}`);
          } else {
            logger.warn(`${levelPrefix} OpenCode CLI stderr (success): ${stderr}`);
          }
        }

        if (code !== 0) {
          // OpenCode 2 reports a failed run as an `error` event on stdout and
          // leaves stderr empty, so name both.
          const eventErrors = extractOpenCodeErrors(stdout);
          const detail = [stderr.trim(), eventErrors].filter(Boolean).join('; ');
          // The CLI may have been upgraded (or downgraded) since its version
          // was read, and the args built for the old one are a likely cause:
          // forget it, so the next run reads the version again.
          cliVersions.delete(this.opencodeCmd);
          logger.error(`${levelPrefix} OpenCode CLI exited with code ${code}${eventErrors ? `: ${eventErrors}` : ''}`);
          settle(reject, new Error(`${levelPrefix} OpenCode CLI exited with code ${code}: ${detail}`));
          return;
        }

        // Process any remaining buffered line
        if (lineBuffer.trim()) {
          lineCount++;
          this.logStreamLine(lineBuffer, lineCount, levelPrefix);
        }

        logger.info(`${levelPrefix} OpenCode CLI completed - received ${lineCount} JSONL events`);

        // Parse the OpenCode JSONL response
        const parsed = this.parseOpenCodeResponse(stdout, level, levelPrefix);
        if (parsed.success) {
          logger.success(`${levelPrefix} Successfully parsed JSON response`);

          // Log a summary of the response
          if (parsed.data?.suggestions) {
            const count = Array.isArray(parsed.data.suggestions) ? parsed.data.suggestions.length : 0;
            logger.info(`${levelPrefix} [response] ${count} suggestions extracted`);
          } else if (parsed.data) {
            const jsonStr = JSON.stringify(parsed.data);
            logger.info(`${levelPrefix} [response] ${jsonStr.length} chars of JSON data`);
          }

          settle(resolve, parsed.data);
        } else {
          // Regex extraction failed, try LLM-based extraction as fallback
          logger.warn(`${levelPrefix} Regex extraction failed: ${parsed.error}`);
          const llmFallbackInput = parsed.textContent || stdout;
          logger.info(`${levelPrefix} LLM fallback input length: ${llmFallbackInput.length} characters (${parsed.textContent ? 'text content' : 'raw stdout'})`);
          logger.info(`${levelPrefix} Attempting LLM-based JSON extraction fallback...`);

          // The opencode child has already exited, so a cancel arriving now only
          // makes the abort wiring kill something already dead. Nothing else on
          // this path consults it, so without the checks below a cancelled
          // analysis would settle as a normal result. The signal is read
          // alongside the wiring flag as the source of truth.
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
      opencode.on('error', (error) => {
        // Detach happens inside `settle`.
        if (error.code === 'ENOENT') {
          logger.error(`${levelPrefix} OpenCode CLI not found. Please ensure OpenCode CLI is installed.`);
          settle(reject, new Error(`${levelPrefix} OpenCode CLI not found. ${OpenCodeProvider.getInstallInstructions()}`));
        } else {
          logger.error(`${levelPrefix} OpenCode process error: ${error}`);
          settle(reject, error);
        }
      });

      // Handle stdin errors (e.g., EPIPE if process exits before write completes)
      opencode.stdin.on('error', (err) => {
        logger.error(`${levelPrefix} stdin error: ${err.message}`);
      });

      // Send the prompt to stdin (OpenCode reads from stdin when no positional args)
      // Note on error handling: When stdin.write fails, we kill the process which
      // triggers the 'close' event handler. The `settled` guard (line 142) prevents
      // double-settlement, so the race between reject() here and the close handler
      // is handled safely - whichever settles first wins, the other is ignored.
      opencode.stdin.write(prompt, (err) => {
        if (err) {
          logger.error(`${levelPrefix} Failed to write prompt to stdin: ${err}`);
          // A failed spawn (ENOENT) EPIPEs stdin and lands here with a pidless
          // child; killChildSafely skips the self-directed kill(0).
          killChildSafely(opencode, { logPrefix: levelPrefix, shell: this.useShell });
          settle(reject, new Error(`${levelPrefix} Failed to write prompt to stdin: ${err}`));
        }
      });
      opencode.stdin.end();
    });
  }

  /**
   * Log a streaming JSONL line for debugging visibility
   * Extracts meaningful info from each event type without being too verbose
   *
   * Uses logger.streamDebug() which only logs when --debug-stream flag is enabled.
   *
   * @param {string} line - A single JSONL line
   * @param {number} lineNum - Line number for reference
   * @param {string} levelPrefix - Level prefix for log messages
   */
  logStreamLine(line, lineNum, levelPrefix) {
    // Early exit if stream debugging is disabled
    if (!logger.isStreamDebugEnabled()) return;

    try {
      const event = JSON.parse(line);
      const type = event.type || 'unknown';

      // Log different event types with appropriate detail
      switch (type) {
        case 'step_start':
          logger.streamDebug(`${levelPrefix} [#${lineNum}] Step started`);
          break;

        case 'step_finish': {
          const reason = event.part?.reason || 'unknown';
          const tokens = event.part?.tokens;
          if (tokens) {
            logger.streamDebug(
              `${levelPrefix} [#${lineNum}] Step finished (${reason}) - ` +
              `tokens: in=${tokens.input || 0}, out=${tokens.output || 0}, ` +
              `cache_read=${tokens.cache?.read || 0}`
            );
          } else {
            logger.streamDebug(`${levelPrefix} [#${lineNum}] Step finished (${reason})`);
          }
          break;
        }

        case 'text': {
          const text = event.part?.text || event.text || '';
          const preview = text.length > 60 ? text.substring(0, 60) + '...' : text;
          // Only log if there's actual text content
          if (text.trim()) {
            logger.streamDebug(`${levelPrefix} [#${lineNum}] text: ${preview.replace(/\n/g, '\\n')}`);
          }
          break;
        }

        case 'tool_call':
        case 'tool_use': {
          // Enhanced tool call/use logging with name and input preview
          // OpenCode tool_use format: { type: "tool_use", part: { type: "tool", tool: "name", callID: "...", state: { input: {...} } } }
          const part = event.part || {};
          const toolName = part.tool || part.name || part.tool_name || 'unknown';
          const toolId = part.callID || part.id || part.tool_use_id || '';

          // Extract input/arguments - may be in different fields depending on format
          // OpenCode uses part.state.input for tool arguments
          const toolInput = part.state?.input || part.input || part.arguments || part.args || null;
          let inputPreview = '';

          if (toolInput) {
            if (typeof toolInput === 'string') {
              // String input - show preview
              inputPreview = toolInput.length > 60 ? toolInput.substring(0, 60) + '...' : toolInput;
            } else if (typeof toolInput === 'object') {
              // Object input - show key fields
              const keys = Object.keys(toolInput);
              if (keys.length === 1 && typeof toolInput[keys[0]] === 'string') {
                // Single string field - show value preview
                const val = toolInput[keys[0]];
                inputPreview = `${keys[0]}="${val.length > 40 ? val.substring(0, 40) + '...' : val}"`;
              } else if (toolInput.command) {
                // Command execution - show command
                inputPreview = `cmd="${toolInput.command.substring(0, 50)}${toolInput.command.length > 50 ? '...' : ''}"`;
              } else if (toolInput.file_path || toolInput.path) {
                // File operation - show path
                inputPreview = `path="${toolInput.file_path || toolInput.path}"`;
              } else {
                // Multiple fields - show keys
                inputPreview = `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? '...' : ''}}`;
              }
            }
          }

          const idPart = toolId ? ` [${toolId.substring(0, 8)}]` : '';
          const inputPart = inputPreview ? ` ${inputPreview}` : '';
          logger.streamDebug(`${levelPrefix} [#${lineNum}] ${type}: ${toolName}${idPart}${inputPart}`);
          break;
        }

        case 'reasoning': {
          // Only emitted when --thinking is passed.
          const text = event.part?.text || '';
          if (text.trim()) {
            const preview = text.length > 60 ? text.substring(0, 60) + '...' : text;
            logger.streamDebug(`${levelPrefix} [#${lineNum}] reasoning: ${preview.replace(/\n/g, '\\n')}`);
          }
          break;
        }

        case 'error': {
          const message = extractOpenCodeErrors(line) || 'unknown error';
          logger.streamDebug(`${levelPrefix} [#${lineNum}] error: ${message}`);
          break;
        }

        case 'retry': {
          // OpenCode 2: { attempt, nextRetryAt, error: { message } }
          const message = event.error?.message || '';
          logger.streamDebug(`${levelPrefix} [#${lineNum}] retry (attempt ${event.attempt ?? '?'})${message ? `: ${message}` : ''}`);
          break;
        }

        case 'tool_result': {
          // Enhanced tool result logging with status/preview
          const part = event.part || {};
          const toolId = part.tool_use_id || part.id || '';
          const isError = part.is_error || part.error || false;
          const output = part.output || part.content || part.result || '';

          let resultPreview = '';
          if (typeof output === 'string' && output.length > 0) {
            resultPreview = output.length > 60 ? output.substring(0, 60) + '...' : output;
            resultPreview = resultPreview.replace(/\n/g, '\\n');
          } else if (Array.isArray(output) && output.length > 0) {
            resultPreview = `[${output.length} items]`;
          }

          const idPart = toolId ? ` [${toolId.substring(0, 8)}]` : '';
          const statusPart = isError ? ' ERROR' : ' OK';
          const previewPart = resultPreview ? ` ${resultPreview}` : '';
          logger.streamDebug(`${levelPrefix} [#${lineNum}] tool_result${idPart}${statusPart}${previewPart}`);
          break;
        }

        default:
          logger.streamDebug(`${levelPrefix} [#${lineNum}] ${type}`);
      }
    } catch {
      // If we can't parse the line, log the full content for debugging
      logger.streamDebug(`${levelPrefix} [#${lineNum}] (unparseable): ${line}`);
    }
  }

  /**
   * Parse OpenCode CLI JSONL response
   * OpenCode with --format json outputs JSONL with parts containing type: "text"
   *
   * @param {string} stdout - Raw stdout from OpenCode CLI (JSONL format)
   * @param {string|number} level - Analysis level for logging
   * @returns {{success: boolean, data?: Object, error?: string}}
   */
  parseOpenCodeResponse(stdout, level, logPrefix) {
    const levelPrefix = logPrefix || `[Level ${level}]`;

    try {
      // Split by newlines and parse each JSON line
      const lines = stdout.trim().split('\n').filter(line => line.trim());
      let textContent = '';

      for (const line of lines) {
        try {
          const event = JSON.parse(line);

          // Look for text parts in the response
          // OpenCode format: { parts: [{ type: "text", text: "..." }] }
          if (event.parts && Array.isArray(event.parts)) {
            for (const part of event.parts) {
              if (part.type === 'text' && part.text) {
                textContent += part.text;
              }
            }
          }

          // Handle type: "text" with part.text (OpenCode JSONL format)
          // Format: {"type":"text","part":{"type":"text","text":"..."}}
          if (event.type === 'text' && event.part?.text) {
            textContent += event.part.text;
          }

          // Also handle direct text content (fallback)
          if (event.type === 'text' && event.text) {
            textContent += event.text;
          }

          // Handle content array format
          if (event.content && Array.isArray(event.content)) {
            for (const item of event.content) {
              if (item.type === 'text' && item.text) {
                textContent += item.text;
              }
            }
          }
        } catch (lineError) {
          // Skip malformed lines
          logger.debug(`${levelPrefix} Skipping malformed JSONL line: ${line.substring(0, 100)}`);
        }
      }

      if (textContent) {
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

      // No text content found, try extracting JSON directly from stdout
      const extracted = extractJSON(stdout, level, levelPrefix);
      return extracted;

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
   * Build args for OpenCode CLI execution, applying provider and model extra_args.
   * This ensures consistent arg construction for both execute() and getExtractionConfig().
   *
   * @param {string} model - The model identifier to use
   * @param {number|null} [major=null] - CLI major version; null sends the args
   *   as configured
   * @returns {string[]} Complete args array for the CLI
   */
  buildArgsForModel(model, major = null) {
    // Provider-level extra_args (from configOverrides)
    const providerArgs = this.configOverrides?.extra_args || [];
    // Model-specific extra_args (from the model config for the given model)
    const modelConfig = this.configOverrides?.models?.find(m => m.id === model);
    const modelArgs = modelConfig?.extra_args || [];

    return buildOpenCodeArgs({ model, extraArgs: [...providerArgs, ...modelArgs], major });
  }

  /**
   * Resolve merged env (provider env + model env) for the given model.
   * Same merge the constructor applies for the analysis model, so the
   * extraction model (possibly a different fast-tier model) gets its own env.
   *
   * @param {string} model - The model identifier
   * @returns {Object} Env vars to merge into the child environment
   */
  _resolveEnvForModel(model) {
    const modelConfig = this.configOverrides?.models?.find(m => m.id === model);
    return {
      ...(this.configOverrides?.env || {}),
      ...(modelConfig?.env || {})
    };
  }

  /**
   * Get CLI configuration for LLM extraction
   * @param {string} model - The model to use for extraction
   * @returns {Object} Configuration for spawning extraction process
   */
  getExtractionConfig(model) {
    // Use the already-resolved command from the constructor (this.opencodeCmd)
    // which respects: ENV > config > default precedence
    const opencodeCmd = this.opencodeCmd;
    const useShell = this.useShell;

    // Build args consistently using the shared method, applying provider and model extra_args.
    // Extraction runs inside execute(), after it resolved the CLI version: use
    // that run's version, held on this instance. The process-wide record can be
    // dropped meanwhile by another instance's failed run (levels run at once).
    // Outside a run, fall back to the recorded version.
    const version = this._runVersion !== undefined ? this._runVersion : this.getKnownCliVersion();
    const args = this.buildArgsForModel(model, version?.major ?? null);
    const env = this._resolveEnvForModel(model);

    // For extraction, we pass the prompt via stdin
    // OpenCode reads from stdin when no positional message arguments are provided
    if (useShell) {
      return {
        command: `${opencodeCmd} ${quoteShellArgs(args).join(' ')}`,
        args: [],
        useShell: true,
        promptViaStdin: true,
        env
      };
    }
    return {
      command: opencodeCmd,
      args,
      useShell: false,
      promptViaStdin: true,
      env
    };
  }

  /**
   * Test if OpenCode CLI is available
   * Uses the command configured in the instance (respects ENV > config > default precedence)
   * Also records the CLI version it prints, which execute() builds args for
   * (replacing any recorded before, so a re-check sees an upgrade).
   * @param {number} [timeoutMs=10000] - Timeout in milliseconds for the probe.
   *   Production passes the per-provider resolved value; the default is only hit by tests.
   * @returns {Promise<boolean>}
   */
  async testAvailability(timeoutMs = 10000) {
    const { available, stdout } = await this._runVersionProbe(timeoutMs);
    if (available) {
      logger.info(`OpenCode CLI available: ${stdout.trim()}`);
      this._recordVersion(stdout);
    }
    return available;
  }

  /**
   * Run `<command> --version`, bounded by timeoutMs.
   * @param {number} timeoutMs
   * @returns {Promise<{available: boolean, stdout: string}>} available is true
   *   when the command exited 0. Never rejects.
   */
  _runVersionProbe(timeoutMs) {
    return new Promise((resolve) => {
      // For availability test, we just need to check --version
      // Use the already-resolved command from the constructor (this.opencodeCmd)
      // which respects: ENV > config > default precedence
      const useShell = this.useShell;
      const command = useShell ? `${this.opencodeCmd} --version` : this.opencodeCmd;
      const args = useShell ? [] : ['--version'];

      // Log the actual command for debugging config/override issues
      const fullCmd = useShell ? command : `${command} ${args.join(' ')}`;
      logger.debug(`OpenCode availability check: ${fullCmd}`);

      const opencode = spawn(command, args, {
        // Same provider env as the run, so a wrapper command whose --version
        // needs one of those variables reads the version the run will use.
        env: {
          ...process.env,
          ...(this.configOverrides?.env || {}),
          PATH: `${BIN_DIR}:${process.env.PATH}`
        },
        shell: useShell
      });

      let stdout = '';
      let settled = false;

      // Timeout guard: if the CLI hangs, kill it and resolve false so the probe
      // does not leak a child process.
      const availabilityTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        logger.warn(`OpenCode CLI availability check timed out after ${Math.round(timeoutMs / 1000)}s`);
        // Not `shell: useShell`: the probe spawn is not `detached`, so
        // group-kill would ESRCH and leave the child running.
        killChildSafely(opencode, { logPrefix: '[availability]' });
        resolve({ available: false, stdout });
      }, timeoutMs);

      opencode.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      opencode.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        if (code === 0) {
          resolve({ available: true, stdout });
        } else {
          logger.warn('OpenCode CLI not available or returned unexpected output');
          resolve({ available: false, stdout });
        }
      });

      opencode.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(availabilityTimeout);
        logger.warn(`OpenCode CLI not available: ${error.message}`);
        resolve({ available: false, stdout });
      });
    });
  }

  static getProviderName() {
    return 'OpenCode';
  }

  static getProviderId() {
    return 'opencode';
  }

  static getModels() {
    return OPENCODE_MODELS;
  }

  static getInstallInstructions() {
    return 'Install OpenCode: curl -fsSL https://opencode.ai/install | bash\n' +
           'Or visit: https://opencode.ai';
  }
}

// Register this provider
registerProvider('opencode', OpenCodeProvider);

module.exports = OpenCodeProvider;
module.exports.buildOpenCodeArgs = buildOpenCodeArgs;
module.exports.parseOpenCodeVersion = parseOpenCodeVersion;
module.exports.extractOpenCodeErrors = extractOpenCodeErrors;
// Test-only: forget every recorded CLI version.
module.exports._resetCliVersions = () => {
  cliVersions.clear();
  pendingVersionProbes.clear();
};
