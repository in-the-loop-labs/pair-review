// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** The comments of the GitHub PR of a local review, on its page. */
import { test, expect } from './fixtures.js';
import {
  mockExternalComments, mockContextFilesApi, externalThread, expandReviewPanel,
  seedComment, seedSuggestions, reloadComments, cleanupAllComments
} from './helpers.js';
import { inlineComment, inlineSuggestion } from './diff-dom.js';

const PR = {
  number: 7, repository: 'test-owner/test-repo', chosen: false, title: 'Add the widget', author: 'octocat',
  url: 'https://github.com/test-owner/test-repo/pull/7', state: 'open', merged: false, drift: { ahead: 2, behind: 1 }
};
const PR_VERSION = 'a'.repeat(40);

/** Serve the seeded diff with a known version of src/utils.js on its right side. */
async function routeLocalReview(page, answers) {
  let version = PR_VERSION;
  await page.route(/\/api\/local\/2\/diff(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.diff = json.diff.replace(/^(diff --git a\/src\/utils\.js .*\n)(index .*\n)?/m, `$1index ${'c'.repeat(40)}..${version} 100644\n`);
    await route.fulfill({ response, json });
  });
  await page.route('**/api/local/2/associated-pr**', (route) => route.fulfill({ json: answers[route.request().method()] }));
  return { edit: () => { version = 'b'.repeat(40); } };
}

const linked = { associatedPR: PR, unlinked: false, candidates: [] };
const thread = (over) => ({
  ...externalThread({ id: 100, file: 'src/utils.js', line: 3, body: 'Please check this' }),
  anchor: { blob: PR_VERSION, working_blob: PR_VERSION, context_blob: PR_VERSION }, ...over
});

