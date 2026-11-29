// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Comment rows stored under a non-canonical path (`./src/a.js`, `/src/a.js`)
 * are read under the repository-relative path (#647, PR #656 review F-A).
 *
 * The comment route and auto-context normalize a path when a comment is
 * created, and the browser normalizes context-file rows when it reads them.
 * No migration rewrites the rows stored before that: user comments posted as
 * `./src/a.js` by an agent, and AI suggestions, which keep the path the model
 * wrote. Read raw, such a comment named no file of the diff pane (its context
 * copy had become `src/a.js`) and was submitted file-level under a path
 * GitHub does not know. Every test here inserts the raw row directly.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { execFileSync } from 'node:child_process';

const express = require('express');
const { createTestDatabase, closeTestDatabase, seedTestReview } = require('../utils/schema');
const { listenOnLoopback, closeServer } = require('../utils/loopback-server');
const { CommentRepository, canonicalCommentRow } = require('../../src/database');
const { GitHubClient } = require('../../src/github/client');
const { GitWorktreeManager } = require('../../src/git/worktree');
const { buildReviewComments } = require('../../src/utils/diff-annotator');
const { loadHeadlessSuggestions, buildHeadlessJson } = require('../../src/main.js');
const reviewsRoutes = require('../../src/routes/reviews');
const prRoutes = require('../../src/routes/pr');
const chatRoutes = require('../../src/routes/chat');
const mcpRoutes = require('../../src/routes/mcp');
const contextFilesRoutes = require('../../src/routes/context-files');
const { GIT_DIFF_FLAGS_ARRAY, GIT_PATH_CONFIG_ARRAY } = require('../../src/git/diff-flags');

// src/a.js changes line 2; lines 1-4 of the new side are in its one hunk.
const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,3 +1,4 @@',
  ' line1',
  '+added',
  ' line2',
  ' line3',
  ''
].join('\n');

const RUN_ID = 'run-canonical';

function insertUserComment(db, reviewId, file, extra = {}) {
  const row = { line_start: 2, line_end: 2, side: 'RIGHT', body: 'a comment', is_file_level: 0, ...extra };
  return Number(db.prepare(`INSERT INTO comments
    (review_id, source, author, file, line_start, line_end, side, body, status, is_file_level)
    VALUES (?, 'user', 'Current User', ?, ?, ?, ?, ?, 'active', ?)`)
    .run(reviewId, file, row.line_start, row.line_end, row.side, row.body, row.is_file_level).lastInsertRowid);
}

function insertSuggestion(db, reviewId, file, extra = {}) {
  const row = { line_start: 2, line_end: 2, title: 'a finding', status: 'active', ...extra };
  return Number(db.prepare(`INSERT INTO comments
    (review_id, source, author, ai_run_id, ai_level, file, line_start, line_end, side, type, title, body, status, is_file_level)
    VALUES (?, 'ai', 'AI Assistant', ?, NULL, ?, ?, ?, 'RIGHT', 'bug', ?, 'suggestion body', ?, 0)`)
    .run(reviewId, RUN_ID, file, row.line_start, row.line_end, row.title, row.status).lastInsertRowid);
}

function seedLocalReview(db) {
  return Number(db.prepare(`INSERT INTO reviews (repository, status, review_type, local_path, local_head_sha)
    VALUES ('owner/local-repo', 'draft', 'local', '/unused/local-path', 'abc123')`).run().lastInsertRowid);
}

function seedCompletedRun(db, reviewId) {
  db.prepare(`INSERT INTO analysis_runs (id, review_id, provider, model, status, diff, head_sha, completed_at)
    VALUES (?, ?, 'claude', 'opus', 'completed', ?, 'def456', CURRENT_TIMESTAMP)`).run(RUN_ID, reviewId, DIFF);
}

function storedFile(db, id) {
  return db.prepare('SELECT file FROM comments WHERE id = ?').get(id).file;
}

