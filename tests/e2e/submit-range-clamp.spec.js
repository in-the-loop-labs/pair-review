// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: a comment whose range leaves GitHub's hunk is posted inline on
 * its part inside the hunk, with its full range named in the body (#647).
 *
 * The corpus is `reviewFixesCorpus` (tests/e2e/fixtures/diffs.js): the patch
 * of src/alpha.js (git's three context lines, what GitHub anchors on) shows
 * lines 8-16 and 78-84. Once the contents are loaded the viewer re-diffs with
 * four context lines and draws 7-17 and 77-85, so a drag from 15 down toward
 * 79 is cut at 17 (ledger H184), one line past GitHub's hunk.
 *
 * - A plain comment on 15-17 is posted inline on 15-16, its body starting
 *   with "(Ref Lines 15-17)" on a line of its own. Before the clamp it was
 *   posted on line 15 alone with no note.
 * - A comment on 15-17 holding a ```suggestion block is posted file-level
 *   with the note: committed on 15-16, the block (written for 15-17) would
 *   duplicate line 17 in the author's branch.
 *
 * PR mode only: the change is in the submit mapping, and Local mode has no
 * GitHub submit (src/routes/local.js). What a Local-mode drag saves is
 * covered by tests/e2e/line-selection-cut.spec.js, which this change does
 * not touch.
 *
 * The browser's diff is served by `routeDiff`; the server compares comments
 * at submit time with the diff `testServer.setWorktreeDiff` sets (the test
 * server's default fixture otherwise; the fixtures reset it after each test).
 */

import { test, expect } from './fixtures.js';
import { waitForDiffToRender, cleanupAllComments, expectResponse } from './helpers.js';
import { reviewFixesCorpus, routeDiff } from './fixtures/diffs.js';
import {
  fileWrapper, waitForContentUpgrade, waitForDiffSettled, waitForHighlightedDisplay, scrollFileIntoView, dragLineNumbers
} from './diff-dom.js';

const PR_PATH = '/pr/test-owner/test-repo/1';
const PR_REVIEW_ID = 1;
const CORPUS = reviewFixesCorpus();
const ALPHA = 'src/alpha.js';
const RIGHT = (start, end = start) => ({ start, end, side: 'RIGHT' });

const posted = (page) => expectResponse(page, (r) => /\/comments$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');

/** Click the + the selection put on the file and return the form it opened. */
async function openFormWithPlus(page) {
  const scope = fileWrapper(page, ALPHA);
  const forms = scope.locator('.user-comment-form');
  const before = await forms.count();
  await scope.locator('.pierre-comment-btn').first().click();
  await expect(forms).toHaveCount(before + 1);
  return forms.last();
}

/** Type into the form, Save, and return the range posted and the new comment's id. */
async function save(page, form, text) {
  await form.locator('textarea').fill(text);
  const response = posted(page);
  await form.locator('.save-comment-btn').click();
  const answer = await response;
  const sent = answer.request().postDataJSON();
  const { commentId } = await answer.json();
  await expect(form).toHaveCount(0);
  return { id: commentId, range: { line_start: sent.line_start, line_end: sent.line_end, side: sent.side } };
}

/** Drag 15 down toward 79 (cut at 17), open the form with the +, Save. */
async function commentFifteenToSeventeen(page, text) {
  const drag = await dragLineNumbers(page, { file: ALPHA, from: 15, to: 79 });
  expect(drag.released).toEqual(RIGHT(15, 17));
  const form = await openFormWithPlus(page);
  await expect(form.locator('.line-range-indicator')).toHaveText('Lines 15-17');
  return save(page, form, text);
}

/** Submit the review and return the comment's postings. */
async function submitAndReadPostings(page, testServer, id) {
  const response = await page.request.post('/api/pr/test-owner/test-repo/1/submit-review', {
    data: { event: 'COMMENT', body: 'Review with a range past the hunk' }
  });
  expect(response.ok()).toBeTruthy();
  return testServer.db.prepare(
    'SELECT kind, file, line_start, line_end, side, is_file_level, body, comment_body FROM comment_postings WHERE comment_id = ? ORDER BY id'
  ).all(id);
}

test.describe("A range past GitHub's hunk (PR mode)", () => {
  test.beforeEach(async ({ page, testServer }) => {
    testServer.setWorktreeDiff(CORPUS.diff);
    await routeDiff(page, CORPUS);
    await page.goto(PR_PATH);
    await waitForDiffToRender(page);
    await cleanupAllComments(page, PR_REVIEW_ID);
    await waitForContentUpgrade(page, ALPHA);
    await waitForHighlightedDisplay(page, ALPHA);
    await waitForDiffSettled(page);
    await scrollFileIntoView(page, ALPHA);
    await waitForDiffSettled(page);
  });

  test.afterEach(async ({ page, testServer }) => {
    testServer.setWorktreeDiff(null);
    await cleanupAllComments(page, PR_REVIEW_ID);
  });

  test('15 toward 79 is saved as 15-17 and submitted inline on 15-16 with "(Ref Lines 15-17)"', async ({ page, testServer }) => {
    const { id, range } = await commentFifteenToSeventeen(page, 'Past the hunk');
    expect(range).toEqual({ line_start: 15, line_end: 17, side: 'RIGHT' });

    const postings = await submitAndReadPostings(page, testServer, id);
    expect(postings).toHaveLength(1);
    expect(postings[0]).toMatchObject({
      kind: 'post', file: ALPHA, line_start: 15, line_end: 16, side: 'RIGHT', is_file_level: 0, comment_body: 'Past the hunk'
    });
    expect(postings[0].body).toBe('(Ref Lines 15-17)\n\nPast the hunk');
    // The comment itself keeps its own range.
    expect(testServer.db.prepare('SELECT line_start, line_end FROM comments WHERE id = ?').get(id))
      .toEqual({ line_start: 15, line_end: 17 });
  });

  test('the same range with a suggestion block is submitted file-level with the note, never on 15-16', async ({ page, testServer }) => {
    const block = '```suggestion\nconst alpha15 = 150;\nconst alpha16 = 160;\nconst alpha17 = 170;\n```';
    const { id, range } = await commentFifteenToSeventeen(page, block);
    expect(range).toEqual({ line_start: 15, line_end: 17, side: 'RIGHT' });

    const postings = await submitAndReadPostings(page, testServer, id);
    expect(postings).toHaveLength(1);
    expect(postings[0]).toMatchObject({ kind: 'post', file: ALPHA, line_start: null, line_end: null, is_file_level: 1, comment_body: block });
    expect(postings[0].body).toBe(`(Ref Lines 15-17)\n\n${block}`);
  });
});
