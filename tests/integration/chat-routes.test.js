// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { EventEmitter } from 'events';
import { createTestDatabase, closeTestDatabase } from '../utils/schema.js';
import { listenOnLoopback, closeServer } from '../utils/loopback-server.js';

// Mock logger
vi.mock('../../src/utils/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  success: vi.fn(),
  section: vi.fn()
}));

// Install spies on hook-runner BEFORE chat.js is loaded so destructured
// imports capture the spy wrappers.
const hookRunnerModule = require('../../src/hooks/hook-runner');
vi.spyOn(hookRunnerModule, 'fireHooks');
vi.spyOn(hookRunnerModule, 'hasHooks');

// One test below needs the REAL ChatSessionManager (the canonical-model INSERT lives
// there, not in the route), but must never spawn a CLI. Replace the Claude bridge in
// require.cache BEFORE session-manager is loaded — the CJS pattern the chat unit suites
// use. Nothing else in this file touches a bridge.
const claudeCodeBridgePath = require.resolve('../../src/chat/claude-code-bridge');
const originalClaudeCodeBridgeExport = require(claudeCodeBridgePath);
function StubClaudeCodeBridge(options) {
  const bridge = new EventEmitter();
  bridge.start = () => Promise.resolve();
  bridge.close = () => Promise.resolve();
  bridge.sendMessage = () => Promise.resolve();
  bridge.isReady = () => true;
  bridge.isBusy = () => false;
  bridge.isResumable = () => true;
  bridge.abort = () => {};
  bridge._constructorOptions = options || {};
  return bridge;
}
require.cache[claudeCodeBridgePath].exports = StubClaudeCodeBridge;
const ChatSessionManager = require('../../src/chat/session-manager');

const chatRouter = require('../../src/routes/chat');
const { _broadcastUnsubscribers, _buildPairReviewApiRe, handleSessionIdleClosed, createChatSessionManager } = require('../../src/routes/chat');
const ws = require('../../src/ws');
const { _resetUserCache } = require('../../src/hooks/payloads');
const {
  applyConfigOverrides: applyChatConfigOverrides,
  clearConfigOverrides: clearChatConfigOverrides,
  checkAllChatProviders,
  clearChatAvailabilityCache,
} = require('../../src/chat/chat-providers');
const { getProviderClass } = require('../../src/ai');

/** Fields GET /api/chat/providers may expose per model. */
const CATALOG_FIELDS = ['badge', 'badgeClass', 'description', 'id', 'name', 'tagline', 'tier'];
/** Fields it must never expose. */
const CLI_FIELDS = ['cli_model', 'cliName', 'extra_args', 'env', 'aliases'];

/**
 * Creates a mock ChatSessionManager with controllable behavior.
 */
function createMockSessionManager(db) {
  return {
    createSession: vi.fn().mockResolvedValue({ id: 1, status: 'active' }),
    sendMessage: vi.fn().mockResolvedValue({ id: 100 }),
    closeSession: vi.fn().mockResolvedValue(undefined),
    abortSession: vi.fn(),
    getSession: vi.fn().mockImplementation((id) => {
      return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id) || null;
    }),
    isSessionActive: vi.fn().mockImplementation((id) => {
      // Mirror getSession behavior for test purposes — session is "active" if it exists in DB
      const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
      return !!row;
    }),
    resumeSession: vi.fn().mockResolvedValue({ id: 1, status: 'active' }),
    getMRUSession: vi.fn().mockReturnValue(null),
    getSessionsWithMessageCount: vi.fn().mockReturnValue([]),
    getSessionsForReview: vi.fn().mockReturnValue([]),
    getMessages: vi.fn().mockReturnValue([]),
    onDelta: vi.fn().mockReturnValue(() => {}),
    onComplete: vi.fn().mockReturnValue(() => {}),
    onToolUse: vi.fn().mockReturnValue(() => {}),
    onStatus: vi.fn().mockReturnValue(() => {}),
    onError: vi.fn().mockReturnValue(() => {}),
    saveContextMessage: vi.fn().mockReturnValue({ id: 999 }),
    setResumeContext: vi.fn()
  };
}

