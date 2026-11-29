// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: navigation while the page hides the pane (ledger F38).
 *
 * The application hides the viewer's root (`#diff-container[hidden]`) while
 * a PR refresh is in flight and behind its error panels
 * (`PRManager._setDiffStatus(..., { hideScroller: true })`), and shows it
 * again in the task of the next renderAll. From @pierre/diffs 1.7
 * `CodeView.requestScroll` drops a scroll target while the root measures
 * 0 x 0 and logs a console.error (production bundle too). The bridge holds
 * the latest navigation and sends it when the root has a box again
 * (PierreBridge._scrollTo, _sendHeldScroll). The viewer keeps the reader's
 * place when the root is shown and the list written in the same task (what
 * renderDiff does; the second test). A list written while the root is still
 * hidden does not keep it (pre-existing: ledger section 15 row 23). Every
 * console.error fails a test of this suite, so "nothing logged" is asserted
 * by the harness.
 */

import { test, expect, openBridge } from './bridge-test.js';

const SETUP = `
  window.hiddenPane = async () => {
    const { H, BH } = window;
    const { roles } = H.workload;
    const names = H.workload.modifiedPaths.filter((n) => n !== roles.hugeModified && n !== roles.large).slice(0, 30);
    const entries = names.map((n) => BH.diffEntry(n));
    await BH.up({ entries, quietMs: 300 });
    BH.bridge.scrollToItem(names[14]);
    await H.settle(250);
    H.root.scrollTop += 137;
    await H.settle(400);
    const firstLine = () => {
      const id = H.firstVisibleItem();
      if (!id) return null;
      const rows = [...(H.host(id)?.shadowRoot.querySelectorAll('[data-content] > [data-line]') || [])];
      const row = rows.find((r) => H.viewportTopOf(r) >= 40);
      return row ? { id, line: Number(row.getAttribute('data-line')), top: Math.round(H.viewportTopOf(row)) } : { id, line: null };
    };
    const hide = async () => { H.root.style.display = 'none'; await H.raf(3); await new Promise((r) => setTimeout(r, 200)); };
    const lineTop = (id, line) => {
      const row = H.findRow(id, line, 'additions');
      return row ? Math.round(H.viewportTopOf(row)) : null;
    };
    return { names, entries, firstLine, hide, lineTop };
  };
`;

async function open(harness) {
  const page = await openBridge(harness);
  await page.addScriptTag({ content: SETUP });
  return page;
}

test('a navigation asked for while the pane is hidden lands when the pane is shown again', async ({ harness }) => {
  test.setTimeout(120000);
  const page = await open(harness);
  const result = await page.evaluate(async () => {
    const { H, BH } = window;
    const p = await window.hiddenPane();
    const b = BH.bridge;
    const target = p.names[22];
    const line = b.files.get(target).metadata.hunks[0].additionStart;
    await p.hide();
    const asked = b.scrollToLine(target, line, 'RIGHT', { align: 'start', behavior: 'instant', flash: false });
    const whileHidden = { scrollTop: H.root.scrollTop, held: !!b._heldScroll };
    H.root.style.display = '';
    await H.settle(400, 15000);
    return { asked, whileHidden, target, line, top: p.lineTop(target, line), first: p.firstLine(), held: !!b._heldScroll, sound: BH.sound() };
  });
  expect(result.asked).toBe(true);
  expect(result.whileHidden).toEqual({ scrollTop: 0, held: true });
  // The line is at the top of the pane, under the file's pinned header (40 px in the harness).
  expect(result.first).toMatchObject({ id: result.target, line: result.line });
  expect(result.top).toBeGreaterThanOrEqual(40);
  expect(result.top).toBeLessThanOrEqual(42);
  expect(result.held).toBe(false);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('a refresh with no navigation (the pane hidden, then shown and the list written in one task) keeps the reader\'s place', async ({ harness }) => {
  test.setTimeout(120000);
  const page = await open(harness);
  const result = await page.evaluate(async () => {
    const { H, BH } = window;
    const p = await window.hiddenPane();
    const before = p.firstLine();
    await p.hide();
    // PRManager.renderDiff: the pane is shown, then the new list is written.
    H.root.style.display = '';
    BH.renderAll(p.entries, { keyPrefix: 'rev2' });
    const sameTask = p.firstLine();
    await H.settle(400, 15000);
    return { before, sameTask, after: p.firstLine(), sound: BH.sound() };
  });
  expect(result.before.line).not.toBeNull();
  expect(result.sameTask).toEqual(result.before);
  expect(result.after).toEqual(result.before);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});

test('a navigation asked for during a refresh lands after the refresh has written its list', async ({ harness }) => {
  test.setTimeout(120000);
  const page = await open(harness);
  const result = await page.evaluate(async () => {
    const { H, BH } = window;
    const p = await window.hiddenPane();
    const b = BH.bridge;
    const target = p.names[5];
    const line = b.files.get(target).metadata.hunks[0].additionStart;
    await p.hide();
    // A click in the sidebar while "Refreshing pull request..." shows.
    b.scrollToLine(target, line, 'RIGHT', { align: 'start', behavior: 'instant', flash: false });
    H.root.style.display = '';
    BH.renderAll(p.entries, { keyPrefix: 'rev2' });
    await H.settle(400, 15000);
    return { target, line, first: p.firstLine(), top: p.lineTop(target, line), sound: BH.sound() };
  });
  expect(result.first).toMatchObject({ id: result.target, line: result.line });
  expect(result.top).toBeGreaterThanOrEqual(40);
  expect(result.top).toBeLessThanOrEqual(42);
  expect(result.sound).toEqual({ orphans: 0, clean: true });
  expect(harness.validatorErrors(page)).toEqual([]);
});
