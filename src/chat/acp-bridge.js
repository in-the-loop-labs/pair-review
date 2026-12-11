// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * ACP (Agent Client Protocol) Bridge
 *
 * Manages a long-lived agent process using the ACP protocol for interactive
 * chat sessions. Communicates over stdin/stdout using newline-delimited JSON-RPC.
 * Mirrors the PiBridge EventEmitter interface so both can be used interchangeably.
 *
 * Emits high-level events: delta, complete, error, tool_use, status, ready, close, session.
 */

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { Writable, Readable } = require('stream');
const logger = require('../utils/logger');
const { version: pkgVersion } = require('../../package.json');

// Lazy-load the ESM-only ACP SDK via dynamic import (cached after first call)
let _acpModule = null;
async function loadAcp() {
  if (!_acpModule) {
    _acpModule = await import('@agentclientprotocol/sdk');
  }
  return _acpModule;
}

// JSON-RPC "Method not found". The ACP SDK rejects a request with the raw
// `{ code, message, data }` error object the agent sent.
const METHOD_NOT_FOUND = -32601;

/**
 * The session's model selector among the ACP config options an agent returned
 * from session/new or session/load: the `select` option in the `model`
 * category (by id `model` if none declares the category).
 * @param {Array<Object>|undefined} configOptions
 * @returns {Object|null}
 */
function findModelConfigOption(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  const selects = configOptions.filter(option => option && option.type === 'select' && typeof option.id === 'string');
  return selects.find(option => option.category === 'model')
    || selects.find(option => option.id === 'model')
    || null;
}

// Default dependencies (overridable for testing)
const defaults = {
  spawn,
  acp: null, // loaded lazily via loadAcp(); tests inject via _deps
  Writable,
  Readable,
};

class AcpBridge extends EventEmitter {
  /**
   * @param {Object} options
   * @param {string} [options.model] - Model ID
   * @param {string} [options.cwd] - Working directory for agent process
   * @param {string} [options.systemPrompt] - System prompt text
   * @param {string} [options.acpCommand] - Agent binary (default: 'copilot')
   * @param {string[]} [options.acpArgs] - Extra CLI args (default: ['--acp', '--stdio'])
   * @param {Object} [options.env] - Extra env vars for subprocess
   * @param {boolean} [options.useShell] - Use shell mode for multi-word commands
   * @param {string[]} [options.extraArgs] - Model-level catalog args. ACP has no argv
   *   model surface (the model goes through `unstable_setSessionModel`, or the
   *   session's `model` config option for agents without it), so these are
   *   accepted and ignored with a debug log rather than silently dropped.
   * @param {string} [options.resumeSessionId] - ACP session ID to resume via loadSession
   * @param {Object} [options._deps] - Dependency injection for testing
   */
  constructor(options = {}) {
    super();
    this.model = options.model || null;
    this.cwd = options.cwd || process.cwd();
    this.systemPrompt = options.systemPrompt || null;
    this.acpCommand = options.acpCommand || 'copilot';
    this.acpArgs = options.acpArgs || ['--acp', '--stdio'];
    this.env = options.env || {};
    this.useShell = options.useShell || false;
    this.resumeSessionId = options.resumeSessionId || null;
    // Config options the agent returned for the session (session/new or
    // session/load); used to find its model selector.
    this._configOptions = null;
    this.extraArgs = options.extraArgs || [];

    if (this.extraArgs.length > 0) {
      logger.debug(
        `[AcpBridge] Ignoring ${this.extraArgs.length} model-level extra arg(s) ` +
        `(${this.extraArgs.join(' ')}): ACP exposes no argv model surface.`
      );
    }

    this._deps = { ...defaults, ...options._deps };
    this._process = null;
    this._connection = null;
    this._sessionId = null;
    this._ready = false;
    this._closing = false;
    this._accumulatedText = '';
    this._inMessage = false;
    this._firstMessage = !options.resumeSessionId;
    // agentCapabilities.loadSession from the initialize response. ACP agents
    // that omit it do not support loading (resuming) a session.
    this._canLoadSession = false;
    // True while loadSession is in flight. Per the ACP spec the agent replays
    // the whole prior conversation as session/update notifications before
    // loadSession resolves; those are history, not live output, so
    // _handleSessionUpdate drops them instead of emitting delta/tool_use/status.
    this._replayingHistory = false;
    this._replayedUpdateCount = 0;
  }

