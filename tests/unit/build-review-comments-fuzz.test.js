// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Property test for the submit mapping (#647): random unified diffs and random
 * comment rows, checked against a model built by the GENERATOR (which knows
 * which line it emitted into which hunk), never against the parser.
 *
 * For every inline result: `line` (and `start_line`) are lines of the diff on
 * `side`, every line between them is in the SAME hunk, `start_line < line`,
 * and the "(Ref …)" note is present exactly when the anchor differs from the
 * comment's own span. File-level fallbacks happen only when no line of the
 * span is in any hunk on that side. The edit path (`postedCommentBody`) must
 * reproduce the submitted body from what record-submission stores.
 *
 * Deterministic: a fixed-seed PRNG, so a failure names its seed and case.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { buildReviewComments, buildDiffLineSet, lineRefPrefix } = require('../../src/utils/diff-annotator');
const { recordReviewSubmission } = require('../../src/github/record-submission');
const { updatePostedComment } = require('../../src/github/update-posted-comment');
const { CommentRepository, CommentPostingRepository, run } = require('../../src/database');
const { createTestDatabase, seedTestReview } = require('../utils/schema');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Path spellings as git (core.quotePath=false) writes them. `tab` marks names
// whose ---/+++ lines git ends with a TAB (names containing a space).
const PATH_SPECS = [
  { a: 'a/src/plain.js', b: 'b/src/plain.js', path: 'src/plain.js' },
  { a: 'a/dir with space/a b.js', b: 'b/dir with space/a b.js', path: 'dir with space/a b.js', tab: true },
  { a: 'a/café.js', b: 'b/café.js', path: 'café.js' },
  { a: String.raw`"a/quo\"te.js"`, b: String.raw`"b/quo\"te.js"`, path: 'quo"te.js' },
  { a: String.raw`"a/tab\tname.js"`, b: String.raw`"b/tab\tname.js"`, path: 'tab\tname.js' },
  { a: String.raw`"a/back\\slash.js"`, b: String.raw`"b/back\\slash.js"`, path: 'back\\slash.js' },
  { a: 'a/x b/y.js', b: 'b/x b/y.js', path: 'x b/y.js', tab: true },
  { a: 'a/src/{a => b}.md', b: 'b/src/{a => b}.md', path: 'src/{a => b}.md', tab: true }
];
const RENAME_SPECS = [
  { a: 'a/old/thing.js', b: 'b/totally/different.txt', from: 'old/thing.js', path: 'totally/different.txt' },
  { a: 'a/lib/moved.js', b: 'b/ñew dir/moved é.js', from: 'lib/moved.js', path: 'ñew dir/moved é.js', tab: true }
];

// Content that, once prefixed, looks like a header to a naive parser.
const LOOKALIKES = { '+': ['++ b/evil.js', '++x', '@@ -1 +1 @@', 'diff --git a/q b/q', 'index 0000000..1111111'],
  '-': ['-- a/evil.js', '-- note', '@@ -9,9 +9,9 @@', 'rename to z'],
  ' ': ['@@ -2 +2 @@', '++ ctx', '-- ctx', ''] };

