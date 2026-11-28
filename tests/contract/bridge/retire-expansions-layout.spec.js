// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Bridge-in-browser: what the pane shows through a reveal in a file the
 * reader expanded by hand, at the moment the viewer's expansion map is
 * emptied (PierreBridge._clearExpansionMap, hazards H120 and H146).
 *
 * The map is keyed by hunk index of the diff it was made on. Emptying it
 * leaves the item's cached measurements (wrapped lines, card heights) on the
 * row indexes of the old diff; the instance's `setMetrics(itemMetrics, true)`
 * drops them (1.6.4: `resetLayoutCache`). Without that call the new diff is
 * drawn with a layout that agrees with its DOM (the validator and the audit
 * are silent), but everything above the change moves: measured on 1.7.2, a
 * line above the expanded gap 800 px up the pane. Both ways the map is
 * emptied before the new diff is drawn are covered: in the renderer's
 * callback when the highlight result is staged (a coloured file), and before
 * the publish (an uncoloured file, drawn at once).
 */

import { test, expect, openBridge, clickExpandControl } from './bridge-test.js';

const CONTEXT = 'src/mod01/shared-helpers.js';

for (const plain of [false, true]) {
  test(`a reveal below a gap the reader expanded in ${plain ? 'an uncoloured' : 'a coloured'} context file moves nothing above the change: a line above it stays where it is, the reader's line moves by what was inserted`, async ({ harness }) => {
    test.setTimeout(120000);
    const page = await openBridge(harness);
    await page.evaluate(async ({ CONTEXT, plain }) => {
      const { H, BH } = window;
      const { roles } = H.workload;
      // Every 7th line wraps: measured heights differ from the estimate.
      let contents = Array.from({ length: 400 }, (_, i) => `const value${i + 1} = compute(${i + 1}); // line ${i + 1}${(i + 1) % 7 === 0 ? ` ${'wrap '.repeat(90)}` : ''}`).join('\n') + '\n';
      if (plain) contents = contents.replace('// line 3\n', '// line 3\u0000\n');
      const others = H.workload.modifiedPaths.filter((n) => n !== roles.hugeModified && n !== roles.large && n !== roles.small && n !== roles.medium).slice(0, 10);
      await BH.up({ entries: [BH.diffEntry(roles.small), BH.contextEntry(CONTEXT, { contents, ranges: [{ startLine: 100, endLine: 120 }, { startLine: 300, endLine: 330 }] }), BH.diffEntry(roles.medium), ...others.map((n) => BH.diffEntry(n))], quietMs: 300 });
      BH.bridge.scrollToItem(CONTEXT);
      await H.settle(200);
      if (!plain) await H.until(() => (H.shape(CONTEXT)?.tokens ?? 0) > 0, 30000);
      await H.settle(200);
    }, { CONTEXT, plain });
    // Gap 1 (121-299): its upper control reveals 121-140, by a real click.
    const step = await clickExpandControl(page, CONTEXT, 1, 'up');
    expect(step && step.visible, JSON.stringify(step)).toBe(true);

    const result = await page.evaluate(async ({ CONTEXT, plain }) => {
      const { H, BH } = window;
      const b = BH.bridge;
      for (const n of [105, 130, 305, 320]) b.addAnnotation(CONTEXT, { id: `k${n}`, lineNumber: n, side: 'RIGHT', type: 'card', data: { text: `card ${n}`, height: 60 } });
      await H.settle(300);
      b.scrollToLine(CONTEXT, 305, 'RIGHT', { align: 'start', behavior: 'instant' });
      await H.settle(300);
      const top = (line) => {
        const row = H.host(CONTEXT)?.shadowRoot.querySelector(`[data-content] > [data-line="${line}"]`);
        return row ? H.viewportTopOf(row) : null;
      };
      const map = b.files.get(CONTEXT)._instance.hunksRenderer.expandedHunks;
      const before = { above: top(120), reader: top(312), map: map.size };
      b.addContextRanges(CONTEXT, [{ startLine: 200, endLine: 205 }]);
      const displayedAtOnce = b.isDiffDisplayed(CONTEXT);
      const frames = [];
      for (let frame = 0; frame < 600 && (frames.length < 30 || !b.isDiffDisplayed(CONTEXT)); frame++) {
        await H.raf(1);
        frames.push({ above: top(120), reader: top(312) });
      }
      await BH.displayed(CONTEXT);
      await H.settle(300);
      const after = { above: top(120), reader: top(312), map: map.size };
      // What the reveal inserted between the two lines: rows 200-205 and a separator.
      const inserted = (after.reader - after.above) - (before.reader - before.above);
      return { plain, displayedAtOnce, before, after, inserted, frames, sound: BH.sound() };
    }, { CONTEXT, plain });

    expect(result.before.map).toBe(1);
    expect(result.after.map).toBe(0);
    expect(result.displayedAtOnce).toBe(plain);
    expect(result.before.above).not.toBeNull();
    expect(result.inserted).toBeGreaterThan(100);
    // A line above the change never moves, in any frame.
    for (const frame of result.frames) {
      if (frame.above !== null) expect(Math.abs(frame.above - result.before.above), JSON.stringify(frame)).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(result.after.above - result.before.above)).toBeLessThanOrEqual(1);
    // The reader's line moves down by what was inserted above it, no more.
    expect(Math.abs(result.after.reader - result.before.reader - result.inserted)).toBeLessThanOrEqual(1);
    expect(result.sound).toEqual({ orphans: 0, clean: true });
    expect(harness.validatorErrors(page)).toEqual([]);
  });
}
