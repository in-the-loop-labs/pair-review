// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** Submitting a local review to its PR, on a real checkout with a stubbed GitHub. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';
import { listenOnLoopback, closeServer } from '../utils/loopback-server';

const { ReviewRepository, CommentRepository, AnalysisRunRepository } = require('../../src/database');
const { chooseLocalPR, unlinkLocalPR } = require('../../src/providers/local-pr');
const localReview = require('../../src/local-review');
const Analyzer = require('../../src/ai/analyzer');
const { withFileVersions } = require('../../src/providers/comment-version');

const numbered = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('');

describe('submitting a local review to its PR', () => {
  let db, server, id, checkout, pr, sent, draft, deps;
  const url = (number) => `https://github.com/o/r/pull/${number}`;
  const git = (...args) => execFileSync('git', args, {
    cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim();
  const write = (file, text) => fs.writeFileSync(path.join(checkout, file), text);
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  const link = (number) => chooseLocalPR({ db, config: {}, reviewId: id, _deps: deps, number });
  /** What Refresh stores: the diff as it is now, and HEAD. */
  const refresh = async () => {
    const reviews = new ReviewRepository(db);
    const { diff, stats } = await localReview.generateScopedDiff(checkout, 'branch', 'untracked', 'main');
    await reviews.saveLocalDiff(id, { diff, stats, digest: 'd' });
    await reviews.updateLocalHeadSha(id, git('rev-parse', 'HEAD'));
  };
  /** A comment as an agent writes it: without saying which version of the file it saw. */
  const add = async (over = {}) => (await request(server).post(`/api/reviews/${id}/comments`)
    .send({ file: 'a.txt', line_start: 30, side: 'RIGHT', body: 'a note', ...over })).body.commentId;
  const EDITED = `new first line\n${numbered(1, 29)}thirty\n${numbered(31, 60)}`;
  const submit = (over = {}) => request(server).post(`/api/local/${id}/submit-review`)
    .send({ event: 'COMMENT', body: 'summary', pr: { number: 1, url: url(1) }, ...over });
  const publication = async (commentId) => (await new CommentRepository(db).getComment(commentId)).publication?.state ?? null;

  beforeEach(async () => {
    checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pr-submit-'));
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('remote', 'add', 'origin', 'https://github.com/o/r.git');
    write('a.txt', numbered(1, 60));
    write('other.txt', 'other\n');
    const base = commit('base');
    git('checkout', '-qb', 'feature');
    write('a.txt', numbered(1, 29) + 'thirty\n' + numbered(31, 60));

    pr = { state: 'open', merged: false, base_branch: 'main', base_sha: base, head_sha: commit('pr'), node_id: 'PR_node' };
    sent = [];
    draft = null;
    const post = (kind) => async (...args) => {
      sent.push({ kind, comments: args.at(-3), commit: args.at(-1).commitSha });
      return { id: `PRR_${sent.length}`, databaseId: sent.length, html_url: `${url(1)}#r${sent.length}`, state: 'PENDING', comments_count: args.at(-3).length };
    };
    deps = {
      createClient: () => ({
        features: { review_lifecycle: 'graphql', pending_review_comments: 'graphql' },
        fetchPullRequest: async (_o, _r, number) => ({ ...pr, number, title: `PR ${number}`, html_url: url(number) }),
        getPendingReviewForUser: async () => { if (draft instanceof Error) throw draft; return draft; },
        getReviewById: async () => null,
        createReviewGraphQL: post('review'),
        createDraftReviewGraphQL: post('draft')
      })
    };
    vi.stubEnv('GITHUB_TOKEN', 'token');
    db = createTestDatabase();
    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('config', {});
    app.set('localPRDeps', deps);
    app.use(require('../../src/routes/local'));
    app.use(require('../../src/routes/reviews'));
    server = await listenOnLoopback(app);
    id = await new ReviewRepository(db).upsertLocalReview({ localPath: checkout, localHeadSha: pr.head_sha, repository: 'o/r' });
    await refresh();
    await link(1);
  });

  afterEach(async () => {
    await closeServer(server);
    closeTestDatabase(db);
    vi.unstubAllEnvs();
    fs.rmSync(checkout, { recursive: true, force: true });
  });

  it('posts a comment on its line when the file is as in the PR', async () => {
    const comment = await add();
    const response = await submit();
    expect(response.body).toMatchObject({ success: true, event: 'COMMENT', comments_submitted: 1 });
    expect(sent).toEqual([{ kind: 'review', commit: pr.head_sha, comments: [{ path: 'a.txt', line: 30, side: 'RIGHT', body: 'a note', isFileLevel: false }] }]);
    expect(await publication(comment)).toBe('posted');
  });

  it('asks before a comment on an edited file loses its line', async () => {
    write('a.txt', `new first line\n${numbered(1, 29)}thirty\n${numbered(31, 60)}`);
    await refresh();
    const comment = await add({ line_start: 31 });
    const refused = await submit();
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('comments_lose_line');
    expect(sent).toEqual([]);
    expect(await publication(comment)).toBe(null);

    expect(refused.body.comments).toEqual([comment]);
    expect((await submit({ allowFileLevel: [comment] })).status).toBe(200);
    expect(sent[0].comments).toEqual([{ path: 'a.txt', body: '(Ref Line 31)\n\na note', isFileLevel: true }]);
  });

  it('keeps the line after the reviewed edit was committed and pushed', async () => {
    write('a.txt', `new first line\n${numbered(1, 29)}thirty\n${numbered(31, 60)}`);
    await refresh();
    await add({ line_start: 31 });
    pr.head_sha = commit('the edit');
    expect((await submit()).status).toBe(200);
    expect(sent[0].comments[0]).toMatchObject({ line: 31, isFileLevel: false });
  });

  it('does not trust a line written on a version that is no longer there', async () => {
    write('a.txt', `new first line\n${numbered(1, 29)}thirty\n${numbered(31, 60)}`);
    await refresh();
    await add({ line_start: 31 });
    git('checkout', '-q', '--', 'a.txt');
    expect((await submit()).body.code).toBe('comments_lose_line');
  });

  it('does not trust the line of a context file that changed since the review was made', async () => {
    write('other.txt', 'first\nother\n');
    pr.head_sha = commit('change other.txt');
    await add({ file: 'other.txt', line_start: 1 });
    expect((await submit()).body.code).toBe('comments_lose_line');
  });

  it('does not trust a line written before the file was edited, committed and refreshed', async () => {
    await add();
    write('a.txt', EDITED);
    pr.head_sha = commit('the edit');
    await refresh();
    expect((await submit()).body.code).toBe('comments_lose_line');
  });

  it('believes the page about the version it shows', async () => {
    const shown = git('rev-parse', 'HEAD:a.txt');
    write('a.txt', EDITED);
    await refresh();
    await add({ file_blob: shown });
    expect((await submit()).status).toBe(200);
    await add({ file_blob: null });
    expect((await submit()).body.code).toBe('comments_lose_line');
  });

  it('asks again when another comment loses its line after the question', async () => {
    const first = await add({ side: 'LEFT' });
    expect((await submit()).body.comments).toEqual([first]);
    const second = await add({ side: 'LEFT', line_start: 31 });
    const again = await submit({ allowFileLevel: [first] });
    expect([again.status, again.body.comments]).toEqual([409, [first, second]]);
    expect(sent).toEqual([]);
  });

  describe.each([
    ['analyzeAllLevels', (analyzer, context, runId) => analyzer.analyzeAllLevels(context.reviewId, context.worktreePath, context.prMetadata, null, null, context.changedFiles, { runId })],
    ['runCouncilAnalysis', (analyzer, context, runId) => analyzer.runCouncilAnalysis(context, {}, { runId })],
    ['runReviewerCentricCouncil', (analyzer, context, runId) => analyzer.runReviewerCentricCouncil(context, {}, { runId })]
  ])('a suggestion of %s', (method, start) => {
    /** Adopt a suggestion on line 30 of an analysis during which `meanwhile` happens. */
    const adopt = async (meanwhile = () => {}) => {
      const analyzer = new Analyzer(db, 'sonnet', 'claude');
      vi.spyOn(analyzer, `_${method}`).mockImplementation(async () => {
        await new AnalysisRunRepository(db).create({ id: 'run', reviewId: id });
        await meanwhile();
        await new CommentRepository(db).bulkInsertAISuggestions(id, 'run', [{ file: './a.txt', line_start: 30, line_end: 30, old_or_new: 'NEW', type: 'bug', title: 't', description: 'd' }]);
        return { runId: 'run', suggestions: [] };
      });
      // A deleted file is among the changed ones, and has no version.
      await start(analyzer, { reviewId: id, worktreePath: checkout, prMetadata: { reviewType: 'local' }, changedFiles: ['a.txt', 'deleted.txt'] }, 'run');
      const { id: suggestion } = db.prepare("SELECT id FROM comments WHERE ai_run_id = 'run'").get();
      expect((await request(server).post(`/api/reviews/${id}/suggestions/${suggestion}/adopt`)).status).toBe(200);
    };

    it('keeps its line when its file stayed the same', async () => {
      await adopt();
      expect((await submit()).status).toBe(200);
      expect(sent[0].comments[0]).toMatchObject({ line: 30, isFileLevel: false });
    });

    it('is asked about when its file was edited meanwhile, even if that was undone later', async () => {
      await adopt(() => write('a.txt', EDITED));
      expect((await submit()).body.code).toBe('comments_lose_line');
      git('checkout', '-q', '--', 'a.txt');
      expect((await submit()).body.code).toBe('comments_lose_line');
    });

    it('is asked about when its file was edited and put back meanwhile', async () => {
      await adopt(async () => {
        const original = fs.readFileSync(path.join(checkout, 'a.txt'), 'utf8');
        write('a.txt', EDITED);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        write('a.txt', original);
      });
      expect((await submit()).body.code).toBe('comments_lose_line');
    });
  });

  it('asks about a suggestion when its file was swapped out and back during the analysis', async () => {
    const file = path.join(checkout, 'a.txt');
    await withFileVersions(db, { worktreePath: checkout, prMetadata: { reviewType: 'local' }, changedFiles: ['a.txt'] }, async () => {
      fs.renameSync(file, `${file}.away`);
      write('a.txt', EDITED);
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      fs.renameSync(`${file}.away`, file);
      await new AnalysisRunRepository(db).create({ id: 'run', reviewId: id });
      await new CommentRepository(db).bulkInsertAISuggestions(id, 'run', [{ file: 'a.txt', line_start: 30, line_end: 30, old_or_new: 'NEW', type: 'bug', title: 't', description: 'd' }]);
      return { runId: 'run' };
    });
    expect(db.prepare("SELECT file_blob FROM comments WHERE ai_run_id = 'run'").get().file_blob).toBe(null);
  });

  it('names the commit a diff was made on, not a newer one of the review', async () => {
    const shown = async (query = '') => (await request(server).get(`/api/local/${id}/diff${query}`)).body.head_sha;
    const old = pr.head_sha;
    expect(await shown()).toBe(old);
    write('a.txt', 'x\n');
    pr.head_sha = commit('pulled');
    // As a Refresh does that then fails to make its diff.
    await new ReviewRepository(db).updateLocalHeadSha(id, pr.head_sha);
    expect(await shown()).toBe(old);
    expect((await submit({ event: 'APPROVE', shownHead: old })).body.code).toBe('diff_outdated');
    expect(await shown('?base=main')).toBe(pr.head_sha);
  });

  it('stores no version for a comment on a deleted line', async () => {
    const comment = await add({ side: 'LEFT', file_blob: git('rev-parse', 'HEAD:a.txt') });
    expect((await new CommentRepository(db).getComment(comment)).file_blob).toBe(null);
  });

  it('posts a comment on a deleted line at file level', async () => {
    await add({ side: 'LEFT' });
    expect((await submit()).body.code).toBe('comments_lose_line');
  });

  it('refuses a checkout that is not on the head commit of the PR', async () => {
    await add();
    write('a.txt', 'x\n');
    commit('not pushed');
    expect((await submit()).body.code).toBe('head_differs');
    expect(sent).toEqual([]);
  });

  it('refuses to approve commits the page does not show', async () => {
    write('a.txt', 'x\n');
    const shownHead = pr.head_sha;
    pr.head_sha = commit('pulled');
    await refresh(); // in another tab
    expect((await submit({ event: 'APPROVE', shownHead })).body.code).toBe('diff_outdated');
    expect((await submit({ event: 'APPROVE' })).body.code).toBe('diff_outdated');
    expect((await submit({ event: 'APPROVE', shownHead: pr.head_sha })).status).toBe(200);
  });

  it('names the files the PR does not change', async () => {
    const comment = await new CommentRepository(db).createLineComment({ review_id: id, file: 'other.txt', line_start: 1, body: 'x' });
    const { status, body } = await submit({ allowFileLevel: [comment] });
    expect([status, body.code]).toEqual([409, 'files_not_in_pr']);
    expect(body.error).toContain('other.txt');
    expect(sent).toEqual([]);
  });

  it('takes only a Comment review for a merged PR', async () => {
    pr = { ...pr, state: 'closed', merged: true };
    expect((await submit({ event: 'APPROVE' })).body.code).toBe('pr_merged');
    expect((await submit()).status).toBe(200);
  });

  it('refuses when the page shows another PR than the linked one', async () => {
    await link(2);
    expect((await submit()).body.code).toBe('pr_changed');
    await unlinkLocalPR({ db, config: {}, reviewId: id, _deps: deps });
    expect((await submit()).body.code).toBe('pr_changed');
    expect(sent).toEqual([]);
  });

  it('posts once when it is submitted twice at the same time', async () => {
    await add();
    const statuses = (await Promise.all([submit(), submit()])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(sent).toHaveLength(1);
  });

  it('reads the draft of the linked PR, and says when GitHub could not be asked', async () => {
    const sync = async () => (await request(server).post(`/api/local/${id}/sync-draft`)).body;
    expect(await sync()).toEqual({ pendingDraft: null, syncSucceeded: true });
    draft = { id: 'PRR_d', databaseId: 9, url: `${url(1)}#d`, body: '', comments: { totalCount: 3 } };
    expect(await sync()).toMatchObject({ pendingDraft: { github_url: `${url(1)}#d`, comments_count: 3 }, syncSucceeded: true });
    draft = new Error('down');
    expect(await sync()).toEqual({ pendingDraft: null, syncSucceeded: false });
  });
});