describe('canonicalCommentRow', () => {
  it('returns the row with its file under the repository-relative path', () => {
    expect(canonicalCommentRow({ id: 1, file: './src/a.js' })).toEqual({ id: 1, file: 'src/a.js' });
    expect(canonicalCommentRow({ id: 1, file: '/src/a.js' })).toEqual({ id: 1, file: 'src/a.js' });
    expect(canonicalCommentRow({ id: 1, file: './/src//a.js' })).toEqual({ id: 1, file: 'src/a.js' });
  });

  it('returns a canonical row itself, and leaves rows without a usable path alone', () => {
    const row = { id: 1, file: 'src/a.js' };
    expect(canonicalCommentRow(row)).toBe(row);
    expect(canonicalCommentRow(null)).toBe(null);
    expect(canonicalCommentRow(undefined)).toBe(undefined);
    const noFile = { id: 2, file: null };
    expect(canonicalCommentRow(noFile)).toBe(noFile);
    // A path that is nothing once normalized keeps what was stored.
    const dotOnly = { id: 3, file: './' };
    expect(canonicalCommentRow(dotOnly)).toBe(dotOnly);
  });

  it('does not change the row it was given', () => {
    const row = { id: 1, file: './src/a.js' };
    canonicalCommentRow(row);
    expect(row.file).toBe('./src/a.js');
  });
});