describe('Chat Routes', () => {
  let app;
  let server;
  let db;
  let mockManager;
  let broadcastSpy;

  beforeEach(async () => {
    broadcastSpy = vi.spyOn(ws, 'broadcast').mockImplementation(() => {});

    // Reset hook spies (don't restore — keeps wrappers intact for destructured refs)
    vi.clearAllMocks();
    hookRunnerModule.fireHooks.mockImplementation(() => {});
    hookRunnerModule.hasHooks.mockImplementation(() => false);
    _resetUserCache();

    db = createTestDatabase();

    // Insert a review to satisfy foreign key constraints
    db.prepare(
      "INSERT INTO reviews (id, repository, status, review_type) VALUES (1, 'owner/repo', 'draft', 'pr')"
    ).run();

    mockManager = createMockSessionManager(db);

    app = express();
    app.use(express.json());

    // Attach mocks to app for route access
    app.chatSessionManager = mockManager;
    app.set('db', db);

    app.use(chatRouter);

    server = await listenOnLoopback(app);
  });

  afterEach(async () => {
    await closeServer(server);
    // Clean up any unsubscribers registered during tests
    _broadcastUnsubscribers.clear();
    broadcastSpy.mockRestore();
    closeTestDatabase(db);
  });

  afterAll(() => {
    require.cache[claudeCodeBridgePath].exports = originalClaudeCodeBridgeExport;
  });

  describe('POST /api/chat/session', () => {
    it('should create a session', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({
          provider: 'pi',
          model: 'claude-sonnet-4',
          reviewId: 1,
          systemPrompt: 'Be helpful'
        });

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveProperty('id', 1);
      expect(res.body.data).toHaveProperty('status', 'active');
      expect(mockManager.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'pi',
          model: 'claude-sonnet-4',
          reviewId: 1,
          systemPrompt: 'Be helpful'
        })
      );
    });

    it('should return 400 when provider is missing', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ reviewId: 1 });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Missing required fields');
    });

    it('should return 400 when reviewId is missing', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi' });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Missing required fields');
    });

    it('should return 400 when reviewId is not a number', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 'abc' });

      expect(res.status).toBe(400);
    });

    it.each([
      ['a number', 42],
      ['an object', { id: 'opus' }],
      ['an array', ['opus']],
      ['a boolean', true],
    ])('should return 400 when model is %s', async (_label, model) => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, model });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Invalid model');
      expect(mockManager.createSession).not.toHaveBeenCalled();
    });

    it('should accept a null model (provider default)', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, model: null, systemPrompt: 'x' });

      expect(res.status).toBe(200);
      expect(mockManager.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ model: null })
      );
    });

    it('should accept an omitted model', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, systemPrompt: 'x' });

      expect(res.status).toBe(200);
    });

    it('should accept an unknown model string (passthrough)', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, model: 'google/gemini-2.5-pro', systemPrompt: 'x' });

      expect(res.status).toBe(200);
      expect(mockManager.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'google/gemini-2.5-pro' })
      );
    });

    it('should build system prompt from review when not provided', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      // systemPrompt should have been auto-built with reviewId
      const callArgs = mockManager.createSession.mock.calls[0][0];
      expect(callArgs.systemPrompt).toBeTruthy();
      expect(callArgs.systemPrompt).toContain('code review');
      expect(callArgs.systemPrompt).toContain('The internal review ID for this session to use with API requests is: 1');
      // Port should NOT be baked into the system prompt
      expect(callArgs.systemPrompt).not.toMatch(/http:\/\/localhost:\d+/);
    });

    it('should include port context in initialContext even when no AI suggestions exist', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      const callArgs = mockManager.createSession.mock.calls[0][0];
      // Port is injected once at session start via initialContext
      expect(callArgs.initialContext).toMatch(/\[Server port: \d+\]/);
      expect(callArgs.initialContext).toMatch(/http:\/\/localhost:\d+/);
      // No suggestion metadata in the response since there are no suggestions
      expect(res.body.data.context).toBeUndefined();
    });

    it('should pass initialContext with port and suggestion content when AI suggestions exist', async () => {
      // Insert analysis run record
      const runId = 'test-run-123';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, summary, total_suggestions, files_analyzed, config_type)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(runId, 1, 'council', 'claude-sonnet-4', 'completed', 'Found 2 issues in review.', 2, 2, 'advanced');

      // Insert AI suggestions for the review
      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, ai_confidence, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(10, 1, 'ai', runId, null, 0.85, 'src/app.js', 10, 15, 'bug', 'Null check missing', 'Variable may be null', 'active', 0, 0);

      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, ai_confidence, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(11, 1, 'ai', runId, null, 0.7, 'src/utils.js', 5, 5, 'improvement', 'Use const', 'Never reassigned', 'active', 0, 0);

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      const callArgs = mockManager.createSession.mock.calls[0][0];
      expect(callArgs.initialContext).toBeTypeOf('string');
      // Port context is prepended before suggestion context
      expect(callArgs.initialContext).toMatch(/\[Server port: \d+\]/);
      // Analysis run metadata should be included
      expect(callArgs.initialContext).toContain('Analysis Run Metadata');
      expect(callArgs.initialContext).toContain('test-run-123');
      expect(callArgs.initialContext).toContain('council');
      expect(callArgs.initialContext).toContain('claude-sonnet-4');
      expect(callArgs.initialContext).toContain('Found 2 issues in review.');
      // Suggestions should still be included
      expect(callArgs.initialContext).toContain('Null check missing');
      expect(callArgs.initialContext).toContain('Use const');

      // Response should include context metadata with suggestion count and run metadata
      expect(res.body.data.context).toBeDefined();
      expect(res.body.data.context.suggestionCount).toBe(2);
      expect(res.body.data.context.aiRunId).toBe('test-run-123');
      expect(res.body.data.context.provider).toBe('council');
      expect(res.body.data.context.model).toBe('claude-sonnet-4');
      expect(res.body.data.context.summary).toBe('Found 2 issues in review.');
      expect(res.body.data.context.configType).toBe('advanced');
    });

    // #647: a suggestion keeps the path the model wrote; the agent is told
    // the repository-relative one.
    it('should name a suggestion stored under ./ by its repository-relative path in initialContext', async () => {
      const runId = 'test-run-dot';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, config_type)
        VALUES (?, 1, 'claude', 'opus', 'completed', 'single')
      `).run(runId);
      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (20, 1, 'ai', ?, NULL, './src/dotted.js', 3, 3, 'bug', 'A finding', 'Body', 'active', 0, 0)
      `).run(runId);

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      const { initialContext } = mockManager.createSession.mock.calls[0][0];
      expect(initialContext).toContain('"src/dotted.js"');
      expect(initialContext).not.toContain('./src/dotted.js');
    });

    it('should not include context metadata when no AI suggestions exist (port is in initialContext but not in response)', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      // Port is in initialContext, but response.context is only set when suggestions exist
      expect(res.body.data.context).toBeUndefined();
    });

    it('should register broadcast listeners on session creation', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({
          provider: 'pi',
          reviewId: 1,
          systemPrompt: 'Be helpful'
        });

      expect(res.status).toBe(200);
      // All five event types should have broadcast listeners registered
      expect(mockManager.onDelta).toHaveBeenCalledWith(1, expect.any(Function));
      expect(mockManager.onToolUse).toHaveBeenCalledWith(1, expect.any(Function));
      expect(mockManager.onComplete).toHaveBeenCalledWith(1, expect.any(Function));
      expect(mockManager.onStatus).toHaveBeenCalledWith(1, expect.any(Function));
      expect(mockManager.onError).toHaveBeenCalledWith(1, expect.any(Function));
    });

    it('should return 404 when review does not exist and no system prompt given', async () => {
      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 999 });

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('Review not found');
    });

    it('should include comment format in system prompt when config has comment_format', async () => {
      app.set('config', { comment_format: 'minimal' });

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      const callArgs = mockManager.createSession.mock.calls[0][0];
      expect(callArgs.systemPrompt).toContain('## Comment format');
      expect(callArgs.systemPrompt).toContain('[{category}] {description}');
    });

    it('should use default comment format when config has no comment_format', async () => {
      app.set('config', {});

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1 });

      expect(res.status).toBe(200);
      const callArgs = mockManager.createSession.mock.calls[0][0];
      // Default (legacy) format is always injected
      expect(callArgs.systemPrompt).toContain('## Comment format');
      expect(callArgs.systemPrompt).toContain('{emoji} **{category}**');
    });
  });

  describe('POST /api/chat/session/:id/message', () => {
    it('should send a message without per-turn port context (port is injected at session start)', async () => {
      // Insert a session into the DB so getSession finds it
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({ content: 'What does this code do?' });

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveProperty('messageId', 100);
      // Port context is NOT injected per-turn (it's sent once at session start)
      const callArgs = mockManager.sendMessage.mock.calls[0];
      expect(callArgs[0]).toBe(1);
      expect(callArgs[1]).toBe('What does this code do?');
      expect(callArgs[2].context).toBeUndefined();
      expect(callArgs[2].contextData).toBeUndefined();
    });

    it('should pass explicit context through unchanged (no port injection)', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({
          content: 'Explain this bug',
          context: 'Suggestion: Null pointer on line 42'
        });

      expect(res.status).toBe(200);
      const callArgs = mockManager.sendMessage.mock.calls[0];
      expect(callArgs[1]).toBe('Explain this bug');
      // Context is passed through unchanged — no port injection per-turn
      expect(callArgs[2].context).toBe('Suggestion: Null pointer on line 42');
    });

    it('should pass contextData to sendMessage when provided', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const ctxData = { type: 'bug', title: 'Null pointer', file: 'app.js', line_start: 42 };
      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({
          content: 'Explain this bug',
          context: 'Suggestion: Null pointer on line 42',
          contextData: ctxData
        });

      expect(res.status).toBe(200);
      const callArgs = mockManager.sendMessage.mock.calls[0];
      expect(callArgs[1]).toBe('Explain this bug');
      // Context passed through unchanged — no port injection per-turn
      expect(callArgs[2].context).toBe('Suggestion: Null pointer on line 42');
      expect(callArgs[2].contextData).toEqual(ctxData);
    });

    it('should pass contextData without injecting port context', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({
          content: 'test',
          contextData: { type: 'bug', title: 'test' }
        });

      expect(res.status).toBe(200);
      const callArgs = mockManager.sendMessage.mock.calls[0];
      expect(callArgs[1]).toBe('test');
      // No port context injected per-turn (port is sent at session start)
      expect(callArgs[2].context).toBeUndefined();
      expect(callArgs[2].contextData).toEqual({ type: 'bug', title: 'test' });
    });

    it('should return 404 for unknown session', async () => {
      const res = await request(server)
        .post('/api/chat/session/999/message')
        .send({ content: 'hello' });

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('not found');
    });

    it('should return 400 when content is missing', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (2, 1, 'pi', 'active')"
      ).run();

      const res = await request(server)
        .post('/api/chat/session/2/message')
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('content');
    });

    it('should return 409 with an explanation when the agent is still busy', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'omp', 'active')"
      ).run();
      const busy = new Error('Session 1 is currently processing a message');
      busy.code = ChatSessionManager.SESSION_BUSY;
      mockManager.sendMessage.mockRejectedValueOnce(busy);

      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({ content: 'Are you done?' });

      expect(res.status).toBe(409);
      expect(res.body.error).toContain('still working on its previous reply');
    });

    it('should return 500 for other send failures', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();
      mockManager.sendMessage.mockRejectedValueOnce(new Error('bridge is not ready'));

      const res = await request(server)
        .post('/api/chat/session/1/message')
        .send({ content: 'hello' });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Failed to send message');
    });
  });

  describe('GET /api/chat/session/:id/messages', () => {
    it('should return message history', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const mockMessages = [
        { id: 1, role: 'user', content: 'hello' },
        { id: 2, role: 'assistant', content: 'hi there' }
      ];
      mockManager.getMessages.mockReturnValue(mockMessages);

      const res = await request(server)
        .get('/api/chat/session/1/messages');

      expect(res.status).toBe(200);
      expect(res.body.data.messages).toEqual(mockMessages);
    });

    it('should return 404 for unknown session', async () => {
      const res = await request(server)
        .get('/api/chat/session/999/messages');

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('not found');
    });
  });

  describe('DELETE /api/chat/session/:id', () => {
    it('should close a session', async () => {
      const res = await request(server)
        .delete('/api/chat/session/1');

      expect(res.status).toBe(200);
      expect(res.body.data.success).toBe(true);
      expect(mockManager.closeSession).toHaveBeenCalledWith(1);
    });
  });

  describe('POST /api/chat/session/:id/abort', () => {
    it('should abort an active session', async () => {
      mockManager.isSessionActive.mockReturnValue(true);

      const res = await request(server)
        .post('/api/chat/session/1/abort');

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ success: true });
      expect(mockManager.abortSession).toHaveBeenCalledWith(1);
    });

    it('should return 404 for inactive session', async () => {
      mockManager.isSessionActive.mockReturnValue(false);

      const res = await request(server)
        .post('/api/chat/session/999/abort');

      expect(res.status).toBe(404);
    });

    it('should return 500 on abort error', async () => {
      mockManager.isSessionActive.mockReturnValue(true);
      mockManager.abortSession.mockImplementation(() => {
        throw new Error('abort failed');
      });

      const res = await request(server)
        .post('/api/chat/session/1/abort');

      expect(res.status).toBe(500);
    });
  });

  describe('GET /api/review/:reviewId/chat/sessions', () => {
    it('should list sessions for a review', async () => {
      const mockSessions = [
        { id: 1, review_id: 1, provider: 'pi', status: 'active', agent_session_id: null },
        { id: 2, review_id: 1, provider: 'pi', status: 'closed', agent_session_id: null }
      ];
      mockManager.getSessionsWithMessageCount.mockReturnValue(mockSessions);
      mockManager.isSessionActive.mockReturnValue(false);

      const res = await request(server)
        .get('/api/review/1/chat/sessions');

      expect(res.status).toBe(200);
      expect(res.body.data.sessions).toHaveLength(2);
      expect(mockManager.getSessionsWithMessageCount).toHaveBeenCalledWith(1);
    });

    it('should return empty array when no sessions exist', async () => {
      mockManager.getSessionsWithMessageCount.mockReturnValue([]);

      const res = await request(server)
        .get('/api/review/42/chat/sessions');

      expect(res.status).toBe(200);
      expect(res.body.data.sessions).toEqual([]);
    });
  });

  describe('POST /api/chat/session/:id/message (auto-resume)', () => {
    it('should auto-resume when session has agent_session_id', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status, agent_session_id) VALUES (5, 1, 'pi', 'closed', '/tmp/session.json')"
      ).run();

      // Set config with comment_format so the auto-resume path includes it
      app.set('config', { comment_format: 'minimal' });

      // Session is NOT active in memory
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 5,
        review_id: 1,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });
      // After resume, sendMessage should work
      mockManager.resumeSession.mockResolvedValue({ id: 5, status: 'active' });

      const res = await request(server)
        .post('/api/chat/session/5/message')
        .send({ content: 'hello after restart' });

      expect(res.status).toBe(200);
      expect(mockManager.resumeSession).toHaveBeenCalledWith(5, expect.objectContaining({
        systemPrompt: expect.any(String),
      }));
      // Port correction should be passed via context option, not prepended to content
      expect(mockManager.sendMessage).toHaveBeenCalledWith(
        5,
        'hello after restart',
        expect.objectContaining({
          context: expect.stringContaining('Server port:')
        })
      );
      // Comment format template should be included in auto-resume context
      expect(mockManager.sendMessage).toHaveBeenCalledWith(
        5,
        'hello after restart',
        expect.objectContaining({
          context: expect.stringContaining('[Comment format template:')
        })
      );
    });

    it('should return 404 when review is not found during auto-resume', async () => {
      // Use mock getSession (no DB insert needed — review_id 999 intentionally missing)
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 8,
        review_id: 999,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/8/message')
        .send({ content: 'hello' });

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('Review not found');
    });

    it('should return 410 when session has no agent_session_id', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (6, 1, 'pi', 'closed')"
      ).run();

      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 6,
        review_id: 1,
        agent_session_id: null,
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/6/message')
        .send({ content: 'hello' });

      expect(res.status).toBe(410);
      expect(res.body.error).toContain('not resumable');
    });

    it('should return 410 when resume fails', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status, agent_session_id) VALUES (7, 1, 'pi', 'closed', '/tmp/session.json')"
      ).run();

      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 7,
        review_id: 1,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });
      mockManager.resumeSession.mockRejectedValue(new Error('Session file not found'));

      const res = await request(server)
        .post('/api/chat/session/7/message')
        .send({ content: 'hello' });

      expect(res.status).toBe(410);
      expect(res.body.error).toContain('Session file not found');
    });
  });

  describe('POST /api/chat/session/:id/resume', () => {
    it('should return active if already active', async () => {
      mockManager.isSessionActive.mockReturnValue(true);

      const res = await request(server)
        .post('/api/chat/session/1/resume');

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ id: 1, status: 'active', model: null });
      expect(mockManager.resumeSession).not.toHaveBeenCalled();
    });

    it('should resume a resumable session and set resume context for port correction', async () => {
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 1,
        review_id: 1,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/1/resume');

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ id: 1, status: 'active', model: null });
      expect(mockManager.resumeSession).toHaveBeenCalledWith(1, expect.any(Object));
      // Port correction should use setResumeContext (consumed on next sendMessage),
      // NOT saveContextMessage (which only writes to DB and never reaches the agent).
      expect(mockManager.setResumeContext).toHaveBeenCalledWith(
        1,
        expect.stringContaining('Server port:')
      );
      expect(mockManager.saveContextMessage).not.toHaveBeenCalled();
    });

    it('should include comment format template in resume context', async () => {
      app.set('config', { comment_format: 'minimal' });
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 1,
        review_id: 1,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/1/resume');

      expect(res.status).toBe(200);
      expect(mockManager.setResumeContext).toHaveBeenCalledWith(
        1,
        expect.stringContaining('[Comment format template:')
      );
      // The minimal preset template should be in the resume context
      expect(mockManager.setResumeContext).toHaveBeenCalledWith(
        1,
        expect.stringContaining('[{category}] {description}')
      );
    });

    it('should return 404 for unknown session', async () => {
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue(null);

      const res = await request(server)
        .post('/api/chat/session/999/resume');

      expect(res.status).toBe(404);
    });

    it('should return 404 when review not found during resume', async () => {
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 1,
        review_id: 999,
        agent_session_id: '/tmp/session.json',
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/1/resume');

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('Review not found');
    });

    it('should return 410 for non-resumable session', async () => {
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 1,
        review_id: 1,
        agent_session_id: null,
        status: 'closed'
      });

      const res = await request(server)
        .post('/api/chat/session/1/resume');

      expect(res.status).toBe(410);
      expect(res.body.error).toContain('not resumable');
    });
  });

  describe('POST /api/chat/session/:id/context', () => {
    it('should save context and return messageId', async () => {
      db.prepare(
        "INSERT INTO chat_sessions (id, review_id, provider, status) VALUES (1, 1, 'pi', 'active')"
      ).run();

      const contextData = { type: 'analysis', suggestionCount: 5, aiRunId: 'run-abc' };
      mockManager.saveContextMessage = vi.fn().mockReturnValue({ id: 200 });

      const res = await request(server)
        .post('/api/chat/session/1/context')
        .send({ contextData });

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveProperty('messageId', 200);
      expect(mockManager.saveContextMessage).toHaveBeenCalledWith(1, contextData);
    });

    it('should return 400 when contextData is missing', async () => {
      const res = await request(server)
        .post('/api/chat/session/1/context')
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('contextData');
    });

    it('should return 404 when session is not found', async () => {
      mockManager.saveContextMessage = vi.fn().mockImplementation(() => {
        throw new Error('Session 999 not found');
      });

      const res = await request(server)
        .post('/api/chat/session/999/context')
        .send({ contextData: { type: 'analysis', suggestionCount: 1 } });

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('not found');
    });

    it('should return 500 on unexpected error', async () => {
      mockManager.saveContextMessage = vi.fn().mockImplementation(() => {
        throw new Error('database locked');
      });

      const res = await request(server)
        .post('/api/chat/session/1/context')
        .send({ contextData: { type: 'analysis', suggestionCount: 1 } });

      expect(res.status).toBe(500);
      expect(res.body.error).toContain('Failed to save context');
    });
  });

  describe('Hidden pair-review API tool calls', () => {
    /**
     * Helper: starts the app on an ephemeral port, creates a session
     * (which triggers registerChatBroadcast with that port), captures
     * the onToolUse callback, and returns it along with a list that
     * collects broadcast events via the mocked ws broadcast function.
     */
    async function setupToolUseCapture() {
      let capturedCallback;
      mockManager.onToolUse.mockImplementation((_sid, cb) => {
        capturedCallback = cb;
        return () => {};
      });

      // Start on an ephemeral loopback port so req.socket.localPort is available
      const captureServer = await listenOnLoopback(app);
      const port = captureServer.address().port;

      try {
        // Create a session to trigger registerChatBroadcast
        await request(captureServer)
          .post('/api/chat/session')
          .send({ provider: 'pi', reviewId: 1, systemPrompt: 'test' });
      } finally {
        await closeServer(captureServer);
      }

      // Collect broadcast events via the spy on ws.broadcast
      const events = [];
      broadcastSpy.mockImplementation((_topic, payload) => {
        events.push(payload);
      });

      return { callback: capturedCallback, events, port };
    }

    it('should suppress curl to localhost/api on the server port (start + end)', async () => {
      const { callback, events, port } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-1',
        args: { command: `curl -s http://localhost:${port}/api/comments` }
      });
      callback({
        toolName: 'Bash',
        status: 'end',
        toolCallId: 'tc-1'
      });

      expect(events).toHaveLength(0);
    });

    it('should suppress curl to 127.0.0.1/api on the server port', async () => {
      const { callback, events, port } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-2',
        args: { command: `curl http://127.0.0.1:${port}/api/reviews/1` }
      });
      callback({
        toolName: 'Bash',
        status: 'end',
        toolCallId: 'tc-2'
      });

      expect(events).toHaveLength(0);
    });

    it('should allow curl to localhost/api on a different port', async () => {
      const { callback, events, port } = await setupToolUseCapture();
      const otherPort = port + 1;

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-other',
        args: { command: `curl http://localhost:${otherPort}/api/comments` }
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Bash', status: 'start' });
    });

    it('should allow regular bash commands through', async () => {
      const { callback, events } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-3',
        args: { command: 'npm test' }
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Bash', status: 'start' });
    });

    it('should allow non-bash tools through', async () => {
      const { callback, events } = await setupToolUseCapture();

      callback({
        toolName: 'Read',
        status: 'start',
        toolCallId: 'tc-4',
        args: { path: '/tmp/file.js' }
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Read', status: 'start' });
    });

    it('should allow curl to external hosts', async () => {
      const { callback, events } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-5',
        args: { command: 'curl https://api.github.com/repos/foo/bar' }
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Bash', status: 'start' });
    });

    it('should allow curl to localhost without /api/ path', async () => {
      const { callback, events, port } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-6',
        args: { command: `curl http://localhost:${port}/health` }
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Bash', status: 'start' });
    });

    it('should handle missing/undefined args gracefully', async () => {
      const { callback, events } = await setupToolUseCapture();

      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-7'
        // no args
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'tool_use', toolName: 'Bash', status: 'start' });
    });

    it('should match tool name case-insensitively', async () => {
      const { callback, events, port } = await setupToolUseCapture();

      callback({
        toolName: 'BASH',
        status: 'start',
        toolCallId: 'tc-8',
        args: { command: `curl http://localhost:${port}/api/comments` }
      });
      callback({
        toolName: 'BASH',
        status: 'end',
        toolCallId: 'tc-8'
      });

      expect(events).toHaveLength(0);
    });

    it('should not leak suppression across unrelated tool calls', async () => {
      const { callback, events, port } = await setupToolUseCapture();

      // Suppressed call
      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-hidden',
        args: { command: `curl http://localhost:${port}/api/comments` }
      });

      // Normal call interleaved
      callback({
        toolName: 'Bash',
        status: 'start',
        toolCallId: 'tc-visible',
        args: { command: 'ls -la' }
      });

      // End of suppressed call
      callback({
        toolName: 'Bash',
        status: 'end',
        toolCallId: 'tc-hidden'
      });

      // End of normal call
      callback({
        toolName: 'Bash',
        status: 'end',
        toolCallId: 'tc-visible'
      });

      // Only the normal call's start + end should be broadcast
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ toolName: 'Bash', status: 'start' });
      expect(events[1]).toMatchObject({ toolName: 'Bash', status: 'end' });
    });
  });

  describe('buildPairReviewApiRe (port-scoped regex)', () => {
    const re = _buildPairReviewApiRe(7247);

    it('should match curl to localhost with the correct port and /api/', () => {
      expect(re.test('curl http://localhost:7247/api/comments')).toBe(true);
    });

    it('should match curl to 127.0.0.1 with the correct port and /api/', () => {
      expect(re.test('curl http://127.0.0.1:7247/api/reviews/1')).toBe(true);
    });

    it('should match curl with flags before the URL', () => {
      expect(re.test('curl -s -X POST http://localhost:7247/api/comments')).toBe(true);
    });

    it('should match https URLs', () => {
      expect(re.test('curl https://localhost:7247/api/comments')).toBe(true);
    });

    it('should not match curl to external hosts', () => {
      expect(re.test('curl https://api.github.com/repos')).toBe(false);
    });

    it('should match curl to /api.md (full API docs endpoint)', () => {
      expect(re.test('curl http://localhost:7247/api.md?reviewId=1')).toBe(true);
    });

    it('should not match curl to localhost without /api path prefix', () => {
      expect(re.test('curl http://localhost:7247/health')).toBe(false);
    });

    it('should not match non-curl commands', () => {
      expect(re.test('npm test')).toBe(false);
    });

    it('should not match curl to localhost on a different port', () => {
      expect(re.test('curl http://localhost:9999/api/reviews')).toBe(false);
    });

    it('should not match curl to localhost without a port', () => {
      expect(re.test('curl http://localhost/api/reviews')).toBe(false);
    });

    it('should scope to the port passed to the builder', () => {
      const re3000 = _buildPairReviewApiRe(3000);
      expect(re3000.test('curl http://127.0.0.1:3000/api/reviews/1')).toBe(true);
      expect(re3000.test('curl http://127.0.0.1:7247/api/reviews/1')).toBe(false);
    });
  });
  describe('GET /api/chat/analysis-context/:runId', () => {
    it('should return formatted context and run metadata for a valid run', async () => {
      const runId = 'run-ctx-001';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, summary, total_suggestions, files_analyzed, config_type)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(runId, 1, 'claude', 'claude-sonnet-4', 'completed', 'Found 1 issue.', 1, 1, 'single');

      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, ai_confidence, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(50, 1, 'ai', runId, null, 0.9, 'src/index.js', 1, 5, 'bug', 'Missing return', 'Function lacks return statement', 'active', 0, 0);

      const res = await request(server)
        .get(`/api/chat/analysis-context/${runId}?reviewId=1`);

      expect(res.status).toBe(200);
      expect(res.body.data.suggestionCount).toBe(1);
      expect(res.body.data.text).toContain('Missing return');
      expect(res.body.data.text).toContain('Analysis Run Metadata');
      expect(res.body.data.run).toEqual(expect.objectContaining({
        id: runId,
        provider: 'claude',
        model: 'claude-sonnet-4',
        summary: 'Found 1 issue.',
        configType: 'single'
      }));
    });

    it('should return zero suggestions and null text when run has no suggestions', async () => {
      const runId = 'run-ctx-empty';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, config_type)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(runId, 1, 'claude', 'claude-sonnet-4', 'completed', 'single');

      const res = await request(server)
        .get(`/api/chat/analysis-context/${runId}?reviewId=1`);

      expect(res.status).toBe(200);
      expect(res.body.data.suggestionCount).toBe(0);
      // buildInitialContext returns non-null because analysisRun metadata is present
      expect(res.body.data.text).toContain('Analysis Run Metadata');
      expect(res.body.data.run).toBeDefined();
      expect(res.body.data.run.id).toBe(runId);
    });

    it('should exclude raw suggestions (is_raw = 1)', async () => {
      const runId = 'run-ctx-raw';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, config_type)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(runId, 1, 'claude', 'claude-sonnet-4', 'completed', 'single');

      // Insert a raw suggestion — should be excluded
      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, ai_confidence, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(60, 1, 'ai', runId, null, 0.8, 'src/raw.js', 1, 1, 'bug', 'Raw suggestion', 'Should be excluded', 'active', 0, 1);

      const res = await request(server)
        .get(`/api/chat/analysis-context/${runId}?reviewId=1`);

      expect(res.status).toBe(200);
      expect(res.body.data.suggestionCount).toBe(0);
    });

    it('should exclude sub-level suggestions (ai_level IS NOT NULL)', async () => {
      const runId = 'run-ctx-level';
      db.prepare(`
        INSERT INTO analysis_runs (id, review_id, provider, model, status, config_type)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(runId, 1, 'claude', 'claude-sonnet-4', 'completed', 'single');

      // Insert a level-2 suggestion — should be excluded
      db.prepare(`
        INSERT INTO comments (id, review_id, source, ai_run_id, ai_level, ai_confidence, file, line_start, line_end, type, title, body, status, is_file_level, is_raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(70, 1, 'ai', runId, 2, 0.8, 'src/level2.js', 1, 1, 'bug', 'Level 2 only', 'Should be excluded', 'active', 0, 0);

      const res = await request(server)
        .get(`/api/chat/analysis-context/${runId}?reviewId=1`);

      expect(res.status).toBe(200);
      expect(res.body.data.suggestionCount).toBe(0);
    });

    it('should return 400 when reviewId is missing', async () => {
      const res = await request(server)
        .get('/api/chat/analysis-context/some-run-id');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Missing required params');
    });

    it('should return 400 when reviewId is not a number', async () => {
      const res = await request(server)
        .get('/api/chat/analysis-context/some-run-id?reviewId=abc');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Missing required params');
    });

    it('should return run as null when run does not exist in analysis_runs', async () => {
      const res = await request(server)
        .get('/api/chat/analysis-context/nonexistent-run?reviewId=1');

      expect(res.status).toBe(200);
      expect(res.body.data.suggestionCount).toBe(0);
      expect(res.body.data.run).toBeNull();
      expect(res.body.data.text).toBeNull();
    });
  });

  describe('GET /api.md', () => {
    it('should return rendered markdown with real values for valid reviewId', async () => {
      const res = await request(server)
        .get('/api.md?reviewId=1');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/markdown/);
      expect(res.text).toContain('## Comments');
      expect(res.text).toContain('## Suggestions');
      expect(res.text).not.toMatch(/\{\{[A-Z_]+\}\}/);
    });

    it('should return 400 when reviewId is missing', async () => {
      const res = await request(server)
        .get('/api.md');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('reviewId');
    });

    it('should return 400 when reviewId is not a number', async () => {
      const res = await request(server)
        .get('/api.md?reviewId=abc');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('reviewId');
    });
  });

  describe('handleSessionIdleClosed', () => {
    it('unregisters the session broadcast listeners and broadcasts session_closed', async () => {
      const unsubs = [];
      for (const method of ['onDelta', 'onToolUse', 'onComplete', 'onStatus', 'onError']) {
        const unsub = vi.fn();
        unsubs.push(unsub);
        mockManager[method].mockReturnValue(unsub);
      }

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, systemPrompt: 'test' });
      expect(res.status).toBe(200);
      expect(_broadcastUnsubscribers.has(1)).toBe(true);
      broadcastSpy.mockClear();

      handleSessionIdleClosed({ sessionId: 1 });

      expect(_broadcastUnsubscribers.has(1)).toBe(false);
      for (const unsub of unsubs) expect(unsub).toHaveBeenCalledTimes(1);
      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      expect(broadcastSpy).toHaveBeenCalledWith('chat:1', { type: 'session_closed', reason: 'idle', sessionId: 1 });
    });

    it('still broadcasts when no listeners were registered', () => {
      handleSessionIdleClosed({ sessionId: 42 });

      expect(_broadcastUnsubscribers.has(42)).toBe(false);
      expect(broadcastSpy).toHaveBeenCalledWith('chat:42', { type: 'session_closed', reason: 'idle', sessionId: 42 });
    });

    it('end to end: createChatSessionManager reaps idle sessions, notifies clients, and the next message resumes', async () => {
      let clock = 1_000_000;
      const handle = { unref: vi.fn() };
      const setIntervalFn = vi.fn(() => handle);
      const realManager = createChatSessionManager(db, { chat: { idle_timeout_minutes: 7 } }, {
        _deps: { now: () => clock, setInterval: setIntervalFn, clearInterval: vi.fn() },
      });
      app.chatSessionManager = realManager;

      // Minutes converted to ms; the reaper is running (unref'd) on the injected timer
      expect(realManager.idleTimeoutMs).toBe(7 * 60 * 1000);
      expect(setIntervalFn).toHaveBeenCalledTimes(1);
      expect(handle.unref).toHaveBeenCalled();
      const sweep = setIntervalFn.mock.calls[0][0];

      const created = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', reviewId: 1, systemPrompt: 'test' });
      expect(created.status).toBe(200);
      const sessionId = created.body.data.id;
      db.prepare('UPDATE chat_sessions SET agent_session_id = ? WHERE id = ?').run('claude-session-1', sessionId);
      expect(_broadcastUnsubscribers.has(sessionId)).toBe(true);
      broadcastSpy.mockClear();

      // Not idle long enough yet
      clock += 7 * 60 * 1000 - 1;
      expect(await realManager.reapIdleSessions()).toEqual([]);

      // The scheduled sweep closes it; the registered listener notifies clients
      clock += 1;
      sweep();
      await vi.waitFor(() => expect(broadcastSpy).toHaveBeenCalledWith(
        `chat:${sessionId}`, { type: 'session_closed', reason: 'idle', sessionId }
      ));
      expect(realManager.isSessionActive(sessionId)).toBe(false);
      expect(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionId).status).toBe('closed');
      expect(_broadcastUnsubscribers.has(sessionId)).toBe(false);

      const sent = await request(server)
        .post(`/api/chat/session/${sessionId}/message`)
        .send({ content: 'back again' });

      expect(sent.status).toBe(200);
      expect(realManager.isSessionActive(sessionId)).toBe(true);
      expect(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionId).status).toBe('active');
      expect(_broadcastUnsubscribers.has(sessionId)).toBe(true);
      realManager.stopIdleReaper();
      await realManager.closeAll();
    });

    it.each([0, -1, 'abc', undefined])('createChatSessionManager with idle_timeout_minutes %s starts no reaper', (minutes) => {
      const setIntervalFn = vi.fn(() => ({ unref() {} }));
      const mgr = createChatSessionManager(db, { chat: { idle_timeout_minutes: minutes } }, {
        _deps: { setInterval: setIntervalFn },
      });

      expect(mgr.idleTimeoutMs).toBe(0);
      expect(setIntervalFn).not.toHaveBeenCalled();
    });
  });

  describe('WebSocket broadcast flow', () => {
    /**
     * Helper: creates a session and captures the registered event callbacks
     * so we can invoke them and verify ws.broadcast is called correctly.
     */
    async function setupBroadcastCapture() {
      const callbacks = {};
      mockManager.onDelta.mockImplementation((_sid, cb) => { callbacks.delta = cb; return () => {}; });
      mockManager.onComplete.mockImplementation((_sid, cb) => { callbacks.complete = cb; return () => {}; });
      mockManager.onError.mockImplementation((_sid, cb) => { callbacks.error = cb; return () => {}; });
      mockManager.onStatus.mockImplementation((_sid, cb) => { callbacks.status = cb; return () => {}; });
      mockManager.onToolUse.mockImplementation((_sid, cb) => { callbacks.toolUse = cb; return () => {}; });

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'pi', reviewId: 1, systemPrompt: 'test' });

      expect(res.status).toBe(200);
      broadcastSpy.mockClear();
      return { callbacks, sessionId: res.body.data.id };
    }

    it('should broadcast delta events with correct topic and payload', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.delta({ text: 'Hello world' });

      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      const [topic, payload] = broadcastSpy.mock.calls[0];
      expect(topic).toBe(`chat:${sessionId}`);
      expect(payload).toEqual({
        type: 'delta',
        text: 'Hello world',
        sessionId
      });
    });

    it('should broadcast complete events with messageId', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.complete({ messageId: 42 });

      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      const [topic, payload] = broadcastSpy.mock.calls[0];
      expect(topic).toBe(`chat:${sessionId}`);
      expect(payload).toEqual({
        type: 'complete',
        messageId: 42,
        sessionId
      });
    });

    it('should broadcast error events with message', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.error({ message: 'Something went wrong' });

      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      const [topic, payload] = broadcastSpy.mock.calls[0];
      expect(topic).toBe(`chat:${sessionId}`);
      expect(payload).toEqual({
        type: 'error',
        message: 'Something went wrong',
        sessionId
      });
    });

    it('should broadcast status events with status field', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.status({ status: 'thinking' });

      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      const [topic, payload] = broadcastSpy.mock.calls[0];
      expect(topic).toBe(`chat:${sessionId}`);
      expect(payload).toEqual({
        type: 'status',
        status: 'thinking',
        sessionId
      });
    });

    it('should broadcast tool_use events for non-suppressed tools', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.toolUse({
        toolName: 'Read',
        status: 'start',
        toolCallId: 'tc-1',
        args: { path: '/tmp/file.js' }
      });

      expect(broadcastSpy).toHaveBeenCalledTimes(1);
      const [topic, payload] = broadcastSpy.mock.calls[0];
      expect(topic).toBe(`chat:${sessionId}`);
      expect(payload).toMatchObject({
        type: 'tool_use',
        toolName: 'Read',
        status: 'start',
        sessionId
      });
    });

    it('should broadcast multiple events in sequence on the same topic', async () => {
      const { callbacks, sessionId } = await setupBroadcastCapture();

      callbacks.delta({ text: 'chunk1' });
      callbacks.delta({ text: 'chunk2' });
      callbacks.complete({ messageId: 99 });

      expect(broadcastSpy).toHaveBeenCalledTimes(3);
      // All should target the same topic
      for (const [topic] of broadcastSpy.mock.calls) {
        expect(topic).toBe(`chat:${sessionId}`);
      }
      expect(broadcastSpy.mock.calls[0][1].type).toBe('delta');
      expect(broadcastSpy.mock.calls[1][1].type).toBe('delta');
      expect(broadcastSpy.mock.calls[2][1].type).toBe('complete');
    });
  });

  describe('GET /api/review/:reviewId/chat/sessions (enhanced)', () => {
    it('should return sessions with message_count, isActive, and isResumable', async () => {
      const mockSessions = [
        { id: 1, review_id: 1, provider: 'pi', status: 'active', agent_session_id: '/tmp/s1.json', message_count: 5 },
        { id: 2, review_id: 1, provider: 'pi', status: 'closed', agent_session_id: '/tmp/s2.json', message_count: 3 },
        { id: 3, review_id: 1, provider: 'pi', status: 'closed', agent_session_id: null, message_count: 0 }
      ];
      mockManager.getSessionsWithMessageCount.mockReturnValue(mockSessions);
      mockManager.isSessionActive.mockImplementation((id) => id === 1);

      const res = await request(server)
        .get('/api/review/1/chat/sessions');

      expect(res.status).toBe(200);
      const sessions = res.body.data.sessions;
      expect(sessions).toHaveLength(3);

      // Session 1: active, not resumable
      expect(sessions[0].isActive).toBe(true);
      expect(sessions[0].isResumable).toBe(false);
      expect(sessions[0].message_count).toBe(5);

      // Session 2: not active, resumable (has agent_session_id)
      expect(sessions[1].isActive).toBe(false);
      expect(sessions[1].isResumable).toBe(true);
      expect(sessions[1].message_count).toBe(3);

      // Session 3: not active, not resumable (no agent_session_id)
      expect(sessions[2].isActive).toBe(false);
      expect(sessions[2].isResumable).toBe(false);
      expect(sessions[2].message_count).toBe(0);
    });
  });

  // ── Chat hook integration tests ───────────────────────────────

  describe('chat hooks', () => {
    /**
     * Helper: wait for the non-blocking fireChatHook promise chain to settle.
     * getCachedUser resolves in a microtask when no token is present, so a
     * few setImmediate rounds (each flushing the microtask queue) suffice —
     * no real timer needed.
     */
    async function flushHooks() {
      await new Promise(setImmediate);
      await new Promise(setImmediate);
      await new Promise(setImmediate);
    }

    it('fires chat.started hook on POST /api/chat/session', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);

      await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: 'opus', reviewId: 1, systemPrompt: 'test' });

      await flushHooks();

      expect(hookRunnerModule.fireHooks).toHaveBeenCalledTimes(1);
      const [eventName, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(eventName).toBe('chat.started');
      expect(payload.event).toBe('chat.started');
      expect(payload.sessionId).toBe(1);
      expect(payload.provider).toBe('claude');
      expect(payload.model).toBe('opus');
      expect(payload.reviewId).toBe(1);
      expect(payload.mode).toBe('pr');
      expect(payload.pr).toEqual({ number: null, owner: 'owner', repo: 'repo' });
    });

    it('does not fire chat.started hook when no hooks configured', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => false);

      await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: 'opus', reviewId: 1, systemPrompt: 'test' });

      await flushHooks();

      expect(hookRunnerModule.fireHooks).not.toHaveBeenCalled();
    });

    it('fires chat.resumed hook on explicit POST /api/chat/session/:id/resume', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);

      // Insert a resumable session
      db.prepare(`
        INSERT INTO chat_sessions (id, review_id, provider, model, agent_session_id, status)
        VALUES (1, 1, 'claude', 'sonnet', 'agent-sess-1', 'active')
      `).run();

      // Session must NOT be active in memory for resume to proceed
      mockManager.isSessionActive.mockReturnValue(false);

      await request(server)
        .post('/api/chat/session/1/resume')
        .send();

      await flushHooks();

      expect(hookRunnerModule.fireHooks).toHaveBeenCalledTimes(1);
      const [eventName, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(eventName).toBe('chat.resumed');
      expect(payload.event).toBe('chat.resumed');
      expect(payload.sessionId).toBe(1);
      expect(payload.provider).toBe('claude');
      expect(payload.model).toBe('sonnet');
      expect(payload.mode).toBe('pr');
    });

    it('fires chat.resumed hook on auto-resume in POST /api/chat/session/:id/message', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);

      // Insert a resumable session
      db.prepare(`
        INSERT INTO chat_sessions (id, review_id, provider, model, agent_session_id, status)
        VALUES (1, 1, 'antigravity', 'pro', 'agent-sess-2', 'active')
      `).run();

      // Session is NOT active in memory → triggers auto-resume path
      mockManager.isSessionActive.mockReturnValue(false);

      await request(server)
        .post('/api/chat/session/1/message')
        .send({ content: 'hello' });

      await flushHooks();

      expect(hookRunnerModule.fireHooks).toHaveBeenCalledTimes(1);
      const [eventName, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(eventName).toBe('chat.resumed');
      expect(payload.event).toBe('chat.resumed');
      expect(payload.sessionId).toBe(1);
      expect(payload.provider).toBe('antigravity');
      expect(payload.model).toBe('pro');
    });

    it('fires chat.started with local context for local reviews', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);

      // Insert a local review
      db.prepare(`
        INSERT INTO reviews (id, repository, status, review_type, local_path, local_head_branch, local_head_sha)
        VALUES (2, 'my/repo', 'draft', 'local', '/tmp/code', 'feat-x', 'abc123')
      `).run();

      await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: 'opus', reviewId: 2, systemPrompt: 'test' });

      await flushHooks();

      expect(hookRunnerModule.fireHooks).toHaveBeenCalledTimes(1);
      const [, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(payload.mode).toBe('local');
      expect(payload.local).toEqual({ path: '/tmp/code', branch: 'feat-x', headSha: 'abc123' });
      expect(payload).not.toHaveProperty('pr');
    });

    it('includes cli_model resolved by the session manager', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);
      mockManager.createSession.mockResolvedValue({
        id: 1, status: 'active', model: 'opus-5.5-high', cliModel: 'claude-opus-5-5',
      });

      await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: 'opus-5.5-high', reviewId: 1, systemPrompt: 'test' });

      await flushHooks();

      const [, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(payload.model).toBe('opus-5.5-high');
      expect(payload.cli_model).toBe('claude-opus-5-5');
    });

    it('reports the canonical catalog id when the model was named by alias', async () => {
      // End to end through the REAL session manager: the alias is canonicalised at
      // INSERT time, so the stored row, the API response and the hook payload agree.
      hookRunnerModule.hasHooks.mockImplementation(() => true);
      const model = getProviderClass('claude').getModels().find(m => m.aliases?.length > 0);
      expect(model).toBeDefined();
      app.chatSessionManager = new ChatSessionManager(db);

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: model.aliases[0], reviewId: 1, systemPrompt: 'test' });
      expect(res.status).toBe(200);

      await flushHooks();

      const [eventName, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(eventName).toBe('chat.started');
      expect(payload.model).toBe(model.id);
      expect(payload.cli_model).toBe(model.cli_model);

      const row = db.prepare('SELECT model FROM chat_sessions WHERE id = ?').get(res.body.data.id);
      expect(row.model).toBe(model.id);
    });

    it('reports cli_model: null when the provider default was used', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);
      mockManager.createSession.mockResolvedValue({
        id: 1, status: 'active', model: null, cliModel: null,
      });

      await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', reviewId: 1, systemPrompt: 'test' });

      await flushHooks();

      const [, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(payload).toHaveProperty('model', null);
      expect(payload).toHaveProperty('cli_model', null);
    });

    it('includes cli_model on chat.resumed', async () => {
      hookRunnerModule.hasHooks.mockImplementation(() => true);
      db.prepare(`
        INSERT INTO chat_sessions (id, review_id, provider, model, agent_session_id, status)
        VALUES (1, 1, 'codex', 'gpt-6.2-astra-high', 'thread-1', 'active')
      `).run();
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.resumeSession.mockResolvedValue({
        id: 1, status: 'active', model: 'gpt-6.2-astra-high', cliModel: 'gpt-6.2-astra',
      });

      await request(server).post('/api/chat/session/1/resume').send();

      await flushHooks();

      const [eventName, payload] = hookRunnerModule.fireHooks.mock.calls[0];
      expect(eventName).toBe('chat.resumed');
      expect(payload.model).toBe('gpt-6.2-astra-high');
      expect(payload.cli_model).toBe('gpt-6.2-astra');
    });
  });

  // The client pins a tab to whatever model the server actually chose. A "Provider
  // default" pick that config resolved to a concrete id must come back in the response,
  // not stay null until the next reload.
  describe('canonical model in chat session responses', () => {
    it('returns the canonical model on create when the request named an alias', async () => {
      const model = getProviderClass('claude').getModels().find(m => m.aliases?.length > 0);
      app.chatSessionManager = new ChatSessionManager(db);

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', model: model.aliases[0], reviewId: 1, systemPrompt: 'test' });

      expect(res.status).toBe(200);
      expect(res.body.data.model).toBe(model.id);
    });

    it('returns model: null on create when no model was requested or configured', async () => {
      mockManager.createSession.mockResolvedValue({ id: 1, status: 'active', model: null, cliModel: null });

      const res = await request(server)
        .post('/api/chat/session')
        .send({ provider: 'claude', reviewId: 1, systemPrompt: 'test' });

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveProperty('model', null);
    });

    it('returns the canonical model on resume', async () => {
      db.prepare(`
        INSERT INTO chat_sessions (id, review_id, provider, model, agent_session_id, status)
        VALUES (1, 1, 'codex', 'gpt-6.2-astra-high', 'thread-1', 'closed')
      `).run();
      mockManager.isSessionActive.mockReturnValue(false);
      mockManager.getSession.mockReturnValue({
        id: 1, review_id: 1, provider: 'codex', model: 'gpt-6.2-astra-high',
        agent_session_id: 'thread-1', status: 'closed',
      });
      mockManager.resumeSession.mockResolvedValue({
        id: 1, status: 'active', model: 'gpt-6.2-astra-high', cliModel: 'gpt-6.2-astra',
      });

      const res = await request(server).post('/api/chat/session/1/resume').send();

      expect(res.status).toBe(200);
      expect(res.body.data.model).toBe('gpt-6.2-astra-high');
    });

    it('returns the canonical model when resume short-circuits on an active session', async () => {
      const model = getProviderClass('claude').getModels().find(m => m.aliases?.length > 0);
      mockManager.isSessionActive.mockReturnValue(true);
      mockManager.getSession.mockReturnValue({
        id: 1, review_id: 1, provider: 'claude', model: model.aliases[0], status: 'active',
      });

      const res = await request(server).post('/api/chat/session/1/resume').send();

      expect(res.status).toBe(200);
      expect(res.body.data.model).toBe(model.id);
    });

    it('canonicalises the model on every row of the sessions list', async () => {
      const model = getProviderClass('claude').getModels().find(m => m.aliases?.length > 0);
      mockManager.getSessionsWithMessageCount.mockReturnValue([
        // Pre-canonicalisation row, as an older build would have written it.
        { id: 1, review_id: 1, provider: 'claude', model: model.aliases[0], status: 'closed', agent_session_id: null },
        { id: 2, review_id: 1, provider: 'claude', model: null, status: 'closed', agent_session_id: null },
        { id: 3, review_id: 1, provider: 'claude', model: 'raw-cli-string', status: 'closed', agent_session_id: null },
      ]);
      mockManager.isSessionActive.mockReturnValue(false);

      const res = await request(server).get('/api/review/1/chat/sessions');

      expect(res.status).toBe(200);
      const [a, b, c] = res.body.data.sessions;
      expect(a.model).toBe(model.id);
      expect(b.model).toBeNull();
      expect(c.model).toBe('raw-cli-string');
    });
  });

  // ── GET /api/chat/providers ───────────────────────────────────

  describe('GET /api/chat/providers', () => {
    afterEach(() => {
      clearChatConfigOverrides();
      clearChatAvailabilityCache();
    });

    it('returns every chat provider with its model catalog', async () => {
      const res = await request(server).get('/api/chat/providers');

      expect(res.status).toBe(200);
      const providers = res.body.data.providers;
      expect(Array.isArray(providers)).toBe(true);

      const claude = providers.find(p => p.id === 'claude');
      expect(Object.keys(claude).sort()).toEqual(
        ['available', 'configuredModel', 'hasCatalog', 'id', 'models', 'name', 'type']
      );
      expect(claude.name).toBe('Claude (NDJSON)');
      expect(claude.type).toBe('claude');
      expect(claude.hasCatalog).toBe(true);
      expect(claude.configuredModel).toBeNull();
      expect(typeof claude.available).toBe('boolean');
      expect(claude.models.map(m => m.id)).toEqual(
        getProviderClass('claude').getModels().map(m => m.id)
      );
    });

    it('never leaks CLI-facing model fields', async () => {
      const res = await request(server).get('/api/chat/providers');

      const allModels = res.body.data.providers.flatMap(p => p.models);
      expect(allModels.length).toBeGreaterThan(0);
      for (const model of allModels) {
        expect(Object.keys(model).sort()).toEqual(CATALOG_FIELDS);
        for (const banned of CLI_FIELDS) {
          expect(model).not.toHaveProperty(banned);
        }
      }
      // Belt and braces: no CLI field name anywhere in the serialized payload.
      expect(JSON.stringify(res.body)).not.toContain('cli_model');
      expect(JSON.stringify(res.body)).not.toContain('extra_args');
    });

    it('maps an ACP chat provider onto its models_from catalog', async () => {
      const res = await request(server).get('/api/chat/providers');

      const cursor = res.body.data.providers.find(p => p.id === 'cursor-acp');
      expect(cursor.type).toBe('acp');
      expect(cursor.hasCatalog).toBe(true);
      expect(cursor.models.map(m => m.id)).toEqual(
        getProviderClass('cursor-agent').getModels().map(m => m.id)
      );
    });

    it('maps antigravity-acp onto the antigravity catalog', async () => {
      const res = await request(server).get('/api/chat/providers');

      const antigravity = res.body.data.providers.find(p => p.id === 'antigravity-acp');
      expect(antigravity.name).toBe('Antigravity (ACP)');
      expect(antigravity.type).toBe('acp');
      expect(antigravity.hasCatalog).toBe(true);
      expect(antigravity.models.map(m => m.id)).toEqual(
        getProviderClass('antigravity').getModels().map(m => m.id)
      );
      for (const model of antigravity.models) {
        expect(model).not.toHaveProperty('cliName');
      }
    });

    it('reports hasCatalog: false with an empty list for a provider with no catalog', async () => {
      applyChatConfigOverrides({ mystery: { type: 'acp', command: 'mystery-agent' } });

      const res = await request(server).get('/api/chat/providers');

      const mystery = res.body.data.providers.find(p => p.id === 'mystery');
      expect(mystery.hasCatalog).toBe(false);
      expect(mystery.models).toEqual([]);
      expect(mystery.configuredModel).toBeNull();
    });

    it('reports hasCatalog: false when the mapped review provider ships no models', async () => {
      // opencode-acp maps to a registered review provider with an empty catalog: the
      // mapping resolves, but there is nothing for the picker to list.
      expect(getProviderClass('opencode').getModels()).toEqual([]);

      const res = await request(server).get('/api/chat/providers');

      const opencode = res.body.data.providers.find(p => p.id === 'opencode-acp');
      expect(opencode.models).toEqual([]);
      expect(opencode.hasCatalog).toBe(false);
    });

    it('surfaces the configured model resolved to its canonical id', async () => {
      const model = getProviderClass('claude').getModels()[0];
      applyChatConfigOverrides({ claude: { model: model.id } });

      const res = await request(server).get('/api/chat/providers');

      const claude = res.body.data.providers.find(p => p.id === 'claude');
      expect(claude.configuredModel).toBe(model.id);
    });

    it('surfaces a raw configured model string verbatim', async () => {
      applyChatConfigOverrides({ claude: { model: 'claude-sonnet-4-6' } });

      const res = await request(server).get('/api/chat/providers');

      const claude = res.body.data.providers.find(p => p.id === 'claude');
      expect(claude.configuredModel).toBe('claude-sonnet-4-6');
      expect(claude.models.map(m => m.id)).not.toContain('claude-sonnet-4-6');
    });

    it('reflects cached availability', async () => {
      // Deterministic fake spawn: every probe exits 0, so nothing touches the OS.
      const fakeSpawn = () => {
        const proc = new EventEmitter();
        setImmediate(() => proc.emit('close', 0, null));
        return proc;
      };
      await checkAllChatProviders({ spawn: fakeSpawn });

      const res = await request(server).get('/api/chat/providers');

      const claude = res.body.data.providers.find(p => p.id === 'claude');
      expect(claude.available).toBe(true);
    });
  });
});
