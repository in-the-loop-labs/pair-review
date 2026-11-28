// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * buildReviewComments: the one mapping from stored comment rows to the GitHub
 * review comments both submit paths send (web submit route and headless
 * --ai-draft / --ai-review).
 */
import { describe, it, expect } from 'vitest';

const {
  buildReviewComments,
  buildDiffLineSet,
  commentLineSpan,
  lineRefPrefix,
  withLineRef,
  anchorDiffersFromComment,
  postedCommentBody
} = require('../../src/utils/diff-annotator');
const {
  QUOTEPATH_FALSE_DIFF,
  QUOTEPATH_TRUE_DIFF,
  B_SLASH_RENAME_DIFF
} = require('../utils/git-path-fixtures');

// file.js: lines 1-2 (both sides) are context, old line 3 deleted, new
// line 3 added, line 4 / old 4 context. Lines beyond 4 are outside the hunk.
const DIFF = [
  'diff --git a/file.js b/file.js',
  '--- a/file.js',
  '+++ b/file.js',
  '@@ -1,4 +1,4 @@',
  ' one',
  ' two',
  '-three',
  '+THREE',
  ' four',
  ''
].join('\n');

// two.js: two hunks. Hunk 1 covers lines 1-3 and hunk 2 lines 20-22, on
// both sides. Lines 4-19 sit between the hunks, outside the diff.
const TWO_HUNK_DIFF = [
  'diff --git a/two.js b/two.js',
  '--- a/two.js',
  '+++ b/two.js',
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '@@ -20,3 +20,3 @@',
  ' twenty',
  '-twentyone',
  '+TWENTYONE',
  ' twentytwo',
  ''
].join('\n');

// shift.js: two lines added after old/new line 5, so the hunk covers old
// lines 5-7 on LEFT but new lines 5-9 on RIGHT.
const SHIFT_DIFF = [
  'diff --git a/shift.js b/shift.js',
  '--- a/shift.js',
  '+++ b/shift.js',
  '@@ -5,3 +5,5 @@',
  ' five',
  '+new six',
  '+new seven',
  ' six',
  ' seven',
  ''
].join('\n');

// alpha.js as git -U3 writes it: line 13 changed, so the hunk is lines 10-16
// on both sides. Line 17 is outside GitHub's hunk, but the viewer's re-diff
// (four context lines) draws it, and H184 ends a cut selection there.
const U3_DIFF = [
  'diff --git a/alpha.js b/alpha.js',
  '--- a/alpha.js',
  '+++ b/alpha.js',
  '@@ -10,7 +10,7 @@',
  ' ten',
  ' eleven',
  ' twelve',
  '-thirteen',
  '+THIRTEEN',
  ' fourteen',
  ' fifteen',
  ' sixteen',
  ''
].join('\n');

// Added-only and deleted-only files: each hunk has lines on one side only.
const ADD_DELETE_DIFF = [
  'diff --git a/new.js b/new.js',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/new.js',
  '@@ -0,0 +1,3 @@',
  '+a',
  '+b',
  '+c',
  'diff --git a/gone.js b/gone.js',
  'deleted file mode 100644',
  '--- a/gone.js',
  '+++ /dev/null',
  '@@ -1,3 +0,0 @@',
  '-a',
  '-b',
  '-c',
  ''
].join('\n');

const row = (overrides = {}) => ({
  file: 'file.js', line_start: 3, line_end: 3, side: 'RIGHT', body: 'Body.', is_file_level: 0, ...overrides
});

