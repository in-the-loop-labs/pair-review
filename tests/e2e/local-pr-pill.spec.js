// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** The GitHub PR in the header of a local review. The seeded review 2 has no GitHub repository. */
import { test, expect } from './fixtures.js';

const PR = {
  number: 7, repository: 'test-owner/test-repo', chosen: false, title: 'Add the widget', author: 'octocat',
  url: 'https://github.com/test-owner/test-repo/pull/7', state: 'open', merged: false
};

/** Answer the page's PR requests; returns the ones it made. */
async function answerWith(page, answers) {
  const requests = [];
  await page.route('**/api/local/2/associated-pr**', async (route) => {
    const request = route.request();
    requests.push({ method: request.method(), body: request.postDataJSON() });
    const answer = answers[request.method()];
    await route.fulfill({ status: answer.status || 200, json: answer.json || answer });
  });
  return requests;
}

test.describe('The PR of a local review', () => {
  test('stays hidden for a checkout without a GitHub repository', async ({ page }) => {
    const answered = page.waitForResponse('**/api/local/2/associated-pr/lookup');
    await page.goto('/local/2');
    expect((await answered).status()).toBe(200);
    await expect(page.locator('#local-branch-text')).toBeVisible();
    await expect(page.locator('#local-pr-info')).toBeHidden();
  });

  test('links the PR, and can be unlinked', async ({ page }) => {
    const requests = await answerWith(page, {
      POST: { associatedPR: { ...PR, state: 'closed', merged: true }, unlinked: false, candidates: [] },
      DELETE: { associatedPR: null, unlinked: true, candidates: [] }
    });
    await page.goto('/local/2');

    const link = page.locator('#local-pr-info a');
    await expect(link).toBeVisible();
    await expect(link).toHaveText('#7Add the widgetmerged');
    await expect(link).toHaveAttribute('href', PR.url);

    await page.getByRole('button', { name: 'Change the linked PR' }).click();
    await page.getByRole('button', { name: 'Unlink this PR' }).click();
    await expect(page.getByRole('button', { name: 'Link PR' })).toBeVisible();
    await expect(link).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Link PR' })).toBeFocused();
    expect(requests.map((r) => r.method)).toEqual(['POST', 'DELETE']);
  });

  test('offers the open PRs when there are several', async ({ page }) => {
    const requests = await answerWith(page, {
      POST: { associatedPR: null, unlinked: false, candidates: [PR, { ...PR, number: 8, title: 'Other base' }] },
      PUT: { associatedPR: { ...PR, number: 8, title: 'Other base', chosen: true }, unlinked: false, candidates: [] }
    });
    await page.goto('/local/2');
    await page.getByRole('button', { name: '2 open PRs' }).click();
    await page.getByRole('button', { name: 'Link #8 Other base' }).click();
    await expect(page.locator('#local-pr-info a')).toContainText('#8');
    expect(requests.at(-1)).toEqual({ method: 'PUT', body: { number: 8 } });
  });

  test.describe('when GitHub refuses', () => {
    test.use({ expectedConsoleErrors: [/404 \(Not Found\)/] });

    test('keeps the PR and says so', async ({ page }) => {
      const requests = await answerWith(page, {
        POST: { associatedPR: PR, unlinked: false, candidates: [] },
        PUT: { status: 404, json: { error: 'No <b>PR</b> #9' } }
      });
      await page.goto('/local/2');
      await page.getByRole('button', { name: 'Change the linked PR' }).click();
      await page.getByRole('button', { name: 'Link another PR…' }).click();
      await page.locator('#text-input-dialog-input').fill('https://github.com/test-owner/test-repo/pull/9/files');
      await page.locator('#text-input-dialog-btn').click();
      await expect(page.getByText('No <b>PR</b> #9')).toBeVisible();
      await expect(page.locator('#local-pr-info a')).toContainText('#7');
      expect(requests.find((r) => r.method === 'PUT').body).toEqual({ url: 'https://github.com/test-owner/test-repo/pull/9/files' });
    });
  });

  test('says why there is no PR, and what to do', async ({ page }) => {
    await answerWith(page, { POST: { associatedPR: null, unlinked: false, candidates: [], reason: 'host-unknown', message: 'Link the PR by its URL.' } });
    await page.goto('/local/2');
    await page.getByRole('button', { name: 'PR unavailable' }).click();
    await expect(page.getByText('Link the PR by its URL.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Link a PR…' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.local-pr-menu')).toHaveCount(0);
  });
});

test('A renamed local review keeps its new name after a scope change', async ({ page }) => {
  await page.route('**/api/local/2/name', (route) => route.fulfill({ json: { success: true } }));
  await page.route('**/api/local/2/set-scope', (route) => route.fulfill({ json: { success: true, localMode: 'uncommitted', stats: {} } }));
  await page.goto('/local/2');
  const name = page.locator('#local-review-name');
  await name.click();
  await name.locator('input').fill('New name');
  await name.locator('input').press('Enter');
  await expect(name).toHaveText('New name');
  await page.evaluate(() => window.localManager._handleScopeChange('staged', 'untracked'));
  await expect(name).toHaveText('New name');
});
