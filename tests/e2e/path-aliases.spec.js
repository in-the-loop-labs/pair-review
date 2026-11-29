// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: a path in another form names the same file wherever the reader
 * is, in both modes.
 *
 * A finding, a thread or a chat link may carry a path as a model or a host
 * wrote it ('./src/index.js'). The pane resolves it to one of its files
 * from data only (ledger H180): the exact path, then the normalized path,
 * then a suffix match. Before, a suffix match over the files that had an
 * element came first, so with `packages/x/src/index.js` on screen and
 * `src/index.js` scrolled away, './src/index.js' named the file on screen;
 * and a context file's alias named nothing once the file was scrolled away.
 *
 * The scenario is a click in the review panel on a finding whose path is in
 * another form, for a collapsed file that is scrolled away: the navigation
 * opens the file the path names. Since PR #656's review (F-A, ledger H207)
 * the server reads every comment row, findings included, under its
 * repository-relative path, so the page receives 'src/index.js' for a
 * finding stored as './src/index.js': the finding tests below are about
 * that server-side path (their titles say so). The browser's own
 * resolution of an alias (H180) is reached through the same panel click by
 * an external review thread, whose path reaches the page as stored: the
 * last describe (PR mode; Local mode has no external threads). Mutating
 * `_canonicalFilePath` makes it fail (fix round 2, S2).
 *
 * The corpus is `sharedSuffixCorpus` (tests/e2e/fixtures/diffs.js): the two
 * index files with 1,500 added lines between them.
 */

import { test, expect } from './fixtures.js';
import {
  MODES, waitForDiffToRender, seedSuggestions, cleanupAllComments, expandReviewPanel, mockContextFilesApi
} from './helpers.js';
import { sharedSuffixCorpus, routeDiff } from './fixtures/diffs.js';
import {
  fileWrapper, contextFileSelector, waitForDiffSettled, scrollDiffToEdge, scrollFileIntoView, inlineComment, inlineSuggestion
} from './diff-dom.js';

const CORPUS = sharedSuffixCorpus();
const NESTED = 'packages/x/src/index.js';
const TOP = 'src/index.js';
const CONTEXT = 'corpus-evict/context-long.js'; // 240 lines, registered with the test server; sorts first

const isFileCollapsed = (page, file) => page.evaluate((f) => window.prManager.isFileCollapsed(f), file);

for (const mode of MODES) {
  test.describe(`A path in another form (${mode.name})`, () => {
    let contextApi;

    test.beforeEach(async ({ page }) => {
      contextApi = await mockContextFilesApi(page, { diffFiles: CORPUS.order });
      await routeDiff(page, CORPUS);
      await page.goto(mode.path);
      await waitForDiffToRender(page);
      await cleanupAllComments(page, mode.reviewId);
      await page.evaluate(() => Promise.all([window.prManager.loadUserComments(), window.prManager.loadAISuggestions()]));
      await waitForDiffSettled(page);
    });

    test.afterEach(async ({ page }) => {
      await cleanupAllComments(page, mode.reviewId);
    });

    test('a click on a finding stored as \'./src/index.js\' (read by the server as src/index.js) opens src/index.js when it is collapsed, and leaves packages/x/src/index.js alone', async ({ page }) => {
      await scrollFileIntoView(page, TOP);
      await fileWrapper(page, TOP).locator('.file-collapse-toggle').click();
      await expect(fileWrapper(page, TOP)).toHaveClass(/collapsed/);
      await scrollDiffToEdge(page, 'top');
      await expect(fileWrapper(page, TOP)).toHaveCount(0);

      const [id] = await seedSuggestions(page, mode.reviewId, [
        { file: './src/index.js', line_start: 20, title: 'Finding on the top-level index', body: 'Body of the finding.' }
      ]);
      await expandReviewPanel(page);
      await page.locator(`.finding-item[data-id="${id}"]`).click();

      await expect.poll(() => isFileCollapsed(page, TOP)).toBe(false);
      expect(await isFileCollapsed(page, NESTED)).toBe(false);
      await scrollFileIntoView(page, TOP);
      await expect(fileWrapper(page, TOP)).not.toHaveClass(/collapsed/);
    });

    // PR #656 review F-A: a comment stored under './' before the comment
    // route normalized paths (no migration rewrites it) named no file of the
    // pane once context rows were read normalized, so it was drawn nowhere,
    // and it was submitted file-level under a path GitHub does not know.
    test('a comment and a finding stored under \'./src/index.js\' are drawn on src/index.js, and listed under it', async ({ page, testServer }) => {
      const commentId = Number(testServer.db.prepare(`
        INSERT INTO comments (review_id, source, author, file, line_start, line_end, side, body, status, is_file_level)
        VALUES (?, 'user', 'Current User', './src/index.js', 20, 20, 'RIGHT', 'Comment stored under dot slash', 'active', 0)
      `).run(mode.reviewId).lastInsertRowid);
      const [suggestionId] = await seedSuggestions(page, mode.reviewId, [
        { file: './src/index.js', line_start: 21, title: 'Finding stored under dot slash', body: 'Body of the finding.' }
      ], { load: false });
      await page.evaluate(() => Promise.all([window.prManager.loadUserComments(), window.prManager.loadAISuggestions()]));
      await scrollFileIntoView(page, TOP);
      await expect(inlineComment(page, commentId)).toBeVisible();
      await expect(inlineSuggestion(page, suggestionId)).toBeVisible();
      // On the file the path names, not on another one.
      await expect(fileWrapper(page, TOP).locator(`.user-comment-row[data-comment-id="${commentId}"]`)).toHaveCount(1);
      await expect(fileWrapper(page, TOP).locator(`.ai-suggestion[data-suggestion-id="${suggestionId}"]`)).toHaveCount(1);
      // The page holds the comment under the path the pane knows the file by.
      expect(await page.evaluate((id) => (window.prManager.userComments || []).filter((c) => c.id === id).map((c) => c.file), commentId))
        .toEqual([TOP]);
    });

    test('a click on a finding stored with a context file\'s path in another form (read by the server canonical) opens the file while it is scrolled far away', async ({ page }) => {
      contextApi.add({ review_id: mode.reviewId, file: CONTEXT, line_start: 10, line_end: 40 });
      await page.reload();
      await waitForDiffToRender(page);
      await waitForDiffSettled(page);
      await scrollFileIntoView(page, CONTEXT);
      await page.locator(contextFileSelector(CONTEXT)).locator('.file-collapse-toggle').click();
      await expect.poll(() => isFileCollapsed(page, CONTEXT)).toBe(true);
      await scrollDiffToEdge(page, 'bottom');
      await expect(page.locator(contextFileSelector(CONTEXT))).toHaveCount(0);

      const [id] = await seedSuggestions(page, mode.reviewId, [
        { file: `./${CONTEXT}`, line_start: 20, title: 'Finding on the context file', body: 'Body of the finding.' }
      ]);
      await expandReviewPanel(page);
      await page.locator(`.finding-item[data-id="${id}"]`).click();
      await expect.poll(() => isFileCollapsed(page, CONTEXT)).toBe(false);
      await scrollFileIntoView(page, CONTEXT);
      await expect(page.locator(contextFileSelector(CONTEXT))).not.toHaveClass(/collapsed/);
    });
  });
}

