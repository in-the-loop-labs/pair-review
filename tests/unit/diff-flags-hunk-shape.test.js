// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * A user's git config must not change the shape of the hunks pair-review
 * compares with GitHub's (#647). The submit mapping
 * (src/utils/diff-annotator.js buildReviewComments) decides from the local
 * -U3 diff which lines GitHub can anchor a comment on; GitHub rejects the
 * whole pending review when one range is not inside one of ITS hunks, and
 * GitHub's hunks are git's defaults. src/git/diff-flags.js pins those
 * defaults; these tests run real git in a fresh repository per test, with the
 * settings that would otherwise move hunks set in the repository's config.
 *
 * No real HOME: HOME and XDG_CONFIG_HOME point into the test's temporary
 * directory and GIT_CONFIG_NOSYSTEM is set, so neither the developer's nor
 * the system's git config takes part.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const { GIT_DIFF_FLAGS, GIT_DIFF_FLAGS_ARRAY, GIT_PATH_CONFIG_ARRAY } = require('../../src/git/diff-flags');
const { GitWorktreeManager } = require('../../src/git/worktree');
const { buildReviewComments } = require('../../src/utils/diff-annotator');

const HUNK_SHAPE_FLAGS = ['--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic'];
const SETTINGS = { 'diff.interHunkContext': '5', 'diff.algorithm': 'histogram', 'diff.indentHeuristic': 'false' };

const numbered = (count, name) => Array.from({ length: count }, (_, i) => `${name}${i + 1}`);

// fuse.txt: lines 5 and 14 change. With three lines of context the hunks are
// 2-8 and 11-17 (lines 9-10 between them); diff.interHunkContext=5 fuses them.
const FUSE_OLD = numbered(30, 'line');
const FUSE_NEW = FUSE_OLD.map((l, i) => (i === 4 || i === 13 ? `${l} changed` : l));

// moved.c: a function moved above another. Myers gives one hunk, histogram two.
const MOVED_OLD = [
  '#include <stdio.h>', '', 'int fib(int n)', '{', '    if(n > 2)', '    {', '        return fib(n-1) + fib(n-2);', '    }',
  '    return 1;', '}', '', '// Frobs foo heartily', 'int frobnitz(int foo)', '{', '    int i;', '    for(i = 0; i < 10; i++)',
  '    {', '        printf("Your answer is: ");', '        printf("%d\\n", foo);', '    }', '}', '', 'int main(int argc, char **argv)',
  '{', '    frobnitz(fib(10));', '}'
];
const MOVED_NEW = [
  '#include <stdio.h>', '', '// Frobs foo heartily', 'int frobnitz(int foo)', '{', '    int i;', '    for(i = 0; i < 10; i++)', '    {',
  '        printf("%d\\n", foo);', '    }', '}', '', 'int fib(int n)', '{', '    if(n > 2)', '    {', '        return fib(n-1) + fib(n-2);',
  '    }', '    return 1;', '}', '', 'int main(int argc, char **argv)', '{', '    frobnitz(fib(10));', '}'
];

// slide.txt: an ambiguous insertion; diff.indentHeuristic=false places it one
// line lower than git's default.
const SLIDE_OLD = ['1', '2', 'a', '', 'b', '3', '4'];
const SLIDE_NEW = ['1', '2', 'a', '', 'b', 'a', '', 'b', '3', '4'];

const hunkHeaders = diff => diff.split('\n').filter(l => l.startsWith('@@')).map(l => l.replace(/ @@.*$/, ' @@'));

