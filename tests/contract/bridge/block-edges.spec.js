// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: what depends on the viewer's row window, at the edges of
 * the bridge's blocks (ledger H169, F42).
 *
 * Since @pierre/diffs 1.7 the viewer draws a file two blocks of
 * ROWS_PER_ITEM_WINDOW rows at a time, from the block of the first row in
 * view, clamped to the file's end. A file of up to two blocks is drawn whole;
 * in a longer one the rows of a line selection, an open comment form and the
 * lines a gap's expand control opens can be on both sides of a block edge or
 * of the last row drawn. (Whole or not is decided by the item's lines,
 * collapsed ones included: ledger F43.) The block size is read from the production module
 * (tests/contract/harness/constants.js), so these tests move with it.
 *
 * Landing on a far line or card, cards in a block not drawn and the end of
 * the pane at a block boundary are pinned in annotations.spec.js ("a card on
 * a row the viewer does not draw ...", "navigating to a card on a line that
 * was just revealed in a long file ...") and view.spec.js ("a file of more
 * than two blocks ... at every position across its block boundaries", "the
 * last rows of a file that ends the pane a few rows after a block boundary
 * ..."), all sized by the same constant.
 */

import { test, expect, openBridge } from './bridge-test.js';
import { ROWS_PER_ITEM_WINDOW as BLOCK } from '../harness/constants.js';

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test(`a line selection across the last row drawn at a long file's top (line ${2 * BLOCK}) is marked on every row once the window reaches it, and a comment form on its last line keeps what was typed while the window moves away and back`, async ({ harness }) => {
  test.setTimeout(120000);
  const page = await openBridge(harness);
  const result = await page.evaluate(async (B) => {
    const { H, BH } = window;
    const { roles } = H.workload;
    // An added file of 20,000 lines: more than two blocks, drawn in windows.
    const id = roles.hugeAdded;
    await BH.up({ entries: [BH.diffEntry(roles.small), BH.diffEntry(id)] });
    const b = BH.bridge;
    const shadow = () => b.findFileElement(id).shadowRoot;
    const drawn = () => {
      const lines = [...shadow().querySelectorAll('[data-content] > [data-line]')].map((row) => Number(row.getAttribute('data-line')));
      return { first: Math.min(...lines), last: Math.max(...lines) };
    };
    const marked = () => [...shadow().querySelectorAll('[data-gutter] > [data-column-number][data-selected-line]')]
      .map((cell) => Number(cell.getAttribute('data-column-number'))).sort((x, y) => x - y);
    const start = 2 * B - 5;
    const end = 2 * B + 5;
    // A window that holds neither the selection nor the form needs two more blocks after them: the file must be longer than 4B + 5 rows.
    const out = { lines: b.files.get(id).metadata.hunks.reduce((n, hunk) => n + hunk.additionCount, 0) };
    b.scrollToItem(id);
    await H.settle(300);
    out.top = drawn();
    // Selected while the reader is at the file's top: its last five rows are not drawn there.
    b.selectLines(id, start, end, 'RIGHT');
    await H.settle(200);
    out.selection = b.getLineSelection(id);
    out.markedAtTop = marked();
    // The reader goes to the selection: the window moves on by a block.
    b.scrollToLine(id, start, 'RIGHT', { align: 'center', behavior: 'instant' });
    await H.settle(400);
    out.atSelection = { ...drawn(), marked: marked() };
    // A comment form on the selection's last line, as the page opens one, and text typed into it.
    b.addAnnotation(id, { lineNumber: end, side: 'RIGHT', type: 'card', data: { text: 'form', textarea: true }, id: 'form' });
    await H.settle(300);
    const form = () => b.getAnnotationElement(id, 'form');
    form().querySelector('textarea').value = 'typed across a block edge';
    out.formDrawn = b.isElementDrawn(form());
    // Away, past the next block, where neither the selection nor the form is drawn; and back.
    b.scrollToLine(id, 4 * B + 100, 'RIGHT', { align: 'start', behavior: 'instant' });
    await H.settle(400);
    out.away = { ...drawn(), marked: marked(), formDrawn: b.isElementDrawn(form()), formConnected: form().isConnected };
    b.scrollToLine(id, start, 'RIGHT', { align: 'center', behavior: 'instant' });
    await H.settle(400);
    out.back = { marked: marked(), formDrawn: b.isElementDrawn(form()), text: form().querySelector('textarea').value, selection: b.getLineSelection(id) };
    out.sound = BH.sound();
    return out;
  }, BLOCK);

  expect(result.lines, 'the file is long enough for a window past the selection (more than 4B + 5 rows)').toBeGreaterThan(4 * BLOCK + 5);
  expect(result.top).toEqual({ first: 1, last: 2 * BLOCK });
  expect(result.selection).toMatchObject({ start: 2 * BLOCK - 5, end: 2 * BLOCK + 5, side: 'RIGHT' });
  // Only the drawn rows can carry the mark at the top...
  expect(result.markedAtTop).toEqual(range(2 * BLOCK - 5, 2 * BLOCK));
  // ...and every row of the selection carries it once the window holds them.
  expect(result.atSelection.first).toBeLessThanOrEqual(2 * BLOCK - 5);
  expect(result.atSelection.last).toBeGreaterThanOrEqual(2 * BLOCK + 5);
  expect(result.atSelection.marked).toEqual(range(2 * BLOCK - 5, 2 * BLOCK + 5));
  expect(result.formDrawn).toBe(true);
  expect(result.away.first).toBeGreaterThan(2 * BLOCK + 5);
  expect(result.away).toMatchObject({ marked: [], formDrawn: false, formConnected: true });
  expect(result.back).toEqual({
    marked: range(2 * BLOCK - 5, 2 * BLOCK + 5),
    formDrawn: true,
    text: 'typed across a block edge',
    selection: expect.objectContaining({ start: 2 * BLOCK - 5, end: 2 * BLOCK + 5, side: 'RIGHT' }),
  });
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test(`the expand controls of a gap at the end of a long file's first block (after line ${BLOCK - 3}), clicked while the window still starts at the file's first row, open the lines clicked and push the rows after them out of the two blocks drawn`, async ({ harness }) => {
  test.setTimeout(120000);
  const CONTEXT = 'ctx/block-edge.js';
  // Shown: 1 to B - 3 and B + 120 to 11,000 (a coloured context file has at
  // most 12,000 lines), more than two blocks of rows. The gap between them,
  // B - 2 to B + 119, is expand index 1; its separator is three rows before
  // the first block's end, so with the separator in view the first row in
  // view is in the first block and the window is the file's first two blocks
  // of rows (the shown lines up to B + 120 + (B + 2), for each line opened
  // one fewer).
  const ranges = [{ startLine: 1, endLine: BLOCK - 3 }, { startLine: BLOCK + 120, endLine: 11000 }];
  const gap = [BLOCK - 2, BLOCK + 119];
  const lastDrawn = (opened) => BLOCK + 120 + (BLOCK + 2) - opened;
  const page = await openBridge(harness);
  await page.evaluate(async ({ CONTEXT, ranges }) => {
    const { H, BH } = window;
    await BH.up({ entries: [BH.diffEntry(H.workload.roles.small), BH.contextEntry(CONTEXT, { contents: BH.numberedLines(12000), ranges })], quietMs: 400 });
    BH.bridge.scrollToItem(CONTEXT);
    await H.until(() => !!H.host(CONTEXT));
    await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
    await H.settle(400);
  }, { CONTEXT, ranges });

  /** Around the gap: the lines the data shows, the lines drawn, the window, and the line at the top of the pane. */
  const around = () => page.evaluate(({ CONTEXT, from, to }) => {
    const { H, BH } = window;
    const b = BH.bridge;
    const shown = [];
    for (let n = from; n <= to; n++) if (b.isLineVisible(CONTEXT, n, 'RIGHT')) shown.push(n);
    const rows = [...H.host(CONTEXT).shadowRoot.querySelectorAll('[data-content] > [data-line]')];
    const drawnAll = rows.map((row) => Number(row.getAttribute('data-line')));
    const pane = H.root.getBoundingClientRect();
    const topRow = rows.find((row) => { const box = row.getBoundingClientRect(); return box.bottom > pane.top + 1; });
    return {
      shown,
      drawn: drawnAll.filter((n) => n >= from && n <= to),
      window: { rows: drawnAll.length, first: drawnAll[0], last: drawnAll[drawnAll.length - 1] },
      topLine: topRow ? Number(topRow.getAttribute('data-line')) : null,
      unclean: H.heightAudit().filter((a) => a.dH !== 0 || a.dTop !== 0).length,
    };
  }, { CONTEXT, from: gap[0] - 10, to: gap[1] + 10 });

  /** The separator in view, the pane not moved further, then a real click on its control. */
  const click = async (kind) => {
    await page.evaluate(([file]) => window.BH.bringSeparator(file, 1), [CONTEXT]);
    const box = await page.evaluate(([file, k]) => window.BH.controlBox(file, 1, k), [CONTEXT, kind]);
    expect(box && box.visible, JSON.stringify(box)).toBe(true);
    const before = await around();
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.evaluate(() => window.H.settle(400));
    return before;
  };
  const step = await page.evaluate(() => window.PierreBridge.EXPANSION_LINE_COUNT);

  // "down": the lines before the hunk below the gap.
  const beforeDown = await click('down');
  // The click is made while the window is the file's first two blocks: the reader is in the first block.
  expect(beforeDown.topLine).toBeLessThan(BLOCK);
  expect(beforeDown.window).toEqual({ rows: 2 * BLOCK, first: 1, last: lastDrawn(0) });
  expect(beforeDown.shown).toEqual([...range(gap[0] - 10, gap[0] - 1), ...range(gap[1] + 1, gap[1] + 10)]);
  const afterDown = await around();
  expect(afterDown.shown).toEqual([...range(gap[0] - 10, gap[0] - 1), ...range(gap[1] - step + 1, gap[1] + 10)]);
  // Still the first two blocks: the lines opened are drawn, and as many rows at the window's end are no longer.
  expect(afterDown.topLine).toBeLessThan(BLOCK);
  expect(afterDown.window).toEqual({ rows: 2 * BLOCK, first: 1, last: lastDrawn(step) });
  expect(afterDown.drawn).toEqual(afterDown.shown);
  expect(afterDown.unclean).toBe(0);

  // "up": the lines after the hunk above it, which ends three rows before the first block's end; they cross it.
  const beforeUp = await click('up');
  expect(beforeUp.topLine).toBeLessThan(BLOCK);
  expect(beforeUp.window).toEqual({ rows: 2 * BLOCK, first: 1, last: lastDrawn(step) });
  const afterUp = await around();
  expect(afterUp.shown).toEqual([...range(gap[0] - 10, gap[0] + step - 1), ...range(gap[1] - step + 1, gap[1] + 10)]);
  expect(afterUp.topLine).toBeLessThan(BLOCK);
  expect(afterUp.window).toEqual({ rows: 2 * BLOCK, first: 1, last: lastDrawn(2 * step) });
  expect(afterUp.drawn).toEqual(afterUp.shown);
  expect(afterUp.unclean).toBe(0);
  expect(await page.evaluate(() => window.BH.sound())).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