/**
 * The browser's alias resolution end to end (H180; fix round 2, S2): an
 * external review thread reaches the page with its path as stored, and its
 * click in the review panel goes through the same navigation as a finding's
 * (AIPanel -> PRManager.revealInDiff -> _canonicalFilePath). Both index
 * files are collapsed: the click must open src/index.js, the file
 * './src/index.js' names after normalization, and not the suffix match
 * packages/x/src/index.js, which comes first in pane order. External threads
 * are GitHub's, so PR mode only; the endpoints are mocked at the network
 * layer, as in external-comments.spec.js.
 */
test.describe('A path in another form, from an external thread (PR mode)', () => {
  const mode = MODES.find((m) => !m.local);
  const THREAD = {
    id: 501, source: 'github', external_id: '905001', in_reply_to_id: null, parent_id: null,
    external_url: 'https://github.com/test-owner/test-repo/pull/1#discussion_r905001',
    author: 'reviewer-alias', author_url: null, file: './src/index.js', side: 'RIGHT',
    line_start: 20, line_end: 20, diff_position: null, commit_sha: 'def456head', is_outdated: 0,
    original_line_start: 20, original_line_end: 20, original_commit_sha: 'def456head',
    body: 'A thread that names its file with a leading dot.',
    external_created_at: '2025-10-01T12:00:00Z', synced_at: '2025-10-01T12:05:00Z', replies: [],
  };

  test.beforeEach(async ({ page }) => {
    await mockContextFilesApi(page, { diffFiles: CORPUS.order });
    await page.route('**/api/reviews/*/external-comments**', (route) => (route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ threads: [THREAD] }) })
      : route.continue()));
    await page.route('**/api/reviews/*/external-comments/sync**', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, lostAnchors: 0, syncedAt: new Date().toISOString() }),
    }));
    await routeDiff(page, CORPUS);
    await page.goto(mode.path);
    await waitForDiffToRender(page);
    await cleanupAllComments(page, mode.reviewId);
    await waitForDiffSettled(page);
  });

  test('a click on an external thread on \'./src/index.js\' opens the collapsed src/index.js, not packages/x/src/index.js', async ({ page }) => {
    for (const file of [NESTED, TOP]) {
      await scrollFileIntoView(page, file);
      await fileWrapper(page, file).locator('.file-collapse-toggle').click();
      await expect.poll(() => isFileCollapsed(page, file)).toBe(true);
    }
    await scrollDiffToEdge(page, 'top');

    await expandReviewPanel(page);
    await page.locator('.segment-btn[data-segment="external"]').click();
    const item = page.locator('.ai-panel__list-item--external[data-thread-id="501"]');
    // The page holds the thread's path as stored: the browser does the resolving.
    await expect(item).toHaveAttribute('data-file', './src/index.js');
    await item.click();

    await expect.poll(() => isFileCollapsed(page, TOP)).toBe(false);
    expect(await isFileCollapsed(page, NESTED)).toBe(true);
    await scrollFileIntoView(page, TOP);
    await expect(fileWrapper(page, TOP)).not.toHaveClass(/collapsed/);
    await expect(fileWrapper(page, TOP).locator('.file-collapse-toggle')).toHaveAttribute('title', 'Collapse file');
  });
});
