// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * A ```suggestion block replaces EXACTLY the anchored lines when the PR author
 * clicks "Commit suggestion" on GitHub. The comment form builds the block
 * from the comment's own range (CommentManager.insertSuggestionBlock refuses
 * a block that lacks lines of the range for exactly this reason), so a
 * suggestion must never be sent inline on an anchor narrower than that range,
 * and the "(Ref …)" note must not sit on the fence line (a fence only opens a
 * block at the start of a line).
 *
 * Verifier tests for #647 (the hunk clamp). See each test for which version
 * of src/utils/diff-annotator.js it fails on.
 */
import { describe, it, expect } from 'vitest';

const { buildReviewComments, postedCommentBody } = require('../../src/utils/diff-annotator');

// alpha.js as git -U3 writes it: line 13 changed, the hunk is 10-16 on both
// sides. The viewer (four context lines) also draws 9 and 17.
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

const SUGGESTION = 'Rename these.\n```suggestion\nNINE\nTEN\nELEVEN\nTWELVE\n```';
const LEADING_SUGGESTION = '```suggestion\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n```';

const row = (overrides) => ({ file: 'alpha.js', side: 'RIGHT', is_file_level: 0, ...overrides });
const anchor = sent => ({ start: sent.start_line ?? sent.line, end: sent.line });
const fenceStartsALine = body => body.split('\n').some(line => /^`{3,}suggestion\s*$/.test(line));

describe('a suggestion block is never applied to fewer lines than it was written for', () => {
  // REGRESSION introduced by the clamp. On 5d9c2304 this comment (line_start 9
  // is outside the hunk) was sent file-level, where GitHub shows the block
  // as text and offers no "Commit suggestion". With the clamp it is sent
  // inline on 10-12, so committing it replaces 3 lines with 4 and leaves the
  // original line 9 in place: line 9 is duplicated in the author's branch.
  it('does not turn a range that starts before the hunk into an applicable suggestion on part of it', () => {
    const [sent] = buildReviewComments([row({ line_start: 9, line_end: 12, body: SUGGESTION })], U3_DIFF);
    if (!sent.isFileLevel) expect(anchor(sent)).toEqual({ start: 9, end: 12 });
    // Round 2 (verifier): the fix sends it file-level, the note on its own line.
    expect(sent).toEqual({ path: 'alpha.js', isFileLevel: true, body: `(Ref Lines 9-12)\n\n${SUGGESTION}` });
  });

  // PRE-EXISTING (fails on 5d9c2304 too, where it was anchored on 15 alone):
  // committing the 3-line block on the clamped 15-16 duplicates line 17.
  it('does not apply a suggestion for 15-17 on the clamped 15-16', () => {
    const [sent] = buildReviewComments([row({ line_start: 15, line_end: 17, body: LEADING_SUGGESTION })], U3_DIFF);
    if (!sent.isFileLevel) expect(anchor(sent)).toEqual({ start: 15, end: 17 });
    expect(sent).toEqual({ path: 'alpha.js', isFileLevel: true, body: `(Ref Lines 15-17)\n\n${LEADING_SUGGESTION}` });
  });

  // Control: a suggestion whose range fits the hunk is sent as is.
  it('sends a suggestion that fits one hunk inline on exactly its lines', () => {
    const [sent] = buildReviewComments([row({ line_start: 14, line_end: 16, body: LEADING_SUGGESTION })], U3_DIFF);
    expect(sent).toMatchObject({ isFileLevel: false, start_line: 14, line: 16, body: LEADING_SUGGESTION });
  });
});

describe('the line note does not break a body that starts with a block', () => {
  // NEW for inline comments with the clamp (on 5d9c2304 the inline case
  // carried no note); the file-level fallback had the same defect before.
  // "(Ref Lines 15-17) ```suggestion" is a paragraph, not a fence (CommonMark:
  // a fence opens only at the start of a line): the paragraph runs on to the
  // closing ```, so GitHub shows one inline code span with the lines joined,
  // and no suggestion.
  it('keeps the opening fence at the start of a line in a clamped inline body', () => {
    const [sent] = buildReviewComments([row({ line_start: 15, line_end: 17, body: LEADING_SUGGESTION })], U3_DIFF);
    expect(sent.body).toContain('(Ref Lines 15-17)');
    expect(fenceStartsALine(sent.body)).toBe(true);
  });

  // Round 2 (verifier): since F1 a clamped SUGGESTION goes file-level, so the
  // test above no longer reaches the inline branch. Keep the inline branch
  // covered with an ordinary fence (same Markdown rule).
  it('keeps a leading ordinary fence at the start of a line in a clamped INLINE body', () => {
    const body = '```js\nconst fifteen = 15;\n```';
    const [sent] = buildReviewComments([row({ line_start: 15, line_end: 17, body })], U3_DIFF);
    expect(sent).toMatchObject({ isFileLevel: false, start_line: 15, line: 16 });
    expect(sent.body.split('\n')).toContain('```js');
  });

  // Adjusted in fix round 1 (implementer): a SUGGESTION block can no longer be
  // resent on a clamped inline posting at all (F1: the edit is refused, see
  // the next test), so the fence-at-line-start rule of the edit path is
  // checked with an ordinary code fence, which has the same Markdown rule.
  it('keeps the opening fence at the start of a line in the edit of a clamped posting', () => {
    const body = postedCommentBody(row({ line_start: 15, line_end: 17, body: '```js\nconst fifteen = 15;\n```' }),
      { is_file_level: 0, line_start: 15, line_end: 16 });
    expect(body).toContain('(Ref Lines 15-17)');
    expect(body.split('\n').some(line => /^`{3,}js\s*$/.test(line))).toBe(true);
  });

  it('refuses to resend a suggestion block on a clamped inline posting', () => {
    expect(() => postedCommentBody(row({ line_start: 15, line_end: 17, body: LEADING_SUGGESTION }),
      { is_file_level: 0, line_start: 15, line_end: 16 })).toThrow(expect.objectContaining({ status: 409, code: 'suggestion_anchor_mismatch' }));
  });

  // PRE-EXISTING (fails on 5d9c2304): the file-level fallback.
  it('keeps the opening fence at the start of a line in a file-level fallback', () => {
    const [sent] = buildReviewComments([row({ line_start: 30, line_end: 32, body: LEADING_SUGGESTION })], U3_DIFF);
    expect(sent.isFileLevel).toBe(true);
    expect(fenceStartsALine(sent.body)).toBe(true);
  });
});

// Round 2 (verifier). The server decides "may this go inline on fewer lines"
// with the browser's toolbar regex (/^\s*(`{3,})suggestion\s*$/m), which only
// recognises the spelling the toolbar inserts. A body typed or pasted by
// hand can open a block GitHub may treat as a suggestion in other spellings.
// For the SERVER a false positive costs only a file-level post (and a refused
// edit); a false negative posts a committable block on the wrong lines. So
// the server's rule should be the conservative one. Whether GitHub honours
// each spelling below is NOT verified here (no GitHub access); each is a
// fenced code block whose info string starts with `suggestion` (CommonMark),
// which is what the server cannot rule out. These fail until the server
// uses a conservative predicate.
describe('the server treats every plausible suggestion spelling as a suggestion (round 2)', () => {
  it.each([
    ['tilde fence', '~~~suggestion\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n~~~'],
    ['info string with a suffix (suggestion:-0+0)', '```suggestion:-0+0\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n```'],
    ['info string with a second word', '```suggestion title\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n```'],
    ['uppercase', '```Suggestion\nFIFTEEN\nSIXTEEN\nSEVENTEEN\n```']
  ])('%s: a clamped range is not sent inline on fewer lines', (_, body) => {
    const [sent] = buildReviewComments([row({ line_start: 15, line_end: 17, body })], U3_DIFF);
    if (!sent.isFileLevel) expect(anchor(sent)).toEqual({ start: 15, end: 17 });
  });
});

// Round 2 (verifier): F2 for every body shape, rendered with a CommonMark
// renderer (markdown-it, a project dependency; GitHub's GFM agrees on these
// block rules): the note is a paragraph of its own and the body's first
// block is unchanged.
describe('withLineRef keeps the note a paragraph of its own for every body shape (round 2)', () => {
  const MarkdownIt = require('markdown-it');
  const { withLineRef } = require('../../src/utils/diff-annotator');
  const md = new MarkdownIt({ html: true });
  const note = '<p>(Ref Lines 15-17)</p>\n';
  it.each([
    ['fence', '```suggestion\nx\n```', '<pre><code class="language-suggestion">'],
    ['tilde fence', '~~~js\nx\n~~~', '<pre><code class="language-js">'],
    ['list', '- a\n- b', '<ul>'],
    ['heading', '# H', '<h1>'],
    ['thematic break', '---\nx', '<hr>'],
    ['setext heading', 'x\n---', '<h2>'],
    ['table', '| a | b |\n|---|---|\n| 1 | 2 |', '<table>'],
    ['indented code', '    code', '<pre><code>code'],
    ['HTML block', '<details><summary>s</summary>x</details>', '<details>'],
    ['quote', '> q', '<blockquote>'],
    ['leading newline', '\nX', '<p>X</p>'],
    ['empty', '', ''],
    ['whitespace only', '   ', '']
  ])('%s', (_, body, firstBlock) => {
    const html = md.render(withLineRef({ line_start: 15, line_end: 17 }, body));
    expect(html.startsWith(note)).toBe(true);
    expect(html.slice(note.length).startsWith(firstBlock)).toBe(true);
  });
});
