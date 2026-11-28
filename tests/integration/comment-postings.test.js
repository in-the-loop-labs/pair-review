// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
const Database = require('better-sqlite3');
const { createTestDatabase, seedTestReview } = require('../utils/schema');
const { MIGRATIONS, GitHubReviewRepository, CommentPostingRepository, CommentRepository, _setupSchema: setupSchema } = require('../../src/database');
const { recordReviewSubmission, recordRetainedSubmission } = require('../../src/github/record-submission');
const { buildReviewComments } = require('../../src/utils/diff-annotator');
const { isPendingComment } = require('../../public/js/utils/posted-comment');
const v55 = require('../fixtures/schema-v55.cjs');

describe('comment posting storage and legacy upgrade', () => {
  let db;
  beforeEach(async () => { db = await createTestDatabase(); });
  afterEach(() => { db.close(); });

  it('backfills by status and time, with unknown-review fallback and idempotence', async () => {
    const review = await seedTestReview(db);
    const other = await seedTestReview(db, { prNumber: 999 });
    db.prepare(`INSERT INTO github_reviews (id, review_id, state, created_at) VALUES
      (1, ?, 'submitted', '2026-01-01 00:00:00'),
      (2, ?, 'submitted', '2026-01-02 00:00:00'),
      (3, ?, 'pending', '2026-01-03 00:00:00')`).run(review, review, review);
    const insert = db.prepare(`INSERT INTO comments
      (id, review_id, source, body, status, updated_at) VALUES (?, ?, 'user', 'snapshot', ?, ?)`);
    insert.run(1, review, 'submitted', '2026-01-01 00:00:01');
    insert.run(2, review, 'submitted', '2026-01-02 00:00:01');
    insert.run(3, review, 'draft', '2026-01-03 00:00:01');
    insert.run(4, review, 'inactive', '2026-01-03 00:00:01');
    insert.run(5, other, 'submitted', '2026-01-03 00:00:01');
    MIGRATIONS[56](db);
    MIGRATIONS[56](db);
    expect(db.prepare('SELECT comment_id, github_review_row_id FROM comment_postings ORDER BY comment_id').all()).toEqual([
      { comment_id: 1, github_review_row_id: 1 },
      { comment_id: 2, github_review_row_id: 2 },
      { comment_id: 3, github_review_row_id: 3 },
      { comment_id: 5, github_review_row_id: null }
    ]);
    expect(db.prepare('SELECT * FROM comment_postings').all().every(p => p.backfilled === 1 && p.body === p.comment_body)).toBe(true);
  });

  it('upserts one GitHub identity, preserves draft body/url, and propagates state to legacy duplicates', async () => {
    const review = await seedTestReview(db);
    const repo = new GitHubReviewRepository(db);
    const a = await repo.create(review, { github_node_id: 'NODE', state: 'pending', body: 'original', github_url: 'https://example.test/review' });
    const b = await repo.create(review, { github_node_id: 'NODE', state: 'pending', body: 'original', github_url: 'https://example.test/review' });
    const draft = await repo.upsertForSubmission(review, { github_node_id: 'NODE', state: 'pending', body: 'ignored', github_url: null });
    expect(draft.id).toBe(b.id);
    expect(draft.body).toBe('original');
    expect(draft.github_url).toBe('https://example.test/review');
    await repo.upsertForSubmission(review, { github_node_id: 'NODE', state: 'submitted', event: 'APPROVE', submitted_at: '2026-01-04' });
    expect((await repo.getById(a.id)).state).toBe('submitted');
    expect((await repo.findByReviewId(review))).toHaveLength(2);
  });

  it('upgrades a real v55 database through v57 and publishes every legacy duplicate immediately', async () => {
    db.close();
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const sql of Object.values(v55.SCHEMA_SQL)) db.exec(sql);
    for (const sql of v55.INDEX_SQL) db.exec(sql);
    db.pragma('user_version = 55');
    const review = seedTestReview(db);
    db.prepare(`INSERT INTO github_reviews (id, review_id, github_node_id, state) VALUES
      (1, ?, 'NODE', 'pending'), (2, ?, 'NODE', 'pending')`).run(review, review);
    db.prepare(`INSERT INTO comments (id, review_id, source, status, body) VALUES
      (1, ?, 'user', 'draft', 'draft user'), (2, ?, 'ai', 'draft', 'draft AI'),
      (3, ?, 'user', 'inactive', 'dismissed')`).run(review, review, review);
    // Exercise the real startup CREATE IF NOT EXISTS loop before migrations.
    setupSchema(db);
    expect(db.pragma('user_version', { simple: true })).toBe(59);
    expect(db.prepare('SELECT status FROM comments ORDER BY id').all().map(c => c.status)).toEqual(['active', 'submitted', 'inactive']);
    // Link one legacy posting to each duplicate before Approve.
    db.prepare('UPDATE comment_postings SET github_review_row_id = 1 WHERE comment_id = 1').run();
    const repo = new GitHubReviewRepository(db);
    await repo.upsertForSubmission(review, { github_node_id: 'NODE', state: 'submitted', event: 'APPROVE' });
    const commentRepo = new CommentRepository(db);
    expect((await commentRepo.getComment(1)).publication.state).toBe('posted');
    expect((await commentRepo.getComment(2)).publication.state).toBe('posted');
    MIGRATIONS[57](db);
    expect(db.prepare('SELECT COUNT(*) n FROM comment_postings').get().n).toBe(2);
  });

  it('captures snapshots and ids; Draft → Draft → Approve retains one identity; restore never requeues (#613-4)', async () => {
    const reviewId = seedTestReview(db);
    const repo = new CommentRepository(db);
    const id = await repo.createLineComment({ review_id: reviewId, file: 'a.js', line_start: 8, body: 'own body' });
    const sourceRows = [await repo.getComment(id)];
    const args = { reviewId, event: 'DRAFT', body: 'original', githubReview: { id: 'NODE', databaseId: 42, html_url: 'https://example.test/r' },
      sourceRows, sentComments: [{ path: 'a.js', start_line: 8, line: 10, side: 'RIGHT', body: '(Ref Line 8) own body' }],
      postedComments: [{ index: 0, github_comment_id: '123', github_comment_url: 'https://example.test/c' }] };
    await recordReviewSubmission(db, args);
    expect((await repo.getComment(id)).publication).toMatchObject({ state: 'draft', comment_url: 'https://example.test/c', posting_count: 1 });
    const posting = (await new CommentPostingRepository(db).listByComment(id))[0];
    expect(posting).toMatchObject({ comment_body: 'own body', body: '(Ref Line 8) own body', file: 'a.js', line_start: 8, line_end: 10, github_comment_id: '123' });
    await recordReviewSubmission(db, { ...args, body: 'ignored', sourceRows: [], sentComments: [], postedComments: [] });
    await recordReviewSubmission(db, { ...args, event: 'APPROVE', sourceRows: [], sentComments: [], postedComments: [] });
    expect(await new GitHubReviewRepository(db).findByReviewId(reviewId)).toHaveLength(1);
    await repo.deleteComment(id);
    await repo.restoreComment(id);
    expect((await repo.getComment(id)).publication.state).toBe('posted');
    expect(db.prepare(`SELECT id FROM comments c WHERE ${CommentRepository.pendingCommentSql()}`).all()).toEqual([]);
    expect((await repo.bulkDeleteComments(reviewId)).deletedCount).toBe(0);
    expect((await repo.getComment(id)).status).toBe('active');
  });

  // #647: a range clamped to one hunk records the SENT anchor (15-16) and the
  // prefixed body, never the comment's own range (15-17): identity recovery
  // (matchesPosting) compares against what GitHub holds.
  it('records the clamped anchor and prefixed body that were sent, not the comment range', async () => {
    const reviewId = seedTestReview(db);
    const repo = new CommentRepository(db);
    const id = await repo.createLineComment({ review_id: reviewId, file: 'alpha.js', line_start: 15, line_end: 17, body: 'own body' });
    const sourceRows = [await repo.getComment(id)];
    const diff = ['diff --git a/alpha.js b/alpha.js', '--- a/alpha.js', '+++ b/alpha.js', '@@ -10,7 +10,7 @@',
      ' ten', ' eleven', ' twelve', '-thirteen', '+THIRTEEN', ' fourteen', ' fifteen', ' sixteen', ''].join('\n');
    const sentComments = buildReviewComments(sourceRows, diff);
    expect(sentComments).toEqual([{ path: 'alpha.js', start_line: 15, start_side: 'RIGHT', line: 16, side: 'RIGHT',
      isFileLevel: false, body: '(Ref Lines 15-17)\n\nown body' }]);
    await recordReviewSubmission(db, { reviewId, event: 'DRAFT', body: '', githubReview: { id: 'NODE', databaseId: 42 },
      sourceRows, sentComments, postedComments: [{ index: 0, github_comment_id: '7' }] });
    expect((await new CommentPostingRepository(db).listByComment(id))[0]).toMatchObject({
      comment_body: 'own body', body: '(Ref Lines 15-17)\n\nown body', file: 'alpha.js', line_start: 15, line_end: 16, side: 'RIGHT', is_file_level: 0
    });
    expect((await repo.getComment(id))).toMatchObject({ line_start: 15, line_end: 17 });
  });

  it('records only retained successes, never unknown/deleted subsets, and skips headless reruns', async () => {
    const reviewId = seedTestReview(db);
    db.prepare(`INSERT INTO comments (id, review_id, source, status, body) VALUES
      (1, ?, 'ai', 'active', 'a'), (2, ?, 'user', 'active', 'b')`).run(reviewId, reviewId);
    const args = { reviewId, sourceRows: [{ id: 1, body: 'a' }, { id: 2, body: 'b' }], sentComments: [{ body: 'a' }, { body: 'b' }] };
    const error = Object.assign(new Error('failed'), { reviewRetained: true, postedComments: [{ index: 0 }], pendingReview: { id: 'NODE', databaseId: 42 } });
    let broadcasts = 0;
    await recordRetainedSubmission(db, error, args, () => { broadcasts++; });
    expect(error.message).toContain('1 of 2 comments');
    expect(broadcasts).toBe(1);
    expect(db.prepare('SELECT status FROM comments WHERE id = 1').get().status).toBe('submitted');
    expect(db.prepare(`SELECT id FROM comments c WHERE ${CommentRepository.pendingCommentSql()}`).all()).toEqual([{ id: 2 }]);
    for (const extra of [{ reviewRetained: true, postedComments: null }, { reviewRetained: false, postedComments: [{ index: 1 }] }]) {
      await recordRetainedSubmission(db, Object.assign(new Error('failed'), extra), args);
    }
    expect(db.prepare('SELECT COUNT(*) n FROM comment_postings').get().n).toBe(1);
  });

  it('treats unknown accounting on a successful submit as all sent, including headless AI rows', async () => {
    const reviewId = seedTestReview(db);
    db.prepare(`INSERT INTO comments (id, review_id, source, status, body) VALUES
      (1, ?, 'ai', 'active', 'a'), (2, ?, 'user', 'active', 'b')`).run(reviewId, reviewId);
    await recordReviewSubmission(db, {
      reviewId, event: 'COMMENT', githubReview: { id: 'NODE', databaseId: 42 },
      sourceRows: [{ id: 1, body: 'a' }, { id: 2, body: 'b' }],
      sentComments: [{ body: 'a' }, { body: 'b' }], postedComments: null
    });
    expect(db.prepare('SELECT COUNT(*) n FROM comment_postings').get().n).toBe(2);
    expect(db.prepare('SELECT status FROM comments WHERE id = 1').get().status).toBe('submitted');
    expect(db.prepare(`SELECT id FROM comments c WHERE ${CommentRepository.pendingCommentSql()}`).all()).toEqual([]);
  });

  it('preserves the original GitHub failure if retained-posting bookkeeping fails', async () => {
    const reviewId = seedTestReview(db);
    const error = Object.assign(new Error('GitHub validation failed'), {
      reviewRetained: true, pendingReview: { id: 'NODE', databaseId: 42 }, postedComments: [{ index: 9 }]
    });
    await expect(recordRetainedSubmission(db, error, {
      reviewId, sourceRows: [], sentComments: []
    })).rejects.toBe(error);
    expect(error.message).toContain('GitHub validation failed');
    expect(error.message).toContain('Recording the retained comments locally failed');
    expect(db.prepare('SELECT COUNT(*) n FROM github_reviews').get().n).toBe(0);
    expect(db.inTransaction).toBe(false);
  });

  it('pins SQL pending predicate to the frontend mirror across lifecycle/publication combinations', async () => {
    const reviewId = seedTestReview(db);
    const github = await new GitHubReviewRepository(db).create(reviewId, { state: 'pending' });
    let id = 0;
    for (const status of ['active', 'inactive', 'submitted', 'adopted', 'dismissed']) {
      for (const publication of ['none', 'draft', 'posted', 'unknown']) {
        id++;
        db.prepare('INSERT INTO comments (id, review_id, source, body, status) VALUES (?, ?, \'user\', \'body\', ?)').run(id, reviewId, status);
        if (publication !== 'none') {
          const row = publication === 'draft' ? github : publication === 'unknown' ? null : await new GitHubReviewRepository(db).create(reviewId, { state: 'dismissed' });
          await new CommentPostingRepository(db).insertMany([{ comment_id: id, github_review_row_id: row?.id, body: 'snapshot' }]);
        }
      }
    }
    const repo = new CommentRepository(db);
    const js = [];
    for (let i = 1; i <= id; i++) if (isPendingComment(await repo.getComment(i))) js.push({ id: i });
    expect(db.prepare(`SELECT id FROM comments c WHERE ${CommentRepository.pendingCommentSql()} ORDER BY id`).all()).toEqual(js);
    expect(js).toEqual([{ id: 1 }]);
  });

  it('cascades comment deletion and retains history when a GitHub row is deleted', async () => {
    const review = await seedTestReview(db);
    const github = await new GitHubReviewRepository(db).create(review);
    db.prepare(`INSERT INTO comments (id, review_id, source, body) VALUES (1, ?, 'user', 'body')`).run(review);
    const postings = new CommentPostingRepository(db);
    await postings.insertMany([{ comment_id: 1, github_review_row_id: github.id, body: 'sent' }]);
    db.prepare('DELETE FROM github_reviews WHERE id = ?').run(github.id);
    expect((await postings.listByComment(1))[0].github_review_row_id).toBeNull();
    db.prepare('DELETE FROM comments WHERE id = 1').run();
    expect(await postings.listByComment(1)).toEqual([]);
  });
});
