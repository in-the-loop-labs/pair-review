// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Chat Routes
 *
 * Handles chat session endpoints:
 * - Creating chat sessions
 * - Sending messages
 * - WebSocket streaming for real-time responses
 * - Message history
 * - Closing sessions
 * - Listing sessions for a review
 */

const express = require('express');
const { queryOne, query, AnalysisRunRepository, RepoSettingsRepository, canonicalCommentRow } = require('../database');
const { buildChatPrompt, buildInitialContext } = require('../chat/prompt-builder');
const { renderApiDocs, buildApiCheatSheet } = require('../chat/api-reference');
const { GitWorktreeManager } = require('../git/worktree');
const logger = require('../utils/logger');
const ws = require('../ws');
const { fireHooks, hasHooks } = require('../hooks/hook-runner');
const { buildChatStartedPayload, buildChatResumedPayload, buildChatHookContext, getCachedUser } = require('../hooks/payloads');
const { resolveFormat } = require('../utils/comment-formatter');
const { getAllChatProviders, getAllCachedChatAvailability } = require('../chat/chat-providers');
const { getChatModelCatalog, canonicalChatModel } = require('../chat/chat-models');
const ChatSessionManager = require('../chat/session-manager');
const { SESSION_BUSY } = ChatSessionManager;
const { resolveLoadSkills } = require('../config');

/**
 * Fire a chat hook event (non-blocking). Skips async work when no hooks are configured.
 * @param {string} event - 'chat.started' or 'chat.resumed'
 * @param {Object} opts
 * @param {Object} opts.req - Express request (used to read config)
 * @param {Object} opts.review - Review record
 * @param {number} opts.sessionId - Chat session ID
 * @param {string} opts.provider - AI provider
 * @param {string} opts.model - Model selector stored on the session
 * @param {string|null} [opts.cliModel] - Model string actually passed to the CLI
 */
function fireChatHook(event, { req, review, sessionId, provider, model, cliModel }) {
  const config = req.app.get('config') || {};
  if (!hasHooks(event, config)) return;

  const buildPayload = event === 'chat.started' ? buildChatStartedPayload : buildChatResumedPayload;
  getCachedUser(config).then(user => {
    const payload = buildPayload({
      reviewId: review.id, sessionId, provider, model, cliModel,
      ...buildChatHookContext(review), user,
    });
    fireHooks(event, payload, config);
  }).catch(err => { logger.warn(`Chat hook failed: ${err.message}`); });
}

const router = express.Router();

/**
 * Resolve the working directory for a chat session.
 * - Local reviews: use review.local_path (the git root being reviewed)
 * - PR reviews: look up the worktree path from the worktrees table
 * @param {Object} db - Database instance
 * @param {Object} review - Review record from the database
 * @returns {Promise<string|null>} Absolute path to the code directory, or null
 */
async function resolveReviewCwd(db, review) {
  // Local reviews store the path directly
  if (review.local_path) {
    return review.local_path;
  }

  // PR reviews: resolve worktree via the worktree manager
  if (review.pr_number && review.repository) {
    const [owner, repo] = review.repository.split('/');
    if (owner && repo) {
      const worktreeManager = new GitWorktreeManager(db);
      return worktreeManager.getWorktreePath({ owner, repo, number: review.pr_number });
    }
  }

  return null;
}

/**
 * Fetch PR data (base_sha, head_sha) from pr_metadata for a PR review.
 * Returns null for local reviews or if pr_data is unavailable.
 * @param {Object} db - Database instance
 * @param {Object} review - Review record from the database
 * @returns {Promise<Object|null>} Parsed PR data with base_sha/head_sha, or null
 */
