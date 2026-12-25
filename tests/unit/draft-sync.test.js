// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * src/providers/draft-sync.js on the real test schema, with a fake GitHub.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTestDatabase, closeTestDatabase, seedTestReview } from '../utils/schema.js';
import { listenOnLoopback, closeServer } from '../utils/loopback-server.js';

const prRoute = require('../../src/routes/pr');
const { GitHubClient } = require('../../src/github/client');
const { syncPendingDraft, serializePendingDraft, reconcileStalePendingRecords } = require('../../src/providers/draft-sync');
const { GitHubReviewRepository } = require('../../src/database');
const ws = require('../../src/ws');

describe('syncPendingDraft', () => {
  const DRAFT = { id: 'PRR_new', databaseId: 222, url: 'https://example.test/r/222', body: 'draft', comments: { totalCount: 4 } };
  let db, repo;
  beforeEach(() => {
    db = createTestDatabase();
    seedTestReview(db, { id: 1 });
    repo = new GitHubReviewRepository(db);
    vi.spyOn(ws, 'broadcast').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    closeTestDatabase(db);
  });

  const add = fields => repo.create(1, { state: 'pending', ...fields });
  const rows = async () => (await repo.findByReviewId(1)).sort((a, b) => a.id - b.id);
  function sync({ draft = DRAFT, lookup = async () => null } = {}) {
    class FakeClient {
      async getPendingReviewForUser() { return typeof draft === 'function' ? draft() : draft; }
      async getReviewById(...args) { return lookup(...args); }
    }
    return syncPendingDraft({ db, reviewId: 1, owner: 'o', repo: 'r', prNumber: 7, credential: 'tok', _deps: { GitHubClient: FakeClient } });
  }

  it('stores a new draft and answers with it', async () => {
    const result = await sync();
    expect(result.syncSucceeded).toBe(true);
    expect(serializePendingDraft(result.pendingDraft)).toEqual({
      id: 1, github_review_id: '222', github_node_id: 'PRR_new', github_url: DRAFT.url, comments_count: 4, created_at: expect.any(String)
    });
    expect(serializePendingDraft(null)).toBeNull();
  });

  it.each([
    ['the node id', { github_node_id: 'PRR_new' }],
    ['the numeric id', { github_review_id: '222' }]
  ])('updates the stored draft found by %s', async (_name, identity) => {
    await add({ ...identity, body: 'old' });
    await sync();
    expect(await rows()).toMatchObject([{ github_node_id: 'PRR_new', github_review_id: '222', body: 'draft' }]);
  });

  it('keeps the ids that an answer leaves out', async () => {
    await add({ github_node_id: 'PRR_new', github_review_id: '222' });
    await sync({ draft: { ...DRAFT, id: null } });
    await sync({ draft: { ...DRAFT, databaseId: undefined } });
    expect(await rows()).toMatchObject([{ github_node_id: 'PRR_new', github_review_id: '222' }]);
  });

  it('looks up an older draft, also when the current one is known', async () => {
    await add({ github_review_id: '111' });
    await add({ github_node_id: 'PRR_new', github_review_id: '222' });
    const lookup = vi.fn(async () => ({ state: 'COMMENTED', submittedAt: '2026-01-01' }));
    await sync({ lookup });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('111', { owner: 'o', repo: 'r', prNumber: 7, reviewId: '111' });
    expect(await rows()).toMatchObject([{ state: 'submitted', submitted_at: '2026-01-01' }, { state: 'pending' }]);
  });

  it('leaves an older draft pending when its lookup fails, also beside a new draft', async () => {
    await add({ github_node_id: 'PRR_old' });
    await sync({ lookup: async () => { throw new Error('rate limit'); } });
    expect((await rows()).map(r => r.state)).toEqual(['pending', 'pending']);
  });

  it('dismisses a pending row that has no id', async () => {
    await add({});
    await sync({ draft: null });
    expect((await rows())[0].state).toBe('dismissed');
  });

  it('does not turn a review back into a draft when it is submitted during the sync', async () => {
    await add({ github_node_id: 'PRR_old' });
    const draft = await add({ github_node_id: 'PRR_new', github_review_id: '222' });
    const result = await sync({ lookup: async () => {
      await repo.update(draft.id, { state: 'submitted', event: 'APPROVE', submitted_at: '2026-01-02' });
      return null;
    } });
    expect(await repo.getById(draft.id)).toMatchObject({ state: 'submitted', event: 'APPROVE', submitted_at: '2026-01-02' });
    expect(result.pendingDraft).toBeNull();
  });

  it('answers with the stored rows when GitHub cannot be reached', async () => {
    await add({ github_node_id: 'PRR_new' });
    const result = await sync({ draft: () => { throw new Error('offline'); } });
    expect(result).toMatchObject({ pendingDraft: null, syncSucceeded: false, allGithubReviews: [{ state: 'pending' }] });
  });

  it('does not wait for another sync that hangs, and stores one row', async () => {
    let answer;
    const slow = sync({ draft: () => new Promise(resolve => { answer = resolve; }) });
    expect((await sync()).pendingDraft).toMatchObject({ github_node_id: 'PRR_new' });
    answer(DRAFT);
    await slow;
    expect(await rows()).toHaveLength(1);
  });

  it('reports a database failure instead of blaming GitHub', async () => {
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON github_reviews BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(sync()).rejects.toThrow('disk full');
  });
});

