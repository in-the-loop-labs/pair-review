// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: an expand control clicked while a file's new diff
 * awaits display (hazard H146).
 *
 * A reveal (a chat link, a tour stop, a range the server pushes) derives a
 * context file again and publishes the new diff; the viewer goes on drawing
 * the old diff until the new one is highlighted, one worker round trip. The
 * expand controls on screen in that window belong to the old diff, and the
 * viewer records a click on one by hunk index. The new diff counts its gaps
 * differently (the reveal adds a hunk above the clicked gap), so the click,
 * applied by index, opened another gap: clicked the gap after line 110,
 * drawn 80-99 (before the fix; 1.6.4 and 1.7.2 alike).
 *
 * The window is held open here: every result of the worker pool is held
 * back until the click has been made, as tests/e2e/diff-dom.js
 * holdWorkerResults does. What each click opens without a pending reveal is
 * measured first on the same file, so the expectation is the viewer's own.
 */

import { test, expect, openBridge, clickExpandControl } from './bridge-test.js';

const CONTEXT = 'src/mod01/shared-helpers.js';
const RANGES = [{ startLine: 1, endLine: 10 }, { startLine: 100, endLine: 110 }, { startLine: 200, endLine: 210 }];

/** A page of its own for each measurement: nothing the reader expanded in one is in the next. */
async function openWithContext(harness, ranges = RANGES) {
  const page = await openBridge(harness);
  await page.evaluate(async ({ CONTEXT, ranges }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    await BH.up({ entries: [BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400), ranges }), BH.diffEntry(roles.medium)] });
    BH.bridge.scrollToItem(CONTEXT);
    await H.settle(200);
    await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
    await H.settle(200);
  }, { CONTEXT, ranges });
  return page;
}

/** Hold back every result of the worker pool until window.__hold.release(). */
async function holdWorkerResults(page) {
  await page.evaluate(() => {
    const prototype = window.PierreDiffs.WorkerPoolManager.prototype;
    const original = prototype.handleWorkerMessage;
    const queued = [];
    window.__hold = {
      get queued() { return queued.length; },
      release() {
        prototype.handleWorkerMessage = original;
        for (const deliver of queued.splice(0)) deliver();
      },
    };
    prototype.handleWorkerMessage = function held(...args) { queued.push(() => original.apply(this, args)); };
  });
}

/** Lines of the file the bridge says are on screen, as [start, end] runs (data, not DOM). */
async function visibleRuns(page, CONTEXT) {
  return page.evaluate((CONTEXT) => {
    const b = window.BH.bridge;
    const runs = [];
    for (let n = 1; n <= 400; n++) {
      if (!b.isLineVisible(CONTEXT, n, 'RIGHT')) continue;
      const last = runs[runs.length - 1];
      if (last && last[1] === n - 1) last[1] = n; else runs.push([n, n]);
    }
    return runs;
  }, CONTEXT);
}

async function settledState(page, CONTEXT) {
  return page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    await BH.displayed(CONTEXT, 15000);
    await H.settle(500);
    const record = BH.bridge.files.get(CONTEXT);
    return { runs: BH.lineRuns(CONTEXT), retired: !!record._expansionsOf, watch: !!record._expansionWatch, sound: BH.sound() };
  }, CONTEXT);
}

/** Union of [start, end] runs, merged. */
function union(...lists) {
  const all = lists.flat().map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of all) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

for (const kind of ['up', 'down']) {
  test(`an expand control clicked while a reveal above it awaits display opens the gap that was clicked, and no other (H146, "${kind}")`, async ({ harness }) => {
    test.setTimeout(120000);
    // The viewer's own answer: the same click with nothing pending.
    let page = await openWithContext(harness);
    const alone = await clickExpandControl(page, CONTEXT, 2, kind);
    expect(alone && alone.visible, JSON.stringify(alone)).toBe(true);
    const clickedAlone = (await settledState(page, CONTEXT)).runs;
    const opened = clickedAlone.filter(([a, b]) => !RANGES.some((r) => r.startLine === a && r.endLine === b));
    expect(opened.length, JSON.stringify(clickedAlone)).toBeGreaterThan(0);

    // Again from the start, with a reveal of 50-55 (one hunk more above the
    // clicked gap) published and held before the click.
    page = await openWithContext(harness);
    await holdWorkerResults(page);
    const waiting = await page.evaluate((CONTEXT) => {
      const b = window.BH.bridge;
      b.addContextRanges(CONTEXT, [{ startLine: 50, endLine: 55 }]);
      return { displayed: b.isDiffDisplayed(CONTEXT) };
    }, CONTEXT);
    expect(waiting.displayed).toBe(false);
    const box = await clickExpandControl(page, CONTEXT, 2, kind);
    expect(box && box.visible, JSON.stringify(box)).toBe(true);
    const beforeRelease = await page.evaluate((CONTEXT) => ({ displayed: window.BH.bridge.isDiffDisplayed(CONTEXT), held: window.__hold.queued }), CONTEXT);
    expect(beforeRelease.displayed, 'the click was made while the new diff awaited display').toBe(false);
    await page.evaluate(() => window.__hold.release());
    const after = await settledState(page, CONTEXT);

    const expected = union(clickedAlone, [[50, 55]]);
    expect(after.runs).toEqual(expected);
    expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
    expect({ retired: after.retired, watch: after.watch }).toEqual({ retired: false, watch: false });
    expect(after.sound).toEqual({ orphans: 0, clean: true });
    expect(harness.validatorErrors(page)).toEqual([]);
  });
}