test.describe('The PR comments of a local review', () => {
  test('sit on their line until the file is edited', async ({ page }) => {
    const review = await routeLocalReview(page, { POST: linked, DELETE: { associatedPR: null, unlinked: true, candidates: [] } });
    const external = await mockExternalComments(page, [thread()]);
    await page.goto('/local/2');

    const card = page.locator('.external-comment-row[data-thread-id="100"]');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Please check this');
    await expect(card).not.toHaveClass(/file-level/);
    await expect(page.locator('#local-pr-info a')).toContainText('2 ahead, 1 behind');
    expect(external.syncs).toBe(1);

    review.edit();
    await page.evaluate(() => window.prManager.handleWhitespaceToggle(true));
    await expect(card).toHaveCount(1);
    await expect(card).toHaveClass(/external-comment-row--file-level/);
    await expect(card).toContainText('Written on line 3 of another version of this file');

    await page.getByRole('button', { name: 'Change the linked PR' }).click();
    await page.getByRole('button', { name: 'Unlink this PR' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('.segment-btn[data-segment="external"]')).toBeHidden();
    await expect(page.locator('#refresh-external-comments-btn-panel')).toBeHidden();
  });

  test('open a file outside the diff when clicked in the panel', async ({ page }) => {
    await routeLocalReview(page, { POST: linked });
    await mockExternalComments(page, [thread({ file: 'docs/notes.md' })]);
    let rows = [];
    await page.route(/\/api\/reviews\/2\/context-files$/, async (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { contextFiles: rows } });
      rows = [{ id: 1, review_id: 2, ...route.request().postDataJSON() }];
      return route.fulfill({ status: 201, json: { contextFile: rows[0] } });
    });
    const lines = Array.from({ length: 40 }, (_, i) => `note ${i + 1}`);
    await page.route(/\/api\/reviews\/2\/file-content\/docs/, (route) => route.fulfill({ json: { fileName: 'docs/notes.md', lines, totalLines: 40 } }));
    await page.goto('/local/2');
    // The page makes the panel, and shows this segment, once the diff is there.
    await page.waitForFunction(() => window.aiPanel?.externalThreads?.length === 1);
    await expandReviewPanel(page);

    const card = page.locator('.external-comment-row[data-thread-id="100"]');
    await page.locator('.segment-btn[data-segment="external"]').click();
    await expect(page.locator('.finding-item[data-thread-id="100"]')).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.locator('.finding-item[data-thread-id="100"]').click();
    await expect(card).toBeVisible();
    await expect(card).not.toHaveClass(/file-level/);
  });

  for (const edited of [false, true]) {
    test(`${edited ? 'move to the file when newer contents are loaded' : 'stay when the contents are loaded'}, and your own cards on hidden lines stay`, async ({ page }) => {
      await routeLocalReview(page, { POST: linked });
      await mockExternalComments(page, [thread()]);
      await page.route(/\/api\/reviews\/2\/file-contents\/src(%2F|\/)utils\.js/, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        if (edited) json.newContents = `// new first line\n${json.newContents}`;
        await route.fulfill({ response, json: { ...json, oldBlob: 'c'.repeat(40), newBlob: (edited ? 'b' : 'a').repeat(40) } });
      });
      await page.goto('/local/2');
      const card = page.locator('.external-comment-row[data-thread-id="100"]');
      await expect(card).toHaveCount(1);
      try {
        // Lines 30 and 35 are between the hunks: showing them takes the contents.
        const comment = await seedComment(page, 2, { file: 'src/utils.js', line: 30, body: 'On a hidden line' });
        await reloadComments(page);
        const [suggestion] = await seedSuggestions(page, 2, [{ file: 'src/utils.js', line_start: 35, title: 'Hidden too', body: 'Suggestion' }]);
        await expect(inlineComment(page, comment)).toBeVisible();
        await expect(inlineSuggestion(page, suggestion)).toBeVisible();

        const atFile = /external-comment-row--file-level/;
        await (edited ? expect(card).toHaveClass(atFile) : expect(card).not.toHaveClass(atFile));
        await expect(card).toHaveCount(1);
        const inPanel = () => page.evaluate(() => window.aiPanel.externalThreads[0].line_start);
        await expect.poll(inPanel).toBe(edited ? null : 3);
        // As for a PR that is found after the contents were loaded.
        await page.evaluate(async () => { await window.externalCommentManager.reset(); await window.externalCommentManager.loadAndRender(); });
        await expect(card).toHaveCount(1);
        await expect.poll(inPanel).toBe(edited ? null : 3);
      } finally {
        await cleanupAllComments(page, 2);
      }
    });
  }

  test('move to the file when showing their own hidden line loads newer contents', async ({ page }) => {
    await routeLocalReview(page, { POST: linked });
    await mockExternalComments(page, [thread({ line_start: 30, line_end: 30 })]);
    await page.route(/\/api\/reviews\/2\/file-contents\/src(%2F|\/)utils\.js/, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, newContents: `// new first line\n${json.newContents}`, oldBlob: 'c'.repeat(40), newBlob: 'b'.repeat(40) } });
    });
    await page.goto('/local/2');
    const card = page.locator('.external-comment-row[data-thread-id="100"]');
    await expect(card).toHaveClass(/external-comment-row--file-level/);
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Written on line 30 of another version of this file');
  });

  test('open their file again after an empty diff, and appear on a file added later', async ({ page }) => {
    await routeLocalReview(page, { POST: linked });
    await mockExternalComments(page, [thread({ file: 'docs/notes.md' })]);
    const api = await mockContextFilesApi(page);
    const lines = Array.from({ length: 40 }, (_, i) => `note ${i + 1}`);
    await page.route(/\/api\/reviews\/2\/file-content\/docs/, (route) => route.fulfill({ json: { fileName: 'docs/notes.md', lines, totalLines: 40 } }));
    await page.goto('/local/2');
    await page.waitForFunction(() => window.aiPanel?.externalThreads?.length === 1);
    const card = page.locator('.external-comment-row[data-thread-id="100"]');

    // Pushed by the server while the pane may not change its list.
    api.add({ review_id: 2, file: 'docs/notes.md', line_start: 1, line_end: 40 });
    await page.evaluate(async () => {
      const release = window.prManager.pierreBridge.holdListWrites();
      await window.prManager.loadContextFiles({ whenIdle: true });
      release();
    });
    await expect(card).toHaveCount(1);

    await page.route(/\/api\/local\/2\/diff(\?.*)?$/, (route) => route.fulfill({ json: { diff: '', stats: {} } }));
    await page.evaluate(() => window.prManager.handleWhitespaceToggle(true));
    await expect(card).toHaveCount(0);
    await expandReviewPanel(page);
    await page.locator('.segment-btn[data-segment="external"]').click();
    await page.locator('.finding-item[data-thread-id="100"]').click();
    await expect(card).toBeVisible();
    await expect(page.locator('.toast-warning')).toHaveCount(0);
  });

  for (const chosen of ['a file', 'a chat link to a file that has to load too']) test(`give way to ${chosen} chosen while theirs is loading`, async ({ page }) => {
    await routeLocalReview(page, { POST: linked });
    await mockExternalComments(page, [thread({ file: 'docs/notes.md' })]);
    await page.goto('/local/2');
    await page.waitForFunction(() => window.aiPanel?.externalThreads?.length === 1);
    const revealed = await page.evaluate(async (chatLink) => {
      const manager = window.prManager;
      const opens = [];
      manager.ensureContextFile = () => new Promise((resolve) => { opens.push(() => resolve(null)); });
      let reveals = 0;
      manager.revealInDiff = async () => { reveals++; return {}; };
      let warnings = 0;
      window.toast.showWarning = () => { warnings++; };
      const click = window.aiPanel.scrollToExternalThread(100, 'github', 'docs/notes.md', 3, { openFile: true });
      const link = document.createElement('a');
      link.dataset.file = 'docs/other.md';
      const later = chatLink ? window.ChatPanel.prototype._handleFileLinkClick.call({ _showToast() {} }, link) : manager.scrollToFile('src/main.js');
      opens[0]();
      await click;
      opens[1]?.();
      await later;
      return reveals + warnings;
    }, chosen !== 'a file');
    expect(revealed).toBe(0);
  });

  test('stay on the diff while a sync waits for GitHub', async ({ page }) => {
    await routeLocalReview(page, { POST: linked });
    await mockExternalComments(page, [thread()]);
    await page.goto('/local/2');
    const card = page.locator('.external-comment-row[data-thread-id="100"]');
    await expect(card).toHaveCount(1);
    await page.waitForFunction(() => !window.externalCommentManager._inflight);
    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    await page.route(/external-comments\/sync/, async (route) => { await held; await route.fallback(); });
    await page.evaluate(() => { window.prManager._loadExternalComments(); });
    await page.evaluate(() => window.prManager.handleWhitespaceToggle(true));
    await expect(card).toHaveCount(1);
    answer();
    await page.waitForFunction(() => !window.externalCommentManager._inflight);
    await expect(card).toHaveCount(1);
  });
});