describe('the shared diff flags keep hunks GitHub-shaped under any git config', () => {
  let dir, repo, savedEnv, base, head;
  const env = () => ({ ...process.env });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: env() });
  const write = (name, lines) => fs.writeFileSync(path.join(repo, name), `${lines.join('\n')}\n`);
  const diffOf = (file, flags, extra = []) => git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, '--unified=3', ...flags, ...extra, '--', file);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-hunk-shape-'));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.HOME = dir;
    process.env.XDG_CONFIG_HOME = dir;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    write('fuse.txt', FUSE_OLD);
    write('moved.c', MOVED_OLD);
    write('slide.txt', SLIDE_OLD);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    base = git('rev-parse', 'HEAD').trim();
    write('fuse.txt', FUSE_NEW);
    write('moved.c', MOVED_NEW);
    write('slide.txt', SLIDE_NEW);
    git('add', '-A');
    git('commit', '-q', '-m', 'head');
    head = git('rev-parse', 'HEAD').trim();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const configure = () => { for (const [key, value] of Object.entries(SETTINGS)) git('config', key, value); };
  const withoutPins = GIT_DIFF_FLAGS_ARRAY.filter(flag => !HUNK_SHAPE_FLAGS.includes(flag));

  // Each setting alone, so one does not hide another (interHunkContext=5
  // would fuse histogram's two hunks of moved.c back into one).
  it('each setting does move hunks when the flags do not pin them (the hazard is real)', () => {
    git('config', 'diff.interHunkContext', '5');
    expect(hunkHeaders(diffOf('fuse.txt', withoutPins))).toEqual(['@@ -2,16 +2,16 @@']);
    git('config', '--unset', 'diff.interHunkContext');
    git('config', 'diff.algorithm', 'histogram');
    expect(hunkHeaders(diffOf('moved.c', withoutPins))).toEqual(['@@ -1,5 +1,15 @@', '@@ -9,17 +19,6 @@']);
    git('config', '--unset', 'diff.algorithm');
    git('config', 'diff.indentHeuristic', 'false');
    expect(hunkHeaders(git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, '--unified=0', ...withoutPins, '--', 'slide.txt')))
      .toEqual(['@@ -5,0 +6,3 @@']);
  });

  it('each setting alone is neutralised by the shared flags', () => {
    const defaults = Object.fromEntries(['fuse.txt', 'moved.c', 'slide.txt'].map(f => [f, diffOf(f, GIT_DIFF_FLAGS_ARRAY)]));
    for (const [key, value] of Object.entries(SETTINGS)) {
      git('config', key, value);
      for (const file of Object.keys(defaults)) expect(diffOf(file, GIT_DIFF_FLAGS_ARRAY), `${key} ${file}`).toBe(defaults[file]);
      git('config', '--unset', key);
    }
  });

  it('with the shared flags, the hunks are git defaults whatever the config says', () => {
    const defaults = Object.fromEntries(['fuse.txt', 'moved.c', 'slide.txt'].map(f => [f, diffOf(f, GIT_DIFF_FLAGS_ARRAY)]));
    expect(hunkHeaders(defaults['fuse.txt'])).toEqual(['@@ -2,7 +2,7 @@', '@@ -11,7 +11,7 @@']);
    expect(hunkHeaders(defaults['moved.c'])).toEqual(['@@ -1,25 +1,24 @@']);
    expect(hunkHeaders(git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, '--unified=0', ...GIT_DIFF_FLAGS_ARRAY, '--', 'slide.txt')))
      .toEqual(['@@ -4,0 +5,3 @@']);

    configure();
    for (const file of Object.keys(defaults)) expect(diffOf(file, GIT_DIFF_FLAGS_ARRAY), file).toBe(defaults[file]);
    // The string form used by exec calls carries the same pins
    const viaShell = execSync(`git -c core.quotePath=false diff ${base}...${head} --unified=3 ${GIT_DIFF_FLAGS} -- fuse.txt`,
      { cwd: repo, encoding: 'utf8', env: env() });
    expect(viaShell).toBe(defaults['fuse.txt']);
  });

  it('adds nothing for a user with git default config: byte-identical to the flags before the pins', () => {
    for (const file of ['fuse.txt', 'moved.c', 'slide.txt']) {
      expect(diffOf(file, GIT_DIFF_FLAGS_ARRAY), file).toBe(diffOf(file, withoutPins));
    }
  });

  it('a flag the caller appends after the shared ones still wins', () => {
    configure();
    expect(hunkHeaders(diffOf('fuse.txt', GIT_DIFF_FLAGS_ARRAY, ['--inter-hunk-context=5']))).toEqual(['@@ -2,16 +2,16 @@']);
  });

  it("PR mode's diff (GitWorktreeManager.generateUnifiedDiff) keeps a 7-20 range off GitHub's second hunk", async () => {
    configure();
    const log = console.log; // generateUnifiedDiff narrates on stdout
    console.log = () => {};
    try {
      const manager = new GitWorktreeManager(null, { worktreeBaseDir: path.join(dir, 'worktrees') });
      const diff = await manager.generateUnifiedDiff(repo, { base_sha: base, head_sha: head });
      const fuseSection = diff.split(/^(?=diff --git )/m).find(section => section.startsWith('diff --git a/fuse.txt'));
      expect(hunkHeaders(fuseSection)).toEqual(['@@ -2,7 +2,7 @@', '@@ -11,7 +11,7 @@']);
      // Under the fused hunk 7-20 would be clamped to 7-17, across GitHub's
      // two hunks, and GitHub would reject the review. GitHub-shaped, it is 7-8.
      const [sent] = buildReviewComments([{ file: 'fuse.txt', line_start: 7, line_end: 20, side: 'RIGHT', body: 'b', is_file_level: 0 }], diff);
      expect(sent).toMatchObject({ start_line: 7, line: 8, isFileLevel: false });
    } finally {
      console.log = log;
    }
  });
});
