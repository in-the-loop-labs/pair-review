// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Vendor contract: the row window inside an item.
 *
 * With the viewer's default metrics (`itemMetrics.hunkLineCount: 1`) an item
 * draws only the rows near the viewport and moves that window a row at a time
 * as the pane scrolls. With a larger `hunkLineCount` it draws whole blocks of
 * that many rows: on 1.7 the block of the first row in view and the next one,
 * so an item of up to two blocks is drawn whole.
 *
 * Facts (plans/codeview-virtualized-diff.md, "Vendor facts"):
 *   F26  Fixed in 1.7 (measured on 1.7.2). On 1.6.4 the trim of a shrinking
 *        window removed what belongs to the row it ended at (the separator
 *        after a file's last row, the card row of a line) and growth did
 *        not draw it again. The two F26 tests walk the same positions and
 *        pin that nothing is lost; a regression fails them.
 *   F30  Fixed in 1.7 (measured on 1.7.2). On 1.6.4 a window of blocks
 *        larger than the pane left the rows after a block boundary undrawn
 *        while the middle of the pane was before it, and never drew the last
 *        rows of an item that ended a few rows after a boundary at the end of
 *        the pane. The two F30 tests pin the rows drawn where the layout has
 *        them at the same positions.
 *   F31  (vendor defect, still present in 1.7.2) The viewer measures every
 *        drawn row with getBoundingClientRect, whose numbers are 32-bit
 *        floats. A row more than 2^18 px from the viewport measures a 64th
 *        of a pixel off when the line height is not a multiple of 1/32 px,
 *        and the item's computed height then differs from its DOM.
 *
 * Depends on it: PierreBridge passes `hunkLineCount: ROWS_PER_ITEM_WINDOW`
 * (3,334 since the owner's choice of 2026-11-29, ledger H169; the specs read
 * the value from the production module, harness/constants.js): a file of up
 * to two blocks is drawn whole, a longer one two blocks at a time, and no
 * drawn row is further than 2^18 px from the pane (F31). If the F31 test
 * fails after a vendor bump, the block size can be reconsidered. The F30
 * tests run at 1.6.4's block of 5,000 (where the defect was measured) and at
 * the bridge's block.
 *
 * `instance.renderRange` (which rows the vendor drew) is read here to see
 * that a window was in place. It is the vendor's own record; production code
 * does not read it.
 */

import { test, expect } from '../harness/contract-test.js';
import { ROWS_PER_ITEM_WINDOW } from '../harness/constants.js';

/** The bridge's block, and 1.6.4's (where F26, F30 and F31 were first measured). */
const BLOCK = ROWS_PER_ITEM_WINDOW;
const F30_BLOCKS = [...new Set([5000, BLOCK])];

const VALIDATOR = /CodeView: (reconciled item height does not match DOM height|sticky container height does not match computed layout)/;
// The pane's padding and gap the application uses. Any values do; these put
// the target file where the workload's geometry meets the defect.
const LAYOUT = { paddingTop: 16, paddingBottom: 16, gap: 24 };

/**
 * Runs in the page. Brings up the first 30 ordinary modified files, replaces
 * the target's patch-only diff with its hydrated one when asked, and returns
 * the helpers the tests step with.
 */
const SETUP = `
  window.rowWindow = async ({ itemMetrics, layout, hydrate, annotate }) => {
    const { H } = window;
    const { roles } = H.workload;
    const names = H.workload.modifiedPaths.filter((n) => n !== roles.hugeModified && n !== roles.large).slice(0, 30);
    await H.appLike({ build: { only: names }, options: { layout, itemMetrics } });
    // The target: a file below the first screen that, once its contents are
    // known, has hidden lines after its last hunk.
    const hydratedOf = (name) => window.VendorTestExtras.hydratePartialDiff('clone', H.cv.getItem(name).fileDiff, H.contentsOf(name));
    const hiddenAfter = (diff) => {
      const last = diff.hunks[diff.hunks.length - 1];
      return diff.additionLines.length - (last.additionStart + last.additionCount - 1);
    };
    const T = names.slice(2).find((name) => {
      const diff = hydratedOf(name);
      const rows = diff.hunks.reduce((sum, hunk) => sum + hunk.unifiedLineCount, 0);
      return hiddenAfter(diff) > 5 && rows >= 36 && rows <= 56;
    });
    const hydrated = hydratedOf(T);
    const patch = { };
    if (hydrate) patch.fileDiff = hydrated;
    if (annotate) {
      const diff = H.cv.getItem(T).fileDiff;
      const lines = [];
      for (const hunk of diff.hunks) for (let l = hunk.additionStart; l < hunk.additionStart + hunk.additionCount; l++) lines.push(l);
      patch.annotations = lines.map((l) => ({ side: 'additions', lineNumber: l, metadata: { key: 'card:' + l, text: 'card ' + l, height: 30 } }));
    }
    H.update(T, patch);
    H.cv.render(true);
    await H.settle();

    const api = { T, hunks: hydrated.hunks.length, hiddenAfter: hiddenAfter(hydrated) };
    api.step = async (top) => { H.root.scrollTop = top; await H.raf(3); };
    api.windowEnd = () => { const r = H.rec(T).instance.renderRange; return r.startingLine + r.totalLines; };
    api.audit = () => (H.heightAudit().find((a) => a.id === T) || { dH: null, dTop: null });
    /** What is drawn of the target, read from its shadow DOM. */
    api.drawn = () => {
      const host = H.host(T);
      if (!host) return null;
      const kids = [...host.shadowRoot.querySelector('[data-content]').children];
      let index = kids.length - 1;
      while (index >= 0 && !kids[index].hasAttribute('data-line')) index--;
      // Mounted with no row in its window (the item is at the pane's edge).
      if (index < 0) return null;
      const lastRow = kids[index];
      const after = kids.slice(index + 1);
      const rootRect = H.root.getBoundingClientRect();
      return {
        rows: kids.filter((el) => el.hasAttribute('data-line')).length,
        separators: kids.filter((el) => el.hasAttribute('data-separator')).length,
        lastRowLine: Number(lastRow.getAttribute('data-line')),
        lastRowType: lastRow.getAttribute('data-line-type'),
        separatorAfterLastRow: after.some((el) => el.hasAttribute('data-separator')),
        cardRowAfterLastRow: after.some((el) => el.hasAttribute('data-line-annotation')),
        // Positive: the last row ends this far above the bottom edge of the pane, so it is on screen.
        lastRowAboveViewportBottom: Math.round(rootRect.bottom - lastRow.getBoundingClientRect().bottom),
        lastRowBelowViewportTop: Math.round(lastRow.getBoundingClientRect().top - rootRect.top),
      };
    };
    api.cardHeight = (line) => Math.round(H.annEls.get('card:' + line).getBoundingClientRect().height);
    /** Step the pane by one code row at a time until pred() holds. Returns the steps taken, or -1. */
    api.walk = async (direction, pred, maxSteps = 120) => {
      const row = H.rec(T).instance.metrics.lineHeight;
      for (let steps = 0; steps <= maxSteps; steps++) {
        if (pred()) return steps;
        await api.step(H.root.scrollTop + direction * row);
      }
      return -1;
    };
    return api;
  };
`;

async function openRowWindow(harness) {
  const page = await harness.open();
  await page.addScriptTag({ content: SETUP });
  return page;
}

/**
 * Runs in the page. Walks the pane a code row at a time and records, at
 * every step, whether the window of the target's rows ended inside the file
 * and whether something that belongs to a drawn row is missing: the
 * separator after the file's last row (once that row is drawn), or the card
 * row of a line with a card that is followed by another drawn row.
 */
const WALK_LOOK = `
  window.walkAndLook = async (w, { up, down, cardLines = [] }) => {
    const { H } = window;
    const whole = w.drawn();
    const out = { cutInside: 0, steps: 0, lostSeparator: 0, lostCard: 0, unclean: 0 };
    const look = () => {
      const drawn = w.drawn();
      if (!drawn) return;
      out.steps++;
      if (drawn.rows < whole.rows) out.cutInside++;
      if (drawn.lastRowLine === whole.lastRowLine && whole.separatorAfterLastRow && !drawn.separatorAfterLastRow) out.lostSeparator++;
      for (const line of cardLines) {
        const row = H.findRow(w.T, line, 'additions');
        if (!row) continue;
        let next = row.nextElementSibling;
        let laterRow = next;
        while (laterRow && !laterRow.hasAttribute('data-line')) laterRow = laterRow.nextElementSibling;
        if (laterRow && !(next && next.hasAttribute('data-line-annotation'))) out.lostCard++;
      }
      if (!H.auditClean()) out.unclean++;
    };
    const row = H.rec(w.T).instance.metrics.lineHeight;
    const top = H.root.scrollTop;
    for (let i = 1; i <= up; i++) { await w.step(top - i * row); look(); }
    for (let i = up - 1; i >= -down; i--) { await w.step(top - i * row); look(); }
    await H.settle(300);
    look();
    return out;
  };
`;

test('F26 (fixed in 1.7): with the default row window, a window that shrinks inside a file and grows again keeps the separator after the file\'s last row', async ({ harness }) => {
  // On 1.6.4 the trim of a shrinking window removed the separator after the
  // row it ended at, growth did not draw it again, and the file below was
  // drawn 40 px too high until the file was drawn from scratch (fact F26).
  // From 1.7.0-beta.1 (the row renderer rewritten) nothing is lost. The walk
  // goes through the scroll position at which 1.6.4 dropped the separator
  // (the window ending exactly at the last row): a regression fails here.
  const page = await openRowWindow(harness);
  await page.addScriptTag({ content: WALK_LOOK });
  const result = await page.evaluate(async (layout) => {
    const { H } = window;
    const w = await window.rowWindow({ itemMetrics: { diffHeaderHeight: 40 }, layout, hydrate: true });
    H.cv.scrollTo({ type: 'item', id: w.T, align: 'start' });
    await H.settle();
    const whole = { ...w.drawn(), audit: w.audit() };
    const walk = await window.walkAndLook(w, { up: 60, down: 20 });
    H.cv.scrollTo({ type: 'item', id: w.T, align: 'start' });
    await H.settle();
    return { hiddenAfter: w.hiddenAfter, whole, walk, end: { ...w.drawn(), clean: H.auditClean() } };
  }, LAYOUT);

  // The fixture this test stands on.
  expect(result.hiddenAfter).toBeGreaterThan(5);
  expect(result.whole.separatorAfterLastRow).toBe(true);
  expect(result.whole.audit).toMatchObject({ dH: 0, dTop: 0 });
  // The window did end inside the file on the way.
  expect(result.walk.cutInside).toBeGreaterThan(2);
  // Nothing was lost at any step, and the layout was exact at every step.
  expect(result.walk).toMatchObject({ lostSeparator: 0, unclean: 0 });
  expect(result.end).toMatchObject({ rows: result.whole.rows, separators: result.whole.separators, separatorAfterLastRow: true, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('F26 (fixed in 1.7): with the default row window, the card of a line stays under it while the window shrinks and grows around it', async ({ harness }) => {
  // On 1.6.4 the card of the row a shrinking window ended at was removed with
  // the trim and not drawn again when the window grew; the row was measured
  // again without it, so the validator was silent and only the card was
  // missing (fact F26). The bridge redrew such a file (_restoreTrimmedCards,
  // deleted with the 1.7 upgrade): this test is what stands in for it.
  const page = await openRowWindow(harness);
  await page.addScriptTag({ content: WALK_LOOK });
  const result = await page.evaluate(async (layout) => {
    const { H } = window;
    // Patch-only, as a file is before its contents load: no separator after the last row.
    const w = await window.rowWindow({ itemMetrics: { diffHeaderHeight: 40 }, layout, hydrate: false, annotate: true });
    H.cv.scrollTo({ type: 'item', id: w.T, align: 'start' });
    await H.settle();
    // The cards of the lines drawn with the file's top at the top of the pane.
    const cardLines = [...H.annEls.keys()].filter((key) => key.startsWith('card:')).map((key) => Number(key.slice(5)))
      .filter((line) => !!H.findRow(w.T, line, 'additions'));
    const whole = { ...w.drawn(), cards: cardLines.map((line) => w.cardHeight(line)) };
    const walk = await window.walkAndLook(w, { up: 60, down: 20, cardLines });
    H.cv.scrollTo({ type: 'item', id: w.T, align: 'start' });
    await H.settle();
    return { whole, walk, end: { cards: cardLines.map((line) => w.cardHeight(line)), clean: H.auditClean() } };
  }, LAYOUT);

  expect(result.whole.cardRowAfterLastRow).toBe(true);
  expect(result.whole.cards.length).toBeGreaterThan(10);
  expect(result.whole.cards.every((height) => height === 30)).toBe(true);
  expect(result.walk.cutInside).toBeGreaterThan(2);
  expect(result.walk).toMatchObject({ lostCard: 0, unclean: 0 });
  expect(result.end.cards).toEqual(result.whole.cards);
  expect(result.end.clean).toBe(true);
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('F26: with an itemMetrics.hunkLineCount above its row count an item draws every row it shows, and the same scrolling drops nothing', async ({ harness }) => {
  // Depends on it: PierreBridge's item metrics (hunkLineCount
  // ROWS_PER_ITEM_WINDOW; any number above the item's rows does here). The
  // window is then the same at every scroll position: the item is drawn whole.
  const page = await openRowWindow(harness);
  const result = await page.evaluate(async ({ layout, BLOCK }) => {
    const { H } = window;
    const w = await window.rowWindow({ itemMetrics: { diffHeaderHeight: 40, hunkLineCount: BLOCK }, layout, hydrate: true, annotate: true });
    const out = { windowEnds: new Set(), unclean: 0, shapes: new Set() };
    H.cv.scrollTo({ type: 'item', id: w.T, align: 'start' });
    await H.settle();
    out.whole = { ...w.drawn(), audit: w.audit() };
    const cards = () => [...H.annEls.keys()].filter((key) => key.startsWith('card:')).map((key) => Math.round(H.annEls.get(key).getBoundingClientRect().height));
    out.cards = cards();
    const look = () => {
      const drawn = w.drawn();
      if (!drawn) return false;
      out.windowEnds.add(String(w.windowEnd()));
      out.shapes.add(`${drawn.rows}/${drawn.separators}/${drawn.separatorAfterLastRow}/${cards().join(',')}`);
      if (!H.auditClean()) out.unclean++;
      return false;
    };
    // The same walk as the defect's: up until the file is about to leave the pane at the bottom, and back down.
    const top = H.root.scrollTop;
    const row = H.rec(w.T).instance.metrics.lineHeight;
    for (let y = top; y >= top - 30 * row; y -= row) { await w.step(y); look(); }
    for (let y = top - 30 * row; y <= top + 20 * row; y += row) { await w.step(y); look(); }
    await H.settle(300);
    look();
    return { ...out, windowEnds: [...out.windowEnds], shapes: [...out.shapes] };
  }, { layout: LAYOUT, BLOCK });

  expect(result.whole.separatorAfterLastRow).toBe(true);
  expect(result.whole.audit).toMatchObject({ dH: 0, dTop: 0 });
  expect(result.cards.length).toBeGreaterThan(10);
  expect(result.cards.every((height) => height === 30)).toBe(true);
  // One window, one drawing, at every step.
  expect(result.windowEnds).toEqual([String(BLOCK)]);
  expect(result.shapes).toHaveLength(1);
  expect(result.unclean).toBe(0);
});

/**
 * Runs in the page. One added file of `rows` lines of plain text as the only
 * item, drawn by the viewer alone (no bridge), and what is drawn of it.
 */
const LONG_ITEM = `
  window.longItem = async ({ rows, itemMetrics, lineHeight }) => {
    const { H } = window;
    if (lineHeight) {
      // As public/css/pr.css sets them on the diff pane.
      document.getElementById('root').style.setProperty('--diffs-font-size', '12px');
      document.getElementById('root').style.setProperty('--diffs-line-height', lineHeight);
    }
    const lines = Array.from({ length: rows }, (_, i) => '+line ' + (i + 1));
    const patch = 'diff --git a/long.txt b/long.txt\\nnew file mode 100644\\n--- /dev/null\\n+++ b/long.txt\\n@@ -0,0 +1,' + rows + ' @@\\n' + lines.join('\\n') + '\\n';
    H.loadWorkload();
    H.items = [{ id: 'long.txt', type: 'diff', fileDiff: window.PierreDiffs.parsePatchFiles(patch).flatMap((p) => p.files)[0], annotations: [], version: 0 }];
    H.create({ ...H.APP_OPTIONS, itemMetrics: { diffHeaderHeight: 40, ...itemMetrics } }, H.APP_CALLBACKS);
    H.cv.setItems(H.items);
    await H.settle(300, 20000);
    const api = {};
    const rowsOf = () => [...H.host('long.txt').shadowRoot.querySelectorAll('[data-content] > [data-line]')];
    /** A drawn line's bottom edge, in the pane's scroll coordinates. */
    api.bottomOf = (line) => {
      const row = rowsOf().find((el) => Number(el.getAttribute('data-line')) === line);
      return row ? row.getBoundingClientRect().bottom - H.root.getBoundingClientRect().top + H.root.scrollTop : null;
    };
    api.drawn = () => {
      const all = rowsOf();
      const audit = H.heightAudit()[0];
      return { rows: all.length, first: Number(all[0].getAttribute('data-line')), last: Number(all[all.length - 1].getAttribute('data-line')), dH: audit.dH, dTop: audit.dTop };
    };
    api.at = async (scrollTop) => { H.root.scrollTop = scrollTop; await H.settle(400); return api.drawn(); };
    return api;
  };
`;

async function openLongItem(harness) {
  const page = await harness.open();
  await page.addScriptTag({ content: LONG_ITEM });
  return page;
}

for (const block of F30_BLOCKS) {
test(`F30 (fixed in 1.7): with a row window larger than the pane, the rows the pane shows are drawn where the layout has them on both sides of a block boundary (blocks of ${block})`, async ({ harness }) => {
  // On 1.6.4 the viewer drew the block the middle of the pane was in and the
  // one before it, so while the lower part of the pane was past a block
  // boundary those rows were not drawn and the drawn rows were held against
  // the pane's bottom edge (dTop over 150 px), until the middle crossed
  // (fact F30; the bridge asked the viewer a second time,
  // PierreBridge.coverPaneWithRowWindow, deleted with the 1.7 upgrade). From
  // 1.7.0-beta.5 the window starts at the block of the first row in view and
  // holds that block and the next. The positions are 1.6.4's.
  const page = await openLongItem(harness);
  const result = await page.evaluate(async (block) => {
    const { H } = window;
    const w = await window.longItem({ rows: block + 300, itemMetrics: { hunkLineCount: block } });
    const out = { paneHeight: H.root.clientHeight, top: w.drawn() };
    const boundary = w.bottomOf(block);
    out.before = await w.at(Math.round(boundary - out.paneHeight * 0.75));
    out.boundaryInPaneBefore = Math.round(w.bottomOf(block) - H.root.scrollTop);
    out.after = await w.at(Math.round(boundary - out.paneHeight * 0.25));
    out.boundaryInPaneAfter = Math.round(w.bottomOf(block) - H.root.scrollTop);
    out.again = await w.at(Math.round(boundary - out.paneHeight * 0.75));
    return out;
  }, block);

  expect(result.paneHeight).toBe(860);
  // A file of up to two blocks is drawn whole wherever the pane is.
  const whole = { rows: block + 300, first: 1, last: block + 300, dH: 0, dTop: 0 };
  expect(result.top).toMatchObject(whole);
  expect(result.before).toMatchObject(whole);
  // The block's last row is three quarters down the pane, where the layout has it.
  expect(result.boundaryInPaneBefore).toBe(645);
  expect(result.after).toMatchObject(whole);
  expect(result.boundaryInPaneAfter).toBe(215);
  expect(result.again).toMatchObject(whole);
  expect(harness.validatorErrors(page)).toEqual([]);
});
}

for (const block of F30_BLOCKS) {
test(`F30 (fixed in 1.7): the last rows of an item that ends a few rows after a block boundary, at the end of the pane, are drawn (blocks of ${block})`, async ({ harness }) => {
  // On 1.6.4 rows 5,001 to 5,006 of a file of 5,006 rows were never drawn
  // (blocks of 5,000): not at the end of the pane, not after a line target
  // among them (fact F30). Here the item is six rows longer than one block.
  const page = await openLongItem(harness);
  const result = await page.evaluate(async (block) => {
    const { H } = window;
    const rows = block + 6;
    const w = await window.longItem({ rows, itemMetrics: { hunkLineCount: block } });
    const out = { top: w.drawn() };
    out.atEnd = await w.at(H.root.scrollHeight);
    out.atEndScrollTop = H.root.scrollTop;
    out.maxScrollTop = H.root.scrollHeight - H.root.clientHeight;
    out.lastRowAboveBottom = Math.round(H.root.scrollTop + H.root.clientHeight - w.bottomOf(rows));
    H.cv.scrollTo({ type: 'line', id: 'long.txt', lineNumber: rows, side: 'additions', align: 'center', behavior: 'instant' });
    await H.settle(400);
    out.atLine = w.drawn();
    return out;
  }, block);
  const whole = { rows: block + 6, first: 1, last: block + 6, dH: 0, dTop: 0 };
  expect(result.top).toMatchObject(whole);
  expect(result.atEndScrollTop).toBe(result.maxScrollTop);
  expect(result.atEnd).toMatchObject(whole);
  // The last row is on screen, above the pane's bottom edge.
  expect(result.lastRowAboveBottom).toBeGreaterThanOrEqual(0);
  expect(result.atLine).toMatchObject(whole);
  expect(harness.validatorErrors(page)).toEqual([]);
});
}

test(`the row window of 1.7 with the bridge's hunkLineCount of ${BLOCK}: the block of the first row in view and the next, clamped to the item's end`, async ({ harness }) => {
  // Depends on it: the bridge's ROWS_PER_ITEM_WINDOW. Every row drawn is at
  // most two blocks (6,668 rows at 3,334, 116,000 px at the application's row
  // height) below the top of the pane and one block above it: within 2^18 px
  // (F31). On 1.6.4 the window was the block the middle of the pane was in
  // and the one before it (ledger F42).
  test.setTimeout(120000);
  const page = await openLongItem(harness);
  const result = await page.evaluate(async (B) => {
    const { H } = window;
    const w = await window.longItem({ rows: 20000, itemMetrics: { hunkLineCount: B } });
    const at = async (line, align = 'start') => {
      H.cv.scrollTo({ type: 'line', id: 'long.txt', lineNumber: line, side: 'additions', align, behavior: 'instant' });
      await H.settle(400);
      const d = w.drawn();
      return { first: d.first, last: d.last, dH: d.dH, dTop: d.dTop };
    };
    // The first row in view: just before the first block's end, a little
    // into the second block, a little into the third, and the item's end.
    return { top: w.drawn(), inFirst: await at(B - 10), inSecond: await at(B + 1000), inThird: await at(2 * B + 1000), end: await at(20000, 'end') };
  }, BLOCK);
  // Two blocks from the block of the first row in view; the start no later
  // than the block that leaves two blocks to the item's end.
  const lastStart = (Math.ceil(20000 / BLOCK) - 2) * BLOCK + 1;
  expect(result.top).toMatchObject({ rows: 2 * BLOCK, first: 1, last: 2 * BLOCK, dH: 0, dTop: 0 });
  expect(result.inFirst).toEqual({ first: 1, last: 2 * BLOCK, dH: 0, dTop: 0 });
  expect(result.inSecond).toEqual({ first: BLOCK + 1, last: 3 * BLOCK, dH: 0, dTop: 0 });
  expect(result.inThird).toEqual({ first: Math.min(2 * BLOCK + 1, lastStart), last: Math.min(4 * BLOCK, 20000), dH: 0, dTop: 0 });
  expect(result.end).toEqual({ first: lastStart, last: 20000, dH: 0, dTop: 0 });
  expect(harness.validatorErrors(page)).toEqual([]);
});

/**
 * Runs in the page. A modified file of `lines` lines whose diff, hydrated with
 * both contents, shows only the given ranges (each a hunk of context with its
 * first line changed), as the only item: the shape of a context file or of a
 * changed file whose contents are loaded. Its shown rows are fewer than its
 * lines.
 */
const PART_ITEM = `
  window.partItem = async ({ lines, shown, itemMetrics }) => {
    const { H } = window;
    const oldLines = Array.from({ length: lines }, (_, i) => 'line ' + (i + 1));
    const newLines = oldLines.slice();
    for (const [a] of shown) newLines[a - 1] = 'changed ' + a;
    const body = [];
    for (const [a, b] of shown) {
      body.push('@@ -' + a + ',' + (b - a + 1) + ' +' + a + ',' + (b - a + 1) + ' @@');
      for (let n = a; n <= b; n++) {
        if (n === a) { body.push('-' + oldLines[n - 1]); body.push('+' + newLines[n - 1]); } else body.push(' ' + newLines[n - 1]);
      }
    }
    const patch = 'diff --git a/part.txt b/part.txt\\n--- a/part.txt\\n+++ b/part.txt\\n' + body.join('\\n') + '\\n';
    const partial = window.PierreDiffs.parsePatchFiles(patch).flatMap((p) => p.files)[0];
    const contents = (list) => ({ name: 'part.txt', contents: list.join('\\n') + '\\n' });
    const fileDiff = window.VendorTestExtras.hydratePartialDiff('clone', partial, { oldFile: contents(oldLines), newFile: contents(newLines) });
    H.loadWorkload();
    H.items = [{ id: 'part.txt', type: 'diff', fileDiff, annotations: [], version: 0 }];
    H.create({ ...H.APP_OPTIONS, itemMetrics: { diffHeaderHeight: 40, ...itemMetrics } }, H.APP_CALLBACKS);
    H.cv.setItems(H.items);
    await H.settle(300, 20000);
    const rowsOf = () => [...H.host('part.txt').shadowRoot.querySelectorAll('[data-content] > [data-line]')];
    const api = { shownRows: fileDiff.hunks.reduce((sum, hunk) => sum + hunk.unifiedLineCount, 0), lineCount: fileDiff.additionLines.length };
    // The count the viewer's window is clamped by (a vendor internal, read for the record): every line of the
    // layout, collapsed ones included, with the deleted lines' rows.
    api.layoutLines = () => H.rec('part.txt').instance.getLayoutLineCount(H.rec('part.txt').instance.getLayoutDiff(), 'unified');
    api.drawn = () => {
      const all = rowsOf();
      const audit = H.heightAudit()[0];
      return { rows: all.length, first: Number(all[0].getAttribute('data-line')), last: Number(all[all.length - 1].getAttribute('data-line')), dH: audit.dH, dTop: audit.dTop };
    };
    api.atLine = async (line) => {
      H.cv.scrollTo({ type: 'line', id: 'part.txt', lineNumber: line, side: 'additions', align: 'start', behavior: 'instant' });
      await H.settle(400);
      return api.drawn();
    };
    return api;
  };
`;

// Fact F43 (ledger): what 1.7 draws of an item longer than two blocks, pinned
// at the bridge's block and at 5,000 (the block before 2026-11-29).
for (const block of [...new Set([BLOCK, 5000])]) {
  test(`F43 (a), blocks of ${block}: whole or in windows is decided by the item's lines, collapsed lines included, not by the rows it shows: more than two blocks of lines with fewer rows shown is windowed, and with the first row in view in the second block only the rows from that block on are drawn`, async ({ harness }) => {
    test.setTimeout(120000);
    // Shown: lines 1 to block + 600 (one row more for the changed first line's deletion), between one and two blocks of rows.
    const shown = [[1, block + 600]];
    const measure = async (lines) => {
      const page = await harness.open();
      await page.addScriptTag({ content: PART_ITEM });
      const result = await page.evaluate(async ({ lines, shown, block }) => {
        const w = await window.partItem({ lines, shown, itemMetrics: { hunkLineCount: block } });
        return { shownRows: w.shownRows, lineCount: w.lineCount, layoutLines: w.layoutLines(), top: w.drawn(), pastFirstBlock: await w.atLine(block + 550) };
      }, { lines, shown, block });
      expect(harness.validatorErrors(page)).toEqual([]);
      await page.close();
      return result;
    };
    // More than two blocks of lines.
    const long = await measure(3 * block + 1000);
    expect(long.shownRows).toBe(block + 601);
    expect(long.lineCount).toBe(3 * block + 1000);
    // The file's lines and the changed line's deleted row.
    expect(long.layoutLines).toBe(3 * block + 1001);
    // At its top every shown row is in the first two blocks: all drawn.
    expect(long.top).toMatchObject({ rows: block + 601, first: 1, last: block + 600, dH: 0, dTop: 0 });
    // The first row in view in the second block (row index `block`, line `block`): rows from there on only.
    expect(long.pastFirstBlock).toEqual({ rows: 601, first: block, last: block + 600, dH: 0, dTop: 0 });
    // The same rows shown, two blocks of layout lines (the file's lines and
    // the deleted row): whole wherever the pane is. One line more and it is
    // windowed as above.
    const short = await measure(2 * block - 1);
    expect(short.shownRows).toBe(block + 601);
    expect(short.layoutLines).toBe(2 * block);
    expect(short.pastFirstBlock).toEqual({ rows: block + 601, first: 1, last: block + 600, dH: 0, dTop: 0 });
  });

  test(`F43 (b), blocks of ${block}: at the end of an item of more than two blocks the window is its rows less (ceil(rows / block) - 2) blocks, between one block and a row and two blocks`, async ({ harness }) => {
    test.setTimeout(180000);
    const sizes = [...new Set([2 * block + 1, 2 * block + Math.floor(block / 2), 3 * block, 3 * block + 1, 10003])];
    const out = [];
    for (const rows of sizes) {
      const page = await openLongItem(harness);
      const atEnd = await page.evaluate(async ({ rows, block }) => {
        const { H } = window;
        const w = await window.longItem({ rows, itemMetrics: { hunkLineCount: block } });
        return w.at(H.root.scrollHeight);
      }, { rows, block });
      expect(harness.validatorErrors(page)).toEqual([]);
      await page.close();
      out.push({ rows, atEnd });
    }
    for (const { rows, atEnd } of out) {
      const expected = rows - (Math.ceil(rows / block) - 2) * block;
      expect(expected).toBeGreaterThanOrEqual(block + 1);
      expect(expected).toBeLessThanOrEqual(2 * block);
      expect(atEnd, `${rows} rows`).toEqual({ rows: expected, first: rows - expected + 1, last: rows, dH: 0, dTop: 0 });
    }
  });
}

test(`F31 (vendor defect): rows more than 2^18 px from the viewport are measured a 64th of a pixel off when a line is 17.4 px (12 px at 1.45), so an item of 16,000 rows drawn whole (or in blocks of 8,000) is not the height the viewer computes; drawn in the bridge's blocks of ${BLOCK} rows it is`, async ({ harness }) => {
  // Depends on it: the bridge's row window is ROWS_PER_ITEM_WINDOW rows and
  // not "every row", nor a block so large that two of them pass 2^18 px. The application's lines are 12 px
  // at a line height of 1.45 (--diffs-font-size and --diffs-line-height in
  // pr.css), 17.390625 px in the layout; 16,000 of them are 278,250 px.
  test.setTimeout(120000);
  const measure = async (hunkLineCount) => {
    const page = await openLongItem(harness);
    harness.allowErrors(page, VALIDATOR);
    const result = await page.evaluate(async (count) => {
      const { H } = window;
      const w = await window.longItem({ rows: 16000, itemMetrics: { hunkLineCount: count, lineHeight: 17.390625 }, lineHeight: '1.45' });
      const column = H.host('long.txt').shadowRoot.querySelector('[data-content]');
      const heights = {};
      let sum = 0;
      for (const row of column.querySelectorAll(':scope > [data-line]')) {
        const height = row.getBoundingClientRect().height;
        heights[height] = (heights[height] || 0) + 1;
        sum += height;
      }
      return { drawn: w.drawn(), heights, measuredShort: +(column.querySelectorAll(':scope > [data-line]').length * 17.390625 - sum).toFixed(3) };
    }, hunkLineCount);
    const reports = harness.validatorErrors(page);
    await page.close();
    return { ...result, reports: reports.length };
  };

  const whole = await measure(1e9);
  expect(whole.drawn).toMatchObject({ rows: 16000, first: 1, last: 16000 });
  // Every row is 17.390625 px in the DOM (17.4 px in 64ths). The ones past
  // 262,144 px are reported as 17.375 or 17.40625.
  expect(Object.keys(whole.heights).map(Number).sort()).toEqual([17.375, 17.390625, 17.40625]);
  expect(whole.heights[17.390625]).toBeGreaterThan(15000);
  expect(whole.measuredShort).not.toBe(0);
  // The item's DOM is that much taller (or shorter) than the height the viewer computed from the measurements.
  expect(Math.abs(whole.drawn.dH)).toBeGreaterThan(1);
  expect(whole.reports).toBeGreaterThan(0);

  // A block of 8,000: two blocks are the whole item, drawn at its top; the
  // same defect.
  const large = await measure(8000);
  expect(large.drawn).toMatchObject({ rows: 16000, first: 1, last: 16000 });
  expect(Object.keys(large.heights).map(Number).sort()).toEqual([17.375, 17.390625, 17.40625]);
  expect(large.reports).toBeGreaterThan(0);

  // With the bridge's blocks (1.7: the block of the first row in view and
  // the next, two blocks at the top) every drawn row is within 2^18 px of
  // the viewport, and the item is exact.
  expect(2 * BLOCK * 17.390625).toBeLessThan(2 ** 18);
  const windowed = await measure(BLOCK);
  expect(windowed.drawn).toMatchObject({ rows: 2 * BLOCK, first: 1, last: 2 * BLOCK, dH: 0, dTop: 0 });
  expect(Object.keys(windowed.heights).map(Number)).toEqual([17.390625]);
  expect(windowed.reports).toBe(0);
});