describe('reconcileStalePendingRecords (no pending draft on GitHub)', () => {
  let db, repo, broadcast;
  const context = { owner: 'test', repo: 'repo', prNumber: 1 };
  beforeEach(() => {
    db = createTestDatabase();
    seedTestReview(db, { id: 1 });
    repo = new GitHubReviewRepository(db);
    broadcast = vi.spyOn(ws, 'broadcast').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    closeTestDatabase(db);
  });

  async function addDraft(commentId = 1) {
    const id = 122 + commentId; // one GitHub review per draft
    const row = await repo.create(1, { github_review_id: `${id}`, github_node_id: `PRR_${id}`, state: 'pending' });
    db.prepare('INSERT INTO comments (id, review_id, source, status, body) VALUES (?, 1, ?, ?, ?)')
      .run(commentId, 'user', 'active', 'snapshot');
    db.prepare('INSERT INTO comment_postings (comment_id, github_review_row_id, body) VALUES (?, ?, ?)')
      .run(commentId, row.id, 'snapshot');
    return row;
  }
  function linkedReviewStates() {
    return db.prepare(`SELECT gr.state
      FROM comment_postings cp JOIN github_reviews gr ON gr.id = cp.github_review_row_id ORDER BY cp.id`).all()
      .map(row => row.state);
  }
  async function reconcile(client) {
    return reconcileStalePendingRecords(repo, await repo.findPendingByReviewId(1), client, context);
  }

  it.each(['COMMENTED', 'not-found', 'error'])('wires a null draft through GET github-drafts (%s)', async outcome => {
    await addDraft();
    vi.spyOn(GitHubClient.prototype, 'getPendingReviewForUser').mockResolvedValue(null);
    const lookup = vi.spyOn(GitHubClient.prototype, 'getReviewById');
    if (outcome === 'error') lookup.mockRejectedValue(new Error('transient'));
    else lookup.mockResolvedValue(outcome === 'not-found' ? null : { state: outcome });
    const app = express();
    app.set('db', db);
    app.set('config', { github_token: 'test-token' });
    app.use(prRoute);
    const server = await listenOnLoopback(app);
    try {
      const response = await request(server).get('/api/pr/test/repo/1/github-drafts').expect(200);
      expect(response.body.pendingDraft).toBeNull();
      expect(response.body.allGithubReviews[0].state).toBe(
        outcome === 'error' ? 'pending' : outcome === 'not-found' ? 'dismissed' : 'submitted');
      expect(lookup).toHaveBeenCalledWith('PRR_123', { ...context, reviewId: '123' });
      expect(broadcast).toHaveBeenCalledTimes(outcome === 'error' ? 0 : 1);
    } finally {
      await closeServer(server);
    }
  });

  it('updates submitted drafts, keeps postings, and broadcasts to all tabs after COMMIT', async () => {
    await addDraft();
    expect(linkedReviewStates()).toEqual(['pending']);
    const submittedAt = '2026-10-30T00:00:00Z';
    const client = { getReviewById: vi.fn(async () => {
      expect(db.inTransaction).toBe(false);
      return { state: 'COMMENTED', submittedAt };
    }) };
    broadcast.mockImplementation(() => {
      expect(db.inTransaction).toBe(false);
      expect(linkedReviewStates()).toEqual(['submitted']);
    });
    expect(await reconcile(client)).toBe(true);
    expect(client.getReviewById).toHaveBeenCalledWith('PRR_123', { ...context, reviewId: '123' });
    expect((await repo.findByReviewId(1))[0]).toMatchObject({ state: 'submitted', submitted_at: submittedAt });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith('review:1', { type: 'review:comments_changed', reviewId: 1 });
    expect(await reconcile(client)).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('leaves drafts pending and does not broadcast on transient lookup errors', async () => {
    await addDraft();
    expect(await reconcile({ getReviewById: vi.fn().mockRejectedValue(new Error('offline')) })).toBe(false);
    expect(linkedReviewStates()).toEqual(['pending']);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('treats a confirmed missing draft as dismissed without requeuing its comments', async () => {
    await addDraft();
    await reconcile({ getReviewById: vi.fn().mockResolvedValue(null) });
    expect((await repo.findByReviewId(1))[0].state).toBe('dismissed');
    expect(linkedReviewStates()).toEqual(['dismissed']);
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it('updates every stale draft with one broadcast', async () => {
    await addDraft(1);
    await addDraft(2);
    const client = { getReviewById: vi.fn().mockResolvedValue({ state: 'COMMENTED' }) };
    await reconcile(client);
    expect((await repo.findByReviewId(1)).map(row => row.state)).toEqual(['submitted', 'submitted']);
    expect(linkedReviewStates()).toEqual(['submitted', 'submitted']);
    expect(client.getReviewById).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it('does not broadcast or change a review still pending remotely', async () => {
    await addDraft();
    expect(await reconcile({ getReviewById: vi.fn().mockResolvedValue({ state: 'PENDING' }) })).toBe(false);
    expect(linkedReviewStates()).toEqual(['pending']);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('does not overwrite a submit that completed during the network lookup', async () => {
    const row = await addDraft();
    await reconcile({ getReviewById: vi.fn(async () => {
      await repo.update(row.id, { state: 'submitted' });
      return null;
    }) });
    expect((await repo.getById(row.id)).state).toBe('submitted');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('rolls back and sends no broadcast if an update fails', async () => {
    await addDraft(1);
    await addDraft(2);
    db.exec(`CREATE TRIGGER fail BEFORE UPDATE ON github_reviews
      WHEN (SELECT COUNT(*) FROM github_reviews WHERE state = 'submitted') = 1
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    await expect(reconcile({ getReviewById: vi.fn().mockResolvedValue({ state: 'COMMENTED' }) }))
      .rejects.toThrow('write failed');
    expect(linkedReviewStates()).toEqual(['pending', 'pending']);
    expect(broadcast).not.toHaveBeenCalled();
    expect(db.inTransaction).toBe(false);
  });
});
