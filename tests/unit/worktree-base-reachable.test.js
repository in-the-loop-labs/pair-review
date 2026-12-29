// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const simpleGit = require('simple-git');
const { GitWorktreeManager, MISSING_COMMIT_ERROR_CODE } = require('../../src/git/worktree');
const { WorktreePoolLifecycle } = require('../../src/git/worktree-pool-lifecycle');

// Real git repositories: the failure this covers is git's, not a mock's.
// "up" is the remote; "down" is a clone that fell behind and then received
// the base commit without its parent, as a fetch that stopped after its
// inline pack (but before its packfile-URI packs) leaves it.

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commit(cwd, content) {
  fs.writeFileSync(path.join(cwd, 'f.txt'), content);
  git(cwd, 'add', 'f.txt');
  git(cwd, 'commit', '-q', '-m', content);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** Copy one loose object from repo `from` into repo `to`. */
function copyLooseObject(from, to, sha) {
  const rel = path.join('.git', 'objects', sha.slice(0, 2), sha.slice(2));
  fs.mkdirSync(path.dirname(path.join(to, rel)), { recursive: true });
  fs.copyFileSync(path.join(from, rel), path.join(to, rel));
}

describe('GitWorktreeManager base reachability (real git)', () => {
  let tmp;
  let up;
  let down;
  let base;
  let manager;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-base-reachable-'));
    up = path.join(tmp, 'up');
    down = path.join(tmp, 'down');
    fs.mkdirSync(up);
    git(up, 'init', '-q', '-b', 'main');
    commit(up, 'one');
    commit(up, 'two');
    git(tmp, 'clone', '-q', up, down);
    commit(up, 'three');
    base = commit(up, 'four');
    commit(up, 'five');
    manager = new GitWorktreeManager(null, { worktreeBaseDir: path.join(tmp, 'worktrees') });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const prData = () => ({ base_sha: base, base_branch: 'main', head_sha: 'unused' });

  function receiveBaseWithoutParent() {
    copyLooseObject(up, down, base);
    expect(git(down, 'cat-file', '-t', base)).toBe('commit');
    expect(() => git(down, 'merge-base', base, 'origin/main')).toThrow(/Could not read/);
  }

  it('repairs a base commit that is present but whose parent is missing', async () => {
    receiveBaseWithoutParent();

    await manager.ensureBaseShaAvailable(manager._gitFor(down), prData(), 'origin');

    // What a checkout script's merge-base needs now works.
    expect(git(down, 'merge-base', base, 'origin/main')).toBe(base);
  });

  it('fails with git\'s own error when the base history cannot be repaired', async () => {
    receiveBaseWithoutParent();
    git(down, 'remote', 'set-url', 'origin', path.join(tmp, 'gone'));

    const error = await manager.ensureBaseShaAvailable(manager._gitFor(down), prData(), 'origin').catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe(MISSING_COMMIT_ERROR_CODE);
    expect(error.commitSha).toBe(base);
    expect(error.message).toContain(`Base SHA ${base} is not reachable from origin/main`);
    expect(error.message).toMatch(/Could not read [0-9a-f]{40}/);
    expect(error.message).toMatch(/fetching main failed: .*gone/s);
    expect(error.message).toMatch(new RegExp(`fetching ${base} failed: .*gone`, 's'));
  });

  it('fetches the base branch when its remote-tracking ref does not exist yet', async () => {
    git(down, 'fetch', '-q', 'origin', base);
    git(down, 'update-ref', '-d', 'refs/remotes/origin/main');

    await manager.ensureBaseShaAvailable(manager._gitFor(down), prData(), 'origin');

    expect(git(down, 'rev-parse', 'refs/remotes/origin/main')).toBe(git(up, 'rev-parse', 'main'));
  });

  it('accepts a complete base that is no longer on the base branch (force-pushed)', async () => {
    git(down, 'fetch', '-q', 'origin', 'main');
    git(up, 'reset', '-q', '--hard', 'HEAD~3');
    commit(up, 'rewritten');
    git(down, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const repoGit = manager._gitFor(down);
    const fetchBaseBranch = vi.spyOn(manager, 'fetchBaseBranch');
    const raw = vi.spyOn(repoGit, 'raw');

    // git reads the base's whole history, so the base is used without a fetch.
    await expect(manager.ensureBaseShaAvailable(repoGit, prData(), 'origin')).resolves.toBeUndefined();

    expect(fetchBaseBranch).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalledWith(expect.arrayContaining(['fetch']));
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('is not on the local origin/main (behind, or force-pushed)'));
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('makes no fetch for a complete base newer than a stale origin/main', async () => {
    // The head fetch brought the base's whole history; origin/main is behind it.
    git(down, 'fetch', '-q', 'origin', base);
    expect(git(down, 'rev-parse', 'origin/main')).not.toBe(git(up, 'rev-parse', 'main'));
    const repoGit = manager._gitFor(down);
    const fetchBaseBranch = vi.spyOn(manager, 'fetchBaseBranch');
    const raw = vi.spyOn(repoGit, 'raw');

    await expect(manager.ensureBaseShaAvailable(repoGit, prData(), 'origin')).resolves.toBeUndefined();

    expect(fetchBaseBranch).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalledWith(expect.arrayContaining(['fetch']));
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('does not fetch when the base is already reachable from the base branch', async () => {
    git(down, 'fetch', '-q', 'origin', 'main');
    const repoGit = manager._gitFor(down);
    const fetchBaseBranch = vi.spyOn(manager, 'fetchBaseBranch');
    const raw = vi.spyOn(repoGit, 'raw');

    await expect(manager.ensureBaseShaAvailable(repoGit, prData(), 'origin')).resolves.toBeUndefined();

    expect(fetchBaseBranch).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalledWith(expect.arrayContaining(['fetch']));
  });

  it('repairs the history with the SHA fetch when the base branch no longer reaches the base', async () => {
    git(up, 'branch', 'keep', base);
    git(up, 'reset', '-q', '--hard', 'HEAD~3');
    commit(up, 'rewritten');
    git(down, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    receiveBaseWithoutParent();

    await manager.ensureBaseShaAvailable(manager._gitFor(down), prData(), 'origin');

    expect(git(down, 'rev-parse', `${base}~1`)).toBe(git(up, 'rev-parse', `${base}~1`));
    expect(git(down, 'log', '--format=%s', base)).toContain('three');
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('is not on the local origin/main'));
  });

  describe('pool worktree switch', () => {
    // A real GitWorktreeManager on a real pool clone (`down`); only the PR head
    // fetch and the database are stubbed.
    function switchPool() {
      const fetchBaseBranch = vi.spyOn(GitWorktreeManager.prototype, 'fetchBaseBranch');
      class Manager extends GitWorktreeManager {
        async resolveRemoteForPR() { return 'origin'; }
        async fetchPRHead() { return { checkoutTarget: base }; }
      }
      const lifecycle = new WorktreePoolLifecycle(null, {}, {
        GitWorktreeManager: Manager,
        simpleGit,
        poolRepo: { markInUse: vi.fn().mockResolvedValue(true), abandonSwitch: vi.fn().mockResolvedValue(true) },
        worktreeRepo: { switchPR: vi.fn().mockResolvedValue(undefined) },
        usageTracker: { clearWorktree: vi.fn() },
      });
      const poolEntry = { id: 'pool-1', path: down };
      const run = lifecycle._switchPoolWorktree(
        poolEntry,
        { id: 'pool-1', path: down },
        { owner: 'o', repo: 'r', prNumber: 7 },
        { base: { sha: base, ref: 'main' }, head: { sha: base, ref: 'feature' } },
        {}
      );
      return { run, fetchBaseBranch };
    }

    it('makes no base fetch when the base is reachable from the base branch', async () => {
      git(down, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
      const { run, fetchBaseBranch } = switchPool();

      await run;

      expect(fetchBaseBranch).not.toHaveBeenCalled();
      expect(git(down, 'rev-parse', 'HEAD')).toBe(base);
    });

    it('makes no base fetch for a complete base newer than a stale origin/main', async () => {
      git(down, 'fetch', '-q', 'origin', base);
      const { run, fetchBaseBranch } = switchPool();

      await run;

      expect(fetchBaseBranch).not.toHaveBeenCalled();
      expect(git(down, 'rev-parse', 'HEAD')).toBe(base);
    });

    it('fetches the base branch when git cannot read the base history, and repairs it', async () => {
      receiveBaseWithoutParent();
      const { run, fetchBaseBranch } = switchPool();

      await run;

      expect(fetchBaseBranch).toHaveBeenCalledTimes(1);
      expect(fetchBaseBranch).toHaveBeenCalledWith(expect.anything(), 'origin', 'main');
      expect(git(down, 'merge-base', base, 'origin/main')).toBe(base);
    });
  });

  it('fails when the base branch has no remote-tracking ref and the SHA fetch fails', async () => {
    // (For a complete base, `git fetch <remote> <sha>` succeeds without the
    // remote, so this needs the half-fetched base.)
    receiveBaseWithoutParent();
    git(down, 'update-ref', '-d', 'refs/remotes/origin/main');
    git(down, 'remote', 'set-url', 'origin', path.join(tmp, 'gone'));

    const error = await manager.ensureBaseShaAvailable(manager._gitFor(down), prData(), 'origin').catch((err) => err);

    expect(error.code).toBe(MISSING_COMMIT_ERROR_CODE);
    expect(error.message).toContain('origin/main does not exist locally');
    expect(error.message).toMatch(new RegExp(`fetching ${base} failed: .*gone`, 's'));
  });
});
