// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/** Submitting a local review to its GitHub PR, on its page. GitHub's answers are mocked. */
import { test, expect } from './fixtures.js';
import { seedComment, reloadComments, cleanupAllComments } from './helpers.js';
import { openLineCommentForm, waitForContentUpgrade } from './diff-dom.js';

const PR = {
  number: 7, repository: 'test-owner/test-repo', chosen: false, title: 'Add the widget', author: 'octocat',
  url: 'https://github.com/test-owner/test-repo/pull/7', state: 'open', merged: false, hostName: 'GitHub'
};
const linked = (over) => ({ associatedPR: { ...PR, ...over }, unlinked: false, candidates: [] });
const unlinked = { associatedPR: null, unlinked: true, candidates: [] };
const draft = (count) => ({ syncSucceeded: true, pendingDraft: { id: 1, github_url: `${PR.url}#draft`, comments_count: count } });
const noDraft = { syncSucceeded: true, pendingDraft: null };

/** Mock what the page asks about its PR; `state` can change during a test. */
async function mockPR(page, { answer = linked(), drafts = noDraft, submits = [] } = {}) {
  const state = { answer, drafts, submits, requests: [] };
  await page.route('**/api/local/2/associated-pr**', (route) => route.fulfill({ json: route.request().method() === 'DELETE' ? unlinked : state.answer }));
  await page.route('**/api/local/2/sync-draft', async (route) => route.fulfill({ json: await state.drafts }));
  await page.route('**/api/local/2/submit-review', (route) => {
    state.requests.push({ body: route.request().postDataJSON(), client: route.request().headers()['x-client-id'] });
    const { status = 200, json } = state.submits.shift();
    return route.fulfill({ status, json });
  });
  return state;
}

const posted = { json: { success: true, github_url: `${PR.url}#r1`, comments_submitted: 1, event: 'COMMENT' } };
const menuButton = (page) => page.getByRole('button', { name: 'Open comment actions menu' });
const submitItem = (page) => page.getByRole('menuitem', { name: 'Submit Review' });
const dialog = (page) => page.locator('#review-modal');
const submitButton = (page) => page.locator('#submit-review-btn-modal');
async function openDialog(page) {
  await menuButton(page).click();
  await submitItem(page).click();
  await expect(dialog(page)).toBeVisible();
}

