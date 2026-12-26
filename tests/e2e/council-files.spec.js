// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: councils shared as files, including a change while the server runs.
 */

import fs from 'fs';
import path from 'path';
import { test, expect } from './fixtures.js';
import { waitForDiffToRender } from './helpers.js';

const file = () => path.join(process.env.PAIR_REVIEW_COUNCILS_DIR, 'dream-team.council.json');
const write = (name, model = 'sonnet-5.5-high') => fs.writeFileSync(file(), JSON.stringify({
  pair_review_council: 1, name, type: 'council',
  config: { voices: [{ provider: 'claude', model }], levels: { 1: true, 2: false, 3: false } }
}));
const setDefault = (baseURL, method) => fetch(`${baseURL}/api/settings/default_council_id`, {
  method, headers: { 'Content-Type': 'application/json' }, body: method === 'PUT' ? JSON.stringify({ value: 'file:dream-team' }) : undefined
});

test.beforeEach(async ({ testServer, baseURL }) => { // testServer sets the folder
  expect(testServer).toBeTruthy();
  write('Dream Team');
  expect((await setDefault(baseURL, 'PUT')).ok).toBe(true);
});

test.afterEach(async ({ baseURL }) => {
  await setDefault(baseURL, 'DELETE');
  fs.rmSync(file(), { force: true });
});

test('a shared council is the default, read-only, and follows its file', async ({ page }) => {
  const selector = page.locator('#vc-council-selector');
  const open = () => page.locator('#analyze-btn, button:has-text("Analyze")').first().click();
  await page.goto('/pr/test-owner/test-repo/1');
  await waitForDiffToRender(page);

  await open();
  await expect(selector).toHaveValue('file:dream-team');
  await expect(selector.locator('option:checked')).toHaveText('Dream Team (shared)');
  await page.locator('#tab-panel-council .voice-tier').first().selectOption('thorough');
  await expect(page.locator('#vc-council-save-btn')).toBeDisabled();
  await expect(page.locator('#vc-council-delete-btn')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#analysis-config-modal')).toBeHidden();

  write('Dreamier Team');
  await open();
  await expect(selector.locator('option:checked')).toHaveText('Dreamier Team (shared)');
});

test('the settings page marks a shared council', async ({ page }) => {
  await page.goto('/settings');
  const row = page.locator('.setting-row[data-key="default_council_id"]');
  await expect(row).toContainText('Dream Team');
  await expect(row.locator('.badge-shared').first()).toHaveText('Shared');
});
