// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Chat Session Manager
 *
 * Manages active chat sessions, each backed by a provider-specific bridge process.
 * Handles session lifecycle (create, message, close), persistence to SQLite,
 * and event dispatch (delta, complete, tool_use) to registered listeners.
 * Sessions idle longer than `idleTimeoutMs` have their agent process closed by
 * the idle reaper; they resume transparently on the next message.
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const PiBridge = require('./pi-bridge');
const OmpBridge = require('./omp-bridge');
const AcpBridge = require('./acp-bridge');
const ClaudeCodeBridge = require('./claude-code-bridge');
const CodexBridge = require('./codex-bridge');
const { getChatProvider, isAcpProvider, isOmpProvider, isClaudeCodeProvider, isCodexProvider, applyConfigOverrides: applyChatConfigOverrides } = require('./chat-providers');
const { resolveChatModel } = require('./chat-models');
const logger = require('../utils/logger');

const taskExtensionDir = path.resolve(__dirname, '../../.pi/extensions/task');

const CHAT_TOOLS = 'read,bash,grep,find,ls';

// OMP's tool names differ from Pi's: file listing is `glob` (no find/ls), and
// OMP errors on unknown tool names in --tools, so the Pi list cannot be reused.
// `task` is OMP's built-in subagent tool. Note that OMP subagents take their
// tool set from OMP agent definitions, not from --tools, so the write/edit
// exclusion here applies to the parent turn only (Pi's extension, by contrast,
// re-passes the parent's active tool list to its subtasks). Chat runs in the
// review's real working tree — no worktree isolation in Local mode — but the
// blast radius is unchanged because bash is already granted. See the SECURITY
// comment block in src/ai/omp-provider.js for detail.
const OMP_CHAT_TOOLS = 'read,bash,grep,glob,task';

/** Error code sendMessage() sets when the agent still owns the previous turn. */
const SESSION_BUSY = 'SESSION_BUSY';

/** Upper bound on how often the idle reaper sweeps. */
const MAX_REAP_INTERVAL_MS = 60 * 1000;
/** Lower bound on how often the idle reaper sweeps (guards tiny timeouts). */
const MIN_REAP_INTERVAL_MS = 1000;

/** Real clock and timer functions; tests override them via `options._deps`. */
const defaults = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/**
 * Normalise an idle timeout into milliseconds. Zero, negative, or non-finite
 * values disable idle reaping (returns 0).
 * @param {*} ms
 * @returns {number}
 */