async function fetchPrData(db, review) {
  if (review.review_type === 'local' || !review.pr_number || !review.repository) {
    return null;
  }
  const row = await queryOne(db, `
    SELECT pr_data FROM pr_metadata
    WHERE pr_number = ? AND repository = ? COLLATE NOCASE
  `, [review.pr_number, review.repository]);
  if (row?.pr_data) {
    try {
      return JSON.parse(row.pr_data);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Unsubscribe functions for broadcast listeners, keyed by session ID.
 * Each value is an array of unsubscribe functions returned by the on* methods.
 * Used to clean up listeners when a session is closed.
 * @type {Map<number, function[]>}
 */
const broadcastUnsubscribers = new Map();

/**
 * Build a regex that matches bash commands curling the pair-review
 * server's own API on a specific port.  The port is required so we
 * don't accidentally suppress tool badges for unrelated local services.
 * @param {number} port - The server's listening port
 * @returns {RegExp}
 */
function buildPairReviewApiRe(port) {
  return new RegExp(`\\bcurl\\b.*\\bhttps?://(?:localhost|127\\.0\\.0\\.1):${port}/api`);
}

/**
 * Broadcast a chat event via WebSocket to all clients subscribed to `chat:{sessionId}`.
 * @param {number} sessionId - Chat session ID to include in the event
 * @param {Object} payload - Event data (will be merged with sessionId)
 */
function broadcastChat(sessionId, payload) {
  ws.broadcast('chat:' + sessionId, { ...payload, sessionId });
}

/**
 * Register broadcast listeners on a chat session so that all events
 * (delta, tool_use, complete, status, error) are forwarded to connected WebSocket clients.
 * @param {Object} chatSessionManager
 * @param {number} sessionId
 * @param {number} port - The server's listening port (used to scope API-call suppression)
 */
function registerChatBroadcast(chatSessionManager, sessionId, port) {
  // Guard against double-registration
  if (broadcastUnsubscribers.has(sessionId)) {
    logger.debug(`[ChatRoute] Broadcast already registered for session ${sessionId}, skipping`);
    return;
  }

  try {
    const unsubs = [];

    unsubs.push(chatSessionManager.onDelta(sessionId, (data) => {
      broadcastChat(sessionId, { type: 'delta', text: data.text });
    }));

    const hiddenToolCallIds = new Set();
    const pairReviewApiRe = buildPairReviewApiRe(port);

    unsubs.push(chatSessionManager.onToolUse(sessionId, (data) => {
      // Suppress tool badges for curl commands hitting the pair-review API
      if (data.toolName?.toLowerCase() === 'bash') {
        if (data.status === 'start' && pairReviewApiRe.test(data.args?.command || '')) {
          hiddenToolCallIds.add(data.toolCallId);
          return;
        }
        if (hiddenToolCallIds.has(data.toolCallId)) {
          if (data.status === 'end') hiddenToolCallIds.delete(data.toolCallId);
          return;
        }
      }

      // Suppress follow-up events (update/end) for any hidden tool call
      if (hiddenToolCallIds.has(data.toolCallId)) {
        if (data.status === 'end') hiddenToolCallIds.delete(data.toolCallId);
        return;
      }

      const event = { type: 'tool_use', toolName: data.toolName, status: data.status };
      if (data.args) {
        event.toolInput = data.args;
      }
      broadcastChat(sessionId, event);
    }));

    unsubs.push(chatSessionManager.onComplete(sessionId, (data) => {
      logger.debug(`[ChatRoute] Broadcast complete for session ${sessionId}, messageId=${data.messageId}`);
      broadcastChat(sessionId, { type: 'complete', messageId: data.messageId });
    }));

    unsubs.push(chatSessionManager.onStatus(sessionId, (data) => {
      broadcastChat(sessionId, { type: 'status', status: data.status });
    }));

    unsubs.push(chatSessionManager.onError(sessionId, (data) => {
      logger.debug(`[ChatRoute] Broadcast error for session ${sessionId}: ${data.message}`);
      broadcastChat(sessionId, { type: 'error', message: data.message });
    }));

    broadcastUnsubscribers.set(sessionId, unsubs);
    logger.debug(`[ChatRoute] Broadcast listeners registered for session ${sessionId}`);
  } catch (err) {
    logger.warn(`[ChatRoute] Failed to register broadcast for session ${sessionId}: ${err.message}`);
  }
}

/**
 * Unsubscribe all broadcast listeners for a session.
 * @param {number} sessionId
 */
function unregisterChatBroadcast(sessionId) {
  const unsubs = broadcastUnsubscribers.get(sessionId);
  if (unsubs) {
    for (const unsub of unsubs) {
      try { unsub(); } catch { /* session may already be closed */ }
    }
    broadcastUnsubscribers.delete(sessionId);
    logger.debug(`[ChatRoute] Broadcast listeners unregistered for session ${sessionId}`);
  }
}

/**
 * React to the session manager closing an idle session: drop the session's
 * broadcast listeners (they belong to the closed bridge) and tell connected
 * clients, so the next send shows the resume indicator. The session resumes
 * transparently on its next message.
 * The listener for ChatSessionManager's 'session-idle-closed' event (see
 * createChatSessionManager).
 * @param {{sessionId: number}} event
 */
function handleSessionIdleClosed({ sessionId }) {
  unregisterChatBroadcast(sessionId);
  broadcastChat(sessionId, { type: 'session_closed', reason: 'idle' });
}

/**
 * Build the server's ChatSessionManager: provider overrides from
 * `config.chat_providers`, the idle timeout from `config.chat.idle_timeout_minutes`
 * (the manager decides what counts as disabled), the idle-close listener that
 * keeps this module's broadcast registry and clients in sync, and a running
 * idle reaper. Lives here because it needs both the manager class and this
 * module's broadcast state; session-manager.js must not require a route module.
 * @param {Database} db
 * @param {Object} config - Effective config (post global-settings overlay)
 * @param {Object} [options]
 * @param {Object} [options._deps] - Clock/timer overrides passed to the manager
 * @returns {ChatSessionManager}
 */
function createChatSessionManager(db, config = {}, { _deps } = {}) {
  const idleTimeoutMs = Number(config.chat?.idle_timeout_minutes) * 60 * 1000;
  const manager = new ChatSessionManager(db, config.chat_providers || {}, { idleTimeoutMs, _deps });
  manager.on('session-idle-closed', handleSessionIdleClosed);
  manager.startIdleReaper();
  if (manager.idleTimeoutMs) {
    logger.info(`Chat sessions idle for ${manager.idleTimeoutMs / 60000} minute(s) will be closed (resumable on next message)`);
  } else {
    logger.info('Idle chat session shutdown is disabled (chat.idle_timeout_minutes is not a positive number)');
  }
  return manager;
}

/**
 * Fetch chat instructions from repo settings for a review.
 * @param {Database} db - Database instance
 * @param {Object} review - Review record with repository field
 * @returns {Promise<string|null>} Chat instructions or null
 */
async function getChatInstructions(db, review) {
  if (!review || !review.repository) return null;
  const repoSettingsRepo = new RepoSettingsRepository(db);
  const repoSettings = await repoSettingsRepo.getRepoSettings(review.repository);
  return repoSettings ? repoSettings.default_chat_instructions : null;
}

/**
 * Resolve load_skills for a chat session based on repo settings and config.
 * @param {Object} db - Database instance
 * @param {Object} review - Review record
 * @param {Object} config - App config
 * @param {string} provider - Chat provider ID (e.g. 'pi')
 * @returns {Promise<boolean|undefined>} Resolved load_skills, or undefined if no repo override
 */
async function getRepoLoadSkillsForChat(db, review, config, provider) {
  if (!review || !review.repository) return undefined;
  const repoSettingsRepo = new RepoSettingsRepository(db);
  const repoSettings = await repoSettingsRepo.getRepoSettings(review.repository);
  const providerLoadSkills = config.chat_providers?.[provider]?.load_skills;
  return resolveLoadSkills(config, review.repository, repoSettings, providerLoadSkills);
}

/**
 * List chat providers with their model catalogs.
 *
 * Kept separate from GET /api/config (which is fetched inline in the page head and
 * should stay light). The response is picker-facing only: catalog entries are built by
 * getChatModelCatalog, which whitelists display fields, so cli_model / env / extra_args
 * never reach the browser.
 */
router.get('/api/chat/providers', (req, res) => {
  try {
    const availability = getAllCachedChatAvailability();
    const providers = getAllChatProviders().map((def) => {
      const { models, configuredModel, hasCatalog } = getChatModelCatalog(def.id, def);
      return {
        id: def.id,
        name: def.name,
        type: def.type,
        available: availability[def.id]?.available || false,
        models,
        configuredModel,
        // Defined at the source as "there is something to pick from" (models.length > 0),
        // so a provider that maps to a review provider with an empty list reports false.
        hasCatalog,
      };
    });
    res.json({ data: { providers } });
  } catch (error) {
    logger.error(`Error listing chat providers: ${error.message}`);
    res.status(500).json({ error: 'Failed to list chat providers' });
  }
});

/**
 * Create a new chat session
 */
router.post('/api/chat/session', async (req, res) => {
  try {
    // contextCommentId: stored in session metadata (no longer used for prompt enrichment)
    const { provider, model, contextCommentId, systemPrompt, cwd, skipAnalysisContext } = req.body || {};
    const reviewId = parseInt(req.body?.reviewId, 10);

    if (!provider || !reviewId || isNaN(reviewId)) {
      return res.status(400).json({
        error: 'Missing required fields: provider, reviewId'
      });
    }

    // `model` is optional. Absent/null both mean "provider default"; anything else must
    // be a string. Unknown ids are allowed on purpose — chat_providers.<id>.model has
    // always accepted raw CLI strings, and the resolver passes them through.
    if (model !== undefined && model !== null && typeof model !== 'string') {
      return res.status(400).json({
        error: 'Invalid model: must be a string or null'
      });
    }

    const chatSessionManager = req.app.chatSessionManager;
    const db = req.app.get('db');

    // Always load the review so we can resolve the worktree CWD
    const review = await queryOne(db, 'SELECT * FROM reviews WHERE id = ?', [reviewId]);
    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    // Build system prompt if not provided directly
    let finalSystemPrompt = systemPrompt;
    let initialContext = null;
    let suggestions = null;
    let analysisRun = null;

    if (!finalSystemPrompt) {

      const chatInstructions = await getChatInstructions(db, review);
      const prData = await fetchPrData(db, review);
      const config = req.app.get('config') || {};
      const formatConfig = resolveFormat(config.comment_format);

      finalSystemPrompt = buildChatPrompt({ review, prData, chatInstructions, commentFormatTemplate: formatConfig.template });

      if (!skipAnalysisContext) {
        // Fetch all AI suggestions from the latest analysis run, under the
        // repository-relative path (a suggestion keeps the model's `./src/a.js`, #647)
        suggestions = (await query(db, `
          SELECT
            id, ai_run_id, ai_level, ai_confidence,
            file, line_start, line_end, type, title, body,
            reasoning, status, status_reason, is_file_level, severity
          FROM comments
          WHERE review_id = ?
            AND source = 'ai'
            -- ai_level IS NULL = orchestrated/final suggestions only
            -- TODO: If single-level results can be saved without orchestration,
            -- we may need an \`is_final\` flag to identify displayable suggestions.
            AND ai_level IS NULL
            AND (is_raw = 0 OR is_raw IS NULL)
            AND ai_run_id = (
              SELECT ai_run_id FROM comments
              WHERE review_id = ? AND source = 'ai' AND ai_run_id IS NOT NULL
              ORDER BY created_at DESC
              LIMIT 1
            )
          ORDER BY file, line_start
        `, [reviewId, reviewId])).map(canonicalCommentRow);

        // Fetch the analysis run record for metadata and summary
        if (suggestions && suggestions.length > 0 && suggestions[0].ai_run_id) {
          const analysisRunRepo = new AnalysisRunRepository(db);
          analysisRun = await analysisRunRepo.getById(suggestions[0].ai_run_id);
        }

        initialContext = buildInitialContext({
          suggestions,
          analysisRun
        });
      }
    }

    // Resolve cwd: explicit from request body, or the review's code directory
    const resolvedCwd = cwd || await resolveReviewCwd(db, review);

    // Inject the server port and API cheat-sheet into the initial context so
    // the agent learns it once at session start.  If the server restarts on a
    // new port, the next session will pick up the new value automatically.
    const serverPort = req.socket.localPort;
    const portContext = `[Server port: ${serverPort}] The pair-review API is at http://localhost:${serverPort}`;
    const cheatSheet = buildApiCheatSheet({ port: serverPort, reviewId: review.id });
    const sessionPreamble = portContext + '\n\n' + cheatSheet;
    const initialContextWithPort = initialContext
      ? sessionPreamble + '\n\n' + initialContext
      : sessionPreamble;

    // Resolve load_skills from repo settings, falling back to provider config
    const loadSkillsConfig = req.app.get('config') || {};
    const loadSkills = await getRepoLoadSkillsForChat(db, review, loadSkillsConfig, provider);

    const session = await chatSessionManager.createSession({
      provider,
      model,
      reviewId,
      contextCommentId: contextCommentId || null,
      systemPrompt: finalSystemPrompt,
      cwd: resolvedCwd,
      initialContext: initialContextWithPort,
      loadSkills
    });

    logger.info(`Chat session created: ${session.id} (provider=${provider})`);

    // Register broadcast listeners so events reach all connected clients
    registerChatBroadcast(chatSessionManager, session.id, serverPort);

    fireChatHook('chat.started', {
      req, review, sessionId: session.id, provider,
      // The manager resolved the effective selector (request model > provider config
      // default); fall back to the request value if a caller returns the legacy shape.
      model: session.model !== undefined ? session.model : (model ?? null),
      cliModel: session.cliModel ?? null,
    });

    // `model` is the canonicalised selector the session actually runs (an alias resolves
    // to its catalog id, and a "Provider default" pick that config pinned to a concrete
    // model comes back as that model). The client adopts it so its tab state matches the
    // DB without waiting for a reload. Contract: string | null (null = provider default).
    const responseData = { id: session.id, status: session.status, model: session.model ?? null };

    // Include analysis context metadata so the frontend can show a context indicator
    if (initialContext && suggestions && suggestions.length > 0) {
      responseData.context = {
        suggestionCount: suggestions.length,
        aiRunId: suggestions[0].ai_run_id || null
      };
      // Attach run metadata for richer frontend display
      if (analysisRun) {
        responseData.context.provider = analysisRun.provider || null;
        responseData.context.model = analysisRun.model || null;
        responseData.context.summary = analysisRun.summary || null;
        responseData.context.completedAt = analysisRun.completed_at || null;
        responseData.context.configType = analysisRun.config_type || null;
        responseData.context.parentRunId = analysisRun.parent_run_id || null;
      }
    }

    res.json({ data: responseData });
  } catch (error) {
    logger.error(`Error creating chat session: ${error.message}`);
    res.status(500).json({ error: 'Failed to create chat session' });
  }
});

/**
 * Send a user message to a chat session (auto-resumes if needed)
 */
router.post('/api/chat/session/:id/message', async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const { content, context, contextData, actionContext } = req.body || {};

    if (!content) {
      return res.status(400).json({ error: 'Missing required field: content' });
    }

    const chatSessionManager = req.app.chatSessionManager;
    const db = req.app.get('db');

    // Auto-resume: if session is not active in memory, try to resume it
    let portCorrectionContext = null;
    if (!chatSessionManager.isSessionActive(sessionId)) {
      const session = chatSessionManager.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Chat session not found' });
      }

      if (!session.agent_session_id) {
        return res.status(410).json({ error: 'Session is not resumable (no session file)' });
      }

      // Build system prompt and cwd from the review
      const review = await queryOne(db, 'SELECT * FROM reviews WHERE id = ?', [session.review_id]);
      if (!review) {
        return res.status(404).json({ error: 'Review not found for session' });
      }
      const chatInstructions = await getChatInstructions(db, review);
      const prData = await fetchPrData(db, review);
      const config = req.app.get('config') || {};
      const fmtConfig = resolveFormat(config.comment_format);

      const systemPrompt = buildChatPrompt({ review, prData, chatInstructions, commentFormatTemplate: fmtConfig.template });
      const cwd = await resolveReviewCwd(db, review);
      const loadSkills = await getRepoLoadSkillsForChat(db, review, config, session.provider);

      try {
        const resumed = await chatSessionManager.resumeSession(sessionId, { systemPrompt, cwd, loadSkills });
        unregisterChatBroadcast(sessionId);
        registerChatBroadcast(chatSessionManager, sessionId, req.socket.localPort);
        logger.info(`[ChatRoute] Auto-resumed session ${sessionId} for message delivery`);

        fireChatHook('chat.resumed', {
          req, review, sessionId, provider: session.provider,
          model: resumed?.model !== undefined ? resumed.model : session.model,
          cliModel: resumed?.cliModel ?? null,
        });

        // Inject port correction so the agent knows the current server address,
        // even if the conversational history has a stale port from session creation.
        const serverPort = req.socket.localPort;
        portCorrectionContext = `[Server port: ${serverPort}] The pair-review API is at http://localhost:${serverPort}\n\n[Comment format template: ${fmtConfig.template}]`;
        // Note: we intentionally do NOT re-inject the API cheat sheet on resume.
        // The agent already has the endpoint shapes from the original session context —
        // it only needs the updated port to adjust its curl calls.
      } catch (err) {
        logger.error(`[ChatRoute] Failed to auto-resume session ${sessionId}: ${err.message}`);
        return res.status(410).json({ error: 'Failed to resume session: ' + err.message });
      }
    }

    // Merge port correction context (from auto-resume) with any request-body context
    const mergedContext = portCorrectionContext
      ? (context ? portCorrectionContext + '\n\n' + context : portCorrectionContext)
      : context;

    logger.debug(`[ChatRoute] Forwarding message to session ${sessionId} (${content.length} chars)`);
    const result = await chatSessionManager.sendMessage(sessionId, content, { context: mergedContext, contextData, actionContext });
    logger.debug(`[ChatRoute] Message stored as ID ${result.id}, awaiting agent response via WebSocket`);
    res.json({ data: { messageId: result.id } });
  } catch (error) {
    if (error.code === SESSION_BUSY) {
      // The agent still owns its previous turn — e.g. an OMP run paused on a
      // background job, seen from a page reloaded mid-reply. The message was
      // not stored, so the client can send it again once the reply finishes.
      logger.warn(`Chat message rejected: ${error.message}`);
      return res.status(409).json({
        error: 'The agent is still working on its previous reply. Wait for it to finish, then send your message again.'
      });
    }
    logger.error(`Error sending chat message: ${error.message}`);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

/**
 * Abort the current agent turn in a chat session
 */
router.post('/api/chat/session/:id/abort', async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const chatSessionManager = req.app.chatSessionManager;

    if (!chatSessionManager.isSessionActive(sessionId)) {
      return res.status(404).json({ error: 'Chat session not found or not active' });
    }

    chatSessionManager.abortSession(sessionId);
    res.json({ data: { success: true } });
  } catch (error) {
    logger.error(`Error aborting chat session: ${error.message}`);
    res.status(500).json({ error: 'Failed to abort' });
  }
});

/**
 * Get message history for a chat session
 */
router.get('/api/chat/session/:id/messages', (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const chatSessionManager = req.app.chatSessionManager;

    const session = chatSessionManager.getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    const messages = chatSessionManager.getMessages(sessionId);
    res.json({ data: { messages } });
  } catch (error) {
    logger.error(`Error fetching chat messages: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

/**
 * Save a context message to a chat session (e.g., analysis context card).
 * Used to persist context cards immediately without waiting for the next user message.
 */
router.post('/api/chat/session/:id/context', (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const { contextData } = req.body || {};

    if (!contextData) {
      return res.status(400).json({ error: 'Missing required field: contextData' });
    }

    const chatSessionManager = req.app.chatSessionManager;
    const result = chatSessionManager.saveContextMessage(sessionId, contextData);
    res.json({ data: { messageId: result.id } });
  } catch (error) {
    if (error.message.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    logger.error(`Error saving context message: ${error.message}`);
    res.status(500).json({ error: 'Failed to save context message' });
  }
});

/**
 * Explicitly resume a chat session (pre-warm the bridge before sending a message)
 */
router.post('/api/chat/session/:id/resume', async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const chatSessionManager = req.app.chatSessionManager;
    const db = req.app.get('db');

    // Already active
    if (chatSessionManager.isSessionActive(sessionId)) {
      const active = chatSessionManager.getSession(sessionId);
      return res.json({
        data: {
          id: sessionId,
          status: 'active',
          model: active ? canonicalChatModel(active.provider, active.model) : null,
        },
      });
    }

    const session = chatSessionManager.getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    if (!session.agent_session_id) {
      return res.status(410).json({ error: 'Session is not resumable (no session file)' });
    }

    const review = await queryOne(db, 'SELECT * FROM reviews WHERE id = ?', [session.review_id]);
    if (!review) {
      return res.status(404).json({ error: 'Review not found for session' });
    }

    // Pi's --session replays the original conversation;
    // --append-system-prompt re-injects the review context so the agent retains
    // awareness of the codebase even if the system prompt was only in the
    // initial session's context.
    const chatInstructions = await getChatInstructions(db, review);
    const prData = await fetchPrData(db, review);
    const config = req.app.get('config') || {};
    const fmtConfig = resolveFormat(config.comment_format);

    const systemPrompt = buildChatPrompt({ review, prData, chatInstructions, commentFormatTemplate: fmtConfig.template });
    const cwd = await resolveReviewCwd(db, review);
    const loadSkills = await getRepoLoadSkillsForChat(db, review, config, session.provider);

    const resumed = await chatSessionManager.resumeSession(sessionId, { systemPrompt, cwd, loadSkills });
    unregisterChatBroadcast(sessionId);
    const serverPort = req.socket.localPort;
    registerChatBroadcast(chatSessionManager, sessionId, serverPort);

    // Inject port correction so the agent knows the current server address,
    // even if the conversational history has a stale port from session creation.
    // Uses resumeContext (consumed on next sendMessage) instead of saveContextMessage
    // (which only writes to DB and never reaches the agent process).
    chatSessionManager.setResumeContext(sessionId,
      `[Server port: ${serverPort}] The pair-review API is at http://localhost:${serverPort}\n\n[Comment format template: ${fmtConfig.template}]`
    );

    logger.info(`[ChatRoute] Explicitly resumed session ${sessionId}`);

    fireChatHook('chat.resumed', {
      req, review, sessionId, provider: session.provider,
      model: resumed?.model !== undefined ? resumed.model : session.model,
      cliModel: resumed?.cliModel ?? null,
    });

    res.json({ data: { id: sessionId, status: 'active', model: resumed?.model ?? null } });
  } catch (error) {
    logger.error(`Error resuming chat session: ${error.message}`);
    res.status(500).json({ error: 'Failed to resume session: ' + error.message });
  }
});