function generateDiff(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const lines = [];
  // model: `${file}\u0000${side}\u0000${line}` -> global hunk index
  const model = new Map();
  const files = [];
  let hunk = -1;
  const pool = [...PATH_SPECS];
  const fileCount = int(1, 4);
  for (let f = 0; f < fileCount; f++) {
    const kind = pick(['modify', 'modify', 'modify', 'add', 'delete', 'rename', 'binary', 'mode']);
    let spec;
    if (kind === 'rename') spec = RENAME_SPECS[f % RENAME_SPECS.length];
    else if (pool.length && rand() < 0.6) spec = pool.splice(Math.floor(rand() * pool.length), 1)[0];
    else spec = { a: `a/gen/f${f}.js`, b: `b/gen/f${f}.js`, path: `gen/f${f}.js` };
    if (files.some(x => x.path === spec.path)) spec = { a: `a/gen/u${f}.js`, b: `b/gen/u${f}.js`, path: `gen/u${f}.js` };
    const t = spec.tab ? '\t' : '';
    const file = { path: spec.path, kind, maxLine: 0 };
    files.push(file);
    lines.push(`diff --git ${spec.a} ${spec.b}`);
    if (kind === 'add') lines.push('new file mode 100644');
    if (kind === 'delete') lines.push('deleted file mode 100644');
    if (kind === 'mode') { lines.push('old mode 100644', 'new mode 100755'); continue; }
    if (kind === 'rename') lines.push(`similarity index ${int(50, 99)}%`, `rename from ${spec.from}`, `rename to ${spec.path}`);
    lines.push('index 1111111..2222222');
    if (kind === 'binary') { lines.push(`Binary files ${spec.a} and ${spec.b} differ`); continue; }
    lines.push(kind === 'add' ? '--- /dev/null' : `--- ${spec.a}${t}`);
    lines.push(kind === 'delete' ? '+++ /dev/null' : `+++ ${spec.b}${t}`);

    const hunkCount = kind === 'add' || kind === 'delete' ? 1 : int(1, 4);
    let oldCursor = 1;
    let newCursor = 1;
    for (let h = 0; h < hunkCount; h++) {
      hunk++;
      let ops;
      if (kind === 'add') ops = Array.from({ length: int(1, 8) }, () => '+');
      else if (kind === 'delete') ops = Array.from({ length: int(1, 8) }, () => '-');
      else {
        const shape = rand();
        const len = int(1, 12);
        // Some hunks have no line on one side (only possible with -U0, but the
        // parser accepts them): pure deletions and pure additions.
        const alphabet = shape < 0.12 ? ['-'] : shape < 0.24 ? ['+'] : [' ', ' ', '-', '+'];
        ops = Array.from({ length: len }, () => pick(alphabet));
      }
      const gap = kind === 'add' || kind === 'delete' ? 0 : int(h === 0 ? 0 : 1, 25);
      const oldStart = kind === 'add' ? 0 : oldCursor + gap;
      const newStart = kind === 'delete' ? 0 : newCursor + gap;
      const oldCount = ops.filter(o => o !== '+').length;
      const newCount = ops.filter(o => o !== '-').length;
      // git writes start-1 for an empty side (`@@ -5,2 +4,0 @@`), and omits ",1"
      const spell = (start, count) => (count === 0 ? `${Math.max(0, start - 1)},0`
        : count === 1 && rand() < 0.5 ? `${start}` : `${start},${count}`);
      lines.push(`@@ -${spell(oldStart || 1, oldCount)} +${spell(newStart || 1, newCount)} @@${rand() < 0.3 ? ' function ctx() {' : ''}`);
      let o = oldStart || 1;
      let n = newStart || 1;
      for (const op of ops) {
        const content = rand() < 0.2 ? pick(LOOKALIKES[op]) : `line ${o}/${n}${rand() < 0.05 ? '\r' : ''}`;
        // An empty context line is sometimes written as '' (whitespace stripped)
        lines.push(op === ' ' && content === '' && rand() < 0.5 ? '' : `${op}${content}`);
        if (op !== '+') { model.set(`${file.path}\u0000LEFT\u0000${o}`, hunk); o++; }
        if (op !== '-') { model.set(`${file.path}\u0000RIGHT\u0000${n}`, hunk); n++; }
      }
      if (h === hunkCount - 1 && rand() < 0.3) lines.push('\\ No newline at end of file');
      oldCursor = o;
      newCursor = n;
      file.maxLine = Math.max(file.maxLine, o, n);
    }
  }
  return { diff: lines.join('\n') + '\n', model, files, hunkCount: hunk + 1 };
}

function generateComment(rand, files) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const file = rand() < 0.05 ? { path: 'not/in/diff.js', maxLine: 10 } : files[Math.floor(rand() * files.length)];
  const max = file.maxLine + 6;
  const lineStart = rand() < 0.03 ? null : int(1, max);
  const r = rand();
  const lineEnd = r < 0.25 ? null : r < 0.35 ? lineStart : r < 0.4 ? 0 : int(1, max);
  const pick = rand();
  return {
    file: file.path,
    line_start: lineStart,
    line_end: lineEnd,
    side: rand() < 0.1 ? null : rand() < 0.5 ? 'LEFT' : 'RIGHT',
    // Fix round 1 (implementer): one body in ten holds a ```suggestion block,
    // so the model's F1 rule (never inline on fewer lines than the block's
    // range) is exercised too.
    body: pick < 0.1 ? '(Ref Line 3) body that already starts with a note'
      : pick < 0.2 ? `Fix:\n\`\`\`suggestion\nline ${int(1, 999)}\n\`\`\``
        : `body ${int(1, 999)}`,
    is_file_level: rand() < 0.08 ? 1 : 0
  };
}

