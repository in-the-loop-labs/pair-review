// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * A CLI review of a PR whose pool worktree another live process is using (#633)
 * exits 1 with one clear message, and leaves that process's row and folder alone.
 *
 * The real CLI runs in a temporary HOME against a loopback GitHub API. The other
 * process is this test runner: its pid is alive and is not the CLI's.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, execFileSync } from 'child_process';
import { once } from 'events';
import express from 'express';
import fs from 'fs';
import path from 'path';
import os from 'os';

const Database = require('better-sqlite3');
const { listenOnLoopback, closeServer } = require('../utils/loopback-server');

const REPO_ROOT = path.join(__dirname, '../..');
/** Each test starts the CLI twice, which takes seconds on a loaded machine. */
const TEST_TIMEOUT_MS = 60_000;
const REFUSAL = `PR #7 is already open or being reviewed in another pair-review process (pid ${process.pid}).`;

describe('CLI review of a PR another live process is reviewing', () => {
  let dir;
  let env;
  let server;
  let prUrl;
  let poolFolder;
  let dbPath;

  /** Run the CLI to completion. Async, so this process can answer its API calls. */
  async function runCli(args) {
    const child = spawn(process.execPath, ['bin/pair-review.js', ...args], { cwd: REPO_ROOT, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const [status] = await once(child, 'close');
    return { status, stdout, stderr };
  }

  function withDb(fn) {
    const db = new Database(dbPath);
    try { return fn(db); } finally { db.close(); }
  }

  const readRows = () => withDb((db) => ({
    pool: db.prepare('SELECT * FROM worktree_pool').all(),
    worktrees: db.prepare('SELECT * FROM worktrees').all(),
  }));

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-same-pr-')));
    const configDir = path.join(dir, '.pair-review');
    dbPath = path.join(configDir, 'database.db');
    env = {
      ...process.env, HOME: dir, GITHUB_TOKEN: '', GITHUB_ACTIONS: '', PAIR_REVIEW_DB_NAME: '', PAIR_REVIEW_NO_OPEN: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-config'),
    };

    const api = express();
    api.get('/repos/acme/widget', (_req, res) => res.json({ full_name: 'acme/widget' }));
    api.get('/repos/acme/widget/pulls/7', (_req, res) => res.json({
      number: 7, node_id: 'PR_7', title: 'A change', user: { login: 'someone' }, state: 'open', changed_files: 1,
      base: { ref: 'main', sha: 'b'.repeat(40) }, head: { ref: 'feature', sha: 'a'.repeat(40) },
    }));
    server = await listenOnLoopback(api);
    const host = `127.0.0.1:${server.address().port}`;
    prUrl = `http://${host}/acme/widget/pull/7`;

    const clone = path.join(dir, 'clone');
    execFileSync('git', ['init', '-q', clone], { env });
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({
      github_token_command: '',
      repos: {
        'acme/widget': {
          api_host: `http://${host}`, token: 'fake-token', pool_size: 1,
          url_pattern: `^http://${host.replaceAll('.', '\\.')}/(?<owner>[^/]+)/(?<repo>[^/]+)/pull/(?<number>\\d+)`,
        },
      },
    }));

    // Creates the database with the production schema
    expect((await runCli(['--list-councils'])).status).toBe(0);

    poolFolder = path.join(dir, 'pool-1');
    execFileSync('git', ['init', '-q', poolFolder], { env });
    fs.writeFileSync(path.join(poolFolder, 'untracked.txt'), 'the first review is reading this\n');
    const now = new Date().toISOString();
    withDb((db) => {
      db.prepare('INSERT INTO repo_settings (repository, local_path) VALUES (?, ?)').run('acme/widget', clone);
      db.prepare(`INSERT INTO worktrees (id, pr_number, repository, branch, path, created_at, last_accessed_at)
        VALUES ('pool-1', 7, 'acme/widget', 'feature', ?, ?, ?)`).run(poolFolder, now, now);
      db.prepare(`INSERT INTO worktree_pool (id, repository, path, status, current_pr_number, last_switched_at, created_at, holder_pid, holder_claimed_at)
        VALUES ('pool-1', 'acme/widget', ?, 'in_use', 7, ?, ?, ?, ?)`).run(poolFolder, now, now, process.pid, now);
    });
  }, TEST_TIMEOUT_MS);

  afterEach(async () => {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The first review's row and folder are as they were. */
  function expectFirstReviewUntouched(before) {
    expect(readRows()).toEqual(before);
    expect(fs.readdirSync(poolFolder).sort()).toEqual(['.git', 'untracked.txt']);
  }

  // One test for each CLI function that acquires a worktree
  it('--ai-draft (performHeadlessReview) exits 1 with the holder\'s pid, once and without a stack trace', async () => {
    const before = readRows();

    const { status, stdout, stderr } = await runCli([prUrl, '--ai-draft']);

    expect(stderr).toContain(REFUSAL);
    expect(status).toBe(1);
    expect((stdout + stderr).split(REFUSAL)).toHaveLength(2);
    expect(stdout + stderr).not.toMatch(/^\s+at .+:\d+:\d+/m);
    expectFirstReviewUntouched(before);
  }, TEST_TIMEOUT_MS);

  it('--headless --json (preparePrHeadless) reports the refusal in its failure envelope', async () => {
    const before = readRows();

    const { status, stdout } = await runCli([prUrl, '--headless', '--no-server', '--json']);

    expect(JSON.parse(stdout)).toMatchObject({ ok: false, mode: 'pr', error: { message: expect.stringContaining(REFUSAL) } });
    expect(status).toBe(1);
    expectFirstReviewUntouched(before);
  }, TEST_TIMEOUT_MS);
});
