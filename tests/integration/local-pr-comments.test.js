// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** The comments of the PR of a local review, on a real checkout with a stubbed GitHub. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';
import { listenOnLoopback, closeServer } from '../utils/loopback-server';

const { ReviewRepository, ExternalCommentRepository } = require('../../src/database');
const { chooseLocalPR, lookUpLocalPR, unlinkLocalPR } = require('../../src/providers/local-pr');
const localReview = require('../../src/local-review');

const numbered = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('');

describe('the comments of the PR of a local review', () => {
  let db, server, app, id, checkout, base, head, comments, clientCalls, deps;
  const git = (...args) => execFileSync('git', args, {
    cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim();
  const write = (file, text) => fs.writeFileSync(path.join(checkout, file), text);
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  const apiRow = (rowId, over = {}) => ({
    id: rowId, body: `comment ${rowId}`, path: 'a.txt', line: 30, side: 'RIGHT', position: 5, original_line: 30,
    commit_id: head, original_commit_id: head, user: { login: 'ann' }, html_url: `https://github.com/o/r/pull/1#r${rowId}`, ...over
  });
  const call = (action, params = {}) => action({ db, config: {}, reviewId: id, _deps: deps, ...params });
  const sync = () => request(server).post(`/api/reviews/${id}/external-comments/sync?source=github`);
  const threads = async () => (await request(server).get(`/api/reviews/${id}/external-comments?source=github`)).body.threads;
  /** The right- and left-hand blob ids of the diff the page would show. */
  const shown = async (options) => {
    const { diff } = await localReview.generateScopedDiff(checkout, 'branch', 'untracked', 'main', options);
    const [, left, right] = diff.match(/^diff --git a\/a\.txt[\s\S]*?^index ([0-9a-f]+)\.\.([0-9a-f]+)/m);
    return { left, right };
  };

  beforeEach(async () => {
    checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pr-comments-'));
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('remote', 'add', 'origin', 'https://github.com/o/r.git');
    write('a.txt', numbered(1, 60));
    write('other.txt', 'other\n');
    base = commit('base');
    git('checkout', '-qb', 'feature');
    write('a.txt', numbered(1, 29) + 'thirty\n' + numbered(31, 60));
    head = commit('pr');

    comments = { 1: [apiRow(11)], 2: [apiRow(22)] };
    clientCalls = [];
    deps = {
      createClient: () => ({
        fetchPullRequest: async (_o, _r, number) => ({
          number, title: `PR ${number}`, state: 'open', html_url: `https://github.com/o/r/pull/${number}`, head_sha: head, base_sha: base
        }),
        findOpenPRsByBranch: async () => [],
        listReviewComments: async (params) => { clientCalls.push(params); return comments[params.pull_number]; }
      })
    };
    vi.stubEnv('GITHUB_TOKEN', 'token');
    db = createTestDatabase();
    app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('config', {});
    app.set('localPRDeps', deps);
    app.use(require('../../src/routes/external-comments'));
    server = await listenOnLoopback(app);
    id = await new ReviewRepository(db).upsertLocalReview({ localPath: checkout, localHeadSha: head, repository: 'o/r' });
  });

  afterEach(async () => {
    await closeServer(server);
    closeTestDatabase(db);
    vi.unstubAllEnvs();
    fs.rmSync(checkout, { recursive: true, force: true });
  });

  it('syncs the linked PR only', async () => {
    expect((await sync()).status).toBe(400);
    expect(await threads()).toEqual([]);

    await call(chooseLocalPR, { number: 1 });
    expect((await sync()).body.count).toBe(1);
    expect(clientCalls).toEqual([{ owner: 'o', repo: 'r', pull_number: 1 }]);
    expect((await threads()).map((t) => t.external_id)).toEqual(['11']);

    await call(chooseLocalPR, { number: 2 });
    expect(await threads()).toEqual([]);
    await sync();
    expect((await threads()).map((t) => t.external_id)).toEqual(['22']);

    await call(unlinkLocalPR);
    expect(await threads()).toEqual([]);
    expect((await sync()).status).toBe(400);
  });

  it('does not show a PR whose sync ends after another one was linked', async () => {
    await call(chooseLocalPR, { number: 1 });
    let finish;
    const createClient = deps.createClient;
    deps.createClient = () => ({ ...createClient(), listReviewComments: () => new Promise((resolve) => { finish = () => resolve(comments[1]); }) });
    const slow = sync().then((response) => response);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    deps.createClient = createClient;
    await call(chooseLocalPR, { number: 2 });
    await sync();
    finish();
    expect((await slow).status).toBe(200);
    expect((await threads()).map((t) => t.external_id)).toEqual(['22']);
  });

  it('removes only comments that are gone from the PR it read', async () => {
    comments[1] = [apiRow(11), apiRow(12)];
    await call(chooseLocalPR, { number: 1 });
    await sync();
    comments[1] = [apiRow(12)];
    await sync();
    expect((await threads()).map((t) => t.external_id)).toEqual(['12']);
    expect(await new ExternalCommentRepository(db).countByReview(id)).toBe(1);
  });

  it('answers 401 without a token', async () => {
    await call(chooseLocalPR, { number: 1 });
    vi.stubEnv('GITHUB_TOKEN', '');
    expect((await sync()).status).toBe(401);
  });

  it('names the version of the file a comment was written on, as the diff does', async () => {
    comments[1] = [
      apiRow(1), apiRow(2, { side: 'LEFT' }),
      apiRow(3, { position: null, line: null, original_commit_id: base }),
      apiRow(4, { commit_id: 'd'.repeat(40) }), apiRow(5, { path: 'gone.txt' }), apiRow(6, { path: 'other.txt', line: 1 })
    ];
    await call(chooseLocalPR, { number: 1 });
    await sync();
    const anchors = async () => Object.fromEntries((await threads()).map((t) => [t.external_id, t.anchor]));

    const clean = await shown();
    let anchor = await anchors();
    expect(anchor[1].blob).toBe(clean.right);
    expect(anchor[2].blob).toBe(clean.left);
    expect(anchor[3].blob).toBe(clean.left);
    expect(anchor[4].blob).toBeNull();
    expect(anchor[5]).toEqual({ blob: null, working_blob: null, context_blob: null });
    expect(anchor[6].blob).toBe(anchor[6].working_blob);
    expect(anchor[6].blob).toBe(anchor[6].context_blob);

    // An edit that is not committed moves the lines: the ids must differ now.
    write('a.txt', `new\n${fs.readFileSync(path.join(checkout, 'a.txt'), 'utf8')}`);
    const edited = await shown();
    anchor = await anchors();
    expect(anchor[1].blob).toBe(clean.right);
    expect(edited.right).not.toBe(clean.right);
    expect((await shown({ hideWhitespace: true })).right).toBe(edited.right);
    expect(anchor[1].working_blob).toBe(edited.right);
    expect(edited.left).toBe(anchor[2].blob);
  });

  it('names the version a context file shows, which is not the working file', async () => {
    comments[1] = [apiRow(1, { path: 'other.txt', line: 1 }), apiRow(2, { path: 'untracked.txt', line: 1 })];
    write('other.txt', 'staged\nother\n');
    git('add', 'other.txt');
    write('untracked.txt', 'u\n');
    await call(chooseLocalPR, { number: 1 });
    await sync();
    const [other, untracked] = (await threads()).map((t) => t.anchor);
    expect(other.context_blob).toBe(git('rev-parse', `${head}:other.txt`));
    expect(other.working_blob).toBe(git('hash-object', 'other.txt'));
    expect(other.working_blob).not.toBe(other.context_blob);
    expect(untracked.context_blob).toBe(git('hash-object', 'untracked.txt'));
  });

  it('cannot tell the version of an outdated comment on the left side', async () => {
    comments[1] = [apiRow(1, { side: 'LEFT', position: null, line: null })];
    await call(chooseLocalPR, { number: 1 });
    await sync();
    expect((await threads())[0].anchor.blob).toBeNull();
  });

  it('does not read through a folder that leads out of the checkout', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pr-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n');
    fs.symlinkSync(outside, path.join(checkout, 'linked'));
    // A path that is one file when joined to the checkout, and another for git.
    const nested = path.join(outside, 'nested');
    fs.mkdirSync(nested);
    fs.symlinkSync(nested, path.join(checkout, 'deep'));
    write('secret.txt', 'inside\n');
    const absolute = path.join(outside, 'secret.txt');
    fs.mkdirSync(path.join(checkout, outside), { recursive: true });
    write(absolute, 'inside\n');
    const paths = ['linked/secret.txt', '../a.txt', 'deep/../secret.txt', absolute];
    comments[1] = paths.map((file, i) => apiRow(i + 1, { path: file }));
    await call(chooseLocalPR, { number: 1 });
    await sync();
    expect(Object.fromEntries((await threads()).map((t) => [t.file, t.anchor.working_blob]))).toEqual(Object.fromEntries(paths.map((file) => [file, null])));
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('gives the contents of a file with the versions its diff names', async () => {
    app.use(require('../../src/routes/reviews'));
    await new ReviewRepository(db).updateLocalScope(id, 'branch', 'untracked', 'main', 'feature');
    git('branch', 'older', base);
    const contents = async (query = '') => (await request(server).get(`/api/reviews/${id}/file-contents/a.txt?status=modified${query}`)).body;
    const before = await shown();
    expect(await contents()).toMatchObject({ oldBlob: before.left, newBlob: before.right });
    write('a.txt', 'edited\n');
    expect((await contents()).newBlob).toBe((await shown()).right);
    git('checkout', '-q', '--', 'a.txt');
    git('branch', '-f', 'main', head);
    expect((await contents()).oldBlob).toBe(before.right);
    expect((await contents('&base=older')).oldBlob).toBe(before.left);
  });

  it('takes the left side of the PR from the merge base when the base branch moved on', async () => {
    const before = await shown();
    git('checkout', '-q', 'main');
    write('a.txt', `moved\n${numbered(1, 60)}`);
    base = commit('main moves');
    git('checkout', '-q', 'feature');
    comments[1] = [apiRow(1, { side: 'LEFT' })];
    await call(chooseLocalPR, { number: 1 });
    await sync();
    expect((await threads())[0].anchor.blob).toBe(before.left);
  });

  it('says how far the checkout and the PR are apart', async () => {
    const drift = async () => (await call(lookUpLocalPR)).associatedPR.drift;
    expect((await call(chooseLocalPR, { number: 1 })).associatedPR.drift).toEqual({ ahead: 0, behind: 0 });
    write('a.txt', 'local\n');
    commit('local');
    expect(await drift()).toEqual({ ahead: 1, behind: 0 });
    git('reset', '-q', '--hard', base);
    expect(await drift()).toEqual({ ahead: 0, behind: 1 });
    head = 'e'.repeat(40);
    expect(await drift()).toEqual({ behind: null });
  });
});
