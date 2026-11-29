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
 * directory, GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM name files that do not
 * exist there, and GIT_CONFIG_NOSYSTEM is set, so neither the developer's
 * nor the system's git config takes part.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const { GIT_DIFF_FLAGS, GIT_DIFF_FLAGS_ARRAY, GIT_PATH_CONFIG_ARRAY } = require('../../src/git/diff-flags');
const { GitWorktreeManager } = require('../../src/git/worktree');
const { buildReviewComments } = require('../../src/utils/diff-annotator');
const { generateScopedDiff } = require('../../src/local-review');
const { generateDiffForExecutable } = require('../../src/routes/executable-analysis');
const Analyzer = require('../../src/ai/analyzer');

const HUNK_SHAPE_FLAGS = ['--unified=3', '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic', '--find-renames'];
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
    savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM };
    process.env.HOME = dir;
    process.env.XDG_CONFIG_HOME = dir;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    // A developer's GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM would otherwise still be read.
    process.env.GIT_CONFIG_GLOBAL = path.join(dir, 'no-global-config');
    process.env.GIT_CONFIG_SYSTEM = path.join(dir, 'no-system-config');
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
    // -U0 after the shared flags, which carry --unified=3 (a caller's width goes last).
    expect(hunkHeaders(git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, ...GIT_DIFF_FLAGS_ARRAY, '--unified=0', '--', 'slide.txt')))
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

