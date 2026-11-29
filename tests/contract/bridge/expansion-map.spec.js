// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: the viewer's expansion map as @pierre/diffs 1.7 keeps
 * it, through a reveal (hazards H120, H146; vendor facts F39, F40).
 *
 * F39: a click on an expand control does not change the row renderer's map;
 * it makes a copy with the click (`instance.pendingExpandedHunks`) that the
 * instance's next layout puts in the map's place. A reveal in the same task
 * (before that layout) must fold the click and empty the copy; otherwise the
 * copy is applied, by hunk index, to the new diff, whose indexes differ.
 *
 * F40: the row renderer also calls its one callback with no highlight
 * result staged (the pool's fallback to the main thread, a collapsed draw,
 * a local theme that has loaded). The bridge's watch for the next diff must
 * not empty a retired map on such a call: the diff on screen still needs it.
 */

import { test, expect, openBridge, clickExpandControl } from './bridge-test.js';

const CONTEXT = 'src/mod01/shared-helpers.js';

async function up(page, { plain, ranges }) {
  await page.evaluate(async ({ CONTEXT, plain, ranges }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    let contents = BH.numberedLines(400);
    // A NUL makes the context file plain text: its next diff is drawn at once.
    if (plain) contents = contents.replace('// line 3\n', '// line 3\u0000\n');
    await BH.up({ entries: [BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents, ranges }), BH.diffEntry(roles.medium)] });
    BH.bridge.scrollToItem(CONTEXT);
    await H.settle(200);
    if (!plain) await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
    await H.settle(200);
  }, { CONTEXT, plain, ranges });
}

for (const plain of [true, false]) {
  test(`an expand click not laid out yet when a reveal comes in the same task is folded into the file's ranges, and not applied to another gap of the new diff (${plain ? 'uncoloured' : 'coloured'} context file)`, async ({ harness }) => {
    test.setTimeout(120000);
    const page = await openBridge(harness);
    await up(page, { plain, ranges: [{ startLine: 100, endLine: 120 }, { startLine: 300, endLine: 310 }] });
    const result = await page.evaluate(async (CONTEXT) => {
      const { H, BH } = window;
      const b = BH.bridge;
      const record = b.files.get(CONTEXT);
      const instance = record._instance;
      // What a click on the upper control of the gap after line 310 does
      // (the viewer's click handler calls expandHunk): the 20 lines 311-330,
      // recorded for the next layout.
      instance.expandHunk(2, 'up');
      const recorded = instance.pendingExpandedHunks ? [...instance.pendingExpandedHunks.entries()] : null;
      // Before that layout, a reveal that adds a range above the clicked gap
      // (a chat link): the new diff has one gap more before it.
      b.addContextRanges(CONTEXT, [{ startLine: 50, endLine: 55 }]);
      await BH.displayed(CONTEXT);
      await H.settle(500);
      const visible = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => b.isLineVisible(CONTEXT, from + i, 'RIGHT'));
      const drawn = new Set(BH.rows(CONTEXT).map((r) => r.line));
      return {
        recorded,
        runs: BH.lineRuns(CONTEXT),
        clicked: { data: visible(311, 330).every(Boolean), drawn: [311, 320, 330].every((l) => drawn.has(l)) },
        otherGap: { data: visible(121, 140).some(Boolean), drawn: [121, 130, 140].some((l) => drawn.has(l)) },
        mapAfter: record._instance.hunksRenderer.expandedHunks.size,
        sound: BH.sound(),
      };
    }, CONTEXT);
    expect(result.recorded).toEqual([[2, { fromStart: 20, fromEnd: 0 }]]);
    // The click's lines are shown, as ranges of the file; the gap that has its index in the new diff is not opened.
    expect(result.clicked).toEqual({ data: true, drawn: true });
    expect(result.otherGap).toEqual({ data: false, drawn: false });
    expect(result.runs).toEqual([[50, 55], [100, 120], [300, 330]]);
    expect(result.mapAfter).toBe(0);
    expect(result.sound).toEqual({ orphans: 0, clean: true });
    expect(harness.validatorErrors(page)).toEqual([]);
  });
}