describe('buildReviewComments', () => {
  it('maps an in-hunk line to a line comment on its side', () => {
    expect(buildReviewComments([row(), row({ side: 'LEFT' })], DIFF)).toEqual([
      { path: 'file.js', line: 3, body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'file.js', line: 3, body: 'Body.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  it('defaults a missing side to RIGHT', () => {
    expect(buildReviewComments([row({ side: null })], DIFF)[0].side).toBe('RIGHT');
  });

  it('treats a missing line_end, or one equal to line_start, as a single line', () => {
    const comments = buildReviewComments([row({ line_end: null }), row()], DIFF);
    expect(comments.map(c => c.start_line)).toEqual([undefined, undefined]);
    expect(comments.map(c => c.line)).toEqual([3, 3]);
  });

  it('maps an in-hunk range to line_end with start_line and start_side', () => {
    expect(buildReviewComments([row({ line_start: 1, line_end: 4 })], DIFF)).toEqual([
      { path: 'file.js', line: 4, start_line: 1, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('sends a LEFT-side range with start_side LEFT', () => {
    // Old lines 2-4 are all in the hunk on LEFT (old line 3 is the deletion).
    expect(buildReviewComments([row({ side: 'LEFT', line_start: 2, line_end: 4 })], DIFF)).toEqual([
      { path: 'file.js', line: 4, start_line: 2, start_side: 'LEFT', body: 'Body.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  it('orders a backwards range inside one hunk and keeps it inline', () => {
    expect(buildReviewComments([row({ line_start: 4, line_end: 1 })], DIFF)).toEqual([
      { path: 'file.js', line: 4, start_line: 1, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  // Replaces "sends a range whose ends are in different hunks as a single line
  // on line_start" (#647): the range is now clamped to line_start's hunk and
  // keeps its full extent in a note, instead of losing everything but one line.
  it("clamps a range whose ends are in different hunks to line_start's hunk, with a note", () => {
    expect(buildReviewComments([row({ file: 'two.js', line_start: 2, line_end: 21 })], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 3, start_line: 2, start_side: 'RIGHT', body: '(Ref Lines 2-21)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  // Replaces "anchors a backwards cross-hunk range on its original line_start":
  // still the hunk of line_start (21), now clamped to 20-21 rather than 21 alone.
  it('clamps a backwards cross-hunk range to the hunk of its original line_start', () => {
    expect(buildReviewComments([
      row({ file: 'two.js', line_start: 21, line_end: 2 }),
      row({ file: 'two.js', side: 'LEFT', line_start: 21, line_end: 2 })
    ], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 21, start_line: 20, start_side: 'RIGHT', body: '(Ref Lines 2-21)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'two.js', line: 21, start_line: 20, start_side: 'LEFT', body: '(Ref Lines 2-21)\n\nBody.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  // Regression for #647: on 5d9c2304 a range that starts in a hunk and ends one
  // line past it was posted on line_start alone ({ line: 15 }, body "Body."):
  // line 16 and the reference to 17 were dropped silently.
  it('clamps a range ending one line past its hunk to the hunk and names the full range', () => {
    expect(buildReviewComments([row({ file: 'alpha.js', line_start: 15, line_end: 17 })], U3_DIFF)).toEqual([
      { path: 'alpha.js', line: 16, start_line: 15, start_side: 'RIGHT', body: '(Ref Lines 15-17)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
    expect(buildReviewComments([row({ line_start: 3, line_end: 5 })], DIFF)).toEqual([
      { path: 'file.js', line: 4, start_line: 3, start_side: 'RIGHT', body: '(Ref Lines 3-5)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('clamps a range starting one line before its hunk', () => {
    expect(buildReviewComments([row({ file: 'two.js', line_start: 19, line_end: 21 })], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 21, start_line: 20, start_side: 'RIGHT', body: '(Ref Lines 19-21)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('sends a range clamped to one line as a single-line comment with the note', () => {
    expect(buildReviewComments([
      row({ line_start: 4, line_end: 6 }),
      row({ file: 'two.js', line_start: 19, line_end: 20 }),
      row({ file: 'two.js', line_start: 18, line_end: 20 })
    ], TWO_HUNK_DIFF + DIFF)).toEqual([
      { path: 'file.js', line: 4, body: '(Ref Lines 4-6)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'two.js', line: 20, body: '(Ref Lines 19-20)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'two.js', line: 20, body: '(Ref Lines 18-20)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('clamps to the first hunk the range intersects when line_start is in none', () => {
    // 25 -> 1: ordered 1-25 intersects both hunks; line_start 25 is in neither
    expect(buildReviewComments([row({ file: 'two.js', line_start: 25, line_end: 1 })], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 3, start_line: 1, start_side: 'RIGHT', body: '(Ref Lines 1-25)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('clamps on the comment side, using that side of the hunk', () => {
    // LEFT has old lines 5-7, RIGHT new lines 5-9.
    expect(buildReviewComments([
      row({ file: 'shift.js', side: 'RIGHT', line_start: 6, line_end: 9 }),
      row({ file: 'shift.js', side: 'LEFT', line_start: 6, line_end: 9 }),
      row({ file: 'shift.js', side: 'LEFT', line_start: 9, line_end: 4 }),
      row({ file: 'shift.js', side: 'LEFT', line_start: 8, line_end: 9 })
    ], SHIFT_DIFF)).toEqual([
      { path: 'shift.js', line: 9, start_line: 6, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'shift.js', line: 7, start_line: 6, start_side: 'LEFT', body: '(Ref Lines 6-9)\n\nBody.', side: 'LEFT', isFileLevel: false },
      { path: 'shift.js', line: 7, start_line: 5, start_side: 'LEFT', body: '(Ref Lines 4-9)\n\nBody.', side: 'LEFT', isFileLevel: false },
      { path: 'shift.js', body: '(Ref Lines 8-9)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('clamps on added-only and deleted-only files, and leaves the empty side file-level', () => {
    expect(buildReviewComments([
      row({ file: 'new.js', line_start: 2, line_end: 5 }),
      row({ file: 'new.js', side: 'LEFT', line_start: 1, line_end: 2 }),
      row({ file: 'gone.js', side: 'LEFT', line_start: 3, line_end: 1 }),
      row({ file: 'gone.js', side: 'LEFT', line_start: 3, line_end: 4 })
    ], ADD_DELETE_DIFF)).toEqual([
      { path: 'new.js', line: 3, start_line: 2, start_side: 'RIGHT', body: '(Ref Lines 2-5)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'new.js', body: '(Ref Lines 1-2)\n\nBody.', isFileLevel: true },
      { path: 'gone.js', line: 3, start_line: 1, start_side: 'LEFT', body: 'Body.', side: 'LEFT', isFileLevel: false },
      { path: 'gone.js', line: 3, body: '(Ref Lines 3-4)\n\nBody.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  it('keeps a range inside the second hunk inline', () => {
    expect(buildReviewComments([row({ file: 'two.js', line_start: 20, line_end: 22 })], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 22, start_line: 20, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  // Replaces "sends a range whose line_start is outside the diff as file-level,
  // even when its end is inside": a range that reaches a hunk is now sent
  // inline on its part inside that hunk, with the full range in the note.
  it('clamps a range whose line_start is outside the diff to the hunk its end is in', () => {
    expect(buildReviewComments([
      row({ file: 'two.js', line_start: 10, line_end: 21 }),
      // Backwards: ordered to 21-25; line_start 25 is outside every hunk
      row({ file: 'two.js', line_start: 25, line_end: 21 })
    ], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', line: 21, start_line: 20, start_side: 'RIGHT', body: '(Ref Lines 10-21)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'two.js', line: 22, start_line: 21, start_side: 'RIGHT', body: '(Ref Lines 21-25)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('keeps a range that touches no hunk file-level, even between two hunks', () => {
    expect(buildReviewComments([row({ file: 'two.js', line_start: 5, line_end: 15 })], TWO_HUNK_DIFF)).toEqual([
      { path: 'two.js', body: '(Ref Lines 5-15)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('maps an explicit file-level row to a file-level comment', () => {
    expect(buildReviewComments([row({ is_file_level: 1, line_start: null, line_end: null })], DIFF)).toEqual([
      { path: 'file.js', body: 'Body.', isFileLevel: true }
    ]);
  });

  it('maps a line outside every hunk to a file-level comment with a line reference', () => {
    expect(buildReviewComments([row({ line_start: 20, line_end: 20 })], DIFF)).toEqual([
      { path: 'file.js', body: '(Ref Line 20)\n\nBody.', isFileLevel: true }
    ]);
  });

  // Replaces "maps a range with one end outside the hunk by where line_start
  // falls" (2-9 -> line 2 alone; 9-2 -> file-level): both directions are the
  // same span and now post the same clamped anchor and note.
  it('maps a range with one end outside the hunk to the same clamp in either direction', () => {
    expect(buildReviewComments([row({ line_start: 2, line_end: 9 }), row({ line_start: 9, line_end: 2 })], DIFF)).toEqual([
      { path: 'file.js', line: 4, start_line: 2, start_side: 'RIGHT', body: '(Ref Lines 2-9)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'file.js', line: 4, start_line: 2, start_side: 'RIGHT', body: '(Ref Lines 2-9)\n\nBody.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('maps a range with both ends outside every hunk to a file-level comment', () => {
    expect(buildReviewComments([row({ line_start: 6, line_end: 9 })], DIFF)).toEqual([
      { path: 'file.js', body: '(Ref Lines 6-9)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('checks the hunk on the comment side', () => {
    // New line 3 exists only on RIGHT; old line 3 exists only on LEFT. Line 5
    // is outside the hunk on both sides.
    const comments = buildReviewComments([row({ side: 'LEFT', line_start: 5, line_end: 5 })], DIFF);
    expect(comments).toEqual([{ path: 'file.js', body: '(Ref Line 5)\n\nBody.', isFileLevel: true }]);
  });

  it('applies formatBody before the line reference prefix', () => {
    const formatBody = r => `**${r.type}**: ${r.body}`;
    const comments = buildReviewComments([
      row({ type: 'bug' }),
      row({ type: 'bug', line_start: 20, line_end: 20 }),
      row({ type: 'bug', is_file_level: 1 }),
      row({ type: 'bug', line_start: 3, line_end: 5 }),
      row({ type: 'bug', line_start: 1, line_end: 4 })
    ], DIFF, { formatBody });

    expect(comments.map(c => c.body)).toEqual([
      '**bug**: Body.',
      '(Ref Line 20)\n\n**bug**: Body.',
      '**bug**: Body.',
      '(Ref Lines 3-5)\n\n**bug**: Body.',
      '**bug**: Body.'
    ]);
  });

  it('treats every line as outside the diff when the diff is empty', () => {
    expect(buildReviewComments([row()], '')).toEqual([
      { path: 'file.js', body: '(Ref Line 3)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('returns an empty list for no rows', () => {
    expect(buildReviewComments([], DIFF)).toEqual([]);
    expect(buildReviewComments(null, DIFF)).toEqual([]);
  });
});

// Comment rows carry the real (decoded) file name, the spelling changed_files
// and the diff view use. The hunk lookup must key the diff by that same
// spelling, or an inline comment is downgraded to a file-level one.
describe('buildReviewComments on paths git quotes or spells specially', () => {
  it('keeps a comment on a non-ASCII file inline', () => {
    expect(buildReviewComments([row({ file: 'café.js', line_start: 2, line_end: 2 })], QUOTEPATH_FALSE_DIFF)).toEqual([
      { path: 'café.js', line: 2, body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('keeps a range on a file whose name contains a double quote inline', () => {
    // git prints this header C-quoted even with core.quotePath=false
    expect(buildReviewComments([row({ file: 'quo"te.js', line_start: 1, line_end: 2 })], QUOTEPATH_FALSE_DIFF)).toEqual([
      { path: 'quo"te.js', line: 2, start_line: 1, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('keeps comments on names containing " b/" or " => " inline', () => {
    expect(buildReviewComments([
      row({ file: 'x b/y.js', line_start: 2, line_end: 2 }),
      row({ file: 'a => b.md', line_start: 2, line_end: 2 })
    ], QUOTEPATH_FALSE_DIFF)).toEqual([
      { path: 'x b/y.js', line: 2, body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'a => b.md', line: 2, body: 'Body.', side: 'RIGHT', isFileLevel: false }
    ]);
  });

  it('keys a deleted line of a file renamed into a non-ASCII path by the new path', () => {
    expect(buildReviewComments([
      row({ file: 'ñew dir/moved é.js', side: 'LEFT', line_start: 2, line_end: 2 }),
      row({ file: 'lib/moved.js', side: 'LEFT', line_start: 2, line_end: 2 })
    ], QUOTEPATH_FALSE_DIFF)).toEqual([
      { path: 'ñew dir/moved é.js', line: 2, body: 'Body.', side: 'LEFT', isFileLevel: false },
      { path: 'lib/moved.js', body: '(Ref Line 2)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('decodes the octal-escaped headers of a diff cached by an older version', () => {
    expect(buildReviewComments([
      row({ file: 'src/café.js', line_start: 2, line_end: 2 }),
      row({ file: 'ñew dir/moved é.js', side: 'LEFT', line_start: 2, line_end: 2 })
    ], QUOTEPATH_TRUE_DIFF)).toEqual([
      { path: 'src/café.js', line: 2, body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'ñew dir/moved é.js', line: 2, body: 'Body.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  it('keys a rename out of a path containing " b/" by its real new name', () => {
    // The header `diff --git a/x b/y.js b/z.js` splits ambiguously; the hunk
    // must still belong to z.js, not to a fragment of the header.
    expect(buildReviewComments([
      row({ file: 'z.js', line_start: 2, line_end: 5 }),
      row({ file: 'y.js b/z.js', line_start: 5, line_end: 5 })
    ], B_SLASH_RENAME_DIFF)).toEqual([
      { path: 'z.js', line: 5, start_line: 2, start_side: 'RIGHT', body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'y.js b/z.js', body: '(Ref Line 5)\n\nBody.', isFileLevel: true }
    ]);
  });

  it('clamps a range on a renamed file by its new path, on each side', () => {
    // z.js (renamed from `x b/y.js`): one hunk, new lines 2-5, old lines 2-4
    expect(buildReviewComments([
      row({ file: 'z.js', line_start: 4, line_end: 7 }),
      row({ file: 'z.js', side: 'LEFT', line_start: 4, line_end: 7 })
    ], B_SLASH_RENAME_DIFF)).toEqual([
      { path: 'z.js', line: 5, start_line: 4, start_side: 'RIGHT', body: '(Ref Lines 4-7)\n\nBody.', side: 'RIGHT', isFileLevel: false },
      { path: 'z.js', line: 4, body: '(Ref Lines 4-7)\n\nBody.', side: 'LEFT', isFileLevel: false }
    ]);
  });

  it('still counts header-lookalike content in a file next to quoted ones', () => {
    // schema.sql deletes `-- note` (`--- note`) and adds `++ note` (`+++ note`)
    expect(buildReviewComments([
      row({ file: 'schema.sql', line_start: 3, line_end: 3 }),
      row({ file: 'schema.sql', side: 'LEFT', line_start: 2, line_end: 3 })
    ], QUOTEPATH_FALSE_DIFF)).toEqual([
      { path: 'schema.sql', line: 3, body: 'Body.', side: 'RIGHT', isFileLevel: false },
      { path: 'schema.sql', line: 3, start_line: 2, start_side: 'LEFT', body: 'Body.', side: 'LEFT', isFileLevel: false }
    ]);
  });
});

// Fix round 1 (#647 F1, F2): the exact bodies, and suggestion blocks.
describe('the note on a line of its own, and suggestion blocks', () => {
  const block = '```suggestion\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n```';

  it('joins the note and the body with a blank line, for every body', () => {
    expect(withLineRef({ line_start: 15, line_end: 17 }, 'Plain body.')).toBe('(Ref Lines 15-17)\n\nPlain body.');
    expect(withLineRef({ line_start: 40, line_end: null }, block)).toBe(`(Ref Line 40)\n\n${block}`);
    expect(withLineRef({ line_start: 3, line_end: 1 }, '- a list\n- item')).toBe('(Ref Lines 1-3)\n\n- a list\n- item');
  });

  it('sends the exact strings: plain user body, suggestion fence, headless AI body', () => {
    const formatBody = r => (r.type ? `🐛 **Bug**: ${r.body}` : r.body);
    const comments = buildReviewComments([
      row({ file: 'alpha.js', line_start: 15, line_end: 17, body: 'Plain body.' }),
      row({ file: 'alpha.js', line_start: 15, line_end: 17, body: block }),
      row({ file: 'alpha.js', line_start: 15, line_end: 17, body: 'Check this.', type: 'bug' })
    ], U3_DIFF, { formatBody });
    expect(comments.map(c => c.body)).toEqual([
      '(Ref Lines 15-17)\n\nPlain body.',
      `(Ref Lines 15-17)\n\n${block}`,
      '(Ref Lines 15-17)\n\n🐛 **Bug**: Check this.'
    ]);
    // The suggestion is the one sent file-level (F1); the others are clamped inline
    expect(comments.map(c => c.isFileLevel)).toEqual([false, true, false]);
  });

  it('sends a suggestion file-level when its range would be clamped, in every clamp case', () => {
    expect(buildReviewComments([
      // range starting in the hunk, ending past it (old rule 3 posted it on 15 alone)
      row({ file: 'alpha.js', line_start: 15, line_end: 17, body: block }),
      // starting before the hunk (on 5d9c2304: file-level; with the plain clamp: 10-12)
      row({ file: 'alpha.js', line_start: 9, line_end: 12, body: `Rename.\n${block}` }),
      // clamp to a single line
      row({ file: 'alpha.js', line_start: 16, line_end: 18, body: block }),
      // across two hunks, backwards
      row({ file: 'two.js', line_start: 21, line_end: 2, body: block })
    ], U3_DIFF + TWO_HUNK_DIFF)).toEqual([
      { path: 'alpha.js', body: `(Ref Lines 15-17)\n\n${block}`, isFileLevel: true },
      { path: 'alpha.js', body: `(Ref Lines 9-12)\n\nRename.\n${block}`, isFileLevel: true },
      { path: 'alpha.js', body: `(Ref Lines 16-18)\n\n${block}`, isFileLevel: true },
      { path: 'two.js', body: `(Ref Lines 2-21)\n\n${block}`, isFileLevel: true }
    ]);
  });

  it('sends a suggestion inline on exactly its range when the range fits one hunk, or is one line in a hunk', () => {
    expect(buildReviewComments([
      row({ file: 'alpha.js', line_start: 14, line_end: 16, body: block }),
      row({ file: 'alpha.js', line_start: 16, line_end: null, body: block })
    ], U3_DIFF)).toEqual([
      { path: 'alpha.js', line: 16, start_line: 14, start_side: 'RIGHT', side: 'RIGHT', body: block, isFileLevel: false },
      { path: 'alpha.js', line: 16, side: 'RIGHT', body: block, isFileLevel: false }
    ]);
  });

  // Fix round 2 (R2-1): the server's conservative rule, at both server sites.
  it.each([
    ['tilde fence', '~~~suggestion\nA\n~~~'],
    ['quoted', '> ```suggestion\n> A\n> ```'],
    ['in a list item', '- note\n- ```suggestion\n  A\n  ```'],
    ['uppercase with an info suffix', '```SUGGESTION:-0+0\nA\n```']
  ])('treats a %s suggestion as a suggestion when submitting and when editing', (_, body) => {
    const comment = row({ file: 'alpha.js', line_start: 15, line_end: 17, body });
    expect(buildReviewComments([comment], U3_DIFF)).toEqual([
      { path: 'alpha.js', body: `(Ref Lines 15-17)\n\n${body}`, isFileLevel: true }
    ]);
    expect(() => postedCommentBody(comment, { is_file_level: 0, line_start: 15, line_end: 16 }))
      .toThrow(expect.objectContaining({ status: 409, code: 'suggestion_anchor_mismatch' }));
    expect(postedCommentBody(comment, { is_file_level: 0, line_start: 15, line_end: 17 })).toBe(body);
  });

  it('detects the block after formatBody, as it is sent', () => {
    const [sent] = buildReviewComments([row({ file: 'alpha.js', line_start: 15, line_end: 17, body: 'Plain.' })], U3_DIFF,
      { formatBody: r => `${r.body}\n${block}` });
    expect(sent).toEqual({ path: 'alpha.js', body: `(Ref Lines 15-17)\n\nPlain.\n${block}`, isFileLevel: true });
  });
});

describe('buildDiffLineSet hunk extents', () => {
  it('records each hunk extent per file and side, in line order', () => {
    const set = buildDiffLineSet(TWO_HUNK_DIFF + SHIFT_DIFF);
    expect(set.hunksOn('two.js', 'RIGHT')).toEqual([{ hunk: 0, min: 1, max: 3 }, { hunk: 1, min: 20, max: 22 }]);
    expect(set.hunksOn('two.js', 'LEFT')).toEqual([{ hunk: 0, min: 1, max: 3 }, { hunk: 1, min: 20, max: 22 }]);
    expect(set.hunkExtent('shift.js', 2, 'LEFT')).toEqual({ min: 5, max: 7 });
    expect(set.hunkExtent('shift.js', 2, 'RIGHT')).toEqual({ min: 5, max: 9 });
    expect(set.hunkExtent('shift.js', 2)).toEqual({ min: 5, max: 9 });
  });

  it('agrees with hunkOf: every line of an extent is in that hunk on that side', () => {
    const set = buildDiffLineSet(SHIFT_DIFF + U3_DIFF);
    for (const [file, side] of [['shift.js', 'LEFT'], ['shift.js', 'RIGHT'], ['alpha.js', 'LEFT'], ['alpha.js', 'RIGHT']]) {
      for (const { hunk, min, max } of set.hunksOn(file, side)) {
        for (let line = min; line <= max; line++) expect(set.hunkOf(file, line, side)).toBe(hunk);
        expect(set.hunkOf(file, min - 1, side)).not.toBe(hunk);
        expect(set.hunkOf(file, max + 1, side)).not.toBe(hunk);
      }
    }
  });

  it('has no extent on the side a hunk has no line on', () => {
    const set = buildDiffLineSet(ADD_DELETE_DIFF);
    expect(set.hunksOn('new.js', 'LEFT')).toEqual([]);
    expect(set.hunksOn('new.js', 'RIGHT')).toEqual([{ hunk: 0, min: 1, max: 3 }]);
    expect(set.hunksOn('gone.js', 'RIGHT')).toEqual([]);
    expect(set.hunkExtent('gone.js', 1, 'RIGHT')).toBeNull();
    expect(set.hunkExtent('gone.js', 1, 'LEFT')).toEqual({ min: 1, max: 3 });
  });

  it('answers nothing for an empty diff, an unknown file or an unknown hunk', () => {
    expect(buildDiffLineSet('').hunksOn('file.js')).toEqual([]);
    expect(buildDiffLineSet('').hunkExtent('file.js', 0)).toBeNull();
    expect(buildDiffLineSet(DIFF).hunksOn('other.js')).toEqual([]);
    expect(buildDiffLineSet(DIFF).hunkExtent('file.js', 7)).toBeNull();
  });
});

describe('line references', () => {
  it('orders a comment span and treats a missing or equal end as one line', () => {
    expect(commentLineSpan({ line_start: 9, line_end: 2 })).toEqual({ isRange: true, start: 2, end: 9 });
    expect(commentLineSpan({ line_start: 4, line_end: null })).toEqual({ isRange: false, start: 4, end: 4 });
    expect(commentLineSpan({ line_start: 4, line_end: 4 })).toEqual({ isRange: false, start: 4, end: 4 });
  });

  it('spells the note for a line and for a range (ascending)', () => {
    expect(lineRefPrefix({ line_start: 8, line_end: 8 })).toBe('(Ref Line 8)');
    expect(lineRefPrefix({ line_start: 17, line_end: 15 })).toBe('(Ref Lines 15-17)');
  });

  it('says whether an anchor covers other lines than the comment', () => {
    expect(anchorDiffersFromComment({ start: 15, end: 16 }, { line_start: 15, line_end: 17 })).toBe(true);
    expect(anchorDiffersFromComment({ start: 15, end: 17 }, { line_start: 17, line_end: 15 })).toBe(false);
    expect(anchorDiffersFromComment({ start: 8, end: 8 }, { line_start: 8, line_end: null })).toBe(false);
    expect(anchorDiffersFromComment({ start: 8 }, { line_start: 8, line_end: 8 })).toBe(false);
    expect(anchorDiffersFromComment({ start: null, end: null }, { line_start: 8, line_end: 9 })).toBe(false);
    expect(anchorDiffersFromComment({ start: 8, end: 9 }, { line_start: null, line_end: null })).toBe(false);
  });
});

describe('postedCommentBody (edit of a posted comment)', () => {
  const comment = { file: 'alpha.js', line_start: 15, line_end: 17, body: 'edited', is_file_level: 0 };

  it('keeps the note of an inline posting clamped to fewer lines than the comment', () => {
    expect(postedCommentBody(comment, { is_file_level: 0, line_start: 15, line_end: 16 })).toBe('(Ref Lines 15-17)\n\nedited');
    expect(postedCommentBody(comment, { is_file_level: 0, line_start: 15, line_end: 15 })).toBe('(Ref Lines 15-17)\n\nedited');
  });

  it('resends the body alone for an inline posting on exactly the comment lines', () => {
    expect(postedCommentBody(comment, { is_file_level: 0, line_start: 15, line_end: 17 })).toBe('edited');
    expect(postedCommentBody({ ...comment, line_end: null }, { is_file_level: 0, line_start: 15, line_end: 15 })).toBe('edited');
  });

  it('rebuilds a file-level posting as the file-level fallback', () => {
    expect(postedCommentBody(comment, { is_file_level: 1, line_start: null, line_end: null })).toBe('(Ref Lines 15-17)\n\nedited');
    expect(postedCommentBody({ ...comment, is_file_level: 1, line_start: null, line_end: null },
      { is_file_level: 1, line_start: null, line_end: null })).toBe('edited');
  });

  it('matches the body buildReviewComments sent for the same clamp', () => {
    const [sent] = buildReviewComments([{ ...comment, body: 'edited' }], U3_DIFF);
    expect(postedCommentBody(comment, { is_file_level: 0, line_start: sent.start_line ?? sent.line, line_end: sent.line })).toBe(sent.body);
  });
});
