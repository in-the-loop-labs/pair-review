// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** What finding the PR of a local review rests on: remotes, the GitHub request, the routes. */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';

const { getRemoteHostname, isGitHubHostname, hostnameMatchesApiHost } = require('../../src/utils/host-resolution');
const { GitHubClient } = require('../../src/github/client');
const { ReviewRepository } = require('../../src/database');
const localReview = require('../../src/local-review');

describe('the host of a checkout', () => {
  it.each([
    ['https://github.com/o/r.git', 'github.com', true],
    ['git@github.com:o/r.git', 'github.com', true],
    ['ssh://git@ssh.github.com:443/o/r', 'ssh.github.com', true],
    ['git@github.com-work:o/r', 'github.com-work', true],
    ['https://user@Git.Corp.example:8443/o/r', 'git.corp.example', false],
    ['git@gitserver:o/r', 'gitserver', false],
    ['https://github.com.evil.example/o/r', 'github.com.evil.example', false],
    ['/srv/git/r', null, false]
  ])('of %s', (url, hostname, onGitHub) => {
    const read = getRemoteHostname('/x', { execFileSync: () => `${url}\n` });
    expect(read).toBe(hostname);
    expect(isGitHubHostname(read)).toBe(onGitHub);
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

describe('the associated-pr routes', () => {
  let db, app, id;

  beforeEach(async () => {
    db = createTestDatabase();
    vi.spyOn(localReview, 'getCurrentBranch').mockResolvedValue('feature');
    vi.spyOn(localReview, 'getRepositoryName').mockResolvedValue('o/r');
    app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('config', {});
    app.use(require('../../src/routes/local'));
    id = await new ReviewRepository(db).upsertLocalReview({ localPath: '/nowhere', localHeadSha: 'abc', repository: 'o/r' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeTestDatabase(db);
  });

  it('unlinks, and refuses what is not a PR of the repository', async () => {
    const url = `/api/local/${id}/associated-pr`;
    expect((await request(app).put(url).send({ number: '7' })).status).toBe(400);
    const wrong = await request(app).put(url).send({ url: 'https://github.com/upstream/r/pull/7' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toContain('upstream/r');
    expect((await request(app).delete(url)).body).toMatchObject({ associatedPR: null, unlinked: true });
    expect((await request(app).post(`${url}/lookup`).send({})).body.unlinked).toBe(true);
    expect((await request(app).delete('/api/local/999/associated-pr')).status).toBe(404);
  });
});
