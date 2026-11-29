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
async function openWithContext(harness, ranges = RANGES, { large = false } = {}) {
  const page = await openBridge(harness);
  await page.evaluate(async ({ CONTEXT, ranges, large }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const entries = [BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400), ranges }), BH.diffEntry(roles.medium)];
    // A long file below, far enough to scroll the context file out of the mounted window.
    if (large) entries.push(BH.diffEntry(roles.large));
    await BH.up({ entries });
    BH.bridge.scrollToItem(CONTEXT);
    await H.settle(200);
    await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
    await H.settle(200);
  }, { CONTEXT, ranges, large });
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

// ─── Each way the wait ends, and what a click in it leaves ──────────────
//
// A retired map goes in one of three places: the row renderer's callback
// when the new diff's highlight result is staged (the tests above), the
// fallback in _onPostRender when the viewer drew another diff without that
// callback (_dropRetiredExpansions), and the unmount of the file
// (_dropExpansionsOfUnmounted). Each of them carries a click of the wait by
// line, and each is pinned here.

const reveal = (page, ranges) => page.evaluate(({ CONTEXT, ranges }) => window.BH.bridge.addContextRanges(CONTEXT, ranges), { CONTEXT, ranges });
const displayedNow = (page) => page.evaluate((CONTEXT) => window.BH.bridge.isDiffDisplayed(CONTEXT), CONTEXT);

/** Lines a click opened: the runs of `clicked` that are not one of `ranges`. */
function openedBy(clicked, ranges = RANGES) {
  return clicked.filter(([a, b]) => !ranges.some((r) => r.startLine === a && r.endLine === b));
}

/** The viewer's answer to one click with nothing pending, on a page of its own. */
async function clickedWithNothingPending(harness, index, kind, options = {}) {
  const page = await openWithContext(harness, RANGES, options);
  const box = await clickExpandControl(page, CONTEXT, index, kind);
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  const runs = (await settledState(page, CONTEXT)).runs;
  expect(openedBy(runs).length, JSON.stringify(runs)).toBeGreaterThan(0);
  await page.close();
  return runs;
}