// diff.renames (PR #656 review F-B). GitHub detects renames (not copies) at
// git's default similarity, so its hunks of a renamed file cover only the
// edit. With diff.renames=false the local diff shows the new name as one
// all-added hunk: a comment on an unchanged line is judged inside the diff,
// sent inline, and GitHub rejects the whole review. diff.renames=copies (or
// copy) shows a copied file as a copy, where GitHub shows it added. The
// rename is diffed without a pathspec: a pathspec naming only the new path
// would leave the old one out of rename detection.
describe('the shared diff flags pin rename detection to git\'s default', () => {
  let dir, repo, savedEnv, base, head;
  const env = () => ({ ...process.env });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: env() });
  const write = (name, lines) => fs.writeFileSync(path.join(repo, name), `${lines.join('\n')}\n`);
  const diffWith = (flags, extra = []) => git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, '--unified=3', ...flags, ...extra);
  const withoutPins = GIT_DIFF_FLAGS_ARRAY.filter(flag => !HUNK_SHAPE_FLAGS.includes(flag));
  const headersOf = (diff, file) => hunkHeaders(diff.split(/^(?=diff --git )/m).find(s => s.includes(` b/${file}\n`)) || '');
  // A comment on line 30 of b.js: unchanged by the rename, so not in GitHub's diff.
  const unchangedLineComment = { file: 'b.js', line_start: 30, line_end: 30, side: 'RIGHT', body: 'b', is_file_level: 0 };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-renames-'));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM };
    process.env.HOME = dir;
    process.env.XDG_CONFIG_HOME = dir;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    // A developer's GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM would otherwise still be read.
    process.env.GIT_CONFIG_GLOBAL = path.join(dir, 'no-global-config');
    process.env.GIT_CONFIG_SYSTEM = path.join(dir, 'no-system-config');
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    const lines = numbered(40, 'line');
    write('a.js', lines);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    base = git('rev-parse', 'HEAD').trim();
    // a.js renamed to b.js with line 20 edited; c.js a copy of the edited file.
    git('mv', 'a.js', 'b.js');
    const edited = lines.map((l, i) => (i === 19 ? `${l} changed` : l));
    write('b.js', edited);
    write('c.js', edited);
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

  it('diff.renames=false and copies do change the diff when the flags do not pin it (the hazard is real)', () => {
    expect(headersOf(diffWith(withoutPins), 'b.js')).toEqual(['@@ -17,7 +17,7 @@']);
    git('config', 'diff.renames', 'false');
    const noRenames = diffWith(withoutPins);
    expect(headersOf(noRenames, 'b.js')).toEqual(['@@ -0,0 +1,40 @@']);
    expect(buildReviewComments([unchangedLineComment], noRenames)[0]).toMatchObject({ line: 30, isFileLevel: false });
    git('config', 'diff.renames', 'copies');
    // One of b.js and c.js is named a copy of a.js, the other its rename.
    expect(diffWith(withoutPins)).toMatch(/^copy from a\.js$/m);
  });

  it.each(['false', 'true', 'copies', 'copy'])('diff.renames=%s gives the default diff with the shared flags', (value) => {
    const defaults = diffWith(GIT_DIFF_FLAGS_ARRAY);
    expect(headersOf(defaults, 'b.js')).toEqual(['@@ -17,7 +17,7 @@']);
    expect(defaults).toContain('rename from a.js');
    expect(defaults).not.toMatch(/^copy from/m);
    expect(defaults).toMatch(/^new file mode .*\n.*\n--- \/dev\/null\n\+\+\+ b\/c\.js$/m);
    git('config', 'diff.renames', value);
    const pinned = diffWith(GIT_DIFF_FLAGS_ARRAY);
    expect(pinned).toBe(defaults);
    // The comment on the unchanged line is outside every hunk: file-level, as GitHub needs.
    expect(buildReviewComments([unchangedLineComment], pinned)[0]).toMatchObject({ isFileLevel: true });
    // The string form used by exec calls carries the same pin
    const viaShell = execSync(`git -c core.quotePath=false diff ${base}...${head} --unified=3 ${GIT_DIFF_FLAGS}`,
      { cwd: repo, encoding: 'utf8', env: env() });
    expect(viaShell).toBe(defaults);
  });

  it('adds nothing for a user with git default config: byte-identical to the flags before the pin', () => {
    expect(diffWith(GIT_DIFF_FLAGS_ARRAY)).toBe(diffWith(withoutPins));
  });

  it('a rename flag the caller appends after the shared ones still wins', () => {
    expect(headersOf(diffWith(GIT_DIFF_FLAGS_ARRAY, ['--no-renames']), 'b.js')).toEqual(['@@ -0,0 +1,40 @@']);
    git('config', 'diff.renames', 'false');
    expect(git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, ...GIT_DIFF_FLAGS_ARRAY, '-M99%', '--name-status'))
      .toBe('D\ta.js\nA\tb.js\nA\tc.js\n');
  });

  it("Local mode's diff (generateScopedDiff, staged + unstaged) detects a staged rename under diff.renames=false", async () => {
    // The working tree back at the base commit, the rename and edit staged.
    git('checkout', '-q', base);
    git('mv', 'a.js', 'b.js');
    write('b.js', numbered(40, 'line').map((l, i) => (i === 19 ? `${l} changed` : l)));
    git('add', '-A');
    const before = (await generateScopedDiff(repo, 'staged', 'unstaged', null, { contextLines: 3 })).diff;
    expect(headersOf(before, 'b.js')).toEqual(['@@ -17,7 +17,7 @@']);
    git('config', 'diff.renames', 'false');
    const { diff } = await generateScopedDiff(repo, 'staged', 'unstaged', null, { contextLines: 3 });
    // The stored Local diff, and with it the digest, does not depend on the setting.
    expect(diff).toBe(before);
    expect(buildReviewComments([unchangedLineComment], diff)[0]).toMatchObject({ isFileLevel: true });
  });

  it("PR mode's diff (GitWorktreeManager.generateUnifiedDiff) detects the rename under diff.renames=false", async () => {
    git('config', 'diff.renames', 'false');
    const log = console.log; // generateUnifiedDiff narrates on stdout
    console.log = () => {};
    try {
      const manager = new GitWorktreeManager(null, { worktreeBaseDir: path.join(dir, 'worktrees') });
      const diff = await manager.generateUnifiedDiff(repo, { base_sha: base, head_sha: head });
      expect(headersOf(diff, 'b.js')).toEqual(['@@ -17,7 +17,7 @@']);
      expect(buildReviewComments([unchangedLineComment], diff)[0]).toMatchObject({ isFileLevel: true });
    } finally {
      console.log = log;
    }
  });
});

