// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
//
// Two pair-review processes sharing one database (#632, #633). Each "process" is a
// real WorktreePoolLifecycle with its own pid, its own in-memory usage tracker
// and real repositories on one shared test database. Only git and
// the filesystem are mocked. Every process runs resetAndRehydrate() before it
// acquires anything, as src/main.js and src/server.js do.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { WorktreePoolLifecycle } = require('../../src/git/worktree-pool-lifecycle');
const { GRACE_PERIOD_MS } = require('../../src/git/worktree-pool-usage');
const { WorktreePoolRepository, WorktreeRepository } = require('../../src/database');
const { createTestDatabase, closeTestDatabase } = require('../utils/schema');

const PID_A = 1111;
const PID_B = 2222;
const PEER_PID = 3333;
const BOOT_MS = Date.parse('2020-01-01T00:00:00.000Z');
const REPOSITORY = 'owner/repo';
const POOL_OPTIONS = { poolSize: 1, worktreeConfig: {}, checkoutTimeout: 1000 };
const prData = { head: { sha: 'head-sha', ref: 'feature' }, base: { sha: 'base-sha', ref: 'main' } };

function prInfo(prNumber) {
  return { owner: 'owner', repo: 'repo', prNumber, repository: REPOSITORY };
}

/** A promise plus a signal that fires when the gated call is reached. */
function gate() {
  let release;
  let fail;
  let reach;
  const released = new Promise((res, rej) => { release = res; fail = rej; });
  const reached = new Promise((res) => { reach = res; });
  return {
    reached,
    release,
    fail,
    /** Use as a mock implementation: signal arrival, then wait for release. */
    impl: () => { reach(); return released; },
  };
}

