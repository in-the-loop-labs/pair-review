// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: the global default council in the analysis dialogs.
 *
 * Every page that opens the dialog has to preselect the global default council
 * on its own tab, and the council a review last ran with has to win over it.
 */

import { test, expect } from './fixtures.js';
import { waitForDiffToRender } from './helpers.js';

const voices = [{ provider: 'claude', model: 'sonnet-5.5-high' }];
const COUNCILS = {
  shared: { type: 'advanced', config: { levels: { 1: { enabled: true, voices }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } } } },
  last: { type: 'council', config: { voices, levels: { 1: true, 2: false, 3: false } } }
};

const openAnalyze = page => page.locator('#analyze-btn, button:has-text("Analyze")').first().click();

const OPENERS = {
  'the PR page': async (page) => {
    await page.goto('/pr/test-owner/test-repo/1');
    await waitForDiffToRender(page);
    await openAnalyze(page);
  },
  'the Local page': async (page) => {
    await page.goto('/local/2');
    await waitForDiffToRender(page);
    await openAnalyze(page);
  },
  'the stack flow': async (page) => {
    await page.goto('/pr/test-owner/test-repo/1');
    await waitForDiffToRender(page);
    await page.evaluate(() => {
      window.prManager.stackAnalysisDialog = { open: async () => ({ selectedPRNumbers: [1], prList: [] }) };
      window.prManager.triggerStackAnalysis();
    });
  },
  'the bulk flow': async (page) => {
    const pr = { owner: 'test-owner', repo: 'test-repo', number: 1, title: 'One', author: 'alice', updated_at: new Date().toISOString(), html_url: 'https://github.com/test-owner/test-repo/pull/1' };
    await page.route('**/api/github/review-requests**', route => route.fulfill({ json: { prs: [pr], fetched_at: new Date().toISOString() } }));
    await page.goto('/');
    await page.click('#unified-tab-bar [data-tab="review-requests-tab"]');
    await expect(page.locator('#review-requests-tbody .collection-pr-row')).toHaveCount(1);
    await page.click('[data-selection-tab="review-requests-tab"]');
    await page.check('#review-requests-container .select-all-checkbox');
    await page.click('.btn-bulk-analyze');
  }
};

test.beforeEach(async ({ testServer, baseURL }) => {
  for (const [id, { type, config }] of Object.entries(COUNCILS)) {
    testServer.db.prepare('INSERT INTO councils (id, name, type, config) VALUES (?, ?, ?, ?)').run(id, id, type, JSON.stringify(config));
  }
  const response = await fetch(`${baseURL}/api/settings/default_council_id`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: 'shared' })
  });
  expect(response.ok).toBe(true);
});

test.afterEach(async ({ testServer, baseURL }) => {
  await fetch(`${baseURL}/api/settings/default_council_id`, { method: 'DELETE' });
  testServer.db.prepare("DELETE FROM analysis_runs WHERE id = 'last-council-run'").run();
  testServer.db.prepare("DELETE FROM councils WHERE id IN ('shared', 'last')").run();
});

for (const [name, open] of Object.entries(OPENERS)) {
  test(`the dialog of ${name} opens on the global default council`, async ({ page }) => {
    await open(page);
    await expect(page.locator('#tab-panel-advanced')).toBeVisible();
    await expect(page.locator('#council-selector')).toHaveValue('shared');
  });
}

for (const [name, reviewWhere] of [['the PR page', "pr_number = 1 AND repository = 'test-owner/test-repo'"], ['the Local page', 'id = 2']]) {
  test(`the dialog of ${name} opens on the review's last council, also of the other type`, async ({ page, testServer }) => {
    const { id } = testServer.db.prepare(`SELECT id FROM reviews WHERE ${reviewWhere}`).get();
    testServer.db.prepare(`INSERT INTO analysis_runs (id, review_id, provider, model, status, started_at)
      VALUES ('last-council-run', ?, 'council', 'last', 'completed', '2020-01-01')`).run(id);
    await OPENERS[name](page);
    await expect(page.locator('#tab-panel-council')).toBeVisible();
    await expect(page.locator('#vc-council-selector')).toHaveValue('last');
  });
}