/** Brute-force hunk lookups from the generator model. */
function modelHunkOf(model, file, side, line) {
  const h = model.get(`${file}\u0000${side}\u0000${line}`);
  return h === undefined ? null : h;
}
function modelHunksOn(model, file, side) {
  const byHunk = new Map();
  for (const [key, h] of model) {
    const [f, s, l] = key.split('\u0000');
    if (f !== file || s !== side) continue;
    const line = Number(l);
    const e = byHunk.get(h);
    if (!e) byHunk.set(h, { hunk: h, min: line, max: line });
    else { e.min = Math.min(e.min, line); e.max = Math.max(e.max, line); }
  }
  return [...byHunk.values()].sort((x, y) => x.min - y.min);
}

/** What the mapping must send, derived from the model alone. */
function expectedFor(model, c) {
  if (c.is_file_level === 1) return { path: c.file, body: c.body, isFileLevel: true };
  const side = c.side || 'RIGHT';
  const isRange = c.line_start != null && Boolean(c.line_end) && c.line_end !== c.line_start;
  const a = isRange ? Math.min(c.line_start, c.line_end) : c.line_start;
  const b = isRange ? Math.max(c.line_start, c.line_end) : c.line_start;
  const note = isRange ? `(Ref Lines ${a}-${b})` : `(Ref Line ${c.line_start})`;
  // The note on its own line, a blank line, then the body (fix round 1, F2)
  const noted = `${note}\n\n${c.body}`;
  const fileLevel = { path: c.file, body: noted, isFileLevel: true };
  // A ```suggestion block is never sent inline on fewer lines than its range
  const hasSuggestion = c.body.split('\n').includes('```suggestion');
  if (c.line_start == null) return fileLevel;
  let chosen = modelHunkOf(model, c.file, side, c.line_start);
  if (chosen === null && isRange) {
    chosen = modelHunksOn(model, c.file, side).find(h => h.min <= b && h.max >= a)?.hunk ?? null;
  }
  if (chosen === null) return fileLevel;
  const inHunk = [];
  for (let l = a; l <= b; l++) if (modelHunkOf(model, c.file, side, l) === chosen) inHunk.push(l);
  const start = inHunk[0];
  const end = inHunk[inHunk.length - 1];
  const clamped = start !== a || end !== b;
  if (clamped && hasSuggestion) return fileLevel;
  const body = clamped ? noted : c.body;
  return start === end
    ? { path: c.file, line: start, body, side, isFileLevel: false }
    : { path: c.file, line: end, body, side, isFileLevel: false, start_line: start, start_side: side };
}

/** GitHub's acceptance rule, from the model alone. */
function assertGitHubWouldAccept(model, c, sent, where) {
  if (sent.isFileLevel) return;
  const side = c.side || 'RIGHT';
  expect(sent.side, where).toBe(side);
  const endHunk = modelHunkOf(model, sent.path, side, sent.line);
  expect(endHunk, `${where}: line ${sent.line} not in the diff on ${side}`).not.toBeNull();
  if (sent.start_line != null) {
    expect(sent.start_line, where).toBeLessThan(sent.line);
    expect(sent.start_side, where).toBe(side);
    for (let l = sent.start_line; l <= sent.line; l++) {
      expect(modelHunkOf(model, sent.path, side, l), `${where}: line ${l} leaves hunk ${endHunk}`).toBe(endHunk);
    }
  } else {
    expect(sent).not.toHaveProperty('start_line');
  }
}

// Deterministic by default. FUZZ_SEEDS / FUZZ_SEED_BASE widen a local run
// (e.g. FUZZ_SEEDS=5000 FUZZ_SEED_BASE=900000); CI uses the defaults.
const SEEDS = Number(process.env.FUZZ_SEEDS) || 400;
const SEED_BASE = Number(process.env.FUZZ_SEED_BASE) || 0;
const COMMENTS_PER_DIFF = 25;

