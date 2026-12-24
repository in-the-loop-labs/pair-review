// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** The comments of the GitHub PR of a local review, on its page. */
import { test, expect } from './fixtures.js';
import { mockExternalComments, externalThread, expandReviewPanel } from './helpers.js';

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
});
