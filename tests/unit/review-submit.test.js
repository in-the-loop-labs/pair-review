// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * src/providers/review-submit.js: the one GitHub write behind the submit route
 * and headless runs. The database is
 * the real test schema; GitHub is a fake client. How a comment maps onto the
 * diff is tested with buildReviewComments.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDatabase, closeTestDatabase, seedTestReview } from '../utils/schema.js';

const {
  SUBMIT_EVENTS, SubmitReviewError, submitReview
} = require('../../src/providers/review-submit');
const { CommentRepository, GitHubReviewRepository } = require('../../src/database');
const ws = require('../../src/ws');

/**
 * A diff touching two files. `a.js` gains a line at 2; `b.js` gains one at 3.
 * Anything outside those hunks is expanded context as far as GitHub is
 * concerned.
 */
const DIFF = [
  'diff --git a/a.js b/a.js',
  '--- a/a.js',
  '+++ b/a.js',
  '@@ -1,3 +1,4 @@',
  ' one',
  '+two',
  ' three',
  ' four',
  'diff --git a/b.js b/b.js',
  '--- a/b.js',
  '+++ b/b.js',
  '@@ -1,4 +1,5 @@',
  ' alpha',
  ' beta',
  '+gamma',
  ' delta',
  ' epsilon',
  ''
].join('\n');

it('accepts the four review events', () => {
  expect(SUBMIT_EVENTS).toEqual(['APPROVE', 'REQUEST_CHANGES', 'COMMENT', 'DRAFT']);
});