describe('buildDiffLineSet against a generator model (fuzz)', () => {
  it('hunkOf, isLineInDiff, hunksOn and hunkExtent agree with the brute-force model', () => {
    for (let seed = SEED_BASE + 1; seed <= SEED_BASE + SEEDS; seed++) {
      const rand = mulberry32(seed);
      const { diff, model, files, hunkCount } = generateDiff(rand);
      const set = buildDiffLineSet(diff);
      for (const file of files) {
        for (const side of ['LEFT', 'RIGHT']) {
          for (let l = 0; l <= file.maxLine + 3; l++) {
            const where = `seed ${seed} ${JSON.stringify(file.path)} ${side}:${l}`;
            expect(set.hunkOf(file.path, l, side), where).toBe(modelHunkOf(model, file.path, side, l));
            expect(set.isLineInDiff(file.path, l, side), where).toBe(modelHunkOf(model, file.path, side, l) !== null);
          }
          const hunks = modelHunksOn(model, file.path, side);
          expect(set.hunksOn(file.path, side), `seed ${seed} ${file.path} ${side}`).toEqual(hunks);
          for (let h = 0; h < hunkCount; h++) {
            const e = hunks.find(x => x.hunk === h);
            expect(set.hunkExtent(file.path, h, side), `seed ${seed} hunk ${h}`).toEqual(e ? { min: e.min, max: e.max } : null);
          }
          // Contiguity: every line of an extent is in that hunk.
          for (const { hunk, min, max } of hunks) {
            for (let l = min; l <= max; l++) expect(modelHunkOf(model, file.path, side, l)).toBe(hunk);
          }
        }
      }
    }
  });
});

describe('buildReviewComments against a generator model (fuzz)', () => {
  it('never sends an anchor GitHub would reject, and matches the clamp rule exactly', () => {
    let inline = 0, clamped = 0, multi = 0, fallback = 0, suggestionFallback = 0;
    for (let seed = SEED_BASE + 1; seed <= SEED_BASE + SEEDS; seed++) {
      const rand = mulberry32(seed);
      const { diff, model, files } = generateDiff(rand);
      const rows = Array.from({ length: COMMENTS_PER_DIFF }, () => generateComment(rand, files));
      const sent = buildReviewComments(rows, diff);
      expect(sent).toHaveLength(rows.length);
      rows.forEach((c, i) => {
        const where = `seed ${seed} comment ${i} ${JSON.stringify(c)}`;
        assertGitHubWouldAccept(model, c, sent[i], where);
        expect(sent[i], where).toEqual(expectedFor(model, c));
        if (!sent[i].isFileLevel) {
          inline++;
          if (sent[i].start_line != null) multi++;
          if (sent[i].body !== c.body) clamped++;
          // The note is the comment's own span, before the body
          if (sent[i].body !== c.body) expect(sent[i].body, where).toBe(`${lineRefPrefix(c)}\n\n${c.body}`);
          // Never an applicable suggestion on an anchor other than its own range
          if (/^`{3}suggestion$/m.test(c.body)) expect(sent[i].body, where).toBe(c.body);
        } else if (c.is_file_level !== 1) {
          fallback++;
          if (/^`{3}suggestion$/m.test(c.body)) suggestionFallback++;
        }
      });
    }
    // The generator must actually exercise every branch.
    expect(inline).toBeGreaterThan(500);
    expect(clamped).toBeGreaterThan(200);
    expect(multi).toBeGreaterThan(200);
    expect(fallback).toBeGreaterThan(200);
    expect(suggestionFallback).toBeGreaterThan(50);
  });
});