test('an expand click while a reveal awaits display, on a file that leaves the mounted window before the display, opens the gap that was clicked when the file returns (H146, unmounted)', async ({ harness }) => {
  test.setTimeout(150000);
  const clickedAlone = await clickedWithNothingPending(harness, 2, 'down', { large: true });

  const page = await openWithContext(harness, RANGES, { large: true });
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 50, endLine: 55 }]);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  expect(await displayedNow(page), 'the click was made while the new diff awaited display').toBe(false);
  // The reader scrolls on to the long file below before the new diff is
  // shown: the context file is unmounted while its map is retired, and the
  // result the row renderer's callback waits for is never staged for it.
  const away = await page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    const record = BH.bridge.files.get(CONTEXT);
    const retiredBefore = !!record._expansionsOf;
    const from = BH.lifecycle.length;
    const unmounted = () => BH.lifecycle.slice(from).some((e) => e.id === CONTEXT && e.phase === 'unmount');
    BH.bridge.scrollToItem(H.workload.roles.large);
    await H.settle(200);
    for (let i = 0; i < 40 && !unmounted(); i++) {
      H.root.scrollTop += 2000;
      await H.settle(120);
    }
    return { retiredBefore, unmounted: unmounted(), element: !!BH.bridge.findFileElement(CONTEXT), retired: !!record._expansionsOf };
  }, CONTEXT);
  expect(away).toEqual({ retiredBefore: true, unmounted: true, element: false, retired: false });
  await page.evaluate(() => window.__hold.release());
  await page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    BH.bridge.scrollToItem(CONTEXT);
    await H.settle(200);
  }, CONTEXT);
  const after = await settledState(page, CONTEXT);
  const expected = union(clickedAlone, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect({ retired: after.retired, watch: after.watch }).toEqual({ retired: false, watch: false });
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('an expand click while a reveal awaits display, then the file collapsed and expanded before the display, opens the gap that was clicked (H146, the fallback of the callback)', async ({ harness }) => {
  test.setTimeout(150000);
  const clickedAlone = await clickedWithNothingPending(harness, 2, 'down');

  const page = await openWithContext(harness);
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 50, endLine: 55 }]);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  expect(await displayedNow(page)).toBe(false);
  // Collapsed and expanded again with every highlight result still held:
  // the viewer draws the record's new diff without the row renderer's
  // callback, and the map goes in _onPostRender (_dropRetiredExpansions).
  const folded = await page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    const b = BH.bridge;
    const record = b.files.get(CONTEXT);
    const retiredBefore = !!record._expansionsOf;
    b.setCollapsed(CONTEXT, true);
    await H.settle(200);
    b.setCollapsed(CONTEXT, false);
    await H.settle(200);
    const back = await H.until(() => !!b.findFileElement(CONTEXT), 10000);
    return { retiredBefore, back: back.ok, retired: !!record._expansionsOf, watch: !!record._expansionWatch };
  }, CONTEXT);
  expect(folded).toEqual({ retiredBefore: true, back: true, retired: false, watch: false });
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  const expected = union(clickedAlone, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('an expand click while a reveal awaits display, then other contents for the file before the display: nothing is carried; a later reveal carries a click again (H146)', async ({ harness }) => {
  test.setTimeout(180000);
  // The gap after line 110 (111-199), "down", with nothing pending.
  const opened = openedBy(await clickedWithNothingPending(harness, 2, 'down'));

  const page = await openWithContext(harness);
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 50, endLine: 55 }]);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  // On top of the pending reveal, the server gives the file other contents
  // (_applyContextEntry): the map is already retired, and what it shows of
  // the old lines must not be given to the new ones.
  const changed = await page.evaluate((CONTEXT) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const ranges = [{ startLine: 1, endLine: 10 }, { startLine: 50, endLine: 55 }, { startLine: 100, endLine: 110 }, { startLine: 200, endLine: 210 }];
    BH.bridge.reconcile([BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400, 'other'), contentsSeq: 2, ranges }), BH.diffEntry(roles.medium)]);
    return { displayed: BH.bridge.isDiffDisplayed(CONTEXT), retired: !!BH.bridge.files.get(CONTEXT)._expansionsOf };
  }, CONTEXT);
  expect(changed).toEqual({ displayed: false, retired: true });
  await page.evaluate(() => window.__hold.release());
  const entryRuns = [[1, 10], [50, 55], [100, 110], [200, 210]];
  const after = await settledState(page, CONTEXT);
  expect(after.runs).toEqual(entryRuns);
  expect(await visibleRuns(page, CONTEXT)).toEqual(entryRuns);
  expect(await page.evaluate((CONTEXT) => window.BH.rows(CONTEXT).find((r) => r.line === 100)?.text ?? null, CONTEXT)).toContain('other100');

  // A wait that may not carry leaves nothing behind: the next reveal, with
  // a click in its wait, carries the click (the gap after line 110 is index
  // 3 of the diff on screen now, and index 4 of the next).
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 30, endLine: 35 }]);
  const again = await clickExpandControl(page, CONTEXT, 3, 'down');
  expect(again && again.visible, JSON.stringify(again)).toBe(true);
  expect(await displayedNow(page)).toBe(false);
  await page.evaluate(() => window.__hold.release());
  const later = await settledState(page, CONTEXT);
  const expected = union(entryRuns, [[30, 35]], opened);
  expect(later.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(later.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('an expand click whose own task delivers the new diff\'s highlight result opens the gap that was clicked (H146, the click\'s copy of the map)', async ({ harness }) => {
  test.setTimeout(150000);
  const clickedAlone = await clickedWithNothingPending(harness, 2, 'down');

  const page = await openWithContext(harness);
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 50, endLine: 55 }]);
  // The held results are delivered from a click listener on the window,
  // after the viewer's own (on the file's <pre>) has recorded the click: the
  // click lives in the instance's copy of the map (pendingExpandedHunks)
  // until the viewer's next layout, and the map is carried before that.
  await page.evaluate((CONTEXT) => {
    const b = window.BH.bridge;
    const original = b._carryExpansions;
    window.__carries = [];
    b._carryExpansions = function carry(record, of) {
      if (record.id === CONTEXT) window.__carries.push({ clickCopy: (record._instance?.pendingExpandedHunks?.size ?? 0) > 0 });
      return original.call(this, record, of);
    };
    window.addEventListener('click', () => window.__hold.release(), { once: true });
  }, CONTEXT);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  const after = await settledState(page, CONTEXT);
  expect(await page.evaluate(() => window.__carries)).toEqual([{ clickCopy: true }]);
  const expected = union(clickedAlone, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect({ retired: after.retired, watch: after.watch }).toEqual({ retired: false, watch: false });
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('an expand click while a reveal awaits display whose lines land in gaps the new diff paints in full gives the viewer no map entry, and a later list write derives nothing (H146)', async ({ harness }) => {
  test.setTimeout(150000);
  const opened = openedBy(await clickedWithNothingPending(harness, 2, 'down'));
  // "down" on the gap 111-199 opens its last lines (180-199, drawn as one
  // run with the hunk below); the reveal below leaves 111-115 and 195-199
  // as gaps of 5 lines, which the viewer paints in full
  // (COLLAPSED_CONTEXT_THRESHOLD), and the click's lines cover 195-199.
  expect(opened.length === 1 && opened[0][0] > 115 && opened[0][0] <= 195, JSON.stringify(opened)).toBe(true);

  const page = await openWithContext(harness);
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 116, endLine: 194 }]);
  const box = await clickExpandControl(page, CONTEXT, 2, 'down');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  expect(await displayedNow(page)).toBe(false);
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  expect(after.runs).toEqual([[1, 10], [100, 210]]);
  expect(await visibleRuns(page, CONTEXT)).toEqual([[1, 10], [100, 210]]);
  const rest = await page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const b = BH.bridge;
    const record = b.files.get(CONTEXT);
    const map = [...(b._viewerExpansionMap(record._instance)?.entries() ?? [])];
    // A context file added below: the list is written again, and a file
    // whose map holds something has it folded into its ranges and derived.
    const before = record.metadata;
    const writes = BH.spyOnSetItems();
    const entry = BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400), ranges: [{ startLine: 1, endLine: 10 }, { startLine: 100, endLine: 110 }, { startLine: 200, endLine: 210 }] });
    b.reconcile([BH.diffEntry(roles.small), entry, BH.diffEntry(roles.medium), BH.contextEntry('src/mod09/added.js', { contents: BH.numberedLines(40), ranges: [{ startLine: 1, endLine: 5 }] })]);
    const written = await H.until(() => writes.length > 0, 10000);
    writes.restore();
    return { map, written: written.ok, sameDiff: b.files.get(CONTEXT).metadata === before };
  }, CONTEXT);
  expect(rest).toEqual({ map: [], written: true, sameDiff: true });
  const relisted = await settledState(page, CONTEXT);
  expect(relisted.runs).toEqual([[1, 10], [100, 210]]);
  expect(relisted.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('a list write while a reveal awaits display, on a file the reader had expanded by hand and with no click in the wait, derives nothing again (H146)', async ({ harness }) => {
  test.setTimeout(150000);
  const page = await openWithContext(harness);
  const first = await clickExpandControl(page, CONTEXT, 1, 'down');
  expect(first && first.visible, JSON.stringify(first)).toBe(true);
  const afterFirst = (await settledState(page, CONTEXT)).runs;
  expect(openedBy(afterFirst).length, JSON.stringify(afterFirst)).toBeGreaterThan(0);
  await holdWorkerResults(page);
  await reveal(page, [{ startLine: 50, endLine: 55 }]);
  const written = await page.evaluate(async ({ CONTEXT, RANGES }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const b = BH.bridge;
    const record = b.files.get(CONTEXT);
    // The hand expansion was folded at the reveal; its map is retired for the diff on screen.
    const retired = !!record._expansionsOf;
    const before = record.metadata;
    const writes = BH.spyOnSetItems();
    b.reconcile([BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(400), ranges: RANGES }), BH.diffEntry(roles.medium), BH.contextEntry('src/mod09/added.js', { contents: BH.numberedLines(40), ranges: [{ startLine: 1, endLine: 5 }] })]);
    const done = await H.until(() => writes.length > 0, 10000);
    writes.restore();
    return { retired, written: done.ok, sameDiff: b.files.get(CONTEXT).metadata === before };
  }, { CONTEXT, RANGES });
  // The diff the reveal published is the one the new instances draw:
  // nothing was clicked in the wait, so nothing is folded or derived again.
  expect(written).toEqual({ retired: true, written: true, sameDiff: true });
  await page.evaluate(() => window.__hold.release());
  const after = await settledState(page, CONTEXT);
  const expected = union(afterFirst, [[50, 55]]);
  expect(after.runs).toEqual(expected);
  expect(await visibleRuns(page, CONTEXT)).toEqual(expected);
  expect(after.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
