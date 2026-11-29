// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The annotated diff the AI is told to read (bin/git-diff-lines, and the
 * code-critic plugin's standalone copy) has the hunks of the diff the app
 * stores and submits from, whatever the user's git config says (PR #656
 * review F-C). Without the shared flags, diff.algorithm=histogram or
 * diff.interHunkContext=N gave the AI other hunks than the ones
 * buildReviewComments and tour validation check its lines against.
 *
 * Real git in a fresh repository per test; HOME and XDG_CONFIG_HOME point
 * into the test's temporary directory, GIT_CONFIG_GLOBAL and
 * GIT_CONFIG_SYSTEM name files that do not exist, and GIT_CONFIG_NOSYSTEM is
 * set, so only the repository's own config takes part.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const { GIT_DIFF_FLAGS_ARRAY } = require('../../src/git/diff-flags');

const projectRoot = path.resolve(__dirname, '../..');
const nodeScript = path.join(projectRoot, 'bin', 'git-diff-lines');
const pluginScript = path.join(projectRoot, 'plugin-code-critic', 'skills', 'analyze', 'scripts', 'git-diff-lines');

const numbered = (count, name) => Array.from({ length: count }, (_, i) => `${name}${i + 1}`);

// fuse.txt: lines 5 and 14 change; git's hunks are 2-8 and 11-17, and
// diff.interHunkContext=5 fuses them into one.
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

// The annotated output prints each hunk header as is.
const hunkHeadersOf = (output, file) => {
  const section = output.split(/^(?==== )/m).find(s => s.startsWith(`=== ${file} ===`)) || '';
  return section.split('\n').filter(l => l.startsWith('@@')).map(l => l.replace(/ @@.*$/, ' @@'));
};

describe('git-diff-lines draws git-default hunks under any git config', () => {
  let dir, repo, env;
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', env });
  const write = (name, lines) => fs.writeFileSync(path.join(repo, name), `${lines.join('\n')}\n`);
  const runNode = (...args) => execFileSync('node', [nodeScript, '--cwd', repo, ...args], { encoding: 'utf8', env });
  const runPlugin = (...args) => execFileSync('bash', [pluginScript, '--cwd', repo, ...args], { encoding: 'utf8', env });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-gdl-shape-'));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    env = {
      ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, GIT_CONFIG_NOSYSTEM: '1', PAIR_REVIEW_NO_OPEN: '1',
      // A developer's GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM would otherwise still be read.
      GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-config'), GIT_CONFIG_SYSTEM: path.join(dir, 'no-system-config')
    };
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    write('fuse.txt', FUSE_OLD);
    write('moved.c', MOVED_OLD);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    write('fuse.txt', FUSE_NEW);
    write('moved.c', MOVED_NEW);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const [label, run] of [['bin/git-diff-lines', runNode], ['plugin git-diff-lines', runPlugin]]) {
    it(`${label} keeps git's hunks under diff.interHunkContext=5`, () => {
      const defaults = run();
      expect(hunkHeadersOf(defaults, 'fuse.txt')).toEqual(['@@ -2,7 +2,7 @@', '@@ -11,7 +11,7 @@']);
      git('config', 'diff.interHunkContext', '5');
      expect(run()).toBe(defaults);
    });

    it(`${label} keeps git's hunks under diff.algorithm=histogram`, () => {
      const defaults = run();
      expect(hunkHeadersOf(defaults, 'moved.c')).toEqual(['@@ -1,25 +1,24 @@']);
      git('config', 'diff.algorithm', 'histogram');
      expect(run()).toBe(defaults);
    });

    it(`${label} keeps git's output under color.diff=always and diff.noprefix`, () => {
      const defaults = run();
      git('config', 'color.diff', 'always');
      git('config', 'diff.noprefix', 'true');
      expect(run()).toBe(defaults);
    });

    it.each(['10', '0'])(`${label} keeps three lines of context under diff.context=%s`, (value) => {
      const defaults = run();
      expect(hunkHeadersOf(defaults, 'fuse.txt')).toEqual(['@@ -2,7 +2,7 @@', '@@ -11,7 +11,7 @@']);
      git('config', 'diff.context', value);
      expect(run()).toBe(defaults);
    });

    it(`${label} still lets the caller's own options win`, () => {
      git('config', 'diff.algorithm', 'histogram');
      expect(hunkHeadersOf(run('--inter-hunk-context=5'), 'fuse.txt')).toEqual(['@@ -2,16 +2,16 @@']);
      expect(hunkHeadersOf(run('--diff-algorithm=histogram'), 'moved.c')).toEqual(['@@ -1,5 +1,15 @@', '@@ -9,17 +19,6 @@']);
      git('config', 'diff.context', '10');
      expect(hunkHeadersOf(run('-U1'), 'fuse.txt')).toEqual(['@@ -4,3 +4,3 @@', '@@ -13,3 +13,3 @@']);
    });
  }

  it('the plugin git-diff-lines gives the output of bin/git-diff-lines under a non-default config', () => {
    git('config', 'diff.interHunkContext', '5');
    git('config', 'diff.algorithm', 'histogram');
    expect(runPlugin()).toBe(runNode());
  });
});

describe('the plugin git-diff-lines carries the shared diff flags', () => {
  // The plugin runs without the server and cannot require src/, so it spells
  // the flags out. This keeps that list equal to src/git/diff-flags.js.
  it('passes GIT_DIFF_FLAGS_ARRAY, in order, right after `diff`', () => {
    const script = fs.readFileSync(pluginScript, 'utf8');
    const match = script.match(/^GIT_CMD\+=\(-c core\.quotePath=false diff (.*)\)$/m);
    expect(match, 'the GIT_CMD line of the plugin script').not.toBeNull();
    expect(match[1].split(/\s+/)).toEqual(GIT_DIFF_FLAGS_ARRAY);
  });
});
