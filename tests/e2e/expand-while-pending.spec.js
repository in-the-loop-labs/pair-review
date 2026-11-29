// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: an expand control of a context file clicked while a new range
 * of the same file awaits display (hazard H146 of
 * plans/codeview-virtualized-diff.md).
 *
 * A range added to a context file (a chat link, a tour stop, a comment on a
 * hidden line) gives the file a new diff, which the pane displays once it is
 * highlighted; until then the old diff and its expand controls are on
 * screen. The viewer records a click on one by the old diff's gap index,
 * which the new diff counts differently when the new range is above the
 * clicked gap: before the fix the click opened another gap (clicked: the gap
 * after line 110; opened: lines 80-99). The window is held open by holding
 * back the highlight worker's results until the click has been made. What
 * the click opens with nothing pending is measured first, on a fresh load.
 *
 * (A changed file's reveal is drawn at once in the application: the viewer's
 * next draw is the new diff, measured on the eviction corpus' target file,
 * so no window opens for it.)
 */

import { test, expect } from './fixtures.js';
import { MODES, waitForDiffToRender, mockContextFilesApi, cleanupAllComments } from './helpers.js';
import {
  waitForDiffSettled, holdWorkerResults, waitForHighlightedContextDisplay, scrollFileIntoView,
  displayAwaited, visibleLineRuns, isLineVisible, expandContextGapAfterLine
} from './diff-dom.js';

const LONG = 'corpus-evict/context-long.js'; // 240 lines, registered with the test server
const LINES = 240;
const DIFF_FILES = ['src/main.js', 'src/utils.js'];
// Stored ranges 1-11, 100-110, 200-210; the click is on the gap after 110,
// the new range (50-55) is in the gap above it.
const STORED = [1, 100, 200].map((start) => [start, start === 1 ? 11 : start + 10]);

async function open(page, mode) {
  await mockContextFilesApi(page, {
    diffFiles: DIFF_FILES,
    initialRows: STORED.map(([s, e]) => ({ review_id: mode.reviewId, file: LONG, line_start: s, line_end: e }))
  });
  await page.goto(mode.path);
  await waitForDiffToRender(page);
  await waitForDiffSettled(page);
  await waitForHighlightedContextDisplay(page, LONG);
  await scrollFileIntoView(page, LONG);
}

/** Runs present in `after` and contained in none of `before`. */
function added(before, after) {
  return after.filter(([a, b]) => !before.some(([c, d]) => c <= a && b <= d));
}

for (const mode of MODES) {
  test.describe(`An expand control of a context file clicked while a new range awaits display (${mode.name})`, () => {
    test.afterEach(async ({ page }) => {
      await cleanupAllComments(page, mode.reviewId);
    });

    for (const direction of ['down', 'up']) {
      test(`opens the gap that was clicked, and no other ("${direction}")`, async ({ page }) => {
        test.setTimeout(90000);
        // The viewer's own answer, with nothing pending.
        await open(page, mode);
        const initial = await visibleLineRuns(page, LONG, LINES);
        expect(initial).toEqual(STORED);
        await expandContextGapAfterLine(page, LONG, 110, direction);
        await expect.poll(async () => JSON.stringify(await visibleLineRuns(page, LONG, LINES))).not.toBe(JSON.stringify(initial));
        await waitForHighlightedContextDisplay(page, LONG);
        const opened = added(initial, await visibleLineRuns(page, LONG, LINES));
        expect(opened.length, 'the click opened lines').toBeGreaterThan(0);

        // Again on a fresh load, with a new range above the clicked gap and
        // its display held back.
        await open(page, mode);
        expect(await visibleLineRuns(page, LONG, LINES)).toEqual(STORED);
        const hold = await holdWorkerResults(page);
        await page.evaluate((f) => window.prManager.ensureContextFile(f, 50, 55), LONG);
        await expect.poll(() => isLineVisible(page, LONG, 52)).toBe(true);
        expect(await displayAwaited(page, LONG), 'the new range awaits display').toBe(true);
        const withRange = await visibleLineRuns(page, LONG, LINES);
        await expandContextGapAfterLine(page, LONG, 110, direction);
        expect(await displayAwaited(page, LONG), 'the click was made while the new range awaited display').toBe(true);
        await hold.release();
        await expect.poll(() => displayAwaited(page, LONG)).toBe(false);
        await waitForHighlightedContextDisplay(page, LONG);

        // What the click opened alone is open, and nothing besides it and the new range.
        await expect.poll(async () => added(withRange, await visibleLineRuns(page, LONG, LINES))).toEqual(opened);
      });
    }
  });
}