describe('pool worktrees across two processes sharing one database', () => {
  let db;
  let livePids;
  const processes = [];

  beforeEach(() => {
    db = createTestDatabase();
    livePids = new Set([PID_A, PID_B, PEER_PID]);
  });

  afterEach(() => {
    for (const p of processes.splice(0)) {
      p.lifecycle._usageTracker.reset();
    }
    closeTestDatabase(db);
  });

  /** Build one pair-review "process": a real lifecycle with mocked git/fs. */
  function makeProcess(pid) {
    const git = {
      revparse: vi.fn().mockResolvedValue('some-other-sha'),
      reset: vi.fn().mockResolvedValue(undefined),
      clean: vi.fn().mockResolvedValue(undefined),
      checkout: vi.fn().mockResolvedValue(undefined),
    };
    const manager = {
      createWorktreeForPR: vi.fn(async (info, _data, _repoPath, opts = {}) => {
        const id = opts.explicitId || `nonpool-${pid}-${info.number}`;
        return { path: `/tmp/${id}`, id };
      }),
      refreshWorktree: vi.fn().mockResolvedValue(undefined),
      resolveRemoteForPR: vi.fn().mockResolvedValue('origin'),
      fetchPRHead: vi.fn().mockResolvedValue({ remote: 'origin', checkoutTarget: 'head-sha' }),
      ensureBaseShaAvailable: vi.fn().mockResolvedValue(undefined),
      getPRHeadSha: vi.fn((data) => data?.head?.sha || ''),
      getPRBaseSha: vi.fn((data) => data?.base?.sha || ''),
      executeCheckoutScript: vi.fn().mockResolvedValue(undefined),
      cleanupWorktree: vi.fn().mockResolvedValue(undefined),
    };
    function GitWorktreeManager() { Object.assign(this, manager); }
    const lifecycle = new WorktreePoolLifecycle(db, {}, {
      fs: { existsSync: () => true },
      simpleGit: () => git,
      GitWorktreeManager,
      pid,
      isProcessAlive: (p) => livePids.has(p),
      getBootTimeMs: () => BOOT_MS,
    });
    const proc = { lifecycle, git, manager };
    processes.push(proc);
    return proc;
  }

  /** Seed an existing pool worktree, available and carrying `prNumber`. */
  function seedAvailablePoolWorktree(id, prNumber) {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO worktrees (id, pr_number, repository, branch, path, created_at, last_accessed_at)
      VALUES (?, ?, ?, 'old-branch', ?, ?, ?)`).run(id, prNumber, REPOSITORY, `/tmp/${id}`, now, now);
    db.prepare(`INSERT INTO worktree_pool (id, repository, path, status, current_pr_number, created_at)
      VALUES (?, ?, ?, 'available', ?, ?)`).run(id, REPOSITORY, `/tmp/${id}`, prNumber, now);
  }

  function seedReview(prNumber) {
    return db.prepare(`INSERT INTO reviews (pr_number, repository, status, review_type) VALUES (?, ?, 'draft', 'pr')`)
      .run(prNumber, REPOSITORY).lastInsertRowid;
  }

  function poolRows() {
    return db.prepare('SELECT * FROM worktree_pool ORDER BY id').all();
  }

  function poolRow(id) {
    return db.prepare('SELECT * FROM worktree_pool WHERE id = ?').get(id);
  }

  /** B cannot get A's row for any of these PRs: it falls back to a non-pool worktree and the row is untouched. */
  async function expectBCannotClaim(b, prNumbers) {
    const before = poolRows();
    for (const prNumber of prNumbers) {
      const result = await b.lifecycle.acquireForPR(prInfo(prNumber), prData, '/repo', POOL_OPTIONS);
      expect(result.worktreeId).toBe(`nonpool-${PID_B}-${prNumber}`);
      expect(poolRows()).toEqual(before);
    }
  }

  describe('B starts up while A holds a row it has not yet given a review owner', () => {
    it('creating: B keeps A\'s placeholder and cannot claim the slot', async () => {
      const a = makeProcess(PID_A);
      await a.lifecycle.resetAndRehydrate();
      const create = gate();
      a.manager.createWorktreeForPR.mockImplementation(create.impl);
      const aAcquire = a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
      await create.reached;

      const [placeholder] = poolRows();
      expect(placeholder.status).toBe('creating');
      expect(placeholder.holder_pid).toBe(PID_A);
      const before = poolRows();

      const b = makeProcess(PID_B);
      await expect(b.lifecycle.resetAndRehydrate()).resolves.toEqual([]);
      expect(poolRows()).toEqual(before);
      await expectBCannotClaim(b, [2]);

      create.release({ path: '/tmp/pool-a', id: placeholder.id });
      await expect(aAcquire).resolves.toEqual({ worktreePath: '/tmp/pool-a', worktreeId: placeholder.id });
      const row = poolRow(placeholder.id);
      expect(row.status).toBe('in_use');
      expect(row.current_pr_number).toBe(1);
      expect(row.path).toBe('/tmp/pool-a');
      expect(row.holder_pid).toBe(PID_A);
    });

    it('switching: B leaves the row switching and cannot claim it, even for the PR the row still carries', async () => {
      seedAvailablePoolWorktree('pool-1', 7);
      const a = makeProcess(PID_A);
      await a.lifecycle.resetAndRehydrate();
      const fetch = gate();
      a.manager.fetchPRHead.mockImplementation(fetch.impl);
      const aAcquire = a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
      await fetch.reached;

      expect(poolRow('pool-1').status).toBe('switching');
      expect(poolRow('pool-1').holder_pid).toBe(PID_A);
      expect(poolRow('pool-1').current_pr_number).toBe(7);
      const before = poolRows();

      const b = makeProcess(PID_B);
      await expect(b.lifecycle.resetAndRehydrate()).resolves.toEqual([]);
      expect(poolRows()).toEqual(before);
      // PR 7 is what the row still carries: claimByPR's status filter must refuse it
      await expectBCannotClaim(b, [7, 2]);

      fetch.release({ remote: 'origin', checkoutTarget: 'head-sha' });
      await expect(aAcquire).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });
      const row = poolRow('pool-1');
      expect(row.status).toBe('in_use');
      expect(row.current_pr_number).toBe(1);
      expect(row.holder_pid).toBe(PID_A);
    });

    it('in_use before setReviewOwner: B does not reset the row and cannot claim it for a different PR', async () => {
      seedAvailablePoolWorktree('pool-1', 7);
      const a = makeProcess(PID_A);
      await a.lifecycle.resetAndRehydrate();
      await a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);

      const acquired = poolRow('pool-1');
      expect(acquired.status).toBe('in_use');
      expect(acquired.current_review_id === null).toBe(true);
      expect(acquired.holder_pid).toBe(PID_A);
      const before = poolRows();

      const b = makeProcess(PID_B);
      await expect(b.lifecycle.resetAndRehydrate()).resolves.toEqual([]);
      expect(poolRows()).toEqual(before);
      await expectBCannotClaim(b, [2, 7]);
    });
  });

  it('B starts after A set the review owner: B\'s idle timer cannot free A\'s row', async () => {
    vi.useFakeTimers();
    try {
      seedAvailablePoolWorktree('pool-1', 7);
      const reviewId = seedReview(1);
      const a = makeProcess(PID_A);
      await a.lifecycle.resetAndRehydrate();
      await a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
      await a.lifecycle.setReviewOwner('pool-1', reviewId);
      const before = poolRow('pool-1');

      const b = makeProcess(PID_B);
      // A is alive: B neither resets nor preserves (so arms no timer for) A's row
      await expect(b.lifecycle.resetAndRehydrate()).resolves.toEqual([]);
      expect(poolRow('pool-1')).toEqual(before);

      // B has a real browser session on the review, then it closes: B arms a grace timer
      const markAvailable = vi.spyOn(b.lifecycle.poolRepo, 'markAvailable');
      await expect(b.lifecycle.startSession(reviewId, 'ws-b')).resolves.toEqual({ worktreeId: 'pool-1' });
      b.lifecycle.endSession('pool-1', 'ws-b');
      expect(b.lifecycle._usageTracker.isInUse('pool-1')).toBe(true);

      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS * 2);

      // B's onIdle ran and was refused
      expect(markAvailable).toHaveBeenCalledWith('pool-1', PID_B);
      await expect(markAvailable.mock.results[0].value).resolves.toBe(false);
      const row = poolRow('pool-1');
      expect(row).toEqual(before);
      expect(row.status).toBe('in_use');
      expect(row.holder_pid).toBe(PID_A);
      expect(row.current_review_id).toBe(Number(reviewId));
    } finally {
      vi.useRealTimers();
    }
  });

  // A temporary folder is one made outside the pool because the pool was full.
  describe('a switch while another process has the PR in a temporary folder', () => {
    const PEER_PR = 15;
    const PR = 12;
    let a;
    let b;

    beforeEach(async () => {
      seedAvailablePoolWorktree('pool-1', 9);
      a = makeProcess(PID_A);
      b = makeProcess(PID_B);
      // As createWorktreeForPR does: the record is stored once the folder is ready
      b.manager.createWorktreeForPR.mockImplementation(async (info) => {
        const record = await storeB(info.number);
        return { path: record.path, id: record.id };
      });
      await a.lifecycle.resetAndRehydrate();
      await b.lifecycle.resetAndRehydrate();
    });

    function storeB(prNumber) {
      return new WorktreeRepository(db).getOrCreate({
        prNumber, repository: REPOSITORY, branch: 'feature', path: '/tmp/temp-b',
      });
    }

    function acquire(proc, prNumber, options = {}) {
      return proc.lifecycle.acquireForPR(prInfo(prNumber), prData, '/repo', { ...POOL_OPTIONS, ...options });
    }

    /** Neither folder was removed, and each has exactly one record. */
    function expectBothFoldersKept() {
      expect(a.manager.cleanupWorktree).not.toHaveBeenCalled();
      const rows = db.prepare('SELECT id, pr_number, path FROM worktrees ORDER BY path').all();
      expect(rows.map(r => r.path)).toEqual(['/tmp/pool-1', '/tmp/temp-b']);
      expect(rows[0]).toMatchObject({ id: 'pool-1', pr_number: PR });
      expect(rows[1].pr_number).toBeLessThan(0);
    }

    it('keeps B\'s folder when a slot frees and A switches it to B\'s PR', async () => {
      const peer = makeProcess(PEER_PID);
      await peer.lifecycle.resetAndRehydrate();
      await acquire(peer, PEER_PR);
      await expect(acquire(b, PR)).resolves.toMatchObject({ worktreePath: '/tmp/temp-b' });
      await peer.lifecycle.releaseAfterHeadless('pool-1');

      await expect(acquire(a, PR)).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });

      expectBothFoldersKept();
      await storeB(PR); // B stores the pull request data after its folder is ready
      expectBothFoldersKept();
    });

    it('keeps B\'s folder when B gets it while A is still in its reset script', async () => {
      const script = gate();
      a.manager.executeCheckoutScript.mockImplementation(script.impl);
      const aAcquire = acquire(a, PR, { resetScript: 'reset.sh' });
      await script.reached;
      await acquire(b, PR);

      script.release();
      await aAcquire;

      expectBothFoldersKept();
    });

    it('records both folders when B\'s is ready only after A\'s switch', async () => {
      const create = gate();
      b.manager.createWorktreeForPR.mockImplementation(create.impl);
      const script = gate();
      a.manager.executeCheckoutScript.mockImplementation(script.impl);
      const aAcquire = acquire(a, PR, { resetScript: 'reset.sh' });
      await script.reached;
      const bAcquire = acquire(b, PR);
      await create.reached;
      script.release();
      await aAcquire;

      const record = await storeB(PR);
      create.release({ path: record.path, id: record.id });
      await bAcquire;
      await storeB(PR);
      // A stores its own pull request data last
      await new WorktreeRepository(db).getOrCreate({
        prNumber: PR, repository: REPOSITORY, branch: 'feature', path: '/tmp/pool-1',
      });

      expectBothFoldersKept();
    });
  });

  it('starting from an empty pool, keeps a record of both folders when B stores its temporary one before A finishes', async () => {
    const PR = 12;
    const store = (path, explicitId) => new WorktreeRepository(db).getOrCreate({
      prNumber: PR, repository: REPOSITORY, branch: 'feature', path, explicitId,
    });
    const a = makeProcess(PID_A);
    const b = makeProcess(PID_B);
    await a.lifecycle.resetAndRehydrate();
    await b.lifecycle.resetAndRehydrate();
    const create = gate();
    // As createWorktreeForPR does: the record is stored once the folder is ready
    a.manager.createWorktreeForPR.mockImplementation(async (_info, _data, _repoPath, { explicitId }) => {
      await create.impl();
      const record = await store('/tmp/pool-a', explicitId);
      return { path: record.path, id: record.id };
    });
    b.manager.createWorktreeForPR.mockImplementation(async () => {
      const record = await store('/tmp/temp-b');
      return { path: record.path, id: record.id };
    });

    const aAcquire = a.lifecycle.acquireForPR(prInfo(PR), prData, '/repo', POOL_OPTIONS);
    await create.reached; // A has reserved the only slot
    await expect(b.lifecycle.acquireForPR(prInfo(PR), prData, '/repo', POOL_OPTIONS))
      .resolves.toMatchObject({ worktreePath: '/tmp/temp-b' });
    const tempId = db.prepare('SELECT id FROM worktrees').get().id;
    create.release();
    const { worktreeId: poolId } = await aAcquire;

    const expectBothRecorded = () => {
      const rows = db.prepare('SELECT id, pr_number, path FROM worktrees ORDER BY path').all();
      expect(rows).toEqual([
        { id: poolId, pr_number: PR, path: '/tmp/pool-a' },
        { id: tempId, pr_number: expect.any(Number), path: '/tmp/temp-b' },
      ]);
      expect(rows[1].pr_number).toBeLessThan(0);
    };
    expectBothRecorded();
    // Each stores its pull request data afterwards, without the pool ID
    await store('/tmp/temp-b');
    await store('/tmp/pool-a');
    expectBothRecorded();
  });

  /** A acquires pool-1 for PR 1 (switching it from PR 7) and owns the review. */
  async function aHoldsPR1() {
    seedAvailablePoolWorktree('pool-1', 7);
    const reviewId = seedReview(1);
    const a = makeProcess(PID_A);
    await a.lifecycle.resetAndRehydrate();
    await a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
    await a.lifecycle.setReviewOwner('pool-1', reviewId);
    return { a, reviewId };
  }

  describe('B reviews the PR A already has in a pool worktree', () => {
    const REFUSAL = `PR #1 is already open or being reviewed in another pair-review process (pid ${PID_A}).`;

    async function startB() {
      const b = makeProcess(PID_B);
      await b.lifecycle.resetAndRehydrate();
      return b;
    }

    function acquirePR1(proc, options = {}) {
      return proc.lifecycle.acquireForPR(prInfo(1), prData, '/repo', { ...POOL_OPTIONS, ...options });
    }

    /** B ran no git, made no folder, and wrote nothing. */
    function expectUntouched(b, before) {
      for (const op of Object.values(b.git)) expect(op).not.toHaveBeenCalled();
      for (const op of Object.values(b.manager)) expect(op).not.toHaveBeenCalled();
      expect({ pool: poolRows(), worktrees: db.prepare('SELECT * FROM worktrees ORDER BY id').all() }).toEqual(before);
    }

    function snapshot() {
      return { pool: poolRows(), worktrees: db.prepare('SELECT * FROM worktrees ORDER BY id').all() };
    }

    it('refuses while A is alive, and leaves A\'s row and folder alone, however often it is tried', async () => {
      const { a } = await aHoldsPR1();
      const b = await startB();
      const before = snapshot();

      for (let attempt = 1; attempt <= 3; attempt++) {
        await expect(acquirePR1(b)).rejects.toThrow(REFUSAL);
        expectUntouched(b, before);
      }

      // A still holds the row; once A releases it, B can review the PR
      await expect(a.lifecycle.releaseAfterHeadless('pool-1')).resolves.toBe(true);
      await expect(acquirePR1(b)).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });
      expect(poolRow('pool-1').holder_pid).toBe(PID_B);
    });

    it('refuses before A has set a review owner', async () => {
      seedAvailablePoolWorktree('pool-1', 7);
      const a = makeProcess(PID_A);
      await a.lifecycle.resetAndRehydrate();
      await acquirePR1(a);
      const b = await startB();
      const before = snapshot();

      await expect(acquirePR1(b)).rejects.toThrow(REFUSAL);

      expectUntouched(b, before);
    });

    it('does not use another slot instead, whether one is available or the pool has room', async () => {
      await aHoldsPR1();
      seedAvailablePoolWorktree('pool-2', 8);
      const b = await startB();
      const before = snapshot();

      await expect(acquirePR1(b, { poolSize: 3 })).rejects.toThrow(REFUSAL);

      expectUntouched(b, before);
    });

    it('takes the row over when A has exited', async () => {
      await aHoldsPR1();
      const b = await startB(); // while A is alive, so startup leaves the row alone
      livePids.delete(PID_A);

      await expect(acquirePR1(b)).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });

      expect(b.manager.refreshWorktree).toHaveBeenCalledTimes(1);
      expect(poolRow('pool-1')).toMatchObject({ status: 'in_use', current_pr_number: 1, holder_pid: PID_B });
    });

    it('takes the row over when the claim is from before the OS booted, even if the pid is alive again', async () => {
      await aHoldsPR1();
      const b = await startB();
      db.prepare('UPDATE worktree_pool SET holder_claimed_at = ?').run(new Date(BOOT_MS - 1000).toISOString());

      await expect(acquirePR1(b)).resolves.toMatchObject({ worktreeId: 'pool-1' });

      expect(poolRow('pool-1').holder_pid).toBe(PID_B);
    });

    it('takes an in_use row with no recorded holder, as before', async () => {
      await aHoldsPR1();
      const b = await startB();
      db.prepare('UPDATE worktree_pool SET holder_pid = NULL, holder_claimed_at = NULL').run();

      await expect(acquirePR1(b)).resolves.toMatchObject({ worktreeId: 'pool-1' });

      expect(poolRow('pool-1').holder_pid).toBe(PID_B);
    });

    it('lets A itself review the PR again', async () => {
      const { a } = await aHoldsPR1();

      await expect(acquirePR1(a)).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });

      expect(a.manager.refreshWorktree).toHaveBeenCalledTimes(1);
      expect(poolRow('pool-1')).toMatchObject({ status: 'in_use', holder_pid: PID_A });
    });
  });

  describe('a server prepares a PR for a browser tab', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    async function startB() {
      const b = makeProcess(PID_B);
      await b.lifecycle.resetAndRehydrate();
      return b;
    }

    function acquirePR1(proc) {
      return proc.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
    }

    it('frees the row after the grace period when the tab never connects, and another process can take it', async () => {
      const { a } = await aHoldsPR1();
      const b = await startB();
      a.lifecycle.releaseIfUnused('pool-1');

      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS - 1);
      expect(poolRow('pool-1')).toMatchObject({ status: 'in_use', holder_pid: PID_A });
      await expect(acquirePR1(b)).rejects.toThrow(`pid ${PID_A}`);

      await vi.advanceTimersByTimeAsync(1);
      expect(poolRow('pool-1')).toMatchObject({ status: 'available', holder_pid: null });
      await expect(acquirePR1(b)).resolves.toMatchObject({ worktreeId: 'pool-1' });
      expect(poolRow('pool-1').holder_pid).toBe(PID_B);
    });

    it.each([
      ['tab', (a, reviewId) => a.lifecycle.startSession(reviewId, 'ws-a')],
      ['analysis', (a, reviewId) => a.lifecycle.startAnalysis(reviewId, 'analysis-a')],
    ])('keeps the row when a %s starts within the grace period', async (_name, start) => {
      const { a, reviewId } = await aHoldsPR1();
      const before = poolRow('pool-1');
      a.lifecycle.releaseIfUnused('pool-1');
      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS - 1);

      await start(a, reviewId);
      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS * 2);

      expect(poolRow('pool-1')).toEqual(before);
    });

    it('keeps the row when a tab was already connected', async () => {
      const { a, reviewId } = await aHoldsPR1();
      await a.lifecycle.startSession(reviewId, 'ws-a');
      const before = poolRow('pool-1');

      a.lifecycle.releaseIfUnused('pool-1');
      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS * 2);

      expect(poolRow('pool-1')).toEqual(before);
    });

    it('starts no timer for a terminal headless run, which only acquires the row and sets its review owner', async () => {
      const { a } = await aHoldsPR1();
      const before = poolRow('pool-1');

      expect(a.lifecycle._usageTracker.isInUse('pool-1')).toBe(false);
      await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS * 2);

      expect(poolRow('pool-1')).toEqual(before);
    });
  });

  describe('acquire-time races in one process', () => {
    it('a claim cancels the pending grace timer, so it cannot fire during a held refresh', async () => {
      vi.useFakeTimers();
      try {
        const { a, reviewId } = await aHoldsPR1();
        // The browser tab closed: a grace timer is pending for pool-1
        await a.lifecycle.startSession(reviewId, 'ws-a');
        a.lifecycle.endSession('pool-1', 'ws-a');
        const markAvailable = vi.spyOn(a.lifecycle.poolRepo, 'markAvailable');

        const refresh = gate();
        a.manager.refreshWorktree.mockImplementation(refresh.impl);
        const reacquire = a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
        await refresh.reached;

        await vi.advanceTimersByTimeAsync(GRACE_PERIOD_MS * 2);

        expect(markAvailable).not.toHaveBeenCalled();
        expect(poolRow('pool-1').status).toBe('in_use');
        expect(poolRow('pool-1').holder_pid).toBe(PID_A);

        refresh.release(undefined);
        await expect(reacquire).resolves.toEqual({ worktreePath: '/tmp/pool-1', worktreeId: 'pool-1' });
        const row = poolRow('pool-1');
        expect(row.status).toBe('in_use');
        expect(row.current_pr_number).toBe(1);
        expect(row.holder_pid).toBe(PID_A);
      } finally {
        vi.useRealTimers();
      }
    });

    it('throws when the row is taken over during the refresh, and leaves the new holder\'s row alone', async () => {
      const { a } = await aHoldsPR1();
      const refresh = gate();
      a.manager.refreshWorktree.mockImplementation(refresh.impl);
      const reacquire = a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS);
      await refresh.reached;

      // Mid-refresh the row is freed (a user delete) and a peer claims it to switch to another PR
      const peerRepo = new WorktreePoolRepository(db);
      await peerRepo.forceMarkAvailable('pool-1');
      const peerClaim = await peerRepo.claimAvailable(REPOSITORY, PEER_PID);
      expect(peerClaim.id).toBe('pool-1');
      const peerRow = poolRow('pool-1');

      refresh.release(undefined);
      await expect(reacquire).rejects.toThrow('pool worktree pool-1 was taken over during refresh');

      expect(poolRow('pool-1')).toEqual(peerRow);
      expect(poolRow('pool-1').status).toBe('switching');
      expect(poolRow('pool-1').holder_pid).toBe(PEER_PID);
    });

    it('frees the row when the refresh throws and this process is not using it', async () => {
      const { a } = await aHoldsPR1();
      a.manager.refreshWorktree.mockRejectedValue(new Error('fetch exploded'));

      await expect(a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS)).rejects.toThrow('fetch exploded');

      const row = poolRow('pool-1');
      expect(row.status).toBe('available');
      expect(row.holder_pid === null).toBe(true);
      expect(row.holder_claimed_at === null).toBe(true);
    });

    it('keeps an in_use row with no recorded holder when the refresh throws: an older version may be using it', async () => {
      const { a } = await aHoldsPR1();
      db.prepare('UPDATE worktree_pool SET holder_pid = NULL, holder_claimed_at = NULL').run();
      const before = poolRow('pool-1');
      a.manager.refreshWorktree.mockRejectedValue(new Error('fetch exploded'));

      await expect(a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS)).rejects.toThrow('fetch exploded');

      expect(before.status).toBe('in_use');
      expect(poolRow('pool-1')).toEqual(before);
    });

    it('keeps the row when the refresh throws but this process still has a session on it', async () => {
      const { a, reviewId } = await aHoldsPR1();
      await a.lifecycle.startSession(reviewId, 'ws-a');
      a.manager.refreshWorktree.mockRejectedValue(new Error('fetch exploded'));

      await expect(a.lifecycle.acquireForPR(prInfo(1), prData, '/repo', POOL_OPTIONS)).rejects.toThrow('fetch exploded');

      const row = poolRow('pool-1');
      expect(row.status).toBe('in_use');
      expect(row.current_pr_number).toBe(1);
      expect(row.holder_pid).toBe(PID_A);
    });
  });
});
