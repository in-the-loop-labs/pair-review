// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: a line selection (the selection source of ledger
 * H188-H190) through what @pierre/diffs 1.7 changed under it.
 *
 * F16: from 1.7 an update of a file's annotations keeps its rows. The
 * bridge re-applies the selection in the frame after every draw
 * (_queueSelectionAfterDraw); on kept rows that must change nothing: no
 * frame without the marks, no selection callback to the page, the source
 * and its name unchanged. And the viewer keeps or drops its selection
 * across a layout switch and a list write the way the selection code
 * assumes: a layout round trip keeps the range, and a list write of the
 * same file (the whitespace toggle's renderAll) puts the same range back.
 */

import { test, expect, openBridge } from './bridge-test.js';

// Old 8-14 and 57-63 are new 8-17 and 60-66: three lines added after old
// 11, old 60 changed (new 63).
const SHIFT = 'src/shift.js';
const shiftPatch = () => {
  const old = (n) => ` const s${n} = ${n};`;
  return [
    `diff --git a/${SHIFT} b/${SHIFT}`, `--- a/${SHIFT}`, `+++ b/${SHIFT}`,
    '@@ -8,7 +8,10 @@', old(8), old(9), old(10), old(11), '+const added1 = 1;', '+const added2 = 2;', '+const added3 = 3;', old(12), old(13), old(14),
    '@@ -57,7 +60,7 @@', old(57), old(58), old(59), '-const s60 = 60;', '+const s60 = 60 * 2;', old(61), old(62), old(63),
    '',
  ].join('\n');
};

/** Bring the file up and install the page helpers. */
async function up(page, { diffStyle = 'unified' } = {}) {
  await page.evaluate(async ({ id, patch, diffStyle }) => {
    const { BH } = window;
    await BH.up({ entries: [{ id, kind: 'diff', patch, status: 'modified' }], options: { diffStyle } });
    const shadow = () => BH.bridge.findFileElement(id).shadowRoot;
    const columnOf = (cell) => {
      const code = cell.closest('code');
      if (code.hasAttribute('data-deletions')) return 'deletions';
      if (code.hasAttribute('data-additions')) return 'additions';
      return cell.getAttribute('data-line-type') === 'change-deletion' ? 'deletions' : 'additions';
    };
    window.T = {
      id,
      /** A point at the left edge of a line-number cell: the gutter's buttons cover the rest of a hovered one on this page. */
      number: (line, side) => {
        const cell = [...shadow().querySelectorAll(`[data-gutter] > [data-column-number="${line}"]`)].find((c) => columnOf(c) === side);
        const box = cell.getBoundingClientRect();
        return { x: Math.round(box.left + 2), y: Math.round(box.top + box.height / 2) };
      },
      /** The lines of `side` the viewer marks as selected. */
      marked: (side) => [...shadow().querySelectorAll('[data-gutter] > [data-column-number][data-selected-line]')]
        .filter((c) => columnOf(c) === side).map((c) => Number(c.getAttribute('data-column-number'))).sort((a, b) => a - b),
      /** The row the + is on, or null when the file shows none. */
      plus: () => {
        const el = BH.bridge.findFileElement(id)?.querySelector('[slot="gutter-utility-slot"] .pierre-gutter-buttons');
        if (!el) return null;
        const box = el.getBoundingClientRect();
        if (box.height === 0) return null;
        const y = box.top + box.height / 2;
        const x = box.left + box.width / 2;
        const cell = [...shadow().querySelectorAll('[data-gutter] > [data-column-number]')].find((c) => {
          const b = c.getBoundingClientRect();
          return b.height > 0 && y >= b.top && y < b.bottom && x >= b.left - 1 && x <= b.right + 1;
        });
        if (!cell) return null;
        const comment = el.querySelector('.pierre-comment-btn').getBoundingClientRect();
        return { line: Number(cell.getAttribute('data-column-number')), side: columnOf(cell), x: Math.round(comment.left + comment.width / 2), y: Math.round(comment.top + comment.height / 2) };
      },
    };
  }, { id: SHIFT, patch: shiftPatch(), diffStyle });
}

/** Drag on the line numbers from one cell to another and let go. */
async function drag(page, [fromLine, fromSide], [toLine, toSide]) {
  const a = await page.evaluate(([l, s]) => window.T.number(l, s), [fromLine, fromSide]);
  const b = await page.evaluate(([l, s]) => window.T.number(l, s), [toLine, toSide]);
  await page.mouse.move(a.x, a.y - 3);
  await page.mouse.move(a.x, a.y);
  await page.evaluate(() => window.H.raf(2));
  await page.mouse.down();
  await page.evaluate(() => window.H.raf(1));
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.evaluate(() => window.H.raf(1));
  await page.evaluate(() => window.H.raf(2));
  await page.mouse.up();
  await page.evaluate(() => window.H.raf(3));
  return page.evaluate(() => ({
    selection: window.BH.bridge.getLineSelection(window.T.id),
    left: window.T.marked('deletions'),
    right: window.T.marked('additions'),
    plus: window.T.plus(),
  }));
}


test('an annotation-only publish on the file of a line selection (rows kept on 1.7) keeps the marks in every frame, tells the page nothing and keeps the source', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page, { diffStyle: 'unified' });
  const before = await drag(page, [61, 'additions'], [64, 'additions']);
  expect(before.selection).toEqual({ start: 61, end: 64, side: 'RIGHT' });
  const result = await page.evaluate(async () => {
    const { H, BH } = window;
    const b = BH.bridge;
    const id = window.T.id;
    const source = b._selectionSource;
    const calls = BH.calls.length;
    const rowsBefore = [...b.findFileElement(id).shadowRoot.querySelectorAll('[data-content] > [data-line]')];
    const frames = [];
    let removals = 0;
    const observer = new MutationObserver((records) => {
      for (const r of records) if (r.attributeName === 'data-selected-line' && r.oldValue !== null && !r.target.hasAttribute('data-selected-line')) removals++;
    });
    observer.observe(b.findFileElement(id).shadowRoot, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-selected-line'] });
    b.addAnnotation(id, { lineNumber: 66, side: 'RIGHT', type: 'card', data: { text: 'a card' }, id: 'card' });
    frames.push(window.T.marked('additions').join(','));
    for (let i = 0; i < 6; i++) { await H.raf(1); frames.push(window.T.marked('additions').join(',')); }
    observer.disconnect();
    const rowsAfter = [...b.findFileElement(id).shadowRoot.querySelectorAll('[data-content] > [data-line]')];
    return {
      kept: rowsAfter.filter((row) => rowsBefore.includes(row)).length,
      of: rowsBefore.length,
      frames: [...new Set(frames)],
      removals,
      selection: b.getLineSelection(id),
      sameSource: b._selectionSource === source,
      sourceRange: b._selectionSource ? { ...b._selectionSource.range } : null,
      selectionCalls: BH.calls.slice(calls).filter((c) => /^onLineSelect/.test(c.name)).length,
      sound: BH.sound(),
    };
  });
  // The rows are the same elements (F16), and the marks never left them.
  expect(result.kept).toBe(result.of);
  expect(result.frames).toEqual(['61,62,63,64']);
  expect(result.removals).toBe(0);
  expect(result.selection).toEqual({ start: 61, end: 64, side: 'RIGHT' });
  expect(result.sameSource).toBe(true);
  expect(result.selectionCalls).toBe(0);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('a line selection through a layout round trip and through a list write of the same file (the whitespace toggle\'s renderAll) is the same range', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page, { diffStyle: 'unified' });
  const before = await drag(page, [61, 'additions'], [64, 'additions']);
  expect(before.selection).toEqual({ start: 61, end: 64, side: 'RIGHT' });
  const result = await page.evaluate(async ({ patch }) => {
    const { H, BH } = window;
    const b = BH.bridge;
    const id = window.T.id;
    const out = {};
    b.setDiffStyle('split');
    await H.settle(200);
    out.split = { selection: b.getLineSelection(id), right: window.T.marked('additions') };
    b.setDiffStyle('unified');
    await H.settle(200);
    out.unified = { selection: b.getLineSelection(id), right: window.T.marked('additions') };
    // A list write of the same file (a whitespace toggle reloads the diff and renders it again).
    BH.renderAll([{ id, kind: 'diff', patch, status: 'modified' }], { keyPrefix: 'rev2' });
    await H.settle(300);
    out.rewritten = { selection: b.getLineSelection(id), right: window.T.marked('additions') };
    out.sound = BH.sound();
    return out;
  }, { patch: shiftPatch() });
  const same = { selection: { start: 61, end: 64, side: 'RIGHT' }, right: [61, 62, 63, 64] };
  expect(result.split).toEqual(same);
  expect(result.unified).toEqual(same);
  expect(result.rewritten).toEqual(same);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