describe('submitReview', () => {
  const DRAFT = { id: 'PRR_draft', databaseId: 777, url: 'https://github.com/o/r/pull/7#r777', comments: { totalCount: 3 } };
  let db, reviewId, comments, calls, broadcast;

  beforeEach(() => {
    db = createTestDatabase();
    reviewId = seedTestReview(db);
    comments = new CommentRepository(db);
    calls = { create: [], draft: [] };
    broadcast = vi.spyOn(ws, 'broadcast').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    closeTestDatabase(db);
  });

  const add = (fields = {}) => comments.createLineComment({
    review_id: reviewId, file: 'a.js', line_start: 2, side: 'RIGHT', body: 'a note', ...fields
  });
  const publication = async id => (await comments.getComment(id)).publication?.state ?? null;
  const reviewRows = () => new GitHubReviewRepository(db).findByReviewId(reviewId);

  function submit(params = {}, { existingDraft = null, error = null, features } = {}) {
    const answer = (kind, id, databaseId) => async (...args) => {
      const [sent, draftId, prContext] = args.slice(-3);
      calls[kind].push({ prNodeId: args[0], sent, draftId, prContext, inTransaction: db.inTransaction });
      if (error) throw error;
      return { id, databaseId, html_url: `https://github.com/o/r/pull/7#r${databaseId}`, state: 'PENDING', comments_count: sent.length };
    };
    class GitHubClient {
      constructor() {
        this.features = features || { review_lifecycle: 'graphql', pending_review_comments: 'graphql' };
        this.getPendingReviewForUser = async () => existingDraft;
        this.createReviewGraphQL = answer('create', existingDraft?.id || 'PRR_1', existingDraft?.databaseId || 555);
        this.createDraftReviewGraphQL = answer('draft', existingDraft?.id || 'PRR_draft', existingDraft?.databaseId || 777);
      }
    }
    return submitReview({
      db, reviewId, owner: 'o', repo: 'r', prNumber: 7, event: 'COMMENT', body: 'looks good', credential: 'tok',
      prData: { node_id: 'PR_node', head_sha: 'sha-head' }, diffContent: DIFF, hostName: 'Meteorite',
      ...params, _deps: { GitHubClient }
    });
  }

  it('submits the open comments, records them as posted, and tells the other tabs', async () => {
    const id = await add();
    broadcast.mockImplementation(() => expect(db.inTransaction).toBe(false));

    const result = await submit({ sourceClientId: 'tab-a' });

    expect(result).toEqual({
      success: true, message: 'Review submitted successfully to Meteorite', event: 'COMMENT', status: undefined,
      github_url: 'https://github.com/o/r/pull/7#r555', comments_submitted: 1
    });
    expect(calls.create[0]).toMatchObject({
      prNodeId: 'PR_node', inTransaction: false,
      sent: [{ path: 'a.js', line: 2, side: 'RIGHT', body: 'a note', isFileLevel: false }],
      prContext: { owner: 'o', repo: 'r', prNumber: 7, headSha: 'sha-head' }
    });
    expect(await publication(id)).toBe('posted');
    expect(await reviewRows()).toMatchObject([{ github_node_id: 'PRR_1', github_review_id: '555', state: 'submitted', event: 'COMMENT' }]);
    expect(broadcast).toHaveBeenCalledOnce();
    expect(broadcast.mock.calls[0][1]).toMatchObject({ type: 'review:comments_changed', sourceClientId: 'tab-a' });

    await submit();
    expect(calls.create[1].sent).toEqual([]);
  });

  it('saves a draft, and submitting that draft publishes its comments', async () => {
    const first = await add();
    expect(await submit({ event: 'DRAFT' })).toMatchObject({ message: 'Draft review created successfully on Meteorite', status: 'PENDING' });
    expect(await publication(first)).toBe('draft');

    const second = await add({ file: 'b.js', line_start: 3 });
    const result = await submit({ event: 'APPROVE' }, { existingDraft: DRAFT });

    expect(calls.create[0]).toMatchObject({ draftId: 'PRR_draft', prContext: { reviewId: 777 } });
    expect(calls.create[0].sent.map(c => c.path)).toEqual(['b.js']);
    expect(result.comments_submitted).toBe(4); // 3 were on the draft
    expect([await publication(first), await publication(second)]).toEqual(['posted', 'posted']);
    expect(await reviewRows()).toHaveLength(1);
  });

  it('needs the node id only for GraphQL calls', async () => {
    const prData = { head_sha: 'sha-head' };
    await expect(submit({ prData })).rejects.toBeInstanceOf(SubmitReviewError);
    await expect(submit({ prData })).rejects.toMatchObject({ status: 400, code: 'missing_pr_node_id' });
    await submit({ prData }, { existingDraft: DRAFT });
    await submit({ prData }, { features: { review_lifecycle: 'rest', pending_review_comments: 'host' } });
    expect(calls.create.map(c => c.prNodeId)).toEqual([null, null]);
  });

  it('passes a clean GitHub failure through and leaves the comments open', async () => {
    const id = await add();
    const error = new Error('GitHub authentication failed');
    await expect(submit({}, { error })).rejects.toBe(error);
    expect(await publication(id)).toBeNull();
    expect(await reviewRows()).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('records the comments of a part-written review, so that a retry sends only the rest', async () => {
    const landed = await add();
    const missing = await add({ file: 'b.js', line_start: 3 });
    const error = Object.assign(new Error('rate limit'), {
      reviewRetained: true, postedComments: [{ index: 0 }], pendingReview: { id: 'PRR_draft', databaseId: 777 }
    });
    await expect(submit({ sourceClientId: 'tab-a' }, { error })).rejects.toThrow(/1 of 2 comments were added to your pending review/);
    expect([await publication(landed), await publication(missing)]).toEqual(['draft', null]);
    // The submitting tab must reload too, so the event does not name it.
    expect(broadcast).toHaveBeenCalledOnce();
    expect(broadcast.mock.calls[0][1].sourceClientId).toBeUndefined();

    await submit({}, { existingDraft: DRAFT });
    expect(calls.create[1].sent.map(c => c.path)).toEqual(['b.js']);
  });

  it('refuses a second submit while the first one runs, and allows it afterwards', async () => {
    await add();
    const [first, second] = await Promise.allSettled([submit(), submit()]);
    expect(first.status).toBe('fulfilled');
    expect(second.reason).toMatchObject({ status: 409, code: 'submit_in_progress' });
    expect(calls.create).toHaveLength(1);
    await expect(submit({}, { error: new Error('offline') })).rejects.toThrow('offline');
    await submit();
  });

  it('rolls everything back when the database write fails', async () => {
    const id = await add();
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON comment_postings BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(submit()).rejects.toThrow('disk full');
    expect(db.inTransaction).toBe(false);
    expect(await publication(id)).toBeNull();
    expect(await reviewRows()).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
  });
});