test('an expand click while a reveal awaits display, on a file the reader had already expanded by hand, opens the gap that was clicked (H146, a retired map)', async ({ harness }) => {
  test.setTimeout(120000);
  let page = await openWithContext(harness);
  // A hand expansion first: the map is not empty when the reveal comes, so
  // it is folded into the file's ranges and retired for the old diff.
  const first = await clickExpandControl(page, CONTEXT, 1, 'down');
  expect(first && first.visible, JSON.stringify(first)).toBe(true);
  const afterFirst = (await settledState(page, CONTEXT)).runs;
  const second = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(second && second.visible, JSON.stringify(second)).toBe(true);
  const bothAlone = (await settledState(page, CONTEXT)).runs;

  page = await openWithContext(harness);
  const again = await clickExpandControl(page, CONTEXT, 1, 'down');
  expect(again && again.visible).toBe(true);
  expect((await settledState(page, CONTEXT)).runs).toEqual(afterFirst);
  await holdWorkerResults(page);
  const waiting = await page.evaluate((CONTEXT) => {
    const b = window.BH.bridge;
    b.addContextRanges(CONTEXT, [{ startLine: 50, endLine: 55 }]);
    return { displayed: b.isDiffDisplayed(CONTEXT), retired: !!b.files.get(CONTEXT)._expansionsOf };
  }, CONTEXT);
  expect(waiting).toEqual({ displayed: false, retired: true });
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  expect(await page.evaluate((CONTEXT) => window.BH.bridge.isDiffDisplayed(CONTEXT), CONTEXT)).toBe(false);
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  const expected = union(bothAlone, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

for (const kind of ['up', 'down']) {
  test(`an expand click while a reveal awaits display, on a gap the reveal fills, opens nothing else (H146, "${kind}")`, async ({ harness }) => {
    test.setTimeout(120000);
    const page = await openWithContext(harness);
    await holdWorkerResults(page);
    // The reveal covers the whole gap after line 110 (111-199): in the new
    // diff that gap is gone, and the hunks after it count one fewer.
    await page.evaluate((CONTEXT) => window.BH.bridge.addContextRanges(CONTEXT, [{ startLine: 111, endLine: 199 }]), CONTEXT);
    const box = await clickExpandControl(page, CONTEXT, 2, kind);
    expect(box && box.visible, JSON.stringify(box)).toBe(true);
    expect(await page.evaluate((CONTEXT) => window.BH.bridge.isDiffDisplayed(CONTEXT), CONTEXT)).toBe(false);
    await page.evaluate(() => window.__hold.release());
    const after = await settledState(page, CONTEXT);
    expect(after.runs).toEqual([[1, 10], [100, 210]]);
    expect(await visibleRuns(page, CONTEXT)).toEqual([[1, 10], [100, 210]]);
    expect(after.sound).toEqual({ orphans: 0, clean: true });
    expect(harness.validatorErrors(page)).toEqual([]);
  });
}

test('an expand click while a context file\'s new contents await display is not carried over: the lines are other lines (H146)', async ({ harness }) => {
  test.setTimeout(120000);
  const page = await openWithContext(harness);
  await holdWorkerResults(page);
  // The server gives the context file other contents (and one range more):
  // _applyContextEntry derives it from the new contents, and the old diff
  // stays on screen until the new one is highlighted.
  const waiting = await page.evaluate((CONTEXT) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const ranges = [{ startLine: 1, endLine: 10 }, { startLine: 50, endLine: 55 }, { startLine: 100, endLine: 110 }, { startLine: 200, endLine: 210 }];
    BH.bridge.reconcile([BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400, 'other'), contentsSeq: 2, ranges }), BH.diffEntry(roles.medium)]);
    return { displayed: BH.bridge.isDiffDisplayed(CONTEXT), retired: !!BH.bridge.files.get(CONTEXT)._expansionsOf };
  }, CONTEXT);
  expect(waiting).toEqual({ displayed: false, retired: true });
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  expect(await page.evaluate((CONTEXT) => window.BH.bridge.isDiffDisplayed(CONTEXT), CONTEXT)).toBe(false);
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  const expected = [[1, 10], [50, 55], [100, 110], [200, 210]];
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(await page.evaluate((CONTEXT) => window.BH.rows(CONTEXT).find((r) => r.line === 100)?.text ?? null, CONTEXT)).toContain('other100');
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('an expand click while a reveal awaits display, then a list write before the display (another context file added): the clicked lines are kept (H146)', async ({ harness }) => {
  test.setTimeout(120000);
  let page = await openWithContext(harness);
  const alone = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(alone && alone.visible, JSON.stringify(alone)).toBe(true);
  const clickedAlone = (await settledState(page, CONTEXT)).runs;

  page = await openWithContext(harness);
  await holdWorkerResults(page);
  await page.evaluate((CONTEXT) => window.BH.bridge.addContextRanges(CONTEXT, [{ startLine: 50, endLine: 55 }]), CONTEXT);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  const written = await page.evaluate(({ CONTEXT, RANGES }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const displayed = BH.bridge.isDiffDisplayed(CONTEXT);
    // A context file added below (a server push, a chat link): the list is
    // written again with the records kept, and the viewer's instances, the
    // map with them, are replaced.
    const entry = BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400), ranges: RANGES });
    BH.bridge.reconcile([BH.diffEntry(roles.small), entry, BH.diffEntry(roles.medium), BH.contextEntry('src/mod09/added.js', { contents: BH.numberedLines(40), ranges: [{ startLine: 1, endLine: 5 }] })]);
    const record = BH.bridge.files.get(CONTEXT);
    return { displayed, kept: !!record };
  }, { CONTEXT, RANGES });
  expect(written).toEqual({ displayed: false, kept: true });
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  const expected = union(clickedAlone, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