function normalizeIdleTimeoutMs(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

class ChatSessionManager extends EventEmitter {
  /**
   * @param {Database} db - better-sqlite3 database instance
   * @param {Object} [configOverrides] - Provider config overrides from config.chat_providers
   * @param {Object} [options]
   * @param {number} [options.idleTimeoutMs=0] - Close a session's agent process after this
   *   long without activity (it is resumed transparently on the next message). 0 disables.
   * @param {Object} [options._deps] - Dependency overrides (now, setInterval, clearInterval)
   */
  constructor(db, configOverrides = {}, { idleTimeoutMs = 0, _deps } = {}) {
    super();
    this._db = db;
    // sessionId -> { bridge, listeners, lastActivityAt, starting, turnInFlight, ... }
    this._sessions = new Map();
    // sessionId -> Promise for closes still waiting on bridge.close(). A resume
    // for the same id must wait for the old process to exit before spawning.
    this._closing = new Map();
    // sessionId -> initialContext an idle close removed before the first message
    // consumed it; resumeSession puts it back so that message still gets it.
    this._carriedInitialContext = new Map();
    this._deps = { ...defaults, ..._deps };
    this._idleTimeoutMs = normalizeIdleTimeoutMs(idleTimeoutMs);
    this._reaperHandle = null;
    applyChatConfigOverrides(configOverrides);
  }

  /**
   * Create a new chat session and spawn the agent process.
   * @param {Object} options
   * @param {string} options.provider - any configured chat provider
   * @param {string} [options.model] - Model ID
   * @param {number} options.reviewId - Review ID
   * @param {number} [options.contextCommentId] - Optional suggestion ID that triggered chat
   * @param {string} [options.systemPrompt] - System prompt text
   * @param {string} [options.cwd] - Working directory for agent
   * @param {string} [options.initialContext] - Initial context to prepend to the first user message
   * @returns {Promise<{id: number, status: string, model: string|null, cliModel: string|null}>}
   *   `model` is the stored selector (canonical catalog id or raw string); `cliModel` is
   *   what was actually handed to the CLI.
   */
  async createSession({ provider, model, reviewId, contextCommentId, systemPrompt, cwd, initialContext, loadSkills }) {
    // Resolve provider definition once — used for model fallback and bridge construction
    const providerDef = getChatProvider(provider);

    // Resolve model: explicit request value > provider config default
    const selector = model || providerDef?.model || null;

    // Canonicalise BEFORE the INSERT. Both the request and `chat_providers.<id>.model`
    // may name a model by alias (`opus` -> `opus-5.6-high`); storing the alias would
    // leave the sessions list, the hook payload, and the picker's checkmark disagreeing
    // with the catalog. `resolution.id` is exactly what to store: the canonical id when
    // known, the raw selector for a passthrough (raw CLI strings are supported), and
    // null when the selector resolves to nothing — absent, or an analysis-only model,
    // both of which run the provider's own default. Re-resolving the stored value in
    // `_createBridge` is idempotent: a canonical id matches itself.
    const selectorResolution = resolveChatModel(provider, selector, providerDef);
    const resolvedModel = selectorResolution.id;

    // Insert session record into DB
    const stmt = this._db.prepare(`
      INSERT INTO chat_sessions (review_id, context_comment_id, provider, model, status)
      VALUES (?, ?, ?, ?, 'active')
    `);
    const result = stmt.run(
      reviewId,
      contextCommentId || null,
      provider,
      resolvedModel
    );
    const sessionId = Number(result.lastInsertRowid);

    logger.info(`[ChatSession] Creating session ${sessionId} (provider=${provider}, model=${resolvedModel}, review=${reviewId})`);

    // Create and start the bridge
    // Chat sessions get bash for git commands; review analysis uses the safe default
    const { bridge, resolved } = this._createBridge(provider, {
      provider,
      model: resolvedModel,
      cwd,
      systemPrompt,
      loadSkills,
    }, providerDef);

    const listeners = {
      delta: new Set(),
      complete: new Set(),
      toolUse: new Set(),
      status: new Set(),
      error: new Set()
    };

    // Store in map before starting so event handlers can find it.
    // model/cliModel are kept alongside so callers (hook payloads) can report both the
    // stored selector and the model string actually handed to the CLI.
    this._sessions.set(sessionId, {
      bridge,
      listeners,
      initialContext: initialContext || null,
      model: resolvedModel,
      cliModel: resolved.cliModel,
      lastActivityAt: this._deps.now(),
      starting: true,
      turnInFlight: false,
    });

    // Wire up bridge events
    this._wireBridgeEvents(sessionId, bridge, listeners);

    // Start the bridge process
    try {
      await bridge.start();
    } catch (err) {
      // Bridge failed to start — clean up
      this._sessions.delete(sessionId);
      this._db.prepare(`
        UPDATE chat_sessions SET status = 'error', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(sessionId);
      logger.error(`[ChatSession] Failed to start bridge for session ${sessionId}: ${err.message}`);
      throw err;
    }

    // Starting can take a while; the idle clock starts once the agent is up.
    this._markStarted(sessionId, bridge);

    logger.info(`[ChatSession] Session ${sessionId} active`);
    return { id: sessionId, status: 'active', model: resolvedModel, cliModel: resolved.cliModel };
  }

  /**
   * Send a user message to an active session.
   * Stores the user message in DB, forwards to bridge, and returns.
   * Bridge will emit 'delta' and 'complete' events that route handlers listen to.
   * @param {number} sessionId - Chat session ID
   * @param {string} content - User message text
   * @param {Object} [options]
   * @param {string} [options.context] - Per-message context to prepend (e.g., focused suggestion details).
   *   Sent to the agent but NOT stored in DB as part of the user message.
   * @param {Object} [options.contextData] - Structured context data (JSON-serializable) to persist
   *   in DB as a separate 'context' type message for session resumption UI reconstruction.
   * @returns {Promise<{id: number}>} The stored message ID
   */
  async sendMessage(sessionId, content, { context, contextData, actionContext } = {}) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }

    if (!session.bridge.isReady()) {
      throw new Error(`Session ${sessionId} bridge is not ready`);
    }

    if (session.bridge.isBusy()) {
      // Checked before the message is stored, so a rejected send leaves no trace.
      const busy = new Error(`Session ${sessionId} is currently processing a message`);
      busy.code = SESSION_BUSY;
      throw busy;
    }

    session.lastActivityAt = this._deps.now();

    // Build the message for the agent: initialContext > context > userMessage
    // (broad session context first, then narrow per-message context, then user text)
    let messageForAgent = content;

    // Prepend per-message context first (focused suggestion — closer to user message)
    if (context) {
      messageForAgent = context + '\n\n---\n\n' + messageForAgent;
    }

    // Then prepend resume context (port correction after session resume — middle layer)
    if (session.resumeContext) {
      messageForAgent = session.resumeContext + '\n\n---\n\n' + messageForAgent;
      session.resumeContext = null; // Only prepend once
    }

    // Then prepend initial session context (all suggestions — outermost)
    if (session.initialContext) {
      messageForAgent = session.initialContext + '\n\n---\n\n' + messageForAgent;
      session.initialContext = null; // Only prepend once
    }

    // Inject action context (from action bar buttons: adopt, update, dismiss).
    // IMPORTANT: Item IDs are passed here as structured metadata for the agent only.
    // They must NEVER appear in user-visible message text (inputEl.value).
    // The frontend sets _pendingActionContext synchronously before sendMessage(),
    // which consumes and clears it before the async fetch — no race window.
    if (actionContext && actionContext.type && actionContext.itemId) {
      const actionHint = `[Action: ${actionContext.type}, target ID: ${actionContext.itemId}]`;
      messageForAgent = messageForAgent + '\n\n' + actionHint;
    } else if (actionContext && actionContext.type === 'create-comment' && actionContext.file) {
      const lineSpec = (!actionContext.line_end || actionContext.line_start === actionContext.line_end)
        ? `${actionContext.line_start}`
        : `${actionContext.line_start}-${actionContext.line_end}`;
      const actionHint = `[Action: create-comment, file: ${actionContext.file}, lines: ${lineSpec}]`;
      messageForAgent = messageForAgent + '\n\n' + actionHint;
    }

    // Store context + user message atomically
    const insertAll = this._db.transaction(() => {
      // 1. Insert context rows (for session resumption UI)
      if (contextData) {
        const ctxStmt = this._db.prepare(`
          INSERT INTO chat_messages (session_id, role, type, content)
          VALUES (?, 'user', 'context', ?)
        `);
        const items = Array.isArray(contextData) ? contextData : [contextData];
        for (const item of items) {
          ctxStmt.run(sessionId, typeof item === 'string' ? item : JSON.stringify(item));
        }
      }

      // 2. Insert user message
      const stmt = this._db.prepare(`
        INSERT INTO chat_messages (session_id, role, type, content)
        VALUES (?, 'user', 'message', ?)
      `);
      return stmt.run(sessionId, content);
    });

    const result = insertAll();
    const messageId = Number(result.lastInsertRowid);

    // Forward to bridge
    logger.debug(`[ChatSession] Session ${sessionId}: forwarding message to bridge (${messageForAgent.length} chars, delta listeners: ${session.listeners.delta.size})`);
    // Tracked here rather than read from bridge.isBusy(): Pi only reports busy
    // between message_start and message_end, so a turn running tools between
    // messages would otherwise look idle to the reaper. Cleared on the turn's
    // 'complete' or 'error' (every bridge's abort path ends in one of them).
    session.turnInFlight = true;
    try {
      await session.bridge.sendMessage(messageForAgent);
    } catch (err) {
      if (this._sessions.get(sessionId) === session) session.turnInFlight = false;
      throw err;
    }

    return { id: messageId };
  }

  /**
   * Register a callback for streaming text deltas from a session.
   * @param {number} sessionId
   * @param {function} callback - Called with {text} on each delta
   * @returns {function} Unsubscribe function
   */
  onDelta(sessionId, callback) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.listeners.delta.add(callback);
    return () => session.listeners.delta.delete(callback);
  }

  /**
   * Register a callback for turn completion.
   * When the agent completes, the assistant message is already stored in DB.
   * @param {number} sessionId
   * @param {function} callback - Called with {fullText, messageId}
   * @returns {function} Unsubscribe function
   */
  onComplete(sessionId, callback) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.listeners.complete.add(callback);
    return () => session.listeners.complete.delete(callback);
  }

  /**
   * Register a callback for tool use events.
   * @param {number} sessionId
   * @param {function} callback - Called with {toolCallId, toolName, status, ...}
   * @returns {function} Unsubscribe function
   */
  onToolUse(sessionId, callback) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.listeners.toolUse.add(callback);
    return () => session.listeners.toolUse.delete(callback);
  }

  /**
   * Register a callback for agent status events (working, turn_complete).
   * @param {number} sessionId
   * @param {function} callback - Called with {status}
   * @returns {function} Unsubscribe function
   */
  onStatus(sessionId, callback) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.listeners.status.add(callback);
    return () => session.listeners.status.delete(callback);
  }

  /**
   * Register a callback for error events from the bridge.
   * @param {number} sessionId
   * @param {function} callback - Called with {message}
   * @returns {function} Unsubscribe function
   */
  onError(sessionId, callback) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.listeners.error.add(callback);
    return () => session.listeners.error.delete(callback);
  }

  /**
   * Abort the current turn in an active session.
   * @param {number} sessionId
   */
  abortSession(sessionId) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.bridge.abort();
    logger.info(`[ChatSession] Aborted session ${sessionId}`);
  }

  /**
   * Close a session and kill the agent process.
   * @param {number} sessionId
   * @param {Object} [options]
   * @param {string} [options.reason] - 'idle' when the idle reaper closes the session:
   *   leaves `updated_at` alone, carries a pending initialContext over to the next
   *   resume, and emits 'session-idle-closed' once the close completes.
   * @returns {Promise<void>}
   */
  async closeSession(sessionId, { reason } = {}) {
    // A close for this id is already waiting on its bridge — share it rather
    // than racing a second DB write against it.
    const pending = this._closing.get(sessionId);
    if (pending) return pending;

    if (reason !== 'idle') {
      // An explicit close ends the conversation; nothing will resume to claim it.
      this._carriedInitialContext.delete(sessionId);
    }

    const session = this._sessions.get(sessionId);
    if (!session) {
      // Session may already be closed — just update DB to be safe
      this._db.prepare(`
        UPDATE chat_sessions SET status = 'closed', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'active'
      `).run(sessionId);
      return;
    }

    // Remove from map first so the 'close' event handler doesn't double-update
    this._sessions.delete(sessionId);

    // Only a session with a stored agent ref can be resumed to claim it; one
    // without gets a fresh replacement session (410 path) with its own context.
    if (reason === 'idle' && session.initialContext && this._hasAgentSessionRef(sessionId)) {
      this._carriedInitialContext.set(sessionId, session.initialContext);
    }

    // The entry is removed inside the promise chain, so anyone awaiting this
    // close (a resume, closeAll) sees `_closing` already cleared when it wakes.
    // Only one close per id is ever in flight (see the short-circuit above).
    const closing = this._finishClose(sessionId, session, reason)
      .finally(() => { this._closing.delete(sessionId); });
    this._closing.set(sessionId, closing);
    await closing;
  }

  /**
   * Second half of closeSession: wait for the bridge to exit, then persist the
   * closed status. The status is written even when bridge.close() rejects (the
   * session is out of the map either way); the close error still propagates.
   * No resume can re-add the session meanwhile: resumeSession waits on `_closing`.
   * @param {number} sessionId
   * @param {Object} session - The removed _sessions entry
   * @param {string} [reason]
   * @returns {Promise<void>}
   * @private
   */
  async _finishClose(sessionId, session, reason) {
    try {
      // Close the bridge process (PiBridge.close() handles listener cleanup internally)
      await session.bridge.close();
    } finally {
      // An idle close is not user activity: leave updated_at (which orders the
      // MRU session and the history list) untouched.
      this._db.prepare(reason === 'idle'
        ? `UPDATE chat_sessions SET status = 'closed' WHERE id = ?`
        : `UPDATE chat_sessions SET status = 'closed', updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(sessionId);

      logger.info(`[ChatSession] Session ${sessionId} closed`);

      // Emitted before closeSession resolves, so a resume waiting on this close
      // cannot re-register route listeners that the idle-close handler would then
      // tear down.
      if (reason === 'idle') {
        try {
          this.emit('session-idle-closed', { sessionId });
        } catch (err) {
          logger.warn(`[ChatSession] session-idle-closed listener error for session ${sessionId}: ${err.message}`);
        }
      }
    }
  }

  /**
   * Whether idle reaping is enabled for this manager.
   * @returns {boolean}
   */
  get idleTimeoutMs() {
    return this._idleTimeoutMs;
  }

  /**
   * Start the periodic idle-session sweep. No-op when idle reaping is disabled
   * or the reaper is already running. The timer is unref'd so it never keeps
   * the process alive.
   */
  startIdleReaper() {
    if (!this._idleTimeoutMs || this._reaperHandle) return;
    const period = Math.max(
      MIN_REAP_INTERVAL_MS,
      Math.min(MAX_REAP_INTERVAL_MS, Math.floor(this._idleTimeoutMs / 2))
    );
    this._reaperHandle = this._deps.setInterval(() => {
      this.reapIdleSessions().catch((err) => {
        logger.warn(`[ChatSession] Idle reaper sweep failed: ${err.message}`);
      });
    }, period);
    if (this._reaperHandle && typeof this._reaperHandle.unref === 'function') {
      this._reaperHandle.unref();
    }
    logger.debug(`[ChatSession] Idle reaper started (timeout ${this._idleTimeoutMs}ms, sweep every ${period}ms)`);
  }

  /**
   * Stop the periodic idle-session sweep (idempotent).
   */
  stopIdleReaper() {
    if (!this._reaperHandle) return;
    this._deps.clearInterval(this._reaperHandle);
    this._reaperHandle = null;
  }

  /**
   * Close every session idle for at least the idle timeout. Never reaped:
   * a session still starting, a session mid-turn (manager-tracked turn or
   * bridge.isBusy()), and a session that has message history but could not be
   * resumed with it (no stored agent session ref, or a bridge that reports
   * itself unresumable). A session with no history is reaped either way — the
   * next message's 410 path creates a fresh session that loses nothing.
   * @returns {Promise<number[]>} IDs of the sessions whose close completed without error
   */
  async reapIdleSessions() {
    if (!this._idleTimeoutMs) return [];
    const now = this._deps.now();
    const idle = [];
    for (const [sessionId, session] of this._sessions) {
      const idleFor = now - (session.lastActivityAt ?? now);
      if (idleFor < this._idleTimeoutMs) continue;
      if (session.starting || session.turnInFlight) continue;
      let reapable;
      try {
        reapable = !session.bridge.isBusy() && this._canReapWithoutLoss(sessionId, session.bridge);
      } catch (err) {
        logger.warn(`[ChatSession] Could not check idle state for session ${sessionId}: ${err.message}`);
        continue;
      }
      if (!reapable) continue;
      idle.push({ sessionId, idleFor });
    }

    const closed = [];
    await Promise.all(idle.map(async ({ sessionId, idleFor }) => {
      const minutes = Math.round(idleFor / 60000);
      logger.info(`[ChatSession] Session ${sessionId} idle for ${minutes}m — closing (resumable on next message)`);
      try {
        await this.closeSession(sessionId, { reason: 'idle' });
        closed.push(sessionId);
      } catch (err) {
        logger.warn(`[ChatSession] Failed to close idle session ${sessionId}: ${err.message}`);
      }
    }));
    return closed;
  }

  /**
   * Whether the session row stores an agent session ref (file path, session id
   * or thread id) — the prerequisite for resumeSession.
   * @param {number} sessionId
   * @returns {boolean}
   * @private
   */
  _hasAgentSessionRef(sessionId) {
    const row = this._db.prepare('SELECT agent_session_id FROM chat_sessions WHERE id = ?').get(sessionId);
    return !!row?.agent_session_id;
  }

  /**
   * Whether closing this session's process loses nothing: it can be resumed
   * with its history, or it has no history to lose.
   * @param {number} sessionId
   * @param {Object} bridge
   * @returns {boolean}
   * @private
   */
  _canReapWithoutLoss(sessionId, bridge) {
    if (this._hasAgentSessionRef(sessionId) && bridge.isResumable()) return true;
    const history = this._db.prepare(
      "SELECT 1 FROM chat_messages WHERE session_id = ? AND type = 'message' LIMIT 1"
    ).get(sessionId);
    return !history;
  }

  /**
   * Set context to prepend on the next sendMessage call for a resumed session.
   * Similar to initialContext but set after resume rather than at creation.
   * The context is consumed (prepended to the agent message, then cleared) on
   * the next sendMessage call.
   * @param {number} sessionId
   * @param {string} context - Context string to prepend on next message
   */
  setResumeContext(sessionId, context) {
    const session = this._sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found or not active`);
    }
    session.resumeContext = context || null;
  }

  /**
   * Get session info from the database.
   * @param {number} sessionId
   * @returns {Object|null}
   */
  getSession(sessionId) {
    return this._db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId) || null;
  }

  /**
   * Check if a session has an active in-memory bridge.
   * Unlike getSession() which queries the DB, this checks the live session map.
   * @param {number} sessionId
   * @returns {boolean}
   */
  isSessionActive(sessionId) {
    return this._sessions.has(sessionId);
  }

  /**
   * List sessions for a review.
   * @param {number} reviewId
   * @returns {Array}
   */
  getSessionsForReview(reviewId) {
    return this._db.prepare(
      'SELECT * FROM chat_sessions WHERE review_id = ? ORDER BY created_at DESC'
    ).all(reviewId);
  }

  /**
   * Get message history for a session.
   * Returns all message types including rows with type='context' (used to
   * reconstruct context cards in the UI for session resumption). Consumers
   * building session replay should dispatch on the `type` field to distinguish
   * 'message' rows from 'context' rows.
   * @param {number} sessionId
   * @returns {Array}
   */
  getMessages(sessionId) {
    return this._db.prepare(
      'SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC'
    ).all(sessionId);
  }

  /**
   * Save a context message to an existing session.
   * Used to persist analysis context cards (and potentially other context types)
   * immediately, without waiting for the next user message.
   * @param {number} sessionId
   * @param {Object|string} contextData - Context data to persist (will be JSON-stringified if object)
   * @returns {{ id: number }} The stored message ID
   */
  saveContextMessage(sessionId, contextData) {
    const session = this._db.prepare('SELECT id FROM chat_sessions WHERE id = ?').get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const content = typeof contextData === 'string' ? contextData : JSON.stringify(contextData);
    const stmt = this._db.prepare(`
      INSERT INTO chat_messages (session_id, role, type, content)
      VALUES (?, 'user', 'context', ?)
    `);
    const result = stmt.run(sessionId, content);
    return { id: Number(result.lastInsertRowid) };
  }

  /**
   * Resume a previously closed chat session by re-spawning the chat bridge
   * with the stored session file path.
   * @param {number} sessionId
   * @param {Object} options
   * @param {string} [options.systemPrompt] - System prompt text
   * @param {string} [options.cwd] - Working directory for agent
   * @param {boolean} [options.loadSkills] - Resolved load_skills override for the session
   * @returns {Promise<{id: number, status: string, model: string|null, cliModel: string|null}>}
   */
  async resumeSession(sessionId, { systemPrompt, cwd, loadSkills } = {}) {
    // A close for this session is still waiting on its agent process. Let it
    // finish first: spawning now would resume the same agent session while the
    // old process is still exiting, and the close's final status write would
    // land after ours. Errors belong to the closer, not to this resume.
    const pendingClose = this._closing.get(sessionId);
    if (pendingClose) {
      logger.debug(`[ChatSession] Session ${sessionId}: waiting for in-flight close before resuming`);
      try {
        await pendingClose;
      } catch {
        // closeSession's caller reports its own failure
      }
    }

    // Already active — return immediately
    if (this._sessions.has(sessionId)) {
      const active = this._sessions.get(sessionId);
      return {
        id: sessionId,
        status: 'active',
        model: active.model ?? null,
        cliModel: active.cliModel ?? null,
      };
    }

    // Load session row from DB
    const row = this._db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId);
    if (!row) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const isAcp = isAcpProvider(row.provider);
    const isClaudeCode = isClaudeCodeProvider(row.provider);
    const isCodex = isCodexProvider(row.provider);
    const usesOpaqueSessionId = isAcp || isClaudeCode;

    if (!usesOpaqueSessionId && !isCodex) {
      // Pi/OMP sessions require a session file on disk
      if (!row.agent_session_id) {
        throw new Error(`Session ${sessionId} has no session file — cannot resume`);
      }
      if (!fs.existsSync(row.agent_session_id)) {
        this._db.prepare('UPDATE chat_sessions SET agent_session_id = NULL WHERE id = ?').run(sessionId);
        throw new Error(`Session file not found on disk: ${row.agent_session_id}`);
      }
    }

    logger.info(`[ChatSession] Resuming session ${sessionId}${usesOpaqueSessionId ? ` (session ${row.agent_session_id || 'new'})` : isCodex ? ` (Codex thread ${row.agent_session_id || 'new'})` : ` from ${row.agent_session_id}`}`);

    let resumeOptions = {};
    if (isCodex) {
      resumeOptions = row.agent_session_id ? { resumeThreadId: row.agent_session_id } : {};
    } else if (usesOpaqueSessionId) {
      resumeOptions = row.agent_session_id ? { resumeSessionId: row.agent_session_id } : {};
    } else {
      resumeOptions = { sessionPath: row.agent_session_id };
    }

    // Resume re-resolves the stored selector: a session created on a canonical catalog
    // id (e.g. `opus-5.5-high`) must get its cli_model and effort env back after a restart,
    // not `--model opus-5.5-high`, which the CLI would reject.
    const { bridge, resolved } = this._createBridge(row.provider, {
      provider: row.provider,
      model: row.model,
      cwd,
      systemPrompt,
      loadSkills,
      ...resumeOptions,
    });

    const listeners = {
      delta: new Set(),
      complete: new Set(),
      toolUse: new Set(),
      status: new Set(),
      error: new Set()
    };

    this._sessions.set(sessionId, {
      bridge,
      listeners,
      // An idle close may have removed this session before its first message
      // consumed the initial context; that message still gets it.
      initialContext: this._carriedInitialContext.get(sessionId) || null,
      // Canonical, not the raw stored value: a row written before an alias was
      // canonicalised (or one whose model now comes from `chat_providers.<id>.model`)
      // must report the same id the picker shows. See `resolveChatModel`'s `id` contract.
      model: resolved.id ?? null,
      cliModel: resolved.cliModel,
      lastActivityAt: this._deps.now(),
      starting: true,
      turnInFlight: false,
    });
    this._wireBridgeEvents(sessionId, bridge, listeners);

    // Start the bridge process
    try {
      await bridge.start();
    } catch (err) {
      this._sessions.delete(sessionId);
      this._db.prepare(`
        UPDATE chat_sessions SET status = 'error', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(sessionId);
      logger.error(`[ChatSession] Failed to resume bridge for session ${sessionId}: ${err.message}`);
      throw err;
    }

    this._carriedInitialContext.delete(sessionId);
    this._markStarted(sessionId, bridge);

    // Update DB status back to active
    this._db.prepare(`
      UPDATE chat_sessions SET status = 'active', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(sessionId);

    logger.info(`[ChatSession] Session ${sessionId} resumed`);
    return { id: sessionId, status: 'active', model: resolved.id ?? null, cliModel: resolved.cliModel };
  }

  /**
   * Get the most recently updated session for a review.
   * @param {number} reviewId
   * @returns {Object|null}
   */
  getMRUSession(reviewId) {
    return this._db.prepare(
      'SELECT * FROM chat_sessions WHERE review_id = ? ORDER BY updated_at DESC LIMIT 1'
    ).get(reviewId) || null;
  }

  /**
   * Get sessions for a review with message counts (for session list UI).
   * @param {number} reviewId
   * @returns {Array<Object>}
   */
  getSessionsWithMessageCount(reviewId) {
    return this._db.prepare(`
      SELECT s.*, COUNT(m.id) AS message_count,
        (SELECT content FROM chat_messages
         WHERE session_id = s.id AND role = 'user' AND type = 'message'
         ORDER BY id ASC LIMIT 1
        ) AS first_message
      FROM chat_sessions s
      LEFT JOIN chat_messages m ON m.session_id = s.id AND m.type = 'message'
      WHERE s.review_id = ?
      GROUP BY s.id
      ORDER BY s.updated_at DESC
    `).all(reviewId);
  }

  // ---------------------------------------------------------------------------
  // Private methods
  // ---------------------------------------------------------------------------

  /**
   * Create the appropriate bridge instance for a provider.
   * ACP providers get an AcpBridge, Claude gets a ClaudeCodeBridge, Codex gets
   * a CodexBridge, OMP gets an OmpBridge; everything else gets a PiBridge with
   * tools/skills.
   * This is also the single choke point for model resolution: `options.model` (or the
   * provider's configured default) is run through `resolveChatModel` exactly once, and
   * the resulting CLI model, effort args, and env are what reach the bridge.
   *
   * @param {string} provider
   * @param {Object} options - Bridge constructor options
   * @param {Object} [providerDef] - Pre-resolved provider definition (avoids redundant getChatProvider calls)
   * @returns {{bridge: PiBridge|OmpBridge|AcpBridge|ClaudeCodeBridge|CodexBridge, resolved: {id: string|null, cliModel: string|null, extraArgs: string[], env: Object, known: boolean}}}
   */
  _createBridge(provider, options, providerDef) {
    const def = providerDef || getChatProvider(provider);

    // Single resolution point for both createSession and resumeSession. The stored
    // selector (canonical catalog id, or a raw CLI string from config) is translated
    // here into the CLI model plus any effort flags/env the catalog entry carries.
    const selector = options.model || def?.model || null;
    const resolved = resolveChatModel(provider, selector, def);
    logger.debug(
      `[ChatSession] Model resolution for ${provider}: selector=${selector ?? '(provider default)'} ` +
      `-> id=${resolved.id ?? '(none)'}, cliModel=${resolved.cliModel ?? '(none)'}, known=${resolved.known}`
    );

    // Env merge order matches the review providers: provider-level def.env first,
    // then the model-level catalog env (e.g. CLAUDE_CODE_EFFORT_LEVEL).
    const env = { ...(def?.env || {}), ...resolved.env };

    if (isAcpProvider(provider)) {
      return {
        resolved,
        bridge: new AcpBridge({
          ...options,
          model: resolved.cliModel,
          acpCommand: def?.command,
          acpArgs: def?.args,
          extraArgs: resolved.extraArgs,
          env,
          useShell: def?.useShell,
        }),
      };
    }
    if (isClaudeCodeProvider(provider)) {
      return {
        resolved,
        bridge: new ClaudeCodeBridge({
          ...options,
          model: resolved.cliModel,
          claudeCommand: def?.command,
          // ClaudeCodeBridge builds its own structural flags, so there is no slot for
          // `args` to replace — the configured args are appended alongside the catalog
          // args, exactly as in the Pi/OMP branches. Without this,
          // `chat_providers.claude.args`/`extra_args` were silently dropped.
          extraArgs: [...(def?.args || []), ...resolved.extraArgs],
          env,
          useShell: def?.useShell,
        }),
      };
    }
    if (isCodexProvider(provider)) {
      return {
        resolved,
        bridge: new CodexBridge({
          ...options,
          model: resolved.cliModel,
          codexCommand: def?.command,
          codexArgs: def?.args,
          extraArgs: resolved.extraArgs,
          env,
          useShell: def?.useShell,
          sandbox: def?.sandbox,
        }),
      };
    }
    if (isOmpProvider(provider)) {
      // OMP — same RPC protocol as Pi, so the option mapping below mirrors the
      // Pi branch (see its comments), with two OMP-specific differences:
      // - Tools: OMP_CHAT_TOOLS (OMP rejects Pi's find/ls tool names). It
      //   includes OMP's built-in `task` subagent tool so chat can delegate
      //   large explorations; see the OMP_CHAT_TOOLS comment above for why that
      //   tool's subagents are not bound by this allowlist.
      // - No task extension: pair-review's bundled extension is Pi-specific
      //   (it spawns `pi` subagents via PI_CMD) and OMP ships its own `task`
      //   tool, matching the AI provider, which also omits the extension.
      return {
        resolved,
        bridge: new OmpBridge({
          ...options,
          provider: def?.provider || null,
          model: resolved.cliModel,
          piCommand: def?.command,
          // Catalog args come AFTER the provider's configured args so a model-level
          // flag wins over a provider-level one.
          extraArgs: [...(def?.args || []), ...resolved.extraArgs],
          env,
          useShell: def?.useShell,
          tools: OMP_CHAT_TOOLS,
          loadSkills: options.loadSkills ?? def?.load_skills,
        }),
      };
    }
    // Pi provider — resolve config overrides (command, model, env) from provider def.
    // options.provider is the chat provider ID (e.g. "pi") — do NOT pass it to PiBridge,
    // which would forward it as `--provider pi` to the Pi CLI.  The CLI's --provider flag
    // expects a model provider ("google", "anthropic", etc.) and should only come from
    // explicit user configuration (providerDef.provider).
    // app_extensions (default true): when false, omit pair-review's task extension.
    // load_skills (default true): when false, suppress Pi's skill auto-discovery.
    const appExtensions = def?.app_extensions !== false;
    return {
      resolved,
      bridge: new PiBridge({
        ...options,
        provider: def?.provider || null,
        model: resolved.cliModel,
        piCommand: def?.command,
        // Catalog args come AFTER the provider's configured args so a model-level
        // flag wins over a provider-level one.
        extraArgs: [...(def?.args || []), ...resolved.extraArgs],
        env,
        useShell: def?.useShell,
        tools: CHAT_TOOLS,
        extensions: appExtensions ? [taskExtensionDir] : [],
        loadSkills: options.loadSkills ?? def?.load_skills,
      }),
    };
  }

  /**
   * Record activity on a session, resetting its idle clock. Ignored when the
   * session map entry belongs to a different bridge (an old process still
   * emitting after the session was closed and resumed).
   * @param {number} sessionId
   * @param {Object} bridge
   * @private
   */
  _touch(sessionId, bridge) {
    const session = this._ownEntry(sessionId, bridge);
    if (session) session.lastActivityAt = this._deps.now();
  }

  /**
   * The session map entry for this id, but only while it still belongs to
   * `bridge` (not to a newer bridge after a close and resume).
   * @param {number} sessionId
   * @param {Object} bridge
   * @returns {Object|null}
   * @private
   */
  _ownEntry(sessionId, bridge) {
    const session = this._sessions.get(sessionId);
    return session && session.bridge === bridge ? session : null;
  }

  /**
   * The bridge finished starting: the entry becomes reapable and its idle clock starts.
   * @param {number} sessionId
   * @param {Object} bridge
   * @private
   */
  _markStarted(sessionId, bridge) {
    const session = this._ownEntry(sessionId, bridge);
    if (!session) return;
    session.starting = false;
    session.lastActivityAt = this._deps.now();
  }

  /**
   * The current turn ended ('complete' or 'error'): touch the clock and clear
   * the manager-tracked turn flag.
   * @param {number} sessionId
   * @param {Object} bridge
   * @private
   */
  _endTurn(sessionId, bridge) {
    const session = this._ownEntry(sessionId, bridge);
    if (!session) return;
    session.turnInFlight = false;
    session.lastActivityAt = this._deps.now();
  }

  /**
   * Wire up bridge event handlers that dispatch to the session's listener sets
   * and handle DB persistence (e.g., storing assistant messages on completion).
   * @param {number} sessionId
   * @param {PiBridge|AcpBridge} bridge
   * @param {Object} listeners - Listener sets keyed by event type
   */
  _wireBridgeEvents(sessionId, bridge, listeners) {
    bridge.on('delta', (data) => {
      this._touch(sessionId, bridge);
      for (const cb of listeners.delta) {
        try {
          cb(data);
        } catch (err) {
          logger.error(`[ChatSession] Delta listener error: ${err.message}`);
        }
      }
    });

    bridge.on('complete', (data) => {
      this._endTurn(sessionId, bridge);
      logger.debug(`[ChatSession] Session ${sessionId} complete: ${(data.fullText || '').length} chars, ${listeners.complete.size} listener(s)`);
      // Store assistant message in DB
      const fullText = data.fullText || '';
      let messageId = null;
      if (fullText) {
        try {
          const msgStmt = this._db.prepare(`
            INSERT INTO chat_messages (session_id, role, type, content)
            VALUES (?, 'assistant', 'message', ?)
          `);
          const msgResult = msgStmt.run(sessionId, fullText);
          messageId = Number(msgResult.lastInsertRowid);
        } catch (err) {
          logger.error(`[ChatSession] Failed to store assistant message: ${err.message}`);
        }
      }

      for (const cb of listeners.complete) {
        try {
          cb({ fullText, messageId });
        } catch (err) {
          logger.error(`[ChatSession] Complete listener error: ${err.message}`);
        }
      }
    });

    bridge.on('tool_use', (data) => {
      this._touch(sessionId, bridge);
      for (const cb of listeners.toolUse) {
        try {
          cb(data);
        } catch (err) {
          logger.error(`[ChatSession] ToolUse listener error: ${err.message}`);
        }
      }
    });

    bridge.on('status', (data) => {
      this._touch(sessionId, bridge);
      for (const cb of listeners.status) {
        try {
          cb(data);
        } catch (err) {
          logger.error(`[ChatSession] Status listener error: ${err.message}`);
        }
      }
    });

    bridge.on('error', (data) => {
      this._endTurn(sessionId, bridge);
      logger.error(`[ChatSession] Bridge error for session ${sessionId}: ${data.error?.message || 'unknown'}`);
      for (const cb of listeners.error) {
        try {
          cb({ message: data.error?.message || 'Agent encountered an error' });
        } catch (err) {
          logger.error(`[ChatSession] Error listener error: ${err.message}`);
        }
      }
    });

    bridge.on('close', () => {
      // If the bridge closes unexpectedly (not via closeSession), update DB.
      // The identity check keeps a late 'close' from an old process (closed,
      // then the session resumed on a new bridge) from tearing down the new one.
      if (this._ownEntry(sessionId, bridge)) {
        for (const cb of listeners.error) {
          try {
            cb({ message: 'Agent process ended unexpectedly' });
          } catch (err) {
            logger.error(`[ChatSession] Error listener error: ${err.message}`);
          }
        }
        try {
          this._db.prepare(`
            UPDATE chat_sessions SET status = 'closed', updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'active'
          `).run(sessionId);
        } catch (err) {
          logger.error(`[ChatSession] Failed to update session status on close: ${err.message}`);
        }
        this._sessions.delete(sessionId);
        logger.warn(`[ChatSession] Session ${sessionId} closed unexpectedly`);
      }
    });

    bridge.on('session', (event) => {
      this._touch(sessionId, bridge);
      const sessionRef = event.sessionFile || event.sessionId || event.threadId;
      if (sessionRef) {
        try {
          this._db.prepare('UPDATE chat_sessions SET agent_session_id = ? WHERE id = ?')
            .run(sessionRef, sessionId);
          logger.info(`[ChatSession] Session ${sessionId} agent ref: ${sessionRef}`);
        } catch (err) {
          logger.warn(`[ChatSession] Failed to store session ref: ${err.message}`);
        }
      }
    });
  }

  /**
   * Close all active sessions (for cleanup on server shutdown).
   * @returns {Promise<void>}
   */
  async closeAll() {
    const sessionIds = [...this._sessions.keys()];
    const pendingCloses = [...this._closing.values()];
    if (sessionIds.length === 0 && pendingCloses.length === 0) return;

    if (sessionIds.length > 0) {
      logger.info(`[ChatSession] Closing ${sessionIds.length} active session(s)`);
    }
    await Promise.all([
      ...sessionIds.map((id) => this.closeSession(id)),
      // Closes already in flight (e.g. an idle reap) must finish before shutdown
      // proceeds; their failures are reported by their own callers.
      ...pendingCloses.map((p) => p.catch(() => {})),
    ]);
  }
}

module.exports = ChatSessionManager;
module.exports.SESSION_BUSY = SESSION_BUSY;
