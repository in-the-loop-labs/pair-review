// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: choosing another base branch in a Local review of a stacked
 * branch draws every comment and suggestion card again on the new diff (#638).
 *
 * Local mode only: PR mode has no base-branch selector.
 */

import { test, expect } from './fixtures.js';
import { waitForDiffToRender } from './helpers.js';

const REVIEW = 2;
const RUN = 'base-change-run';
const UTILS = 'src/utils.js';
const MAIN = 'src/main.js';

const fileWrapper = (page, file) => page.locator(`.d2h-file-wrapper[data-file-name="${file}"]`);

test.describe('Local base-branch change', () => {
  test.afterEach(({ testServer }) => {
    testServer.db.prepare('DELETE FROM comments WHERE review_id = ?').run(REVIEW);
    testServer.db.prepare('DELETE FROM analysis_runs WHERE id = ?').run(RUN);
  });

  test('keeps line comments, file-level comments and suggestions on the diff', async ({ page, testServer }) => {
    const insert = testServer.db.prepare(`
      INSERT INTO comments (review_id, source, ai_run_id, file, line_start, line_end, side, type, title, body, status, is_file_level)
      VALUES (@review, @source, @run, @file, @line, @line, 'RIGHT', @type, @title, @body, 'active', @fileLevel)
    `);
    const seed = (row) => insert.run({ review: REVIEW, run: null, type: 'comment', title: null, line: null, fileLevel: 0, ...row });
    seed({ source: 'user', file: UTILS, line: 6, body: 'Line comment across a base change' });
    seed({ source: 'user', file: MAIN, body: 'File comment across a base change', fileLevel: 1 });
    seed({ source: 'ai', run: RUN, file: UTILS, line: 4, type: 'bug', title: 'Suggestion across a base change', body: 'Suggestion body' });

    // Local mode draws the suggestions of the latest analysis run.
    testServer.db.prepare(`
      INSERT INTO analysis_runs (id, review_id, provider, model, status, total_suggestions, files_analyzed)
      VALUES (?, ?, 'claude', 'sonnet', 'completed', 1, 1)
    `).run(RUN, REVIEW);

    // The selector is shown for a branch-scope review of a stacked branch with
    // two or more ancestors. The fixture review is not one, so its metadata is
    // answered as one.
    await page.route(/\/api\/local\/2$/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: {
        ...(await response.json()),
        branch: 'feature-b',
        baseBranch: 'main',
        scopeStart: 'branch',
        branchAvailable: true,
        stackData: [{ branch: 'main' }, { branch: 'feature-a', prNumber: 7 }, { branch: 'feature-b' }]
      } });
    });
    // The fixture review has no working directory to diff against another base:
    // that request gets the stored diff.
    const baseQueries = [];
    await page.route(/\/api\/local\/2\/diff\?.*base=/, async (route) => {
      const url = new URL(route.request().url());
      baseQueries.push(url.searchParams.get('base'));
      url.search = '';
      await route.fulfill({ response: await route.fetch({ url: url.href }) });
    });

    await page.goto(`/local/${REVIEW}`);
    await waitForDiffToRender(page);

    const lineCard = fileWrapper(page, UTILS).locator('.user-comment-row');
    const suggestion = fileWrapper(page, UTILS).locator('.ai-suggestion');
    const fileCard = fileWrapper(page, MAIN).locator('.file-comment-card');
    const expectCardsOnce = async () => {
      await expect(lineCard).toHaveCount(1);
      await expect(lineCard).toBeVisible();
      await expect(lineCard).toContainText('Line comment across a base change');
      await expect(suggestion).toHaveCount(1);
      await expect(suggestion).toBeVisible();
      await expect(fileCard).toHaveCount(1);
      await expect(fileCard).toContainText('File comment across a base change');
    };
    await expectCardsOnce();

    // Mark the drawn cards, so that the ones checked below are new ones.
    await page.evaluate(() => {
      document.querySelectorAll('.d2h-file-wrapper').forEach((el) => { el.dataset.beforeBaseChange = ''; });
    });
    const selector = page.locator('#base-branch-select');
    await expect(selector).toBeVisible();

    await selector.selectOption('feature-a');
    await expect(page.locator('[data-before-base-change]')).toHaveCount(0);
    await waitForDiffToRender(page);
    expect(baseQueries).toEqual(['feature-a']);
    await expectCardsOnce();
  });
});