describe('comment rows stored under a non-canonical path are read canonical (#647)', () => {
  let db;
  let server;
  let prReviewId;
  let localReviewId;

  beforeEach(async () => {
    db = createTestDatabase();
    prReviewId = seedTestReview(db);
    localReviewId = seedLocalReview(db);
    db.prepare('INSERT INTO pr_metadata (pr_number, repository, title, pr_data) VALUES (1, ?, ?, ?)')
      .run('test/repo', 'Test PR', JSON.stringify({ node_id: 'PR_node', head_sha: 'def456', base_sha: 'abc123', diff: DIFF }));
    vi.spyOn(GitWorktreeManager.prototype, 'getWorktreePath').mockResolvedValue('/unused/mock-worktree');
    vi.spyOn(GitWorktreeManager.prototype, 'generateUnifiedDiff').mockResolvedValue(DIFF);
    vi.spyOn(GitHubClient.prototype, 'getPendingReviewForUser').mockResolvedValue(null);
    vi.spyOn(GitHubClient.prototype, 'getAuthenticatedUser').mockResolvedValue({ login: 'tester' });
    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('githubToken', 'fake-token');
    app.set('config', {});
    app.use('/', reviewsRoutes);
    app.use('/', prRoutes);
    app.use('/', chatRoutes);
    app.use('/', mcpRoutes);
    server = await listenOnLoopback(app);
  });

  afterEach(async () => {
    await closeServer(server);
    closeTestDatabase(db);
    vi.restoreAllMocks();
  });

  describe.each([
    ['PR mode', () => prReviewId],
    ['Local mode', () => localReviewId]
  ])('%s', (_mode, reviewIdOf) => {
    it('GET comments lists ./ and / rows under the repository-relative path', async () => {
      const reviewId = reviewIdOf();
      insertUserComment(db, reviewId, './src/a.js');
      insertUserComment(db, reviewId, '/src/b.js', { is_file_level: 1, line_start: null, line_end: null });
      const response = await request(server).get(`/api/reviews/${reviewId}/comments`);
      expect(response.status).toBe(200);
      expect(response.body.comments.map(c => c.file).sort()).toEqual(['src/a.js', 'src/b.js']);
    });

    it('GET one comment answers under the repository-relative path', async () => {
      const reviewId = reviewIdOf();
      const id = insertUserComment(db, reviewId, './src/a.js');
      const response = await request(server).get(`/api/reviews/${reviewId}/comments/${id}`);
      expect(response.status).toBe(200);
      expect(response.body.file).toBe('src/a.js');
    });

    it('a ./ row is still edited, dismissed and restored by id', async () => {
      const reviewId = reviewIdOf();
      const id = insertUserComment(db, reviewId, './src/a.js');
      expect((await request(server).put(`/api/reviews/${reviewId}/comments/${id}`).send({ body: 'edited' })).status).toBe(200);
      expect((await request(server).delete(`/api/reviews/${reviewId}/comments/${id}`)).status).toBe(200);
      const restored = await request(server).put(`/api/reviews/${reviewId}/comments/${id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.comment.file).toBe('src/a.js');
      expect(restored.body.comment.body).toBe('edited');
      // Reads are canonical; the stored column is not rewritten.
      expect(storedFile(db, id)).toBe('./src/a.js');
    });

    it('GET suggestions lists a ./ suggestion under the repository-relative path', async () => {
      const reviewId = reviewIdOf();
      insertSuggestion(db, reviewId, './src/a.js');
      insertSuggestion(db, reviewId, '/src/b.js');
      const response = await request(server).get(`/api/reviews/${reviewId}/suggestions?runId=${RUN_ID}`);
      expect(response.status).toBe(200);
      expect(response.body.suggestions.map(s => s.file).sort()).toEqual(['src/a.js', 'src/b.js']);
    });

    it('adopting a ./ suggestion stores the comment under the repository-relative path', async () => {
      const reviewId = reviewIdOf();
      const id = insertSuggestion(db, reviewId, './src/a.js');
      const response = await request(server).post(`/api/reviews/${reviewId}/suggestions/${id}/adopt`).send({});
      expect(response.status).toBe(200);
      const adopted = db.prepare("SELECT id, file FROM comments WHERE parent_id = ? AND source = 'user'").get(id);
      expect(adopted.file).toBe('src/a.js');
    });

    it('adopting a / suggestion with edits stores the comment under the repository-relative path', async () => {
      const reviewId = reviewIdOf();
      const id = insertSuggestion(db, reviewId, '/src/a.js');
      const response = await request(server).post(`/api/reviews/${reviewId}/suggestions/${id}/edit`)
        .send({ action: 'adopt_edited', editedText: 'edited text' });
      expect(response.status).toBe(200);
      const adopted = db.prepare("SELECT file FROM comments WHERE parent_id = ? AND source = 'user'").get(id);
      expect(adopted.file).toBe('src/a.js');
    });

    it('the chat analysis context names a ./ suggestion by its repository-relative path', async () => {
      const reviewId = reviewIdOf();
      insertSuggestion(db, reviewId, './src/a.js');
      const response = await request(server).get(`/api/chat/analysis-context/${RUN_ID}?reviewId=${reviewId}`);
      expect(response.status).toBe(200);
      expect(response.body.data.text).toContain('src/a.js');
      expect(response.body.data.text).not.toContain('./src/a.js');
    });
  });

  describe('CommentRepository', () => {
    it('getUserComments and getComment read ./ and / rows canonical', async () => {
      const repo = new CommentRepository(db);
      const a = insertUserComment(db, prReviewId, './src/a.js');
      insertUserComment(db, prReviewId, '/src/b.js');
      expect((await repo.getUserComments(prReviewId)).map(c => c.file).sort()).toEqual(['src/a.js', 'src/b.js']);
      expect((await repo.getComment(a)).file).toBe('src/a.js');
      expect((await repo.getComment(a, 'user')).file).toBe('src/a.js');
    });

    it('getFinalSuggestionsByRunId reads canonical, and its file filter finds a row stored under ./', async () => {
      const repo = new CommentRepository(db);
      insertSuggestion(db, prReviewId, './src/a.js');
      insertSuggestion(db, prReviewId, '/src/b.js');
      insertSuggestion(db, prReviewId, 'src/c.js');
      expect((await repo.getFinalSuggestionsByRunId(RUN_ID)).map(s => s.file).sort())
        .toEqual(['src/a.js', 'src/b.js', 'src/c.js']);
      for (const asked of ['src/a.js', './src/a.js', '/src/a.js']) {
        const rows = await repo.getFinalSuggestionsByRunId(RUN_ID, { file: asked });
        expect(rows.map(s => s.file), asked).toEqual(['src/a.js']);
      }
      expect((await repo.getFinalSuggestionsByRunId(RUN_ID, { file: './src/c.js' })).map(s => s.file)).toEqual(['src/c.js']);
    });
  });

  describe('submit to GitHub', () => {
    it('the web submit posts a ./ comment inline on its line, and a / file-level comment, under the repository-relative path', async () => {
      insertUserComment(db, prReviewId, './src/a.js');
      insertUserComment(db, prReviewId, '/src/a.js', { is_file_level: 1, line_start: null, line_end: null, body: 'whole file' });
      const submit = vi.spyOn(GitHubClient.prototype, 'createReviewGraphQL')
        .mockResolvedValue({ id: 'R1', databaseId: 1, comments_count: 2, postedComments: [] });
      const response = await request(server).post('/api/pr/test/repo/1/submit-review').send({ event: 'COMMENT', body: 'summary' });
      expect(response.status).toBe(200);
      const sent = submit.mock.calls[0][3];
      expect(sent).toHaveLength(2);
      const inline = sent.find(c => !c.isFileLevel);
      const fileLevel = sent.find(c => c.isFileLevel);
      expect(inline).toMatchObject({ path: 'src/a.js', line: 2, side: 'RIGHT' });
      expect(fileLevel).toMatchObject({ path: 'src/a.js', body: 'whole file' });
    });

    it('headless --ai-draft reads ./ suggestions canonical, so they map onto the diff inline', async () => {
      insertSuggestion(db, prReviewId, './src/a.js');
      const rows = await loadHeadlessSuggestions(db, prReviewId);
      expect(rows.map(r => r.file)).toEqual(['src/a.js']);
      const [comment] = buildReviewComments(rows, DIFF);
      expect(comment).toMatchObject({ path: 'src/a.js', line: 2, isFileLevel: false });
    });

    it('the headless JSON document names ./ suggestions by the repository-relative path', async () => {
      seedCompletedRun(db, prReviewId);
      insertSuggestion(db, prReviewId, './src/a.js');
      const doc = await buildHeadlessJson(db, RUN_ID, 'pr');
      expect(doc.suggestions.map(s => s.file)).toEqual(['src/a.js']);
    });
  });

  it('the share payload names ./ suggestions by the repository-relative path', async () => {
    seedCompletedRun(db, prReviewId);
    insertSuggestion(db, prReviewId, './src/a.js');
    const response = await request(server).get('/api/pr/test/repo/1/share');
    expect(response.status).toBe(200);
    expect(response.body.suggestions.map(s => s.file)).toEqual(['src/a.js']);
  });

  describe('MCP', () => {
    function mcpCall(name, args) {
      return request(server)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    }
    function toolResult(res) {
      const line = res.text.split('\n').find(l => l.startsWith('data: '));
      return JSON.parse(JSON.parse(line.slice(6)).result.content[0].text);
    }

    it('get_user_comments groups a ./ row under the repository-relative path, and its file filter finds it either way', async () => {
      insertUserComment(db, prReviewId, './src/a.js');
      const all = toolResult(await mcpCall('get_user_comments', { repo: 'test/repo', prNumber: 1 }));
      expect(Object.keys(all.comments)).toEqual(['src/a.js']);
      for (const file of ['src/a.js', './src/a.js']) {
        const filtered = toolResult(await mcpCall('get_user_comments', { repo: 'test/repo', prNumber: 1, file }));
        expect(Object.keys(filtered.comments), file).toEqual(['src/a.js']);
      }
    });

    it('get_ai_suggestions names a ./ suggestion by the repository-relative path, and its file filter finds it either way', async () => {
      seedCompletedRun(db, prReviewId);
      insertSuggestion(db, prReviewId, './src/a.js');
      for (const file of [undefined, 'src/a.js', './src/a.js']) {
        const args = { repo: 'test/repo', prNumber: 1, runId: RUN_ID, ...(file ? { file } : {}) };
        const result = toolResult(await mcpCall('get_ai_suggestions', args));
        expect(result.suggestions.map(s => s.file), String(file)).toEqual(['src/a.js']);
      }
    });
  });
});

// PR #656 review, fix round 2 (M1): a path that names a stored row loses only
// a leading `./` or `/` and doubled slashes, never whitespace. git allows a
// file named `sp.js ` next to `sp.js`; trimmed, a comment on the first was
// read, stored and submitted as the second.
describe('a file name with edge whitespace stays apart from the trimmed name (M1)', () => {
  const NAMES = ['sp.js ', ' sp.js', '\tsp.js', 'sp.js\n'];
  let dir;
  let repo;
  let wsDiff;
  let db;
  let server;
  let prReviewId;
  let localReviewId;

  beforeAll(() => {
    // A working tree where `sp.js ` (trailing space) changes line 10 and
    // `sp.js` does not change. No real HOME or global/system git config.
    dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'pair-review-ws-name-'));
    repo = nodePath.join(dir, 'repo');
    fs.mkdirSync(repo);
    const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nodePath.join(dir, 'no-global'), GIT_CONFIG_SYSTEM: nodePath.join(dir, 'no-system') };
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' });
    const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(nodePath.join(repo, 'sp.js'), `${lines.join('\n')}\n`);
    fs.writeFileSync(nodePath.join(repo, 'sp.js '), `${lines.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    fs.writeFileSync(nodePath.join(repo, 'sp.js '), `${lines.map((l, i) => (i === 9 ? 'changed' : l)).join('\n')}\n`);
    wsDiff = git(...GIT_PATH_CONFIG_ARRAY, 'diff', '--unified=3', ...GIT_DIFF_FLAGS_ARRAY);
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = createTestDatabase();
    prReviewId = seedTestReview(db);
    localReviewId = Number(db.prepare(`INSERT INTO reviews (repository, status, review_type, local_path, local_head_sha)
      VALUES ('owner/local-repo', 'draft', 'local', ?, 'abc123')`).run(repo).lastInsertRowid);
    db.prepare('INSERT INTO pr_metadata (pr_number, repository, title, pr_data) VALUES (1, ?, ?, ?)')
      .run('test/repo', 'Test PR', JSON.stringify({ node_id: 'PR_node', head_sha: 'def456', base_sha: 'abc123', diff: wsDiff }));
    vi.spyOn(GitWorktreeManager.prototype, 'getWorktreePath').mockResolvedValue('/unused/mock-worktree');
    vi.spyOn(GitWorktreeManager.prototype, 'generateUnifiedDiff').mockResolvedValue(wsDiff);
    vi.spyOn(GitHubClient.prototype, 'getPendingReviewForUser').mockResolvedValue(null);
    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('githubToken', 'fake-token');
    app.set('config', {});
    app.use('/', reviewsRoutes);
    app.use('/', prRoutes);
    app.use('/', mcpRoutes);
    app.use('/', contextFilesRoutes);
    server = await listenOnLoopback(app);
  });

  afterEach(async () => {
    await closeServer(server);
    closeTestDatabase(db);
    vi.restoreAllMocks();
  });

  it('the diff names the file with its space (the premise)', () => {
    expect(wsDiff).toContain('+++ b/sp.js ');
    expect(buildReviewComments([{ file: 'sp.js ', line_start: 10, line_end: 10, side: 'RIGHT', body: 'b', is_file_level: 0 }], wsDiff)[0])
      .toMatchObject({ path: 'sp.js ', line: 10, isFileLevel: false });
  });

  it('canonicalCommentRow keeps every edge-whitespace name apart from `sp.js`', () => {
    for (const name of NAMES) expect(canonicalCommentRow({ file: name }).file, JSON.stringify(name)).toBe(name);
    expect(canonicalCommentRow({ file: './sp.js ' }).file).toBe('sp.js ');
  });

  describe.each([
    ['PR mode', () => prReviewId],
    ['Local mode', () => localReviewId]
  ])('%s', (_mode, reviewIdOf) => {
    it('GET comments reads a raw `sp.js ` row and a `sp.js` row as two files', async () => {
      const reviewId = reviewIdOf();
      insertUserComment(db, reviewId, 'sp.js ', { line_start: 10, line_end: 10 });
      insertUserComment(db, reviewId, 'sp.js', { line_start: 3, line_end: 3 });
      const response = await request(server).get(`/api/reviews/${reviewId}/comments`);
      expect(response.body.comments.map(c => c.file).sort()).toEqual(['sp.js', 'sp.js ']);
    });

    it('a comment created for each edge-whitespace name is stored under that name', async () => {
      const reviewId = reviewIdOf();
      for (const name of NAMES) {
        const response = await request(server).post(`/api/reviews/${reviewId}/comments`)
          .send({ file: name, line_start: 10, line_end: 10, side: 'RIGHT', body: `on ${JSON.stringify(name)}` });
        expect(response.status, JSON.stringify(name)).toBe(200);
        expect(storedFile(db, response.body.commentId), JSON.stringify(name)).toBe(name);
      }
      // A leading `./` still goes, the space stays.
      const dotted = await request(server).post(`/api/reviews/${reviewId}/comments`)
        .send({ file: './sp.js ', line_start: 10, line_end: 10, side: 'RIGHT', body: 'dotted' });
      expect(storedFile(db, dotted.body.commentId)).toBe('sp.js ');
    });

    it('a comment on the changed `sp.js ` adds no context row (no `sp.js` copy)', async () => {
      const reviewId = reviewIdOf();
      await request(server).post(`/api/reviews/${reviewId}/comments`)
        .send({ file: 'sp.js ', line_start: 10, line_end: 10, side: 'RIGHT', body: 'on the changed file' });
      // The sentinel: auto-context runs after the answer, request by request;
      // once the sentinel's row is there, the first comment's work is done.
      await request(server).post(`/api/reviews/${reviewId}/comments`)
        .send({ file: 'zz-sentinel.js', line_start: 3, line_end: 3, side: 'RIGHT', body: 'sentinel' });
      await vi.waitFor(() => {
        const rows = db.prepare('SELECT file FROM context_files WHERE review_id = ? ORDER BY file').all(reviewId).map(r => r.file);
        expect(rows).toContain('zz-sentinel.js');
      });
      const rows = db.prepare('SELECT file FROM context_files WHERE review_id = ? ORDER BY file').all(reviewId).map(r => r.file);
      expect(rows).toEqual(['zz-sentinel.js']);
    });

    it('adopting a suggestion on `sp.js ` stores the comment on `sp.js `', async () => {
      const reviewId = reviewIdOf();
      const id = insertSuggestion(db, reviewId, 'sp.js ', { line_start: 10, line_end: 10 });
      expect((await request(server).post(`/api/reviews/${reviewId}/suggestions/${id}/adopt`).send({})).status).toBe(200);
      expect(db.prepare("SELECT file FROM comments WHERE parent_id = ? AND source = 'user'").get(id).file).toBe('sp.js ');
    });
  });

  it('the web submit posts a `sp.js ` comment inline on `sp.js `, not file-level on `sp.js`', async () => {
    insertUserComment(db, prReviewId, 'sp.js ', { line_start: 10, line_end: 10 });
    const submit = vi.spyOn(GitHubClient.prototype, 'createReviewGraphQL')
      .mockResolvedValue({ id: 'R1', databaseId: 1, comments_count: 1, postedComments: [] });
    const response = await request(server).post('/api/pr/test/repo/1/submit-review').send({ event: 'COMMENT', body: 'summary' });
    expect(response.status).toBe(200);
    expect(submit.mock.calls[0][3]).toEqual([expect.objectContaining({ path: 'sp.js ', line: 10, side: 'RIGHT', isFileLevel: false })]);
  });

  it('headless --ai-draft maps a `sp.js ` finding inline on `sp.js `', async () => {
    insertSuggestion(db, prReviewId, 'sp.js ', { line_start: 10, line_end: 10 });
    const rows = await loadHeadlessSuggestions(db, prReviewId);
    expect(buildReviewComments(rows, wsDiff)[0]).toMatchObject({ path: 'sp.js ', line: 10, isFileLevel: false });
  });

  it('file filters tell `sp.js ` from `sp.js` (repository and MCP)', async () => {
    insertSuggestion(db, prReviewId, 'sp.js ', { line_start: 10, line_end: 10, title: 'spaced' });
    insertSuggestion(db, prReviewId, 'sp.js', { line_start: 3, line_end: 3, title: 'plain' });
    const repo = new CommentRepository(db);
    expect((await repo.getFinalSuggestionsByRunId(RUN_ID, { file: 'sp.js ' })).map(s => s.title)).toEqual(['spaced']);
    expect((await repo.getFinalSuggestionsByRunId(RUN_ID, { file: 'sp.js' })).map(s => s.title)).toEqual(['plain']);
    insertUserComment(db, prReviewId, 'sp.js ', { line_start: 10, line_end: 10 });
    insertUserComment(db, prReviewId, 'sp.js', { line_start: 3, line_end: 3 });
    const res = await request(server).post('/mcp').set('Content-Type', 'application/json')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_user_comments', arguments: { repo: 'test/repo', prNumber: 1, file: 'sp.js ' } } });
    const line = res.text.split('\n').find(l => l.startsWith('data: '));
    expect(Object.keys(JSON.parse(JSON.parse(line.slice(6)).result.content[0].text).comments)).toEqual(['sp.js ']);
  });

  // Fix round 3 (R2-N4 checked): a whitespace-only path. The comment route
  // stores it as given (as on main); the context-files route refuses it
  // with 400 before any normalization (as on main and on e61c0067).
  it('a whitespace-only path: the comment route stores it, the context-files route refuses it', async () => {
    const comment = await request(server).post(`/api/reviews/${localReviewId}/comments`)
      .send({ file: '   ', line_start: 1, line_end: 1, side: 'RIGHT', body: 'blank name' });
    expect(comment.status).toBe(200);
    expect(storedFile(db, comment.body.commentId)).toBe('   ');
    // Auto-context runs after the answer and adds a row for it (as on main);
    // waited for, so it does not outlive the test's database.
    await vi.waitFor(() => {
      expect(db.prepare('SELECT file FROM context_files WHERE review_id = ?').all(localReviewId).map(r => r.file)).toEqual(['   ']);
    });
    const context = await request(server).post(`/api/reviews/${localReviewId}/context-files`)
      .send({ file: '   ', line_start: 1, line_end: 5 });
    expect(context.status).toBe(400);
    expect(context.body.error).toContain('file is required');
  });

  it('the context-files route refuses the changed `sp.js ` and stores the unchanged `sp.js` as itself (Local mode)', async () => {
    const refused = await request(server).post(`/api/reviews/${localReviewId}/context-files`)
      .send({ file: 'sp.js ', line_start: 1, line_end: 5 });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("'sp.js ' is already part of the diff");
    const stored = await request(server).post(`/api/reviews/${localReviewId}/context-files`)
      .send({ file: 'sp.js', line_start: 1, line_end: 5 });
    expect(stored.status).toBe(201);
    expect(stored.body.contextFile.file).toBe('sp.js');
  });
});