// diff.context (fix round 2, S1). git takes the context width from
// diff.context when no -U is given, and several diffs give none: the
// executable reviewer's diff file, the analyzer's diff snapshot, the Local
// digest, and git-diff-lines. GitHub's hunks have three lines of context.
// The shared flags carry --unified=3; a caller's later -U<n> still wins.
describe('the shared diff flags pin three lines of context', () => {
  let dir, repo, savedEnv, base, head;
  const env = () => ({ ...process.env });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: env() });
  const withoutPins = GIT_DIFF_FLAGS_ARRAY.filter(flag => !HUNK_SHAPE_FLAGS.includes(flag));
  // No -U of the caller's own.
  const diffNoU = (flags, extra = []) => git(...GIT_PATH_CONFIG_ARRAY, 'diff', `${base}...${head}`, ...flags, ...extra);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-review-context-'));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM };
    process.env.HOME = dir;
    process.env.XDG_CONFIG_HOME = dir;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = path.join(dir, 'no-global-config');
    process.env.GIT_CONFIG_SYSTEM = path.join(dir, 'no-system-config');
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    const lines = numbered(60, 'line');
    fs.writeFileSync(path.join(repo, 'ctx.txt'), `${lines.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    base = git('rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(repo, 'ctx.txt'), `${lines.map((l, i) => (i === 29 ? `${l} changed` : l)).join('\n')}\n`);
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

  it('diff.context does change a diff without -U when the flags do not pin it (the hazard is real)', () => {
    expect(hunkHeaders(diffNoU(withoutPins))).toEqual(['@@ -27,7 +27,7 @@']);
    git('config', 'diff.context', '10');
    expect(hunkHeaders(diffNoU(withoutPins))).toEqual(['@@ -20,21 +20,21 @@']);
    git('config', 'diff.context', '0');
    expect(hunkHeaders(diffNoU(withoutPins))).toEqual(['@@ -30 +30 @@']);
  });

  it.each(['10', '0'])('diff.context=%s: a diff with the shared flags and no -U has three lines of context', (value) => {
    const defaults = diffNoU(GIT_DIFF_FLAGS_ARRAY);
    expect(hunkHeaders(defaults)).toEqual(['@@ -27,7 +27,7 @@']);
    git('config', 'diff.context', value);
    expect(diffNoU(GIT_DIFF_FLAGS_ARRAY)).toBe(defaults);
    const viaShell = execSync(`git -c core.quotePath=false diff ${base}...${head} ${GIT_DIFF_FLAGS}`, { cwd: repo, encoding: 'utf8', env: env() });
    expect(viaShell).toBe(defaults);
  });

  it("a caller's later -U<n> still wins", () => {
    git('config', 'diff.context', '10');
    expect(hunkHeaders(diffNoU(GIT_DIFF_FLAGS_ARRAY, ['-U5']))).toEqual(['@@ -25,11 +25,11 @@']);
    expect(hunkHeaders(diffNoU(GIT_DIFF_FLAGS_ARRAY, ['--unified=0']))).toEqual(['@@ -30 +30 @@']);
  });

  it.each(['10', '0'])("the executable reviewer's diff file (generateDiffForExecutable) has three lines of context under diff.context=%s", async (value) => {
    git('config', 'diff.context', value);
    const out = path.join(dir, 'review.diff');
    await generateDiffForExecutable(repo, { baseSha: base, headSha: head }, [], out);
    expect(hunkHeaders(fs.readFileSync(out, 'utf8'))).toEqual(['@@ -27,7 +27,7 @@']);
  });

  it.each(['10', '0'])("the analyzer's diff command (the run's diff snapshot) has three lines of context under diff.context=%s", (value) => {
    git('config', 'diff.context', value);
    const cmd = Analyzer.prototype.buildGitDiffCommand.call({}, { base_sha: base, head_sha: head });
    expect(hunkHeaders(execSync(cmd, { cwd: repo, encoding: 'utf8', env: env() }))).toEqual(['@@ -27,7 +27,7 @@']);
  });

  it("Local mode's scoped diff keeps its own --unified=25", async () => {
    git('config', 'diff.context', '10');
    git('checkout', '-q', base);
    fs.writeFileSync(path.join(repo, 'ctx.txt'), `${numbered(60, 'line').map((l, i) => (i === 29 ? `${l} changed` : l)).join('\n')}\n`);
    const { diff } = await generateScopedDiff(repo, 'unstaged', 'unstaged', null, {});
    expect(hunkHeaders(diff)).toEqual(['@@ -5,51 +5,51 @@']);
  });
});
