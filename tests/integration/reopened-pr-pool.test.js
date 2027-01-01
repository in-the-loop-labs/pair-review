// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
//
// A pull request is opened again while its old pool worktree is being switched
// to another one. Everything is real (setup route, setupPRReview, pool, git
// against a local origin) except that a test can hold a PR's head fetch, or make
// a switch fail after its checkout. PR data is stored up front, so setup restores
// it and never calls GitHub.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';
import { listenOnLoopback, closeServer } from '../utils/loopback-server';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const express = require('express');
const request = require('supertest');
const setupRoutes = require('../../src/routes/setup');
const { activeSetups } = require('../../src/routes/shared');
const { GitWorktreeManager } = require('../../src/git/worktree');
const { WorktreePoolLifecycle } = require('../../src/git/worktree-pool-lifecycle');

const REPOSITORY = 'owner/repo';
const PID = 1111;
const OTHER_PID = 2222;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** Holds a fetch: `reached` resolves when it starts, and it continues after release(). */
function gate() {
  let release;
  let reach;
  const released = new Promise((resolve) => { release = resolve; });
  const reached = new Promise((resolve) => { reach = resolve; });
  return { reached, release, pass: () => { reach(); return released; } };
}

// Each test runs dozens of git commands, which can pass the default 10 s on a busy machine
describe('opening a PR again while its pool worktree is switched to another PR', { timeout: 60000 }, () => {
  let origin;
  let heads;
  let base;
  let tmp;
  let clone;
  let db;
  let servers;
  let gates;
  let setups;

  beforeAll(() => {
    origin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'reopened-pr-origin-')));
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'config', 'user.email', 'test@test.com');
    git(origin, 'config', 'user.name', 'Test');
    // commit-tree, so a developer's commit hooks and signing setup play no part
    const commit = (name, ...parents) => {
      fs.writeFileSync(path.join(origin, 'file.txt'), `${name}\n`);
      git(origin, 'add', '.');
      return git(origin, 'commit-tree', git(origin, 'write-tree'), '-m', name, ...parents.flatMap(p => ['-p', p]));
    };
    base = commit('base');
    git(origin, 'update-ref', 'refs/heads/main', base);
    heads = {};
    for (const number of [101, 102, 103]) {
      heads[number] = commit(`PR ${number}`, base);
      git(origin, 'update-ref', `refs/pull/${number}/head`, heads[number]);
    }
  });

  afterAll(() => {
    fs.rmSync(origin, { recursive: true, force: true });
  });

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'reopened-pr-')));
    clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', origin, clone);
    db = createTestDatabase();
    for (const [number, head] of Object.entries(heads)) {
      db.prepare('INSERT INTO pr_metadata (pr_number, repository, title, pr_data) VALUES (?, ?, ?, ?)').run(
        number, REPOSITORY, `PR ${number}`, JSON.stringify({
          title: `PR ${number}`, head_sha: head, head_branch: `branch-${number}`, base_sha: base, base_branch: 'main',
          repository: { clone_url: origin },
        }));
    }
    servers = [];
    gates = [];
    setups = [];
    activeSetups.clear();
  });

  afterEach(async () => {
    // Let held setups finish, so nothing writes to the database after it closes
    for (const g of gates) g.release();
    await Promise.all(setups);
    for (const s of servers) {
      s.lifecycle._usageTracker.reset();
      await closeServer(s.http);
    }
    closeTestDatabase(db);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** One pair-review server process: its own pid and pool lifecycle, on the shared database. */
  async function startServer(pid, poolSize, nameTemplate) {
    const fetchGates = new Map();
    const failures = { resetScript: null };
    class TestManager extends GitWorktreeManager {
      async fetchPRHead(repo, prInfo, ...rest) {
        await fetchGates.get(prInfo.number)?.pass();
        return super.fetchPRHead(repo, prInfo, ...rest);
      }

      // The reset script runs in a switch, after the checkout
      async executeCheckoutScript() {
        if (failures.resetScript) throw failures.resetScript;
      }
    }
    const config = {
      github_token: 'test-token',
      repos: {
        [REPOSITORY]: {
          path: clone, worktree_directory: path.join(tmp, 'worktrees'), pool_size: poolSize, reset_script: 'reset',
          worktree_name_template: nameTemplate,
        },
      },
    };
    const lifecycle = new WorktreePoolLifecycle(db, config, { pid, GitWorktreeManager: TestManager });
    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('config', config);
    app.set('poolLifecycle', lifecycle);
    app.use(setupRoutes);
    const server = {
      lifecycle,
      failures,
      http: await listenOnLoopback(app),
      holdFetch(number) {
        const g = gate();
        gates.push(g);
        fetchGates.set(number, g);
        return g;
      },
    };
    servers.push(server);
    return server;
  }

  /** Ask for a PR's page setup; resolves to a function that waits for it and returns its status. */
  async function open(server, number) {
    const res = await request(server.http).post(`/api/setup/pr/owner/repo/${number}`);
    expect(res.status).toBe(200);
    if (res.body.existing) return async () => ({ status: 'complete' });
    const running = activeSetups.get(`pr:owner/repo/${number}`)?.promise;
    setups.push(running);
    return async () => {
      await running;
      return (await request(server.http).get(`/api/setup/${res.body.setupId}/status`)).body;
    };
  }

  async function openAndFinish(server, number) {
    const status = await (await open(server, number))();
    expect(status).toMatchObject({ status: 'complete' });
  }

  /** Review a PR and finish with it, so its pool worktree is free. */
  async function reviewedEarlier(server, number) {
    await openAndFinish(server, number);
    expect(await server.lifecycle.releaseAfterHeadless(poolRowOf(number).id)).toBe(true);
  }

  const poolRows = () => db.prepare('SELECT * FROM worktree_pool ORDER BY created_at').all();
  const poolRowOf = number => db.prepare('SELECT * FROM worktree_pool WHERE current_pr_number = ?').get(number);
  const recordOf = number => db.prepare('SELECT * FROM worktrees WHERE pr_number = ?').get(number);

  /** The PR has a folder and that folder holds the PR's files. */
  function expectOwnFiles(number) {
    const record = recordOf(number);
    expect(record, `PR ${number} has a folder`).toBeTruthy();
    expect(git(record.path, 'rev-parse', 'HEAD')).toBe(heads[number]);
    expect(fs.readFileSync(path.join(record.path, 'file.txt'), 'utf8')).toBe(`PR ${number}\n`);
  }

  /** Start opening PR 101 and stop while it is fetching into PR 102's old folder. */
  async function switchTo101(server) {
    const old = poolRowOf(102);
    const fetching = server.holdFetch(101);
    const finish = await open(server, 101);
    await fetching.reached;
    expect(poolRows().find(r => r.id === old.id).status).toBe('switching');
    return {
      old,
      finish: async () => {
        fetching.release();
        expect(await finish()).toMatchObject({ status: 'complete' });
        expect(poolRowOf(101)).toMatchObject({ id: old.id, path: old.path, status: 'in_use' });
        expect(recordOf(101)).toMatchObject({ id: old.id, path: old.path });
      },
    };
  }

  it('two processes: the review that takes the folder keeps its files', async () => {
    const terminal = await startServer(PID, 1);
    const server = await startServer(OTHER_PID, 1);
    await reviewedEarlier(terminal, 102);
    const first = await switchTo101(terminal);

    // 102 is still fetching when 101 is ready, and finishes while 101 is being reviewed
    const fetching = server.holdFetch(102);
    const second = await open(server, 102);
    await fetching.reached;
    await first.finish();
    expectOwnFiles(101);
    fetching.release();
    expect(await second()).toMatchObject({ status: 'complete' });

    expectOwnFiles(101);
    expectOwnFiles(102);
  });

  it('one server, one folder: each PR ends up with its own files', async () => {
    const server = await startServer(PID, 1);
    await reviewedEarlier(server, 102);
    const first = await switchTo101(server);

    await openAndFinish(server, 102);
    expectOwnFiles(102);
    expect(recordOf(102).path).not.toBe(first.old.path);

    await first.finish();
    expectOwnFiles(101);
    expectOwnFiles(102);
  });

  it('another folder free: the PR opens in that one', async () => {
    const server = await startServer(PID, 2);
    // Both opened before either is freed, so that each has its own folder
    await openAndFinish(server, 102);
    await openAndFinish(server, 103);
    for (const row of poolRows()) await server.lifecycle.releaseAfterHeadless(row.id);
    const free = poolRowOf(103);
    const first = await switchTo101(server);

    await openAndFinish(server, 102);
    expect(poolRowOf(102)).toMatchObject({ id: free.id, status: 'in_use' });
    expectOwnFiles(102);

    await first.finish();
    expectOwnFiles(101);
    expectOwnFiles(102);
  });

  it('room in the pool: the PR gets a new folder and the busy one keeps its record', async () => {
    const server = await startServer(PID, 2);
    await reviewedEarlier(server, 102);
    const first = await switchTo101(server);

    await openAndFinish(server, 102);
    expect(poolRows()).toHaveLength(2);
    expect(poolRowOf(102)).toMatchObject({ status: 'in_use', path: recordOf(102).path });
    expectOwnFiles(102);
    expect(db.prepare('SELECT path FROM worktrees WHERE id = ?').get(first.old.id)).toEqual({ path: first.old.path });

    await first.finish();
    expectOwnFiles(101);
    expectOwnFiles(102);
  });

  it.each([
    ['its old PR', 103],
    ['another PR', 101],
  ])('a switch that fails after the checkout frees the folder with no PR, and %s can take it', async (_label, next) => {
    const server = await startServer(PID, 1);
    await reviewedEarlier(server, 103);
    const old = poolRowOf(103);

    server.failures.resetScript = new Error('reset script failed');
    const failed = await (await open(server, 102))();
    expect(failed).toMatchObject({ status: 'error', error: expect.stringContaining('reset script failed') });
    // The folder already holds 102's files, so it must not count as 103's
    expect(git(old.path, 'rev-parse', 'HEAD')).toBe(heads[102]);
    expect(poolRows()).toEqual([expect.objectContaining({
      id: old.id, status: 'available', current_pr_number: null, holder_pid: null,
    })]);
    expect(recordOf(103)).toBeUndefined();
    expect(recordOf(102)).toBeUndefined();

    server.failures.resetScript = null;
    await openAndFinish(server, next);
    expect(poolRows()).toEqual([expect.objectContaining({ id: old.id, status: 'in_use', current_pr_number: next })]);
    expect(recordOf(next).path).toBe(old.path);
    expectOwnFiles(next);
  });

  describe('the PR has two pool folders', () => {
    /**
     * Two processes open PR 102 at once and each creates a folder for it. The one
     * that finishes last has the PR's record. Its review then ends, and the other
     * review stays open.
     */
    async function openedTwice() {
      const ended = await startServer(PID, 2);
      const stillOpen = await startServer(OTHER_PID, 2);
      const finishes = [];
      for (const server of [stillOpen, ended]) {
        const fetching = server.holdFetch(102);
        const finish = await open(server, 102);
        await fetching.reached;
        // The test process has one map of running setups; two processes have one each
        activeSetups.clear();
        finishes.push(async () => {
          fetching.release();
          expect(await finish()).toMatchObject({ status: 'complete' });
        });
      }
      for (const finish of finishes) await finish();

      const old = poolRows().find(r => r.holder_pid === PID);
      const other = poolRows().find(r => r.holder_pid === OTHER_PID);
      expect([old.current_pr_number, other.current_pr_number]).toEqual([102, 102]);
      expect(recordOf(102).id).toBe(old.id);
      expect(await ended.lifecycle.releaseAfterHeadless(old.id)).toBe(true);
      return { ended, stillOpen, old, other };
    }

    /** The open review finds its folder, and opening the PR again gives that folder too. */
    async function expectOtherFolder(server, other) {
      const found = await new GitWorktreeManager(db).getWorktreePath({ owner: 'owner', repo: 'repo', number: 102 });
      expect(found).toBe(other.path);
      await openAndFinish(server, 102);
      expect(recordOf(102)).toMatchObject({ id: other.id, path: other.path });
      expect(poolRows().find(r => r.id === other.id)).toMatchObject({ status: 'in_use', current_pr_number: 102 });
      expectOwnFiles(102);
    }

    it('one is switched to another PR: the PR opens in the other, during the switch and after it', async () => {
      const { ended, stillOpen, old, other } = await openedTwice();
      const fetching = ended.holdFetch(101);
      const finish = await open(ended, 101);
      await fetching.reached;
      expect(poolRows().find(r => r.id === old.id).status).toBe('switching');
      await expectOtherFolder(stillOpen, other);

      fetching.release();
      expect(await finish()).toMatchObject({ status: 'complete' });
      expect(recordOf(101).id).toBe(old.id);
      expectOwnFiles(101);
      await expectOtherFolder(stillOpen, other);
    });

    it('one is switched to another PR and that fails: the PR opens in the other', async () => {
      const { ended, stillOpen, old, other } = await openedTwice();
      ended.failures.resetScript = new Error('reset script failed');
      expect(await (await open(ended, 101))()).toMatchObject({ status: 'error' });
      expect(poolRows().find(r => r.id === old.id)).toMatchObject({ status: 'available', current_pr_number: null });
      await expectOtherFolder(stillOpen, other);
    });
  });

  describe.each(['a name template without {id}', 'an old owner-repo-number folder'])('a pool folder named after the PR: %s', (kind) => {
    /** Two processes, and a free pool folder that is named after PR 102 and was last used for it. */
    async function namedAfter102() {
      const template = kind.startsWith('a name template') ? '{repo}-{pr_number}' : undefined;
      const name = template ? 'repo-102' : 'owner-repo-102';
      if (!template) git(clone, 'worktree', 'add', '-q', '--detach', path.join(tmp, 'worktrees', name), 'origin/main');
      const first = await startServer(PID, 1, template);
      const second = await startServer(OTHER_PID, 1, template);
      await reviewedEarlier(first, 102);
      expect(path.basename(poolRowOf(102).path)).toBe(name);
      return { first, second };
    }

    it('the PR opened during the switch gets another folder', async () => {
      const { first, second } = await namedAfter102();
      const switching = await switchTo101(first);

      await openAndFinish(second, 102);
      expect(recordOf(102).path).not.toBe(switching.old.path);

      await switching.finish();
      expectOwnFiles(101);
      expectOwnFiles(102);
    });

    it('the PR opened after the switch gets another folder', async () => {
      const { first, second } = await namedAfter102();
      const old = poolRowOf(102);
      await openAndFinish(first, 101);
      expect(poolRowOf(101).path).toBe(old.path);

      await openAndFinish(second, 102);
      expect(recordOf(102).path).not.toBe(old.path);
      expectOwnFiles(101);
      expectOwnFiles(102);
    });
  });
});
