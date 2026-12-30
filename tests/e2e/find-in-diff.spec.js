// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Find in the diff (public/js/modules/diff-find.js): Cmd/Ctrl+F opens the
 * viewer's find panel, which reaches the files the browser's find cannot,
 * in both modes (#645).
 *
 * The corpus is reviewFixesCorpus: a generated file that starts collapsed,
 * alpha.js (changed lines 11-13 and 81, hidden lines between), beta.js and
 * the 1,500 lines of zeta.js, from whose end the others are not mounted.
 */
import { test, expect } from './fixtures.js';
import {
  waitForDiffToRender, fileWrapper, waitForContentUpgrade, hasRenderedBody, contextFile, inlineComment, waitForDiffType
} from './diff-dom.js';
import {
  openCommentFormOnLine, enableChat, holdFileContents, mockContextFilesApi, seedComment, reloadComments, cleanupAllComments
} from './helpers.js';
import { customCorpus, reviewFixesCorpus, routeDiff } from './fixtures/diffs.js';

const FIND = 'ControlOrMeta+f';
const ALPHA = 'src/alpha.js';
const LOCK = 'gen/data.lock';
const ZETA = 'src/zeta.js';

const panel = (page) => page.locator('#diff-container > [data-search-panel]');
const query = (page) => panel(page).locator('input[data-search]');
const counter = (page) => panel(page).locator('[data-matches]');

/** The line find is at: [file, side, line]. */
const current = (page) => page.evaluate(() => {
  const match = window.prManager.pierreBridge.codeView.search.state.current;
  return match ? [match.itemId, match.side, match.lineNumber] : null;
});

/** Whether a line of a file is drawn, and inside the pane. */
const lineInPane = (page, file, line) => page.evaluate(({ file, line }) => {
  const host = [...document.querySelectorAll('diffs-container')].find((el) => el.dataset.fileName === file);
  const row = host?.shadowRoot.querySelector(`[data-content] > [data-line="${line}"]:not([data-line-type="change-deletion"])`);
  if (!row) return false;
  const pane = document.getElementById('diff-container').getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return box.top >= pane.top && box.bottom <= pane.bottom;
}, { file, line });

const scrollToEnd = async (page) => {
  await page.evaluate(() => window.prManager.pierreBridge.scrollToLine('src/zeta.js', 1500, 'RIGHT', { behavior: 'instant' }));
  await expect.poll(() => hasRenderedBody(page, ALPHA)).toBe(false);
};

async function openPage(page, mode, { corpus = reviewFixesCorpus(), beforeLoad } = {}) {
  await routeDiff(page, corpus);
  await beforeLoad?.();
  await page.goto(mode.path);
  await waitForDiffToRender(page);
}

/** Press a key and say whether the page took it from the browser. */
async function takes(page, key) {
  await page.evaluate(() => {
    window.addEventListener('keydown', (event) => { window.lastKey = event; }, { capture: true });
  });
  await page.keyboard.press(key);
  return page.evaluate(() => window.lastKey.defaultPrevented);
}

const MODES = [
  { name: 'PR mode', path: '/pr/test-owner/test-repo/1', reviewId: 1 },
  { name: 'Local mode', path: '/local/2', reviewId: 2 },
];

for (const mode of MODES) {
  test.describe(`Find in the diff (${mode.name})`, () => {
    test('finds a line in a file that is not on the page, and keeps its place when that file\'s contents arrive', async ({ page }) => {
      let contents;
      await openPage(page, mode, { beforeLoad: async () => { contents = await holdFileContents(page); } });
      await scrollToEnd(page);

      await page.keyboard.press(FIND);
      await expect(query(page)).toBeFocused();
      await page.keyboard.type('* 2;');
      await expect(counter(page)).toHaveText('1/4');
      expect(await current(page)).toEqual([ALPHA, 'additions', 11]);
      await expect.poll(() => lineInPane(page, ALPHA, 11)).toBe(true);

      contents.release();
      await waitForContentUpgrade(page, ALPHA);
      await expect(counter(page)).toHaveText('1/4');
      await page.keyboard.press('Enter');
      await expect(counter(page)).toHaveText('2/4');
      expect(await current(page)).toEqual([ALPHA, 'additions', 12]);
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.press('Shift+Enter');
      await expect(counter(page)).toHaveText('4/4');
      await expect.poll(() => lineInPane(page, ALPHA, 81)).toBe(true);
    });

    test('opens a collapsed file to show a match, and the page knows it is open', async ({ page }) => {
      await openPage(page, mode);
      const lock = fileWrapper(page, LOCK);
      await expect(lock).toHaveClass(/collapsed/);

      await page.keyboard.press(FIND);
      await page.keyboard.type('2.0.31');
      await expect(counter(page)).toHaveText('1/1');
      await expect.poll(() => lineInPane(page, LOCK, 31)).toBe(true);
      await expect(lock).not.toHaveClass(/collapsed/);
      expect(await page.evaluate((file) => window.prManager.isFileCollapsed(file), LOCK)).toBe(false);

      // One click collapses it: the header and the viewer agree on what it was.
      await page.keyboard.press('Escape');
      await lock.locator('.d2h-file-header').click({ position: { x: 200, y: 10 } });
      await expect(lock).toHaveClass(/collapsed/);
    });

    test('finds and shows a line hidden between hunks once the file\'s contents are loaded', async ({ page }) => {
      await openPage(page, mode);
      await waitForContentUpgrade(page, ALPHA);
      expect(await lineInPane(page, ALPHA, 50)).toBe(false);
      await page.keyboard.press(FIND);
      await page.keyboard.type('alpha50 ');
      await expect(counter(page)).toHaveText('1/1');
      await expect.poll(() => lineInPane(page, ALPHA, 50)).toBe(true);
    });

    test('keys typed in the panel do nothing else on the page', async ({ page }) => {
      await openPage(page, mode);
      await enableChat(page);
      await page.evaluate(() => {
        window.ran = [];
        for (const name of ['clearAllUserComments', 'copyCommentsToClipboard']) {
          window.prManager[name] = () => window.ran.push(name);
        }
      });
      await page.locator('#chat-toggle-btn').click();
      await expect(page.locator('.chat-panel--open')).toBeVisible();
      await page.locator('#diff-find-btn').click();
      await expect(query(page)).toBeFocused();
      await page.keyboard.type('cxcc?');
      await expect(query(page)).toHaveValue('cxcc?');
      expect(await page.evaluate(() => window.ran)).toEqual([]);
      await expect(page.locator('#keyboard-shortcuts-help')).toBeHidden();

      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
      await expect(page.locator('.chat-panel--open')).toBeVisible();
    });

    test('the browser\'s find: the shortcut pressed again, in the chat and over a dialog', async ({ page }) => {
      await openPage(page, mode);
      await enableChat(page);
      expect(await takes(page, FIND)).toBe(true);
      await expect(query(page)).toBeFocused();
      expect(await takes(page, FIND)).toBe(false);
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);

      await page.keyboard.press('?');
      await expect(page.locator('#keyboard-shortcuts-help')).toBeVisible();
      await expect(page.locator('#keyboard-shortcuts-help')).toContainText('Find in diff');
      expect(await takes(page, FIND)).toBe(false);
      await page.keyboard.press('Escape');

      await page.locator('#chat-toggle-btn').click();
      await expect(page.locator('.chat-panel')).toBeVisible();
      await page.locator('.chat-panel button:visible').first().focus();
      expect(await takes(page, FIND)).toBe(false);
      await expect(panel(page)).toHaveCount(0);
    });

    test('from a comment being written: the text stays, and Escape goes back to it', async ({ page }) => {
      await openPage(page, mode);
      await openCommentFormOnLine(page, 0);
      const field = page.locator('.user-comment-form textarea');
      await expect(field).toBeFocused(); // the form takes the focus a frame after it opens
      await field.fill('half a thought');
      await page.keyboard.press(FIND);
      await page.keyboard.type('beta30');
      await expect(counter(page)).toHaveText(/^1\//);
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
      await expect(field).toHaveValue('half a thought');
      await expect(field).toBeFocused();
    });

    test('from a comment being written, on to a later match: Escape does not go back to a field out of view', async ({ page }) => {
      await openPage(page, mode);
      await openCommentFormOnLine(page, 0);
      const field = page.locator('.user-comment-form textarea');
      await expect(field).toBeFocused();
      await page.keyboard.press(FIND);
      await page.keyboard.type('* 2;');
      await page.keyboard.press('Shift+Enter');
      await expect(counter(page)).toHaveText('4/4');
      await expect.poll(() => lineInPane(page, ALPHA, 81)).toBe(true);
      await expect(field).toBeAttached();
      await expect(field).not.toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
      // Longer than DiffFind waits for the field.
      await page.waitForTimeout(1200);
      await expect(field).not.toBeFocused();
      expect(await lineInPane(page, ALPHA, 81)).toBe(true);
    });

    test('the panel stays, with its matches, over a change of layout and a new render of the diff', async ({ page }) => {
      await openPage(page, mode);
      await page.locator('#diff-find-btn').click();
      await expect(page.locator('#diff-find-btn')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.type('* 2;');
      await expect(counter(page)).toHaveText('1/4');
      for (const [view, type] of [['split', 'split'], ['unified', 'single']]) {
        await page.evaluate((to) => window.prManager.handleDiffViewChange(to), view);
        await waitForDiffType(page, type, 5000, { fileName: ALPHA });
        await expect(counter(page)).toHaveText('1/4');
      }
      await waitForContentUpgrade(page, ALPHA);
      await page.evaluate(() => window.prManager.renderDiff({ changed_files: [...window.prManager.changedFilesByPath.values()] }));
      await expect(counter(page)).toHaveText('1/4');
      await query(page).press('Enter');
      await expect(counter(page)).toHaveText('2/4');
      await page.locator('#diff-find-btn').click();
      await expect(panel(page)).toHaveCount(0);
      await expect(page.locator('#diff-find-btn')).toHaveAttribute('aria-pressed', 'false');
    });

    test('searches context files, and not the text of comments', async ({ page }) => {
      const corpus = reviewFixesCorpus();
      await mockContextFilesApi(page, {
        diffFiles: corpus.order,
        initialRows: [{ review_id: mode.reviewId, file: 'docs/notes.txt', line_start: 10, line_end: 20 }],
      });
      await openPage(page, mode, { corpus });
      try {
        const id = await seedComment(page, mode.reviewId, { file: ALPHA, line: 12, body: 'pineapple' });
        await reloadComments(page);
        await expect(inlineComment(page, id)).toBeAttached();
        await page.keyboard.press(FIND);
        // The test server's contents of a file it does not know.
        await page.keyboard.type('Line 15 of docs/notes.txt');
        await expect(counter(page)).toHaveText('1/1');
        await expect(contextFile(page, 'docs/notes.txt')).toBeAttached();
        await query(page).fill('pineapple');
        await expect(counter(page)).toHaveText('0/0');
      } finally {
        await cleanupAllComments(page, mode.reviewId);
      }
    });

    test('a large diff that is not loaded: the panel says so, and loads and searches it', async ({ page }) => {
      const big = Array.from({ length: 20100 }, (_, i) => `// big line ${i + 1}`);
      const corpus = customCorpus({
        name: 'find-large',
        diff: `diff --git a/src/big.js b/src/big.js\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/src/big.js\n@@ -0,0 +1,20100 @@\n${big.map((l) => `+${l}`).join('\n')}\n`
          + 'diff --git a/src/small.js b/src/small.js\nnew file mode 100644\nindex 0000000..2222222\n--- /dev/null\n+++ b/src/small.js\n@@ -0,0 +1,1 @@\n+// small line\n',
        files: { 'src/big.js': { old: null, new: `${big.join('\n')}\n` }, 'src/small.js': { old: null, new: '// small line\n' } },
      });
      await openPage(page, mode, { corpus });
      const notice = page.locator('#diff-find-notice');
      await expect(notice).toBeHidden();
      await page.keyboard.press(FIND);
      await page.keyboard.type('line 20050');
      await expect(counter(page)).toHaveText('0/0');
      await expect(notice).toContainText('1 large diff is not searched');
      await notice.getByRole('button', { name: 'Load and search' }).click();
      await expect(counter(page)).toHaveText(/^1( result|\/1)$/);
      await expect(notice).toBeHidden();
      await expect(query(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(() => lineInPane(page, 'src/big.js', 20050)).toBe(true);
    });
  });
}
