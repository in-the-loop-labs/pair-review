// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: a line selection whose ends are on two sides, with the
 * real viewer and real pointer input on the line numbers (ledger H188,
 * H189). What is asserted is what the reader gets: the rows the viewer
 * marks, where it puts the gutter's buttons, and what a click on the +
 * hands the page (onCommentClick). The bridge's own rules are unit-tested
 * in tests/unit/line-selection-cut.test.js.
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

/** Click the + where it is and return what the page was handed. */
async function clickPlus(page, plus) {
  await page.mouse.move(plus.x, plus.y);
  await page.mouse.click(plus.x, plus.y);
  return page.evaluate(() => window.BH.calls.filter((c) => c.name === 'onCommentClick').map((c) => c.args).at(-1) || null);
}

test('split layout, inside one hunk: a drag from the right column up into the left is in the right column\'s numbers, the rows it marks', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page, { diffStyle: 'split' });
  // Old 58 is the row of new 61.
  const got = await drag(page, [65, 'additions'], [58, 'deletions']);
  expect(got.selection).toEqual({ start: 61, end: 65, side: 'RIGHT' });
  expect(got.right).toEqual([61, 62, 63, 64, 65]);
  expect(got.plus).toMatchObject({ line: 65, side: 'additions' });
  expect(await clickPlus(page, got.plus)).toEqual([SHIFT, 61, 'RIGHT', { start: 61, end: 65, side: 'RIGHT', isRange: true }]);
});

test('split layout, inside one hunk: from the left column down into the right, the + on the left column\'s last row opens the range', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page, { diffStyle: 'split' });
  // New 65 is the row of old 62.
  const got = await drag(page, [57, 'deletions'], [65, 'additions']);
  expect(got.selection).toEqual({ start: 57, end: 62, side: 'LEFT' });
  expect(got.left).toEqual([57, 58, 59, 60, 61, 62]);
  expect(got.plus).toMatchObject({ line: 62, side: 'deletions' });
  expect(await clickPlus(page, got.plus)).toEqual([SHIFT, 57, 'LEFT', { start: 57, end: 62, side: 'LEFT', isRange: true }]);
});

test('unified layout, inside one hunk: from a new row up to the deleted one, named in the old numbers, the + on the new row opens the range', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page);
  // New 66 is old 63; the new side has no line on the deleted row.
  const got = await drag(page, [66, 'additions'], [60, 'deletions']);
  expect(got.selection).toEqual({ start: 60, end: 63, side: 'LEFT', buttonRow: { lineNumber: 66, side: 'RIGHT' } });
  expect(got.left).toEqual([60]);
  expect(got.right).toEqual([63, 64, 65, 66]);
  expect(got.plus).toMatchObject({ line: 66, side: 'additions' });
  expect(await clickPlus(page, got.plus)).toEqual([SHIFT, 60, 'LEFT', { start: 60, end: 63, side: 'LEFT', isRange: true }]);
  expect(await page.evaluate(() => window.BH.bridge.getLineSelection(window.T.id))).toBeNull();
});

test('unified layout, from the deleted row down to the added row of its own change: two-sided, the + opens its own row only', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page);
  const got = await drag(page, [60, 'deletions'], [63, 'additions']);
  expect(got.selection).toEqual({ start: 60, end: 63, side: 'LEFT', endSide: 'RIGHT' });
  expect(got.left).toEqual([60]);
  expect(got.right).toEqual([63]);
  expect(got.plus).toMatchObject({ line: 63, side: 'additions' });
  expect(await clickPlus(page, got.plus)).toEqual([SHIFT, 63, 'RIGHT', { start: 63, end: 63, side: 'RIGHT', isRange: false }]);
});

test('a switch from split to unified layout keeps the + of a selection whose last row is an unchanged line of the left column', async ({ harness }) => {
  const page = await openBridge(harness);
  await up(page, { diffStyle: 'split' });
  // Old 61-63 are new 64-66.
  const got = await drag(page, [61, 'deletions'], [63, 'deletions']);
  expect(got.selection).toEqual({ start: 61, end: 63, side: 'LEFT' });
  await page.evaluate(async () => {
    window.BH.bridge.setDiffStyle('unified');
    await window.H.settle(150, 15000);
  });
  const after = await page.evaluate(() => ({
    selection: window.BH.bridge.getLineSelection(window.T.id),
    right: window.T.marked('additions'),
    plus: window.T.plus(),
  }));
  // Unified layout draws them as the rows of new 64-66; still old 61-63.
  expect(after.selection).toEqual({ start: 61, end: 63, side: 'LEFT', buttonRow: { lineNumber: 66, side: 'RIGHT' } });
  expect(after.right).toEqual([64, 65, 66]);
  expect(after.plus).toMatchObject({ line: 66, side: 'additions' });
  // And back: the selection the reader made, in the column it was made in.
  const back = await page.evaluate(async () => {
    window.BH.bridge.setDiffStyle('split');
    await window.H.settle(150, 15000);
    return { selection: window.BH.bridge.getLineSelection(window.T.id), left: window.T.marked('deletions'), plus: window.T.plus() };
  });
  expect(back.selection).toEqual({ start: 61, end: 63, side: 'LEFT' });
  expect(back.left).toEqual([61, 62, 63]);
  expect(back.plus).toMatchObject({ line: 63, side: 'deletions' });
  expect(await clickPlus(page, back.plus)).toEqual([SHIFT, 61, 'LEFT', { start: 61, end: 63, side: 'LEFT', isRange: true }]);
});