/**
 * Close a chat session
 */
router.delete('/api/chat/session/:id', async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    const chatSessionManager = req.app.chatSessionManager;

    // Unregister broadcast listeners before closing the session
    unregisterChatBroadcast(sessionId);

    await chatSessionManager.closeSession(sessionId);
    logger.info(`Chat session closed: ${sessionId}`);
    res.json({ data: { success: true } });
  } catch (error) {
    logger.error(`Error closing chat session: ${error.message}`);
    res.status(500).json({ error: 'Failed to close chat session' });
  }
});

/**
 * List chat sessions for a review (with message counts and live state annotations)
 */
router.get('/api/review/:reviewId/chat/sessions', (req, res) => {
  try {
    const { reviewId } = req.params;
    const chatSessionManager = req.app.chatSessionManager;

    const sessions = chatSessionManager.getSessionsWithMessageCount(parseInt(reviewId, 10));

    // Annotate each session with live state
    // `model` is canonicalised on read (rows are never rewritten): a session stored
    // under an alias by an older build must report the id the picker renders.
    const annotated = sessions.map((s) => ({
      ...s,
      model: canonicalChatModel(s.provider, s.model),
      isActive: chatSessionManager.isSessionActive(s.id),
      isResumable: !chatSessionManager.isSessionActive(s.id) && !!s.agent_session_id
    }));

    res.json({ data: { sessions: annotated } });
  } catch (error) {
    logger.error(`Error fetching chat sessions: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch chat sessions' });
  }
});

/**
 * Get formatted analysis context for a specific run.
 * Returns context text and run metadata so the chat panel can add it as pending context.
 */
router.get('/api/chat/analysis-context/:runId', async (req, res) => {
  try {
    const { runId } = req.params;
    const reviewId = parseInt(req.query.reviewId, 10);

    if (!runId || !reviewId || isNaN(reviewId)) {
      return res.status(400).json({ error: 'Missing required params: runId (path) and reviewId (query)' });
    }

    const db = req.app.get('db');

    // Fetch AI suggestions for this specific run (top-level only: ai_level IS NULL),
    // under the repository-relative path (#647)
    const suggestions = (await query(db, `
      SELECT
        id, ai_run_id, ai_level, ai_confidence,
        file, line_start, line_end, type, title, body,
        reasoning, status, status_reason, is_file_level, severity
      FROM comments
      WHERE review_id = ?
        AND source = 'ai'
        AND ai_level IS NULL
        AND (is_raw = 0 OR is_raw IS NULL)
        AND ai_run_id = ?
      ORDER BY file, line_start
    `, [reviewId, runId])).map(canonicalCommentRow);

    // Fetch the analysis run record for metadata
    const analysisRunRepo = new AnalysisRunRepository(db);
    const analysisRun = await analysisRunRepo.getById(runId);

    const text = buildInitialContext({ suggestions, analysisRun });

    res.json({
      data: {
        text,
        suggestionCount: suggestions ? suggestions.length : 0,
        run: analysisRun ? {
          id: analysisRun.id,
          provider: analysisRun.provider || null,
          model: analysisRun.model || null,
          summary: analysisRun.summary || null,
          completedAt: analysisRun.completed_at || null,
          configType: analysisRun.config_type || null
        } : null
      }
    });
  } catch (error) {
    logger.error(`Error fetching analysis context: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch analysis context' });
  }
});

/**
 * Serve the full API reference as rendered markdown with real values baked in.
 * Requires ?reviewId=N so the docs contain the correct review ID.
 */
router.get('/api.md', (req, res) => {
  try {
    const reviewId = parseInt(req.query.reviewId, 10);
    if (!reviewId || !Number.isInteger(reviewId)) {
      return res.status(400).json({ error: 'Missing required query parameter: reviewId' });
    }
    const port = req.socket.localPort;
    const md = renderApiDocs({ port, reviewId });
    res.type('text/markdown').send(md);
  } catch (error) {
    logger.error(`Error serving API docs: ${error.message}`);
    res.status(500).json({ error: 'Failed to render API docs' });
  }
});

module.exports = router;
module.exports.handleSessionIdleClosed = handleSessionIdleClosed;
module.exports.createChatSessionManager = createChatSessionManager;

// Expose internals for testing
module.exports._broadcastUnsubscribers = broadcastUnsubscribers;
module.exports._buildPairReviewApiRe = buildPairReviewApiRe;
