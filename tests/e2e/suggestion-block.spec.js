// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: the block "Insert a suggestion" writes holds each line of the
 * comment's range once, with no blank line added.
 *
 * Lines parsed from a diff keep their line ending; joined as they are, each
 * one put an empty line after itself in the block (#638).
 */

import { test, expect } from './fixtures.js';
import { waitForDiffToRender } from './helpers.js';

const FILE = 'src/utils.js';

// Both modes insert through the same comment form and PierreBridge; the test
// server seeds the same diff for review 1 (PR) and review 2 (Local).
const MODES = [
  { name: 'PR mode', path: '/pr/test-owner/test-repo/1' },
  { name: 'Local mode', path: '/local/2' }
];

/** Open the comment form on a line range, as a finished gutter drag does. */
async function openForm(page, start, end) {
  await page.evaluate(({ file, from, to }) => {
    window.prManager.showCommentForm(null, from, file, null, to, 'RIGHT');
  }, { file: FILE, from: start, to: end });
  const form = page.locator('.user-comment-form');
  await expect(form).toBeVisible();
  return form;
}

for (const mode of MODES) {
  test.describe(`The suggestion block (${mode.name})`, () => {
    test.beforeEach(async ({ page }) => {
      // The test server answers whole-file contents with generic lines. Keep
      // the text of the diff, whenever the page asks for them.
      await page.route(/\/file-contents\//, (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
      await page.goto(mode.path);
      await waitForDiffToRender(page);
    });

    test('one line', async ({ page }) => {
      const form = await openForm(page, 5, 5);
      await form.locator('.suggestion-btn').click();
      await expect(form.locator('textarea')).toHaveValue(
        '```suggestion\n  const result = computeValue();\n```'
      );
    });

    test('three lines', async ({ page }) => {
      const form = await openForm(page, 4, 6);
      await form.locator('.suggestion-btn').click();
      await expect(form.locator('textarea')).toHaveValue(
        '```suggestion\n  // Improved implementation\n  const result = computeValue();\n  return result;\n```'
      );
    });
  });
}