test.describe('Submitting a local review', () => {
  // The refusals these tests ask for.
  test.use({ expectedConsoleErrors: [/status of 409.*submit-review|Error submitting review: Error: PR #7 is merged/] });

  test('is offered while a PR is linked, and an open dialog follows the PR', async ({ page }) => {
    await mockPR(page);
    await page.goto('/local/2');
    await expect(page.locator('#local-pr-info a')).toContainText('#7');
    await openDialog(page);
    await page.locator('#review-body-modal').fill('My summary');

    await page.evaluate(() => window.prManager.refreshLinkedPR());
    await expect(submitButton(page)).toBeEnabled();
    await page.unroute('**/api/local/2/associated-pr**');
    await page.route('**/api/local/2/associated-pr**', (route) => route.fulfill({ json: unlinked }));
    await page.evaluate(() => window.prManager.refreshLinkedPR());
    await expect(page.getByRole('alert').filter({ hasText: 'no longer linked to PR #7' })).toBeVisible();
    await expect(submitButton(page)).toBeDisabled();
    await expect(page.locator('#review-body-modal')).toHaveValue('My summary');

    await page.locator('#cancel-review-btn').click();
    await menuButton(page).click();
    await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeVisible();
    await expect(submitItem(page)).toHaveCount(0);
  });

  test('names the PR, and asks before comments lose their line', async ({ page }) => {
    const refusal = { status: 409, json: { code: 'comments_lose_line', comments: [5], error: '1 comment cannot be placed on its line in PR #7.' } };
    const state = await mockPR(page, { submits: [refusal, refusal, refusal, posted] });
    await page.goto('/local/2');
    await expect(page.locator('#local-pr-info a')).toContainText('#7');
    await openDialog(page);

    await submitButton(page).click();
    const question = page.locator('#confirm-dialog');
    await expect(question).toContainText('1 comment cannot be placed on its line');
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(question).toBeHidden();
    await expect(dialog(page)).toBeVisible();
    await expect(submitButton(page)).toBeEnabled();
    expect(state.requests).toHaveLength(1);

    // Escape answers the question and leaves the dialog with what was typed.
    await page.locator('#review-body-modal').fill('My summary');
    await submitButton(page).click();
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toBeHidden();
    await expect(submitButton(page)).toBeEnabled();
    await expect(page.locator('#review-body-modal')).toHaveValue('My summary');
    expect(state.requests).toHaveLength(2);

    await submitButton(page).click();
    await question.getByRole('button', { name: 'Submit anyway' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('.toast-success')).toContainText('Review submitted');
    expect(state.requests.map(({ body }) => [body.event, body.pr, body.allowFileLevel])).toEqual([
      ['COMMENT', { number: 7, url: PR.url }, undefined],
      ['COMMENT', { number: 7, url: PR.url }, undefined],
      ['COMMENT', { number: 7, url: PR.url }, undefined],
      ['COMMENT', { number: 7, url: PR.url }, [5]]
    ]);
    expect(state.requests[0].client).toBeTruthy();
    expect(state.requests[0].body.shownHead).toBe(await page.evaluate(() => window.prManager.shownHeadSha));
    expect(state.requests[0].body.shownHead).toBeTruthy();
  });

  test('shows a refusal, and what became of the PR', async ({ page }) => {
    const state = await mockPR(page, { submits: [{ status: 409, json: { code: 'pr_merged', error: 'PR #7 is merged. You can still submit a Comment review.' } }] });
    await page.goto('/local/2');
    await expect(page.locator('#local-pr-info a')).toContainText('#7');
    await openDialog(page);
    await page.locator('input[value="APPROVE"]').check();
    state.answer = linked({ state: 'closed', merged: true });
    await submitButton(page).click();
    await expect(page.locator('#review-error-message')).toContainText('PR #7 is merged');
    await expect(page.locator('#local-pr-info a')).toContainText('merged');
    await expect(submitButton(page)).toBeEnabled();
  });

  test('shows the draft on GitHub, but not one read before a submit', async ({ page }) => {
    const state = await mockPR(page, { drafts: draft(3), submits: [posted] });
    await page.goto('/local/2');
    const indicator = page.locator('#pending-draft-indicator');
    await expect(indicator).toContainText('Draft on GitHub (3 comments)');
    await expect(indicator).toHaveAttribute('href', PR.url);

    // GitHub cannot be asked: what is shown stays.
    state.drafts = { syncSucceeded: false, pendingDraft: null };
    const failed = page.waitForResponse('**/sync-draft');
    await page.evaluate(() => window.prManager.refreshLinkedPR());
    await failed;
    await expect(indicator).toBeVisible();

    let answer;
    state.drafts = new Promise((resolve) => { answer = resolve; });
    const late = page.waitForResponse('**/sync-draft');
    const asked = page.waitForRequest('**/sync-draft');
    await page.evaluate(() => window.prManager.refreshLinkedPR());
    await asked;
    await openDialog(page);
    await expect(page.locator('#pending-draft-notice')).toBeVisible();
    await submitButton(page).click();
    await expect(dialog(page)).toBeHidden();
    await expect(indicator).toHaveCount(0);
    answer(draft(3));
    await (await late).finished();
    await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
    await expect(indicator).toHaveCount(0);
  });

  test('does not open without a PR, and the newest draft answer wins', async ({ page }) => {
    const state = await mockPR(page);
    await page.goto('/local/2');
    await expect(page.locator('#local-pr-info a')).toContainText('#7');
    const answers = [];
    await page.unroute('**/api/local/2/sync-draft');
    await page.route('**/api/local/2/sync-draft', (route) => { answers.push((json) => route.fulfill({ json })); });
    for (const n of [1, 2]) {
      await page.evaluate(() => window.prManager.refreshLinkedPR());
      await expect.poll(() => answers.length).toBe(n);
    }
    answers[0](draft(1));
    answers[1](draft(2));
    await expect(page.locator('#pending-draft-indicator')).toContainText('2 comments');

    state.answer = unlinked;
    await page.evaluate(() => window.prManager.refreshLinkedPR());
    await expect(page.locator('#local-pr-info a')).toHaveCount(0);
    await page.evaluate(() => window.prManager.openReviewModal());
    await expect(page.locator('.toast-error')).toContainText('not linked to a PR');
    await expect(dialog(page)).toBeHidden();
  });

  for (const edited of [false, true]) test(`a comment ${edited ? 'names no version when the file changed after its diff' : 'names the version of the file it is written on'}`, async ({ page }) => {
    const shown = 'a'.repeat(40);
    await mockPR(page);
    await page.route(/\/api\/local\/2\/diff(\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.diff = json.diff.replace(/^(diff --git a\/src\/utils\.js .*\n)(index .*\n)?/m, `$1index ${'c'.repeat(40)}..${shown} 100644\n`);
      await route.fulfill({ response, json });
    });
    await page.route(/\/api\/reviews\/2\/file-contents\/src(%2F|\/)utils\.js/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), oldBlob: 'c'.repeat(40), newBlob: edited ? 'b'.repeat(40) : shown } });
    });
    await page.goto('/local/2');
    await waitForContentUpgrade(page, 'src/utils.js');
    try {
      await openLineCommentForm(page, { file: 'src/utils.js', line: 3 });
      await page.locator('.user-comment-form textarea').fill('A note');
      const saved = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/reviews/2/comments'));
      await page.locator('.save-comment-btn').click();
      expect((await saved).postDataJSON().file_blob).toBe(edited ? null : shown);
      await expect(page.locator('.user-comment-row')).toHaveCount(1);
    } finally {
      await cleanupAllComments(page, 2);
    }
  });

  test('says that an edit of a posted comment is only here', async ({ page }) => {
    await mockPR(page);
    await page.goto('/local/2');
    await expect(page.locator('#local-pr-info a')).toContainText('#7');
    try {
      const id = await seedComment(page, 2, { file: 'src/utils.js', line: 3, body: 'Edited text' });
      await page.route('**/api/reviews/2/comments**', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        const json = await response.json();
        for (const comment of json.comments || []) {
          if (comment.id === id) comment.publication = { state: 'posted', changed: true, review_url: PR.url };
        }
        return route.fulfill({ response, json });
      });
      await reloadComments(page);
      const card = page.locator(`.user-comment-row[data-comment-id="${id}"]`);
      await expect(card).toContainText('Edited locally, not updated on GitHub');
      await expect(card.getByRole('button', { name: /Update on/ })).toHaveCount(0);
    } finally {
      await cleanupAllComments(page, 2);
    }
  });
});
