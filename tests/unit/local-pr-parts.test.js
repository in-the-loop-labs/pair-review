// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** What finding the PR of a local review rests on: remotes, the GitHub request, the routes. */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';
import { listenOnLoopback, closeServer } from '../utils/loopback-server';

const { parseGitUrl, isGitHubHostname, hostnameMatchesApiHost } = require('../../src/utils/host-resolution');
const { GitHubClient } = require('../../src/github/client');
const { ReviewRepository } = require('../../src/database');
const baseBranch = require('../../src/git/base-branch');

describe('the host and repository of a checkout', () => {
  it.each([
    ['https://github.com/o/r.git', 'github.com', true],
    ['https://user@github.com/o/r', 'github.com', true],
    ['git@github.com:o/r.git', 'github.com', true],
    ['ssh://git@github.com/o/r.git', 'github.com', true],
    ['ssh://git@ssh.github.com:443/o/r.git', 'ssh.github.com', true],
    ['git@github.com-work:o/r', 'github.com-work', true],
    ['https://user@Git.Corp.example:8443/o/r/', 'git.corp.example', false],
    ['git@gitserver:o/r', 'gitserver', false],
    ['https://github.com.evil.example/o/r', 'github.com.evil.example', false]
  ])('of %s', (url, hostname, onGitHub) => {
    expect(parseGitUrl(url)).toEqual({ hostname, repository: 'o/r' });
    expect(isGitHubHostname(hostname)).toBe(onGitHub);
  });

  it.each(['/srv/git/r', 'file:///srv/o/r', '', undefined])('of %s is none', (url) => {
    expect(parseGitUrl(url)).toBeNull();
  });

  it('matches an API on its api. subdomain', () => {
    expect(hostnameMatchesApiHost('git.corp', 'https://api.git.corp/v3')).toBe(true);
    expect(hostnameMatchesApiHost('other.corp', 'https://api.git.corp/v3')).toBe(false);
  });
});

describe('findOpenPRsByBranch', () => {
  const clientWith = (list) => {
    const client = new GitHubClient('token');
    client.octokit = { rest: { pulls: { list } } };
    return client;
  };

  it('asks for the branch of this repository and drops unrelated PRs', async () => {
    const list = vi.fn(async () => ({ data: [
      { number: 1, state: 'open', head: { ref: 'feature', sha: 'h' }, base: { sha: 'b' }, user: { login: 'ann' }, html_url: 'u' },
      { number: 2, state: 'open', head: { ref: 'unrelated', sha: 'x' } }
    ] }));
    const found = await clientWith(list).findOpenPRsByBranch('o', 'r', 'feature');
    expect(list.mock.calls[0][0]).toMatchObject({ head: 'o:feature', state: 'open' });
    expect(found).toEqual([expect.objectContaining({ number: 1, author: 'ann', head_sha: 'h', html_url: 'u' })]);
  });

  it('throws when the request fails', async () => {
    const list = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
    await expect(clientWith(list).findOpenPRsByBranch('o', 'r', 'feature')).rejects.toThrow('boom');
  });
});

describe('the associated-pr routes, on a real checkout', () => {
  let db, server, id, checkout, savedToken;
  const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: 'ignore' });

  beforeEach(async () => {
    savedToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pr-'));
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/feature');
    git('remote', 'add', 'origin', 'ssh://git@github.com/o/r.git');
    // The page load detects a base branch in the background, over the network.
    vi.spyOn(baseBranch, 'detectBaseBranch').mockResolvedValue(null);
    db = createTestDatabase();
    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('config', {});
    app.use(require('../../src/routes/local'));
    server = await listenOnLoopback(app);
    id = await new ReviewRepository(db).upsertLocalReview({ localPath: checkout, localHeadSha: 'abc', repository: 'o/r' });
  });

  afterEach(async () => {
    await closeServer(server);
    vi.restoreAllMocks();
    closeTestDatabase(db);
    fs.rmSync(checkout, { recursive: true, force: true });
    if (savedToken !== undefined) process.env.GITHUB_TOKEN = savedToken;
  });

  it('unlinks, and refuses what is not a PR of the repository', async () => {
    const url = `/api/local/${id}/associated-pr`;
    expect((await request(server).post(`${url}/lookup`).send({})).body.reason).toBe('no-token');
    expect((await request(server).put(url).send({ number: '7' })).status).toBe(400);
    const wrong = await request(server).put(url).send({ url: 'https://github.com/upstream/r/pull/7' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toContain('upstream/r');
    expect((await request(server).delete(url)).body).toMatchObject({ associatedPR: null, unlinked: true });
    expect((await request(server).post(`${url}/lookup`).send({})).body.unlinked).toBe(true);
    expect((await request(server).delete('/api/local/999/associated-pr')).status).toBe(404);
  });

  it('answers a page load with the stored PR of this branch and origin only', async () => {
    await new ReviewRepository(db).updateAssociatedPR(id, 'feature', () => ({ number: 7, repository: 'o/r', host: null, state: 'open' }));
    const shown = async () => (await request(server).get(`/api/local/${id}`)).body.associatedPR;
    expect(await shown()).toMatchObject({ number: 7, state: 'open' });
    git('remote', 'set-url', 'origin', 'https://github.com/fork/r');
    expect(await shown()).toBeNull();
    git('remote', 'set-url', 'origin', 'https://github.com/o/r');
    git('symbolic-ref', 'HEAD', 'refs/heads/other');
    expect(await shown()).toBeNull();
  });
});
