// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Reopening a PR can give it another folder than the one stored in its `pr_data`.
 * Its tour and summaries must run in the folder it has now (issue #708).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createTestDatabase, closeTestDatabase } from '../utils/schema';
import { listenOnLoopback, closeServer } from '../utils/loopback-server';

const prRouter = require('../../src/routes/pr');
const { WorktreeRepository, run } = require('../../src/database');
const summaryGenerator = require('../../src/ai/summary-generator');
const tourGenerator = require('../../src/ai/tour-generator');
const stackWalker = require('../../src/github/stack-walker');

const repository = 'owner/repo';
const DIFF = 'diff --git a/file.js b/file.js\n--- a/file.js\n+++ b/file.js\n@@ -1 +1 @@\n-old\n+new';

describe('A reopened PR whose folder changed', () => {
  let db;
  let server;
  let root;
  let firstFolder;
  let currentFolder;
  let worktrees;
  let firstRecord;
  let tourSpy;
  let summarySpy;

  beforeEach(async () => {
    db = createTestDatabase();
    worktrees = new WorktreeRepository(db);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-reopened-'));
    firstFolder = path.join(root, 'first');
    currentFolder = path.join(root, 'current');
    fs.mkdirSync(firstFolder);
    fs.mkdirSync(currentFolder);

    await run(db, `
      INSERT INTO pr_metadata (pr_number, repository, title, description, author, base_branch, head_branch, pr_data)
      VALUES (1, ?, 'My PR', '', 'alice', 'main', 'feature', ?)
    `, [repository, JSON.stringify({ diff: DIFF, worktree_path: firstFolder, changed_files: [{ file: 'file.js' }] })]);
    firstRecord = await worktrees.getOrCreate({ prNumber: 1, repository, branch: 'feature', path: firstFolder });

    tourSpy = vi.spyOn(tourGenerator, 'kickOffTourJob').mockReturnValue(null);
    summarySpy = vi.spyOn(summaryGenerator, 'kickOffSummaryJob').mockReturnValue(null);
    vi.spyOn(stackWalker, 'walkPRStack').mockResolvedValue(null);

    const app = express();
    app.use(express.json());
    app.set('db', db);
    app.set('githubToken', '');
    app.set('config', { port: 7247, tours: { enabled: true }, summaries: { enabled: true } });
    app.use(prRouter);
    server = await listenOnLoopback(app);
  });

  afterEach(async () => {
    await closeServer(server);
    vi.restoreAllMocks();
    closeTestDatabase(db);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const poolGivesFirstFolderToPR2 = () => worktrees.switchPR(firstRecord.id, 2, 'other');
  const deleteFirstWorktree = async () => {
    await worktrees.delete(firstRecord.id);
    fs.rmdirSync(firstFolder);
  };

  describe.each([
    ['the pool gave its first folder to another PR', poolGivesFirstFolderToPR2],
    ['its first worktree was deleted', deleteFirstWorktree],
  ])('because %s', (_reason, loseFirstFolder) => {
    beforeEach(async () => {
      await loseFirstFolder();
      await worktrees.getOrCreate({ prNumber: 1, repository, branch: 'feature', path: currentFolder });
    });

    it('starts the tour and summaries of a page load in its current folder, and shows that folder', async () => {
      const res = await request(server).get('/api/pr/owner/repo/1');

      expect(res.status).toBe(200);
      expect(res.body.data.worktree_path).toBe(currentFolder);
      expect(tourSpy.mock.calls.map(([job]) => job.worktreePath)).toEqual([currentFolder]);
      expect(summarySpy.mock.calls.map(([job]) => job.worktreePath)).toEqual([currentFolder]);
    });

    it('starts a tour and summaries by hand in its current folder', async () => {
      for (const jobKey of ['tour', 'summary']) {
        const res = await request(server).post(`/api/pr/owner/repo/1/jobs/${jobKey}/start`);
        expect(res.body).toEqual({ started: true, alreadyRunning: false });
      }
      expect(tourSpy.mock.calls.map(([job]) => job.worktreePath)).toEqual([currentFolder]);
      expect(summarySpy.mock.calls.map(([job]) => job.worktreePath)).toEqual([currentFolder]);
    });
  });

  it.each([
    ['the pool gave its folder to another PR', poolGivesFirstFolderToPR2],
    ['its worktree was deleted', deleteFirstWorktree],
  ])('asks to reload when a tour is started from a tab left open after %s', async (_reason, loseFirstFolder) => {
    await loseFirstFolder();

    const res = await request(server).post('/api/pr/owner/repo/1/jobs/tour/start');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/reload the PR/);
    expect(tourSpy).not.toHaveBeenCalled();
  });
});