test('a call of the row renderer\'s callback with nothing staged (the pool\'s fallback) while a reveal awaits display keeps the lines the reader expanded on screen', async ({ harness }) => {
  test.setTimeout(120000);
  const page = await openBridge(harness);
  await up(page, { plain: false, ranges: [{ startLine: 100, endLine: 120 }, { startLine: 300, endLine: 310 }] });
  const box = await clickExpandControl(page, CONTEXT, 1, 'up');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  const result = await page.evaluate(async (CONTEXT) => {
    const { H, BH } = window;
    const b = BH.bridge;
    const record = b.files.get(CONTEXT);
    await H.until(() => b.isLineVisible(CONTEXT, 125, 'RIGHT'));
    await H.settle(200);
    const renderer = record._instance.hunksRenderer;
    b.addContextRanges(CONTEXT, [{ startLine: 200, endLine: 205 }]);
    const waiting = { pending: !b.isDiffDisplayed(CONTEXT), retired: !!record._expansionsOf, staged: renderer.pendingHighlightResult != null };
    // What the worker pool calls when it falls back to the main thread.
    renderer.onLocalFallback();
    const afterCall = { map: renderer.expandedHunks.size, retired: !!record._expansionsOf };
    await H.raf(2);
    const whilePending = { pending: !b.isDiffDisplayed(CONTEXT), drawn: BH.rows(CONTEXT).some((r) => r.line === 125) };
    await BH.displayed(CONTEXT);
    await H.settle(400);
    return { waiting, afterCall, whilePending, runs: BH.lineRuns(CONTEXT), sound: BH.sound() };
  }, CONTEXT);
  expect(result.waiting).toEqual({ pending: true, retired: true, staged: false });
  expect(result.afterCall).toEqual({ map: 1, retired: true });
  expect(result.whilePending.drawn).toBe(true);
  expect(result.runs).toEqual([[100, 140], [200, 205], [300, 310]]);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('every worker slot failing while a reveal awaits display: the renderer\'s call with nothing staged whose next draw is the new diff retires the map, and the new diff is drawn once without it', async ({ harness }) => {
  // The other side of F40. When the pool gives up, the renderer calls back
  // once with nothing staged and its next draw is the new diff, made on the
  // main thread (getDiffForNextRender answers the record's metadata). The
  // map must go in that call: kept, the new diff is drawn once with the old
  // map and the fallback of _dropRetiredExpansions draws it again in the
  // same task, which the development validator reports (the phase-1d
  // verifier: 4 of 4). The expanded lines stay on screen through the wait.
  test.setTimeout(120000);
  const page = await openBridge(harness);
  // The pool's own reports of the slots this test fails on purpose.
  harness.allowErrors(page, /WorkerPoolManager: (all \d+ worker slots failed|worker failed)|contract: slot failed/);
  await page.evaluate(async ({ CONTEXT }) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    // A large context file, so the worker takes a while with the new diff.
    await BH.up({ entries: [BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(6000), ranges: [{ startLine: 100, endLine: 120 }, { startLine: 300, endLine: 310 }] }), BH.diffEntry(roles.medium)] });
    BH.bridge.scrollToItem(CONTEXT);
    await H.settle(200);
    await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
    await H.settle(200);
  }, { CONTEXT });
  const box = await clickExpandControl(page, CONTEXT, 1, 'up');
  expect(box && box.visible, JSON.stringify(box)).toBe(true);
  const result = await page.evaluate(async ({ CONTEXT }) => {
    const { H, BH } = window;
    const b = BH.bridge;
    const record = b.files.get(CONTEXT);
    const rowOf = (n) => !!H.host(CONTEXT)?.shadowRoot.querySelector(`[data-content] > [data-line="${n}"]`);
    await H.until(() => rowOf(121) && rowOf(140));
    b.addContextRanges(CONTEXT, [{ startLine: 200, endLine: 205 }]);
    const waiting = { retired: !!record._expansionsOf, displayed: b.isDiffDisplayed(CONTEXT) };
    const wm = b.workerManager;
    for (const slot of [...wm.workerSlots]) wm.failWorkerSlot(slot, new Error('contract: slot failed'));
    let frames = 0;
    let framesWithoutExpanded = 0;
    for (let i = 0; i < 400 && !b.isDiffDisplayed(CONTEXT); i++) {
      await H.raf(1);
      frames++;
      if (H.host(CONTEXT) && !(rowOf(121) && rowOf(140))) framesWithoutExpanded++;
    }
    await BH.displayed(CONTEXT, 15000);
    await H.settle(600);
    const after = {
      displayed: b.isDiffDisplayed(CONTEXT),
      retired: !!record._expansionsOf,
      watch: !!record._expansionWatch,
      map: record._instance?.hunksRenderer?.expandedHunks?.size ?? null,
      rows: [121, 140, 200, 205].map(rowOf),
    };
    H.root.scrollTop += 40;
    await H.settle(200);
    H.root.scrollTop -= 40;
    await H.settle(300);
    return { waiting, framesWithoutExpanded, after, failed: wm.getStats().workersFailed, sound: BH.sound() };
  }, { CONTEXT });
  expect(result.waiting).toEqual({ retired: true, displayed: false });
  expect(result.failed).toBe(true);
  expect(result.framesWithoutExpanded).toBe(0);
  expect(result.after).toEqual({ displayed: true, retired: false, watch: false, map: 0, rows: [true, true, true, true] });
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