  /**
   * Spawn the agent subprocess, perform ACP handshake, and create a session.
   * Resolves once the session is established and the bridge is ready.
   * @returns {Promise<void>}
   */
  async start() {
    if (this._process) {
      throw new Error('AcpBridge already started');
    }

    const deps = this._deps;
    const command = this.acpCommand;
    const args = [...this.acpArgs];
    const useShell = this.useShell;

    // For multi-word commands (e.g. "devx claude"), use shell mode
    const spawnCmd = useShell ? `${command} ${args.join(' ')}` : command;
    const spawnArgs = useShell ? [] : args;

    logger.info(`[AcpBridge] Starting ACP agent: ${command} ${args.join(' ')}`);

    return new Promise((resolve, reject) => {
      const proc = deps.spawn(spawnCmd, spawnArgs, {
        cwd: this.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...this.env },
        shell: useShell,
      });

      this._process = proc;

      // Handle spawn error (e.g., ENOENT)
      proc.on('error', (err) => {
        if (!this._ready) {
          this._ready = false;
          reject(new Error(`Failed to start ACP agent: ${err.message}`));
        } else {
          logger.error(`[AcpBridge] Process error: ${err.message}`);
          this.emit('error', { error: err });
        }
      });

      // Handle process exit
      proc.on('close', (code, signal) => {
        const wasReady = this._ready;
        this._ready = false;
        this._process = null;

        if (!wasReady && !this._closing) {
          reject(new Error(`ACP agent exited before ready (code=${code}, signal=${signal})`));
        }

        if (!this._closing) {
          logger.warn(`[AcpBridge] Process exited unexpectedly (code=${code}, signal=${signal})`);
          this.emit('error', { error: new Error(`ACP agent exited (code=${code}, signal=${signal})`) });
        } else {
          logger.info(`[AcpBridge] Process exited (code=${code}, signal=${signal})`);
        }

        this.emit('close');
      });

      // Collect stderr for diagnostics
      proc.stderr.on('data', (data) => {
        const text = data.toString().trim();
        if (text) {
          logger.debug(`[AcpBridge] stderr: ${text}`);
        }
      });

      // Handle stdin errors (e.g., EPIPE if process dies)
      proc.stdin.on('error', (err) => {
        logger.error(`[AcpBridge] stdin error: ${err.message}`);
      });

      // Set up ACP connection
      this._initializeConnection(proc, deps)
        .then(() => {
          this._ready = true;
          logger.info(`[AcpBridge] Ready (PID ${proc.pid})`);
          this.emit('ready');
          resolve();
        })
        .catch((err) => {
          if (!this._closing) {
            reject(new Error(`ACP initialization failed: ${err.message}`));
            // start() has failed, so no one will close() this bridge: stop the
            // spawned agent instead of leaving it running unowned.
            this._closing = true;
            try { proc.kill('SIGTERM'); } catch { /* already gone */ }
          }
        });
    });
  }

  /**
   * Initialize the ACP connection, perform handshake, and create session.
   * @param {ChildProcess} proc - The spawned agent process
   * @param {Object} deps - Dependencies
   * @returns {Promise<void>}
   */
  async _initializeConnection(proc, deps) {
    // Lazy-load ACP SDK if not injected (e.g. via _deps in tests)
    if (!deps.acp) {
      deps.acp = await loadAcp();
    }

    const stream = deps.acp.ndJsonStream(
      deps.Writable.toWeb(proc.stdin),
      deps.Readable.toWeb(proc.stdout)
    );

    const bridge = this;
    const clientHandler = {
      sessionUpdate(params) {
        bridge._handleSessionUpdate(params);
      },
      requestPermission(params) {
        return bridge._handlePermission(params);
      },
    };

    this._connection = new deps.acp.ClientSideConnection(
      (_agent) => clientHandler,
      stream
    );

    const initResult = await this._connection.initialize({
      protocolVersion: deps.acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'pair-review', version: pkgVersion },
    });
    this._canLoadSession = initResult?.agentCapabilities?.loadSession === true;

    if (this.resumeSessionId) {
      if (!this._canLoadSession) {
        // Fails start(): the session manager marks the row 'error' and the
        // message route answers 410 with this text, so the client starts a
        // replacement session instead of resuming into a blank one.
        throw new Error(`${this.acpCommand} does not support resuming ACP sessions (no loadSession capability)`);
      }
      // Resume a previous session — the agent restores conversation history
      // and replays it as session/update notifications before resolving.
      // Gate those so the replay is not re-streamed as a live reply.
      this._replayingHistory = true;
      this._replayedUpdateCount = 0;
      try {
        const loaded = await this._connection.loadSession({
          sessionId: this.resumeSessionId,
          cwd: this.cwd,
          mcpServers: [],
        });
        this._configOptions = loaded?.configOptions;
      } finally {
        this._replayingHistory = false;
      }
      this._sessionId = this.resumeSessionId;
      logger.info(
        `[AcpBridge] Session resumed: ${this.resumeSessionId}` +
        ` (${this._replayedUpdateCount} replayed history update(s) suppressed)`
      );
    } else {
      const { sessionId, configOptions } = await this._connection.newSession({
        cwd: this.cwd,
        mcpServers: [],
      });
      this._sessionId = sessionId;
      this._configOptions = configOptions;
      logger.info(`[AcpBridge] Session created: ${sessionId}`);
    }

    if (this.model) {
      await this._applySessionModel();
    }

    // Emit session info once so session-manager can store the agent_session_id
    this.emit('session', { sessionId: this._sessionId });
  }

  /**
   * Set the session's model. Tries `session/set_model` (unstable API) first, as
   * before. An agent that answers "Method not found" (OpenCode 2's
   * `opencode acp`, which offers model and effort only as config options)
   * gets `session/set_config_option` on the model option it advertised in its
   * session/new or session/load response. Any failure is logged and the
   * session goes on with the agent's own default model.
   * @returns {Promise<void>}
   */
  async _applySessionModel() {
    if (this._connection.unstable_setSessionModel) {
      try {
        await this._connection.unstable_setSessionModel({
          sessionId: this._sessionId,
          modelId: this.model,
        });
        logger.info(`[AcpBridge] Model set: ${this.model}`);
        return;
      } catch (err) {
        if (err?.code !== METHOD_NOT_FOUND) {
          logger.warn(`[AcpBridge] Failed to set model (agent may not support it): ${err?.message}`);
          return;
        }
      }
    }

    const option = findModelConfigOption(this._configOptions);
    if (!option || !this._connection.setSessionConfigOption) {
      logger.warn(`[AcpBridge] Cannot set model ${this.model}: the agent supports neither session/set_model nor a model config option`);
      return;
    }
    try {
      await this._connection.setSessionConfigOption({
        sessionId: this._sessionId,
        configId: option.id,
        value: this.model,
      });
      logger.info(`[AcpBridge] Model set via config option "${option.id}": ${this.model}`);
    } catch (err) {
      logger.warn(`[AcpBridge] Failed to set model via config option "${option.id}": ${err?.message}`);
    }
  }

  /**
   * Send a user message to the ACP agent.
   * Fire-and-forget: returns immediately, emits events as the agent responds.
   * @param {string} content - The message text
   */
  async sendMessage(content) {
    if (!this.isReady()) {
      throw new Error('AcpBridge is not ready');
    }

    // Reset accumulated text for this new turn
    this._accumulatedText = '';
    this._inMessage = true;

    let messageContent = content;
    if (this.systemPrompt && this._firstMessage) {
      messageContent = this.systemPrompt + '\n\n' + content;
      this._firstMessage = false;
    }

    logger.debug(`[AcpBridge] Sending prompt (${messageContent.length} chars): ${messageContent.substring(0, 100)}${messageContent.length > 100 ? '...' : ''}`);

    this._connection.prompt({
      sessionId: this._sessionId,
      prompt: [{ type: 'text', text: messageContent }],
    })
      .then(() => {
        const fullText = this._accumulatedText;
        this._accumulatedText = '';
        this._inMessage = false;
        logger.debug(`[AcpBridge] Prompt completed, accumulated ${fullText.length} chars`);
        this.emit('complete', { fullText });
      })
      .catch((err) => {
        this._inMessage = false;
        logger.error(`[AcpBridge] Prompt error: ${err.message}`);
        this.emit('error', { error: err });
      });

  }

  /**
   * Abort the current operation.
   */
  abort() {
    if (!this.isReady() || !this._sessionId) return;
    logger.debug('[AcpBridge] Sending cancel');
    this._connection.cancel({ sessionId: this._sessionId }).catch((err) => {
      logger.error(`[AcpBridge] Cancel error: ${err.message}`);
    });
  }

  /**
   * Gracefully shut down the ACP agent process.
   * @returns {Promise<void>}
   */
  async close() {
    if (!this._process) return;

    this._closing = true;

    // Cancel any in-flight prompt before tearing down
    if (this._connection && this._sessionId) {
      try { await this._connection.cancel({ sessionId: this._sessionId }); } catch { /* already dead */ }
    }

    this.removeAllListeners();

    return new Promise((resolve) => {
      const proc = this._process;
      if (!proc) {
        resolve();
        return;
      }

      // Give the process a moment to exit gracefully, then force kill
      const killTimeout = setTimeout(() => {
        if (this._process) {
          logger.warn('[AcpBridge] Force killing process');
          this._process.kill('SIGKILL');
        }
      }, 3000);

      const onClose = () => {
        clearTimeout(killTimeout);
        resolve();
      };

      proc.once('close', onClose);

      // Send SIGTERM
      proc.kill('SIGTERM');
    });
  }

  /**
   * Check if the ACP agent process is alive and ready.
   * @returns {boolean}
   */
  isReady() {
    return this._ready && this._process !== null && !this._closing;
  }

  /**
   * Check if the bridge is currently processing a message.
   * @returns {boolean}
   */
  isBusy() {
    return this._inMessage;
  }

  /**
   * Whether a closed session can be resumed with its history: the agent
   * advertised `agentCapabilities.loadSession` at initialize. False before
   * start(). The session manager keeps an unresumable session with history
   * alive rather than shut it down when idle.
   * @returns {boolean}
   */
  isResumable() {
    return this._canLoadSession;
  }

  // ---------------------------------------------------------------------------
  // Private methods
  // ---------------------------------------------------------------------------

  /**
   * Handle a sessionUpdate notification from the ACP agent.
   * @param {Object} params - { sessionId, update }
   */
  _handleSessionUpdate(params) {
    const update = params.update;
    if (!update) return;

    // History replayed during loadSession is already in the transcript (the
    // DB holds it); surfacing it would re-stream old replies and tool badges.
    if (this._replayingHistory) {
      this._replayedUpdateCount++;
      return;
    }

    const type = update.sessionUpdate;

    switch (type) {
      case 'agent_message_chunk':
        this._handleMessageChunk(update);
        break;

      case 'tool_call':
        this.emit('tool_use', {
          toolCallId: update.toolCallId,
          toolName: update.title,
          status: 'start',
          kind: update.kind,
        });
        break;

      case 'tool_call_update':
        this._handleToolCallUpdate(update);
        break;

      case 'plan':
        this.emit('status', { status: 'working' });
        break;

      default:
        logger.debug(`[AcpBridge] Unhandled sessionUpdate type: ${type}`);
    }
  }

  /**
   * Handle an agent_message_chunk update containing streaming content.
   * @param {Object} update - The agent_message_chunk update
   */
  _handleMessageChunk(update) {
    const content = update.content;
    if (!content) return;

    if (content.type === 'text' && content.text) {
      // ACP sends chunks as fragments of a continuous stream,
      // so accumulate directly without paragraph separation.
      this._accumulatedText += content.text;
      this.emit('delta', { text: content.text });
    }
  }

  /**
   * Handle a tool_call_update, mapping ACP status to bridge status.
   * @param {Object} update - The tool_call_update
   */
  _handleToolCallUpdate(update) {
    let status;
    switch (update.status) {
      case 'completed':
        status = 'end';
        break;
      case 'in_progress':
        status = 'update';
        break;
      case 'failed':
        status = 'end';
        break;
      default:
        status = 'update';
    }

    this.emit('tool_use', {
      toolCallId: update.toolCallId,
      toolName: update.title,
      status,
    });
  }

  /**
   * Handle a permission request from the ACP agent.
   * Auto-approves by selecting the allow_once or allow_always option.
   * @param {Object} params - { sessionId, toolCall, options }
   * @returns {Object} - Permission outcome
   */
  _handlePermission(params) {
    const options = params.options || [];

    // Prefer allow_once, fall back to allow_always
    const allowOnce = options.find((o) => o.kind === 'allow_once');
    if (allowOnce) {
      logger.debug(`[AcpBridge] Auto-approving permission (allow_once): ${allowOnce.name || allowOnce.optionId}`);
      return { outcome: { outcome: 'selected', optionId: allowOnce.optionId } };
    }

    const allowAlways = options.find((o) => o.kind === 'allow_always');
    if (allowAlways) {
      logger.debug(`[AcpBridge] Auto-approving permission (allow_always): ${allowAlways.name || allowAlways.optionId}`);
      return { outcome: { outcome: 'selected', optionId: allowAlways.optionId } };
    }

    logger.warn('[AcpBridge] No allow option found, cancelling permission request');
    return { outcome: { outcome: 'cancelled' } };
  }
}

module.exports = AcpBridge;
