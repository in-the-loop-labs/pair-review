// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** The GitHub PR of a local review: which one, on which host, and what may change it. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';

const { ReviewRepository } = require('../../src/database');
const { lookUpLocalPR, chooseLocalPR, unlinkLocalPR } = require('../../src/providers/local-pr');

const ALT = 'https://git.corp.example/api/v3';
const pr = (number, over = {}) => ({
  number, title: `PR ${number}`, author: 'ann', html_url: `https://github.com/o/r/pull/${number}`,
  state: 'open', merged: false, head_sha: `h${number}`, base_sha: `b${number}`, node_id: `N${number}`, ...over
});

describe('the PR of a local review', () => {
  let db, repo, reviewId, checkout, prs, bindings, config, savedToken;

  const deps = () => ({
    getCurrentBranch: async () => checkout.branch,
    getRepositoryName: async () => 'o/r',
    getRemoteHostname: () => checkout.remote,
    createClient: (binding) => {
      bindings.push(binding);
      return {
        fetchPullRequest: async (_o, _r, number) => {
          const found = prs.find((p) => p.number === number);
          if (!found) throw Object.assign(new Error('not found'), { status: 404 });
          return found;
        },
        findOpenPRsByBranch: vi.fn(async (_o, _r, branch) => {
          if (checkout.offline) throw Object.assign(new Error('offline'), { status: 503 });
          return prs.filter((p) => p.state === 'open' && (p.branch || 'feature') === branch);
        })
      };
    }
  });
  const call = (action, params = {}) => action({ db, config, reviewId, _deps: deps(), ...params });
  const lookUp = (params) => call(lookUpLocalPR, params);
  const stored = () => repo.getAssociatedPR(reviewId);

  beforeEach(async () => {
    savedToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    db = createTestDatabase();
    repo = new ReviewRepository(db);
    reviewId = await repo.upsertLocalReview({
      localPath: '/checkout', localHeadSha: 'abc', repository: 'o/r', localHeadBranch: 'feature'
    });
    checkout = { branch: 'feature', remote: 'github.com' };
    prs = [pr(1)];
    bindings = [];
    config = { github_token: 'GH' };
  });

  afterEach(() => {
    if (savedToken !== undefined) process.env.GITHUB_TOKEN = savedToken;
    closeTestDatabase(db);
  });

  it('links the one open PR of the branch, and refreshes it', async () => {
    expect((await lookUp()).associatedPR).toMatchObject({ number: 1, title: 'PR 1', state: 'open', chosen: false });
    prs = [pr(1, { title: 'Renamed' })];
    expect((await lookUp()).associatedPR.title).toBe('Renamed');
  });

  it('leaves the PR that PR mode stored alone', async () => {
    db.prepare("INSERT INTO pr_metadata (pr_number, repository, title, pr_data) VALUES (1, 'o/r', 'Old', '{\"head_sha\":\"old\"}')").run();
    const before = db.prepare('SELECT * FROM pr_metadata').all();
    await lookUp();
    expect(db.prepare('SELECT * FROM pr_metadata').all()).toEqual(before);
    expect(db.prepare('SELECT pr_number FROM reviews WHERE id = ?').get(reviewId).pr_number).toBeNull();
  });

  it('links nothing when several PRs are open, and offers them', async () => {
    prs = [pr(1), pr(2)];
    const answer = await lookUp();
    expect(answer.associatedPR).toBeNull();
    expect(answer.candidates.map((c) => c.number)).toEqual([1, 2]);
    expect(await stored()).toBeNull();
  });

  it('keeps the chosen PR over an open one, even once it is closed', async () => {
    prs = [pr(1), pr(2)];
    expect((await call(chooseLocalPR, { number: 2 })).associatedPR).toMatchObject({ number: 2, chosen: true });
    prs = [pr(1), pr(2, { state: 'closed', merged: true })];
    expect((await lookUp()).associatedPR).toMatchObject({ number: 2, merged: true });
  });

  it('replaces a closed PR it found itself by the open one, and keeps it when there is none', async () => {
    await lookUp();
    prs = [pr(1, { state: 'closed' })];
    expect((await lookUp()).associatedPR).toMatchObject({ number: 1, state: 'closed' });
    prs.push(pr(2));
    expect((await lookUp()).associatedPR.number).toBe(2);
  });

  it('stays unlinked until asked to look again', async () => {
    await lookUp();
    expect(await call(unlinkLocalPR)).toMatchObject({ associatedPR: null, unlinked: true });
    expect(await lookUp()).toMatchObject({ associatedPR: null, unlinked: true });
    expect((await lookUp({ reset: true })).associatedPR.number).toBe(1);
  });

  it('does not touch the PR while the checkout is on another branch or on none', async () => {
    await lookUp();
    const before = await stored();
    for (const [branch, reason] of [['other', 'other-branch'], ['HEAD', 'detached']]) {
      checkout.branch = branch;
      prs = [pr(9, { branch })];
      expect(await lookUp()).toMatchObject({ associatedPR: null, reason });
    }
    expect(await stored()).toEqual(before);
  });

  it('drops the PR of the old branch when the review itself moves to another', async () => {
    await lookUp();
    await repo.updateReview(reviewId, { local_head_branch: 'next' });
    checkout.branch = 'next';
    expect((await lookUp()).associatedPR).toBeNull();
    expect(await stored()).toBeNull();
  });

  it('keeps the record when GitHub cannot be reached', async () => {
    await lookUp();
    const before = await stored();
    prs = [pr(1, { state: 'closed' })];
    checkout.offline = true;
    await expect(lookUp()).rejects.toThrow('offline');
    expect(await stored()).toEqual(before);
  });

  it('does not undo an unlink that happens during a lookup', async () => {
    const slow = deps();
    slow.createClient = () => ({
      findOpenPRsByBranch: async () => { await call(unlinkLocalPR); return [pr(1)]; }
    });
    expect(await lookUpLocalPR({ db, config, reviewId, _deps: slow })).toMatchObject({ associatedPR: null, unlinked: true });
    expect((await stored()).unlinked).toBe(true);
  });

  it('keeps the PR the user chose when a lookup finishes first', async () => {
    prs = [pr(1), pr(2)];
    const slow = deps();
    slow.createClient = () => ({
      fetchPullRequest: async () => { prs = [pr(1)]; await lookUp(); return pr(2); }
    });
    const answer = await chooseLocalPR({ db, config, reviewId, number: 2, _deps: slow });
    expect(answer.associatedPR).toMatchObject({ number: 2, chosen: true });
    expect((await stored()).number).toBe(2);
  });

  describe('host', () => {
    const dual = (over) => ({ github_token: 'GH', repos: { 'o/r': { api_host: ALT, exclusive: false, token: 'ALT', ...over } } });

    it.each([
      ['github.com', null, 'GH'],
      ['git.corp.example', ALT, 'ALT']
    ])('of a repo on two hosts follows the remote: %s', async (remote, apiHost, token) => {
      config = dual();
      checkout.remote = remote;
      await lookUp();
      expect(bindings.at(-1)).toMatchObject({ apiHost, token });
      expect((await stored()).host).toBe(apiHost);
    });

    it('is not guessed when the remote names neither', async () => {
      config = dual();
      checkout.remote = 'work-alias';
      expect(await lookUp()).toMatchObject({ associatedPR: null, reason: 'host-unknown' });
      expect(bindings).toEqual([]);
    });

    it('never gets the github.com token for another host', async () => {
      config = dual({ token: undefined });
      checkout.remote = 'git.corp.example';
      expect((await lookUp()).reason).toBe('no-token');
      expect(bindings).toEqual([]);
    });

    it('that is no longer configured is refused, not replaced by github.com', async () => {
      config = dual();
      checkout.remote = 'git.corp.example';
      await lookUp();
      const before = await stored();
      config = { github_token: 'GH' };
      expect(await lookUp()).toMatchObject({ associatedPR: null, reason: 'host-not-configured' });
      expect(bindings).toHaveLength(1);
      expect(await stored()).toEqual(before);
    });

    it('of a checkout from an unknown server is refused', async () => {
      checkout.remote = 'gitlab.com';
      expect((await lookUp()).reason).toBe('other-host');
    });
  });
});