describe('submit -> record -> edit round trip (fuzz, real repositories)', () => {
  let db, reviewId, repo;
  beforeEach(() => {
    db = createTestDatabase();
    reviewId = seedTestReview(db);
    repo = new CommentRepository(db);
  });
  afterEach(() => { db.close(); });

  it('an edit resends exactly what a fresh submit of the edited body would send against the same diff', async () => {
    let checked = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rand = mulberry32(10_000 + seed);
      const { diff, files } = generateDiff(rand);
      for (let k = 0; k < 8; k++) {
        const c = generateComment(rand, files);
        if (c.line_start == null && c.is_file_level !== 1) continue; // user comments always have a line
        const { lastID: id } = await run(db, `INSERT INTO comments
          (review_id, source, file, line_start, line_end, side, body, status, is_file_level)
          VALUES (?, 'user', ?, ?, ?, ?, ?, 'active', ?)`,
        [reviewId, c.file, c.is_file_level ? null : c.line_start, c.is_file_level ? null : c.line_end,
          c.side || 'RIGHT', c.body, c.is_file_level]);
        const sourceRows = [await repo.getComment(id)];
        const sentComments = buildReviewComments(sourceRows, diff);
        await recordReviewSubmission(db, { reviewId, event: 'COMMENT', body: '', githubReview: { id: `N${id}`, databaseId: id },
          sourceRows, sentComments, postedComments: [{ index: 0, github_comment_id: String(id), github_comment_node_id: `C${id}` }] });

        await repo.updateComment(id, `edited ${id}`);
        const client = { updateReviewComment: vi.fn(async () => ({})) };
        await updatePostedComment(db, { commentId: id, githubClient: client, owner: 'o', repo: 'r', pull_number: 1 });
        const edited = await repo.getComment(id);
        const [resubmit] = buildReviewComments([edited], diff);
        const where = `seed ${seed} ${JSON.stringify(c)} sent ${JSON.stringify(sentComments[0])}`;
        expect(client.updateReviewComment.mock.calls[0][1], where).toBe(resubmit.body);
        // And the recorded update snapshot is what was sent
        const postings = await new CommentPostingRepository(db).listByComment(id);
        expect(postings.at(-1), where).toMatchObject({ kind: 'update', body: resubmit.body, comment_body: `edited ${id}` });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  // Round 2 (verifier): the edit ADDS a suggestion block. The edit can never
  // change the posted shape, so it either sends exactly what a fresh submit of
  // the edited row sends against the same diff, or refuses (409) exactly when
  // that fresh submit would leave the inline posting's lines (it would go
  // file-level), and then nothing is sent and nothing is recorded.
  it('an edit that adds a suggestion block resends the fresh-submit body or refuses exactly when the shape would change', async () => {
    let sentCount = 0, refused = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rand = mulberry32(20_000 + seed);
      const { diff, files } = generateDiff(rand);
      for (let k = 0; k < 8; k++) {
        const c = generateComment(rand, files);
        if (c.line_start == null && c.is_file_level !== 1) continue;
        const { lastID: id } = await run(db, `INSERT INTO comments
          (review_id, source, file, line_start, line_end, side, body, status, is_file_level)
          VALUES (?, 'user', ?, ?, ?, ?, ?, 'active', ?)`,
        [reviewId, c.file, c.is_file_level ? null : c.line_start, c.is_file_level ? null : c.line_end,
          c.side || 'RIGHT', `plain ${seed}-${k}`, c.is_file_level]);
        const sourceRows = [await repo.getComment(id)];
        const [first] = buildReviewComments(sourceRows, diff);
        await recordReviewSubmission(db, { reviewId, event: 'COMMENT', body: '', githubReview: { id: `N${id}`, databaseId: id },
          sourceRows, sentComments: [first], postedComments: [{ index: 0, github_comment_id: String(id), github_comment_node_id: `C${id}` }] });

        const block = `Try:\n\`\`\`suggestion\nreplacement ${id}\n\`\`\``;
        await repo.updateComment(id, block);
        const edited = await repo.getComment(id);
        const [fresh] = buildReviewComments([edited], diff);
        const client = { updateReviewComment: vi.fn(async () => ({})) };
        const where = `seed ${seed} ${JSON.stringify(c)} first ${JSON.stringify(first)} fresh ${JSON.stringify(fresh)}`;
        const shapeWouldChange = !first.isFileLevel && fresh.isFileLevel;
        if (shapeWouldChange) {
          await expect(updatePostedComment(db, { commentId: id, githubClient: client, owner: 'o', repo: 'r', pull_number: 1 }), where)
            .rejects.toMatchObject({ status: 409, code: 'suggestion_anchor_mismatch' });
          expect(client.updateReviewComment, where).not.toHaveBeenCalled();
          expect(await new CommentPostingRepository(db).listByComment(id), where).toHaveLength(1);
          refused++;
        } else {
          await updatePostedComment(db, { commentId: id, githubClient: client, owner: 'o', repo: 'r', pull_number: 1 });
          expect(fresh.isFileLevel, where).toBe(first.isFileLevel);
          expect(client.updateReviewComment.mock.calls[0][1], where).toBe(fresh.body);
          // An inline suggestion is only ever sent on exactly its own lines
          if (!first.isFileLevel) {
            const span = [edited.line_start, edited.line_end || edited.line_start].sort((x, y) => x - y);
            expect([first.start_line ?? first.line, first.line], where).toEqual(span);
          }
          sentCount++;
        }
      }
    }
    expect(refused).toBeGreaterThan(20);
    expect(sentCount).toBeGreaterThan(200);
  });
});
