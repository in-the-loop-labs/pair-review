// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0

/**
 * A line selection never holds a line the diff does not show. Whatever the
 * gesture, the range is cut back to the run of shown lines that contains
 * the line where it started: nothing beyond the nearest hidden lines in the
 * direction of the drag. "Shown" is data (the hunks the bridge published
 * and the lines drawn outside them, PierreBridge._expandedRanges), the
 * question isLineInDiff and getCodeFromLines answer, so every consumer of
 * the selection sees the same range: the viewer's highlight (corrected with
 * setSelectedLines), the page's selection callbacks, and getLineSelection,
 * which the gutter's buttons read for the range of a comment or a chat.
 *
 * The bridge is the production one over the recording stand-in of the
 * viewer (tests/utils/pierre-bridge-harness.js), with the vendor's own
 * parsers. The stand-in never calls a callback, so the gestures are sent as
 * the viewer sends them (`selectionGesture` of the harness: the callbacks
 * and ranges of @pierre/diffs 1.6.4's InteractionManager, each after the
 * viewer's own wrapper made the range its selection). That the real viewer
 * draws the corrected range is a question for the browser (the hand-off of
 * this change lists it).
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const {
  loadCodeViewBridge, changedFileFixture, numberedLines, selectionGesture, viewerSelectionCallback,
} = require('../utils/pierre-bridge-harness.js');

let vendor;
beforeAll(async () => {
  vendor = await import('@pierre/diffs');
});

let env;
let bridge;
let page;
// Patch only: new lines 117-123 and 247-253, old 117-123 and 247-252; the
// lines between are hidden behind a separator.
const A = changedFileFixture('src/a.js');

beforeEach(() => {
  env = loadCodeViewBridge(vendor);
  page = { onLineSelect: vi.fn(), onLineSelectionEnd: vi.fn() };
  bridge = new env.PierreBridge({
    root: document.getElementById('root'),
    theme: 'light',
    useWorkerPool: false,
    itemMetrics: { diffHeaderHeight: 45, lineHeight: 17 },
    ...page,
  });
});

afterEach(() => {
  bridge?.destroy();
  bridge = null;
  env.restore();
  vi.restoreAllMocks();
});

const viewer = () => env.RecordingViewer.instances[env.RecordingViewer.instances.length - 1];
const diffEntry = (fixture) => ({ id: fixture.name, kind: 'diff', patch: fixture.patch, status: 'modified' });
const contextEntry = (id, ranges) => ({ id, kind: 'context', contents: `${numberedLines(60).join('\n')}\n`, contentsSeq: 1, ranges });
const render = (...entries) => bridge.renderAll(entries, { keyPrefix: 'unit' });
/** The selections the bridge sent the viewer. */
const sent = () => viewer().calls.filter((call) => call.name === 'setSelectedLines').map((call) => call.args[0]);

/** A gesture on the line numbers of one item, as the viewer reports it (see the harness). */
const gesture = (id, points, options) => selectionGesture(viewer(), id, points, options);
const viewerCallback = (key, id, range) => viewerSelectionCallback(viewer(), key, id, range);

/** The viewer mounts a file: its instance, with the record of what the reader expanded by hand. */
function mount(id, expandedHunks = new Map()) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const instance = { hunksRenderer: { expandedHunks }, getRenderedDiff: () => bridge.files.get(id).metadata };
  bridge.codeView.options.onPostRender(host, instance, 'mount', { item: { id }, element: host, instance });
  return instance;
}

describe('a drag on the line numbers is cut back at the hidden lines', () => {
  it('while the pointer is held past the separator, the viewer holds the cut range row by row (what its highlight draws)', () => {
    render(diffEntry(A));
    const to = (end) => ({ start: 121, end, side: 'additions' });
    viewerCallback('onLineSelectionStart', A.name, to(121));
    for (const end of [122, 123, 247, 248, 250, 248]) {
      viewerCallback('onLineSelectionChange', A.name, to(end));
      expect(viewer().selection, `row ${end}`).toEqual({ id: A.name, range: to(Math.min(end, 123)) });
    }
    // Back above the separator: the range follows the pointer again.
    viewerCallback('onLineSelectionChange', A.name, to(122));
    expect(viewer().selection.range).toEqual(to(122));
    // Nothing of the page runs before the release.
    expect(page.onLineSelect).not.toHaveBeenCalled();
    expect(page.onLineSelectionEnd).not.toHaveBeenCalled();
  });

  it('down across the separator: the selection ends at the last line above it, for every consumer', () => {
    render(diffEntry(A));
    const held = gesture(A.name, [121, 122, 123, 247, 248, 250]);

    const cut = { start: 121, end: 123, side: 'additions' };
    expect(held).toEqual(cut);
    expect(viewer().selection).toEqual({ id: A.name, range: cut });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'RIGHT' });
    // The highlight was corrected at each row past the separator, never left wider.
    expect(sent().length).toBeGreaterThan(0);
    for (const selection of sent()) expect(selection).toEqual({ id: A.name, range: cut });
    expect(page.onLineSelectionEnd).toHaveBeenCalledWith(A.name, cut);
    expect(page.onLineSelect).toHaveBeenCalledWith(A.name, cut);
  });

  it('up across the separator: the selection ends at the first line below it', () => {
    render(diffEntry(A));
    gesture(A.name, [250, 249, 248, 247, 123, 122, 121]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 247, end: 250, side: 'RIGHT' });
    expect(page.onLineSelectionEnd).toHaveBeenCalledWith(A.name, { start: 250, end: 247, side: 'additions' });
  });

  it('from the line above the separator to the line below it: the one line it started on', () => {
    render(diffEntry(A));
    gesture(A.name, [123, 247]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 123, end: 123, side: 'RIGHT' });
    gesture(A.name, [247, 123]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 247, end: 247, side: 'RIGHT' });
  });

  it('inside one hunk nothing is cut and the bridge corrects nothing', () => {
    render(diffEntry(A));
    gesture(A.name, [118, 119, 120, 121]);
    expect(sent()).toEqual([]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 118, end: 121, side: 'RIGHT' });
    expect(page.onLineSelectionEnd).toHaveBeenCalledWith(A.name, { start: 118, end: 121, side: 'additions' });
  });

  it('into lines the reader expanded by hand: allowed up to the last expanded line, cut after it', () => {
    render(diffEntry(A));
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    // With the contents: hunks 116-124 and 246-254. Three lines revealed below the first.
    mount(A.name, new Map([[1, { fromStart: 3, fromEnd: 0 }]]));
    expect(bridge.isLineInDiff(A.name, 127, 'RIGHT')).toBe(true);
    expect(bridge.isLineInDiff(A.name, 128, 'RIGHT')).toBe(false);

    gesture(A.name, [121, 124, 125, 126, 127]);
    expect(sent()).toEqual([]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 127, side: 'RIGHT' });
    gesture(A.name, [121, 127, 246, 250]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 127, side: 'RIGHT' });
  });

  it('a gap the viewer paints in full is no boundary', () => {
    render(diffEntry(A));
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    // A reveal up to 241: the four lines 242-245 before the second hunk are painted in full.
    bridge.addContextRanges(A.name, [{ startLine: 125, endLine: 241 }]);
    expect(bridge.isLineInDiff(A.name, 243, 'RIGHT')).toBe(true);
    gesture(A.name, [121, 241, 243, 246, 250]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 250, side: 'RIGHT' });
  });

  it('in the left column of a split layout the old numbers decide', () => {
    bridge.setDiffStyle('split');
    render(diffEntry(A));
    gesture(A.name, [[121, 'deletions'], [123, 'deletions'], [247, 'deletions'], [250, 'deletions']]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'LEFT' });
  });

  it('split layout: a drag that starts in one column and ends in the other is cut in the column it ends in, and named in the one it started in', () => {
    bridge.setDiffStyle('split');
    render(diffEntry(A));
    // Across the separator: cut at the first hunk's last line of the right
    // column (new 123), the row of the left column's 123.
    gesture(A.name, [[121, 'deletions'], [122, 'additions'], [247, 'additions'], [250, 'additions']]);
    expect(viewer().selection.range).toEqual({ start: 121, end: 123, side: 'deletions' });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'LEFT' });
    // Inside one hunk, to the added line 250, which has no line of the left
    // column beside it: the right column has a line on both rows, and names
    // them (H188).
    gesture(A.name, [[249, 'deletions'], [250, 'additions']]);
    expect(viewer().selection.range).toEqual({ start: 249, end: 250, side: 'additions' });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 249, end: 250, side: 'RIGHT' });
  });

  it('split layout, across columns whose numbers differ: the end is cut at its own column\'s boundary of the same run', () => {
    bridge.setDiffStyle('split');
    // Three lines added in the first hunk: old 10-14 and 50-54 are new 10-17 and 53-57.
    const patch = [
      'diff --git a/src/o.js b/src/o.js', '--- a/src/o.js', '+++ b/src/o.js',
      '@@ -10,5 +10,8 @@', ' line 10', ' line 11', '+added a', '+added b', '+added c', ' line 12', ' line 13', ' line 14',
      '@@ -50,5 +53,5 @@', ' line 50', ' line 51', '-line 52', '+changed 52', ' line 53', ' line 54',
      '',
    ].join('\n');
    render({ id: 'src/o.js', kind: 'diff', patch, status: 'modified' });
    // Down, from the old column to the new: the first run ends at new 17,
    // the row of old 14.
    gesture('src/o.js', [[12, 'deletions'], [16, 'additions'], [17, 'additions'], [55, 'additions']]);
    expect(viewer().selection.range).toEqual({ start: 12, end: 14, side: 'deletions' });
    // Up, from the new column to the old: the second run begins at old 50,
    // an unchanged line, named in the start's numbers (new 53): left as old
    // 50 under the start's side it would name new 50, a hidden line.
    gesture('src/o.js', [[55, 'additions'], [50, 'deletions'], [12, 'deletions']]);
    expect(viewer().selection.range).toEqual({ start: 55, end: 53, side: 'additions' });
    expect(bridge.getLineSelection('src/o.js')).toEqual({ start: 53, end: 55, side: 'RIGHT' });
  });

  describe('a cut end is a row the viewer can place the gutter\'s buttons on, in the start\'s numbers', () => {
    // Old 10-14 and 50-54 are new 10-16 and 52-56: old 12 is replaced by
    // three lines (new 12-14), old 52 by one (new 54).
    const D = 'src/d.js';
    const dPatch = [
      `diff --git a/${D} b/${D}`, `--- a/${D}`, `+++ b/${D}`,
      '@@ -10,5 +10,7 @@', ' line 10', ' line 11', '-line 12', '+new a', '+new b', '+new c', ' line 13', ' line 14',
      '@@ -50,5 +52,5 @@', ' line 50', ' line 51', '-line 52', '+changed 52', ' line 53', ' line 54',
      '',
    ].join('\n');
    const renderD = () => render({ id: D, kind: 'diff', patch: dPatch, status: 'modified' });
    const range = () => viewer().selection.range;

    it('unified: a drag down to a deleted row past the separator ends on the last row above it, an additions row', () => {
      renderD();
      // From an added or unchanged row: the range is on the additions side alone.
      gesture(D, [[13, 'additions'], [16, 'additions'], [52, 'deletions']]);
      expect(range()).toEqual({ start: 13, end: 16, side: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 13, end: 16, side: 'RIGHT' });
      // From a deleted row: the end is the additions row of old 14 (new 16),
      // as the viewer reports a release on it.
      gesture(D, [[12, 'deletions'], [52, 'deletions']]);
      expect(range()).toEqual({ start: 12, end: 16, side: 'deletions', endSide: 'additions' });
      // A shift-click on the deleted row past the separator.
      gesture(D, [[52, 'deletions']], { extendFrom: { start: 13, end: 14, side: 'additions' } });
      expect(range()).toEqual({ start: 13, end: 16, side: 'additions' });
    });

    it('unified: a drag up past the separator ends on its first row below, named on the start\'s side', () => {
      renderD();
      gesture(D, [[55, 'additions'], [53, 'additions'], [12, 'deletions']]);
      expect(range()).toEqual({ start: 55, end: 52, side: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 52, end: 55, side: 'RIGHT' });
      // From the deleted row 52: the top row old 50 (new 52) is named in the
      // old numbers, whichever row the pointer is let go on; the viewer holds
      // it as the row unified layout draws, new 52 (the bottom row, where the
      // buttons go, is the deleted row).
      gesture(D, [[52, 'deletions'], [52, 'additions'], [12, 'additions']]);
      expect(range()).toEqual({ start: 52, end: 52, side: 'deletions', endSide: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 50, end: 52, side: 'LEFT' });
      gesture(D, [[52, 'deletions'], [12, 'deletions']]);
      expect(range()).toEqual({ start: 52, end: 52, side: 'deletions', endSide: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 50, end: 52, side: 'LEFT' });
    });

    it('split: the end is the boundary row of the column the drag started in', () => {
      bridge.setDiffStyle('split');
      renderD();
      gesture(D, [[12, 'deletions'], [52, 'deletions']]);
      expect(range()).toEqual({ start: 12, end: 14, side: 'deletions' });
      gesture(D, [[13, 'additions'], [52, 'deletions']]);
      expect(range()).toEqual({ start: 13, end: 16, side: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 13, end: 16, side: 'RIGHT' });
      gesture(D, [[12, 'deletions'], [55, 'additions']]);
      expect(range()).toEqual({ start: 12, end: 14, side: 'deletions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 12, end: 14, side: 'LEFT' });
    });

    it('_lineRow: the other side\'s number of an unchanged line, null for a changed one', () => {
      renderD();
      const metadata = bridge.files.get(D).metadata;
      const twin = (line, side) => env.PierreBridge._lineRow(metadata, line, side).twin;
      // Before, inside, between and after the hunks.
      expect([5, 10, 11, 13, 14, 30, 50, 51, 53, 54, 90].map((line) => twin(line, 'deletions')))
        .toEqual([5, 10, 11, 15, 16, 32, 52, 53, 55, 56, 92]);
      expect([5, 15, 16, 32, 52, 55, 92].map((line) => twin(line, 'additions'))).toEqual([5, 13, 14, 30, 50, 53, 90]);
      expect(twin(12, 'deletions')).toBeNull();
      expect(twin(52, 'deletions')).toBeNull();
      expect([12, 13, 14, 54].map((line) => twin(line, 'additions'))).toEqual([null, null, null, null]);
    });
  });

  describe('a range whose ends are on two sides is named in one side\'s numbers, the rows it highlights (H188)', () => {
    // Three lines added after old 11; old 60 changed. Old 8-14 and 57-63 are
    // new 8-17 and 60-66: old 57-59 are new 60-62, the deleted old 60 sits
    // beside the added new 63, old 61-63 are new 64-66.
    const S = 'src/s.js';
    const sPatch = [
      `diff --git a/${S} b/${S}`, `--- a/${S}`, `+++ b/${S}`,
      '@@ -8,7 +8,10 @@', ' s8', ' s9', ' s10', ' s11', '+added 1', '+added 2', '+added 3', ' s12', ' s13', ' s14',
      '@@ -57,7 +60,7 @@', ' s57', ' s58', ' s59', '-s60', '+s60 * 2', ' s61', ' s62', ' s63',
      '',
    ].join('\n');
    const renderS = () => render({ id: S, kind: 'diff', patch: sPatch, status: 'modified' });
    const range = () => viewer().selection.range;

    it('split layout, inside one hunk, every direction: the end in the numbers of the column the drag started in', () => {
      bridge.setDiffStyle('split');
      renderS();
      // Right column up into the left: old 58 is the row of new 61.
      gesture(S, [[65, 'additions'], [62, 'deletions'], [58, 'deletions']]);
      expect(range()).toEqual({ start: 65, end: 61, side: 'additions' });
      expect(bridge.getLineSelection(S)).toEqual({ start: 61, end: 65, side: 'RIGHT' });
      // Right column down into the left: old 62 is the row of new 65.
      gesture(S, [[61, 'additions'], [62, 'deletions']]);
      expect(range()).toEqual({ start: 61, end: 65, side: 'additions' });
      // Left column up into the right: new 60 is the row of old 57.
      gesture(S, [[62, 'deletions'], [60, 'additions']]);
      expect(range()).toEqual({ start: 62, end: 57, side: 'deletions' });
      expect(bridge.getLineSelection(S)).toEqual({ start: 57, end: 62, side: 'LEFT' });
      // Left column down into the right: new 65 is the row of old 62.
      gesture(S, [[57, 'deletions'], [65, 'additions']]);
      expect(range()).toEqual({ start: 57, end: 62, side: 'deletions' });
      // To a changed row: the line beside it in the start's column.
      gesture(S, [[65, 'additions'], [60, 'deletions']]);
      expect(range()).toEqual({ start: 65, end: 63, side: 'additions' });
      gesture(S, [[62, 'deletions'], [63, 'additions']]);
      expect(range()).toEqual({ start: 62, end: 60, side: 'deletions' });
      // Every correction told nobody: the page hears the release only.
      expect(page.onLineSelectionEnd).toHaveBeenLastCalledWith(S, { start: 62, end: 60, side: 'deletions' });
    });

    it('split layout, a row with an empty cell of the start\'s column: named in the other column, and two-sided only when neither has a line on both end rows', () => {
      bridge.setDiffStyle('split');
      // Rows: L10|R10, L11|R11, L12|-, L13|R12, L14|R13, -|R14, L15|R15
      // (old 11-12 replaced by new 11, old 14 by new 13-14).
      const X = 'src/x.js';
      render({
        id: X, kind: 'diff', status: 'modified', patch: [
          `diff --git a/${X} b/${X}`, `--- a/${X}`, `+++ b/${X}`,
          '@@ -10,6 +10,6 @@', ' line 10', '-line 11', '-line 12', '+new 11', ' line 13', '-line 14', '+new 13', '+new 14', ' line 15', '',
        ].join('\n'),
      });
      // Down from L10 to R14: the left column has no line on R14's row; the right one names R10-R14.
      gesture(X, [[10, 'deletions'], [14, 'additions']]);
      expect(range()).toEqual({ start: 10, end: 14, side: 'additions' });
      expect(bridge.getLineSelection(X)).toEqual({ start: 10, end: 14, side: 'RIGHT' });
      // Up from R14 to L10: the same rows, the same name.
      gesture(X, [[14, 'additions'], [10, 'deletions']]);
      expect(bridge.getLineSelection(X)).toEqual({ start: 10, end: 14, side: 'RIGHT' });
      // From L12 (an empty right cell) down to R14 (an empty left cell):
      // neither column has a line on both rows.
      viewer().calls.length = 0;
      gesture(X, [[12, 'deletions'], [14, 'additions']]);
      expect(sent()).toEqual([]);
      expect(range()).toEqual({ start: 12, end: 14, side: 'deletions', endSide: 'additions' });
      expect(bridge.getLineSelection(X)).toEqual({ start: 12, end: 14, side: 'LEFT', endSide: 'RIGHT' });
    });

    it('unified layout: named on the side that has a line on the first and the last row, whichever end the drag started from', () => {
      renderS();
      // Up from the deleted old 60 to new 60 (old 57): LEFT 57-60; the viewer
      // holds the top end as the row unified layout draws (new 60).
      gesture(S, [[60, 'deletions'], [61, 'additions'], [60, 'additions']]);
      expect(range()).toEqual({ start: 60, end: 60, side: 'deletions', endSide: 'additions' });
      expect(bridge.getLineSelection(S)).toEqual({ start: 57, end: 60, side: 'LEFT' });
      // The other way: the same rows, the same name.
      gesture(S, [[60, 'additions'], [60, 'deletions']]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 57, end: 60, side: 'LEFT' });
      // Up from new 66 (old 63) to the deleted old 60: the right side has no
      // line on the deleted row, the left side names old 60-63 (before,
      // "Lines 60-66" on the right, new 60-62 not highlighted). The buttons
      // sit on new 66, the row of old 63.
      viewer().calls.length = 0;
      gesture(S, [[66, 'additions'], [63, 'additions'], [60, 'deletions']]);
      expect(sent()).toEqual([]);
      const left = { start: 60, end: 63, side: 'LEFT', buttonRow: { lineNumber: 66, side: 'RIGHT' } };
      expect(bridge.getLineSelection(S)).toEqual(left);
      gesture(S, [[60, 'deletions'], [66, 'additions']]);
      expect(bridge.getLineSelection(S)).toEqual(left);
      // New 61 (old 58) down to the deleted old 60, and back.
      gesture(S, [[61, 'additions'], [60, 'deletions']]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 58, end: 60, side: 'LEFT' });
      gesture(S, [[60, 'deletions'], [61, 'additions']]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 58, end: 60, side: 'LEFT' });
      // The deleted old 60 down to the added new 63, its own change: no side
      // has a line on both rows; two-sided, either way.
      viewer().calls.length = 0;
      gesture(S, [[60, 'deletions'], [63, 'additions']]);
      expect(sent()).toEqual([]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 60, end: 63, side: 'LEFT', endSide: 'RIGHT' });
      gesture(S, [[63, 'additions'], [60, 'deletions']]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 60, end: 63, side: 'LEFT', endSide: 'RIGHT' });
    });

    it('_compareRows: unified layout draws a change\'s deleted rows before its added rows, split layout pairs them; every other line once', () => {
      renderS();
      const metadata = bridge.files.get(S).metadata;
      const cmp = (a, b, split = false) => Math.sign(env.PierreBridge._compareRows(metadata,
        { line: a[0], side: a[1] }, { line: b[0], side: b[1] }, split));
      expect(cmp([62, 'additions'], [60, 'deletions'])).toBe(-1);
      expect(cmp([60, 'deletions'], [63, 'additions'])).toBe(-1);
      expect(cmp([64, 'additions'], [60, 'deletions'])).toBe(1);
      expect(cmp([57, 'deletions'], [60, 'additions'])).toBe(0);
      expect(cmp([12, 'deletions'], [15, 'additions'])).toBe(0);
      expect(cmp([60, 'deletions'], [63, 'additions'], true)).toBe(0);
      expect(cmp([59, 'deletions'], [63, 'additions'], true)).toBe(-1);
      expect(cmp([64, 'additions'], [60, 'deletions'], true)).toBe(1);
    });
  });

  describe('every selection of a file whose numbers differ, enumerated (fix round 1)', () => {
    // The fixture of the H188 describe: old 57-63 are new 60-66, the deleted
    // old 60 drawn beside the added new 63 in split layout, before it in
    // unified layout.
    const S = 'src/s.js';
    const sPatch = [
      `diff --git a/${S} b/${S}`, `--- a/${S}`, `+++ b/${S}`,
      '@@ -8,7 +8,10 @@', ' s8', ' s9', ' s10', ' s11', '+added 1', '+added 2', '+added 3', ' s12', ' s13', ' s14',
      '@@ -57,7 +60,7 @@', ' s57', ' s58', ' s59', '-s60', '+s60 * 2', ' s61', ' s62', ' s63',
      '',
    ].join('\n');
    // The cells of the second hunk each layout draws: split, both columns;
    // unified, the deleted row and every row of the new side.
    const cells = {
      split: [...[57, 58, 59, 60, 61, 62, 63].map((l) => [l, 'deletions']), ...[60, 61, 62, 63, 64, 65, 66].map((l) => [l, 'additions'])],
      unified: [[60, 'deletions'], ...[60, 61, 62, 63, 64, 65, 66].map((l) => [l, 'additions'])],
    };
    const other = (layout) => (layout === 'split' ? 'unified' : 'split');
    const state = () => ({ viewer: viewer().selection?.range ?? null, name: bridge.getLineSelection(S) });
    // A small deterministic generator: the same switches every run.
    const random = (seed) => () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };

    it('any number of layout switches ends in the highlight and the name of no switch in the same layout', () => {
      const next = random(647);
      let checked = 0;
      for (const layout of ['split', 'unified']) {
        for (const a of cells[layout]) {
          for (const b of cells[layout]) {
            bridge.setDiffStyle(layout);
            render({ id: S, kind: 'diff', patch: sPatch, status: 'modified' });
            gesture(S, [a, b]);
            const reference = { [layout]: state() };
            bridge.setDiffStyle(other(layout));
            reference[other(layout)] = state();
            const switches = 1 + Math.floor(next() * 8);
            for (let i = 0; i < switches; i++) {
              bridge.setDiffStyle(next() < 0.5 ? 'split' : 'unified');
              expect(state(), `${layout} ${a}>${b}, switch ${i + 1} to ${bridge.diffStyle}`).toEqual(reference[bridge.diffStyle]);
              checked++;
            }
            bridge.setDiffStyle(layout);
            expect(state(), `${layout} ${a}>${b}, back`).toEqual(reference[layout]);
          }
        }
      }
      expect(checked).toBeGreaterThan(400);
    });

    it('a drag from one end to the other and back gives the same rows; and the same name, but in split layout where both columns name them (the column it started in)', () => {
      const rowsOf = (range, split) => {
        const md = bridge.files.get(S).metadata;
        const cell = (line, side) => env.PierreBridge._drawnCell(md, line, env.PierreBridge.toPierreSide(side), split);
        const ends = [cell(range.start, range.side || 'additions'), cell(range.end, range.endSide || range.side || 'additions')];
        ends.sort((x, y) => env.PierreBridge._compareRows(md, x, y, split));
        return ends;
      };
      const sameRows = (x, y, split) => {
        const md = bridge.files.get(S).metadata;
        return x.every((cell, i) => env.PierreBridge._compareRows(md, cell, y[i], split) === 0);
      };
      for (const layout of ['split', 'unified']) {
        bridge.setDiffStyle(layout);
        render({ id: S, kind: 'diff', patch: sPatch, status: 'modified' });
        for (const a of cells[layout]) {
          for (const b of cells[layout]) {
            gesture(S, [a, b]);
            const there = { rows: rowsOf(viewer().selection.range, layout === 'split'), name: bridge.getLineSelection(S) };
            gesture(S, [b, a]);
            const back = { rows: rowsOf(viewer().selection.range, layout === 'split'), name: bridge.getLineSelection(S) };
            const label = `${layout} ${a} and ${b}`;
            // The same rows, named by their ends on the same row.
            expect(sameRows(back.rows, there.rows, layout === 'split'), label).toBe(true);
            if (layout === 'unified' || a[1] === b[1]) {
              expect(back.name, label).toEqual(there.name);
            } else if (JSON.stringify(back.name) !== JSON.stringify(there.name)) {
              // Both columns name the rows: each the column it started in.
              expect(there.name.side, label).toBe(a[1] === 'deletions' ? 'LEFT' : 'RIGHT');
              expect(back.name.side, label).toBe(b[1] === 'deletions' ? 'LEFT' : 'RIGHT');
              expect(there.name.endSide, label).toBeUndefined();
              expect(back.name.endSide, label).toBeUndefined();
            }
          }
        }
      }
    });

    it('the gutter\'s own drag (selectLines with both sides) is named as a drag on the line numbers', () => {
      render({ id: S, kind: 'diff', patch: sPatch, status: 'modified' });
      // Unified: the + of the deleted old 60, dragged up to new 62 (old 59).
      bridge.selectLines(S, 60, 62, 'LEFT', 'RIGHT');
      expect(bridge.getLineSelection(S)).toEqual({ start: 59, end: 60, side: 'LEFT' });
      gesture(S, [[60, 'deletions'], [62, 'additions']]);
      expect(bridge.getLineSelection(S)).toEqual({ start: 59, end: 60, side: 'LEFT' });
      bridge.setDiffStyle('split');
      bridge.selectLines(S, 65, 58, 'RIGHT', 'LEFT');
      expect(bridge.getLineSelection(S)).toEqual({ start: 61, end: 65, side: 'RIGHT' });
    });
  });

  it('across columns in a diff whose runs do not pair up (hunks without context lines): the one line the drag started on', () => {
    // Neither GitHub's patches (3 lines of context) nor the local diff (25)
    // look like this; the answer is the safe one. The first hunk has no
    // old line, so the old column has one run and the new column two.
    const patch = [
      'diff --git a/src/z.js b/src/z.js', '--- a/src/z.js', '+++ b/src/z.js',
      '@@ -10,0 +11,2 @@', '+added a', '+added b',
      '@@ -50 +52 @@', '-line 50', '+changed 50',
      '',
    ].join('\n');
    render({ id: 'src/z.js', kind: 'diff', patch, status: 'modified' });
    gesture('src/z.js', [[11, 'additions'], [12, 'additions'], [50, 'deletions']]);
    expect(viewer().selection.range).toEqual({ start: 11, end: 11, side: 'additions' });
  });

  it('a shift-click that extends a selection across the separator is cut at the press', () => {
    render(diffEntry(A));
    // The press alone, before the release (InteractionManager's shift
    // branch: the range from the selection's start to the clicked row).
    viewer().selection = { id: A.name, range: { start: 121, end: 122, side: 'additions' } };
    viewerCallback('onLineSelectionStart', A.name, { start: 121, end: 250, side: 'additions' });
    expect(viewer().selection.range).toEqual({ start: 121, end: 123, side: 'additions' });

    gesture(A.name, [250], { extendFrom: { start: 121, end: 122, side: 'additions' } });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'RIGHT' });
    expect(page.onLineSelectionEnd).toHaveBeenCalledWith(A.name, { start: 121, end: 123, side: 'additions' });
  });

  it('a click that ends a single-line selection ends with no selection, and nothing is cut', () => {
    render(diffEntry(A));
    gesture(A.name, [121]);
    viewer().calls.length = 0;
    // The viewer's "pendingSingleLineUnselect": the release reports null.
    viewerCallback('onLineSelectionEnd', A.name, null);
    viewerCallback('onLineSelected', A.name, null);
    expect(sent()).toEqual([]);
    expect(bridge.getLineSelection(A.name)).toBeNull();
    expect(page.onLineSelect).toHaveBeenLastCalledWith(A.name, null);
  });
});

describe('a context file', () => {
  it('with a hidden gap between its ranges: a drag is cut at the gap', () => {
    render(contextEntry('ctx/c.js', [{ startLine: 1, endLine: 10 }, { startLine: 40, endLine: 50 }]));
    gesture('ctx/c.js', [5, 10, 40, 45]);
    expect(bridge.getLineSelection('ctx/c.js')).toEqual({ start: 5, end: 10, side: 'RIGHT' });
  });

  it('shown whole: nothing to cut', () => {
    render(contextEntry('ctx/c.js', [{ startLine: 1, endLine: 60 }]));
    gesture('ctx/c.js', [5, 30, 59]);
    expect(sent()).toEqual([]);
    expect(bridge.getLineSelection('ctx/c.js')).toEqual({ start: 5, end: 59, side: 'RIGHT' });
  });
});

describe('while a mounted file still draws the diff before the one it was given (F28)', () => {
  // The viewer goes on drawing a file's present diff until the new one has
  // been highlighted: after a content upgrade, after a reveal that loads the
  // contents first. The new diff shows more; the cut is made against what is
  // drawn as well, so that no row on the far side of a separator that is
  // still on screen is selected, and no cut end is a row that is not drawn.

  it('a content upgrade awaiting its highlight: cut at the patch\'s run, and at the new diff\'s once that is drawn', () => {
    render(diffEntry(A));
    const patch = bridge.files.get(A.name).metadata;
    const instance = mount(A.name);
    instance.getRenderedDiff = () => patch;
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    // The new diff shows 124 (hunks 116-124 and 246-254); the screen does not yet.
    expect(bridge.isLineInDiff(A.name, 124, 'RIGHT')).toBe(true);

    gesture(A.name, [121, 122, 123, 247, 250]);
    expect(viewer().selection).toEqual({ id: A.name, range: { start: 121, end: 123, side: 'additions' } });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'RIGHT' });
    expect(page.onLineSelect).toHaveBeenLastCalledWith(A.name, { start: 121, end: 123, side: 'additions' });

    // Drawn: the next drag reaches the new diff's last line above the separator.
    instance.getRenderedDiff = () => bridge.files.get(A.name).metadata;
    gesture(A.name, [121, 124, 250]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 124, side: 'RIGHT' });
  });

  it('getLineSelection answers what is drawn of a selection the viewer holds past it', () => {
    render(diffEntry(A));
    const patch = bridge.files.get(A.name).metadata;
    const instance = mount(A.name);
    instance.getRenderedDiff = () => patch;
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    viewer().selection = { id: A.name, range: { start: 121, end: 124, side: 'additions' } };
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 123, side: 'RIGHT' });
  });

  it('a reveal awaiting its highlight after the reader expanded lines by hand: cut at the expanded lines still drawn', () => {
    render(diffEntry(A));
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    // Three lines revealed by hand below the first hunk (125-127), on the diff that is drawn.
    const instance = mount(A.name, new Map([[1, { fromStart: 3, fromEnd: 0 }]]));
    const drawn = bridge.files.get(A.name).metadata;
    instance.getRenderedDiff = () => drawn;
    // A reveal of the whole gap: the new diff shows 116-254 as one run. The
    // hand expansion is kept for the diff on screen (_retireExpansions).
    bridge.addContextRanges(A.name, [{ startLine: 125, endLine: 241 }]);
    expect(bridge.files.get(A.name).metadata).not.toBe(drawn);
    expect(bridge.isLineInDiff(A.name, 200, 'RIGHT')).toBe(true);

    gesture(A.name, [121, 126, 127, 247, 250]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 127, side: 'RIGHT' });
  });

  it('a file that is not mounted is cut against its item only', () => {
    render(diffEntry(A));
    bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);
    viewer().selection = { id: A.name, range: { start: 121, end: 250, side: 'additions' } };
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 124, side: 'RIGHT' });
  });
});

describe('a selection the bridge sends or keeps', () => {
  it('selectLines (the drag from the gutter\'s buttons) is cut from the line the drag started on', () => {
    render(diffEntry(A));
    bridge.selectLines(A.name, 123, 247, 'RIGHT');
    expect(viewer().last('setSelectedLines').args[0]).toEqual({ id: A.name, range: { start: 123, end: 123, side: 'additions' } });
    bridge.selectLines(A.name, 247, 123, 'RIGHT');
    expect(viewer().last('setSelectedLines').args[0]).toEqual({ id: A.name, range: { start: 247, end: 247, side: 'additions' } });
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 247, end: 247, side: 'RIGHT' });
  });

  it('selectLines from a line the diff does not show selects nothing', () => {
    render(diffEntry(A));
    bridge.selectLines(A.name, 121, 122, 'RIGHT');
    viewer().calls.length = 0;
    bridge.selectLines(A.name, 200, 250, 'RIGHT');
    expect(sent()).toEqual([]);
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 122, side: 'RIGHT' });
  });

  it('a list write that puts back a selection over lines the new diff hides puts back the shown part', () => {
    // One hunk of lines 100-130; then the file is drawn again with a diff
    // that hides 111-119 (a whitespace toggle gives the file another patch).
    const patch = (hunks) => [
      'diff --git a/src/w.js b/src/w.js', '--- a/src/w.js', '+++ b/src/w.js',
      ...hunks.flatMap(([from, to]) => [`@@ -${from},${to - from + 1} +${from},${to - from + 1} @@`,
        ...Array.from({ length: to - from + 1 }, (_, i) => ` line ${from + i}`)]),
      '',
    ].join('\n');
    const entry = (hunks) => ({ id: 'src/w.js', kind: 'diff', patch: patch(hunks), status: 'modified' });
    render(entry([[100, 130]]));
    gesture('src/w.js', [105, 115, 125]);
    expect(bridge.getLineSelection('src/w.js')).toEqual({ start: 105, end: 125, side: 'RIGHT' });
    viewer().calls.length = 0;

    render(entry([[100, 110], [120, 130]]));
    expect(sent()).toEqual([{ id: 'src/w.js', range: { start: 105, end: 110, side: 'additions' } }]);
    expect(bridge.getLineSelection('src/w.js')).toEqual({ start: 105, end: 110, side: 'RIGHT' });
  });

  it('a publish that hides lines under the selection cuts the selection the viewer keeps', () => {
    render(contextEntry('ctx/c.js', [{ startLine: 1, endLine: 50 }]));
    gesture('ctx/c.js', [5, 30, 45]);
    expect(bridge.getLineSelection('ctx/c.js')).toEqual({ start: 5, end: 45, side: 'RIGHT' });
    viewer().calls.length = 0;

    // The file's stored ranges change (the same list: a publish, not a list write).
    const outcome = bridge.reconcile([contextEntry('ctx/c.js', [{ startLine: 1, endLine: 10 }, { startLine: 40, endLine: 50 }])]);
    expect(outcome.listWritten).toBe(false);
    expect(viewer().count('updateItem')).toBe(1);
    expect(viewer().selection).toEqual({ id: 'ctx/c.js', range: { start: 5, end: 10, side: 'additions' } });
    expect(bridge.getLineSelection('ctx/c.js')).toEqual({ start: 5, end: 10, side: 'RIGHT' });
  });

  describe('a switch of layout names the selection the viewer keeps as the new layout draws it (H189)', () => {
    // Old 10-14 are new 10-16: old 12 is replaced by new 12-14; old 13 and 14 are new 15 and 16.
    const D = 'src/d.js';
    const renderD = () => render({
      id: D, kind: 'diff', status: 'modified', patch: [
        `diff --git a/${D} b/${D}`, `--- a/${D}`, `+++ b/${D}`,
        '@@ -10,5 +10,7 @@', ' line 10', ' line 11', '-line 12', '+new a', '+new b', '+new c', ' line 13', ' line 14', '',
      ].join('\n'),
    });
    const corrections = () => viewer().calls.filter((call) => call.name === 'setSelectedLines');

    it('split to unified: a bottom row named on the left side of an unchanged line is named on the new side', () => {
      bridge.setDiffStyle('split');
      renderD();
      // From the deleted old 12 down the left column to old 14 (new 16).
      gesture(D, [[12, 'deletions'], [13, 'deletions'], [14, 'deletions']]);
      expect(viewer().selection.range).toEqual({ start: 12, end: 14, side: 'deletions' });
      viewer().calls.length = 0;
      bridge.setDiffStyle('unified');
      // As a drag from the deleted row down to new 16 is in unified layout:
      // the + on new 16, which opens that row's one-line form.
      expect(viewer().selection).toEqual({ id: D, range: { start: 12, end: 16, side: 'deletions', endSide: 'additions' } });
      expect(corrections().map((call) => call.args[1])).toEqual([{ notify: false }]);
      // Named in the old numbers it was made in; the buttons on new 16, the row of old 14.
      expect(bridge.getLineSelection(D)).toEqual({ start: 12, end: 14, side: 'LEFT', buttonRow: { lineNumber: 16, side: 'RIGHT' } });
    });

    it('split to unified: a range of unchanged lines named on the left side is named on the new side', () => {
      bridge.setDiffStyle('split');
      renderD();
      gesture(D, [[13, 'deletions'], [14, 'deletions']]);
      bridge.setDiffStyle('unified');
      expect(viewer().selection.range).toEqual({ start: 15, end: 16, side: 'additions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 13, end: 14, side: 'LEFT', buttonRow: { lineNumber: 16, side: 'RIGHT' } });
      // Upward: the bottom row is the line the drag started on.
      bridge.setDiffStyle('split');
      gesture(D, [[14, 'deletions'], [12, 'deletions']]);
      bridge.setDiffStyle('unified');
      expect(viewer().selection.range).toEqual({ start: 16, end: 12, side: 'additions', endSide: 'deletions' });
    });

    it('unified to split: an end on the new side is named in the left column where the drag started', () => {
      renderD();
      gesture(D, [[12, 'deletions'], [16, 'additions']]);
      expect(viewer().selection.range).toEqual({ start: 12, end: 16, side: 'deletions', endSide: 'additions' });
      bridge.setDiffStyle('split');
      expect(viewer().selection.range).toEqual({ start: 12, end: 14, side: 'deletions' });
      expect(bridge.getLineSelection(D)).toEqual({ start: 12, end: 14, side: 'LEFT' });
    });

    // Added by the independent verification of issue #647 (sel-verify): a
    // switch there and back is no gesture of the reader's, and must give
    // back the selection the reader made.
    // Old 57-64 are new 60-66: old 60 and 61 are replaced by new 63.
    const P = 'src/p.js';
    const renderP = () => render({
      id: P, kind: 'diff', status: 'modified', patch: [
        `diff --git a/${P} b/${P}`, `--- a/${P}`, `+++ b/${P}`,
        '@@ -57,8 +60,7 @@', ' line 57', ' line 58', ' line 59', '-line 60', '-line 61', '+new 60', ' line 62', ' line 63', ' line 64', '',
      ].join('\n'),
    });

    it('split, unified, split: a range drawn up the left column is the same range again', () => {
      bridge.setDiffStyle('split');
      renderD();
      gesture(D, [[14, 'deletions'], [13, 'deletions'], [12, 'deletions']]);
      expect(bridge.getLineSelection(D)).toEqual({ start: 12, end: 14, side: 'LEFT' });
      bridge.setDiffStyle('unified');
      bridge.setDiffStyle('split');
      expect(bridge.getLineSelection(D)).toEqual({ start: 12, end: 14, side: 'LEFT' });

      renderP();
      gesture(P, [[63, 'deletions'], [62, 'deletions'], [61, 'deletions']]);
      expect(bridge.getLineSelection(P)).toEqual({ start: 61, end: 63, side: 'LEFT' });
      bridge.setDiffStyle('unified');
      bridge.setDiffStyle('split');
      // Measured before this test was written: {start: 65, end: 61, side:
      // 'RIGHT', endSide: 'LEFT'}, whose + opens a one-line form on new 65.
      expect(bridge.getLineSelection(P)).toEqual({ start: 61, end: 63, side: 'LEFT' });
    });

    it('unified, split, unified: a range from a new row up to a deleted one keeps the rows it holds', () => {
      renderP();
      gesture(P, [[66, 'additions'], [65, 'additions'], [64, 'additions'], [63, 'additions'], [61, 'deletions'], [60, 'deletions']]);
      const before = bridge.getLineSelection(P);
      // Named by the rows (H188, the direction rule): the new side has no
      // line on the deleted row; the old side names 60-64 (new 66 is old 64).
      expect(before).toEqual({ start: 60, end: 64, side: 'LEFT', buttonRow: { lineNumber: 66, side: 'RIGHT' } });
      bridge.setDiffStyle('split');
      bridge.setDiffStyle('unified');
      // Measured before this test was written: {start: 63, end: 66, side:
      // 'RIGHT'}: the deleted rows old 60 and 61 are no longer highlighted.
      expect(bridge.getLineSelection(P)).toEqual(before);
    });

    it('a selection already named for the new layout is left alone, and so is every selection on a theme switch', () => {
      renderD();
      gesture(D, [10, 16]);
      viewer().calls.length = 0;
      bridge.setDiffStyle('split');
      bridge.setTheme('dark');
      bridge.setDiffStyle('unified');
      expect(corrections()).toEqual([]);
      expect(viewer().selection.range).toEqual({ start: 10, end: 16, side: 'additions' });
    });
  });

  describe('a list write that cuts a selection against a file\'s patch gives it back what the contents show (H190)', () => {
    // A whitespace toggle or a refresh gives every file a new diff: the
    // list write starts each from its patch (new 117-123 and 247-253) until
    // its contents are in (116-124 and 246-254).
    const upgrade = () => bridge.upgradeFileContents(A.name, A.oldFile, A.newFile);

    it('a selection that ends on a line the patch does not show: cut, then whole again once the contents are in', () => {
      render(diffEntry(A));
      upgrade();
      gesture(A.name, [121, 122, 124]);
      render(diffEntry(A));
      expect(viewer().selection).toEqual({ id: A.name, range: { start: 121, end: 123, side: 'additions' } });
      upgrade();
      expect(viewer().selection).toEqual({ id: A.name, range: { start: 121, end: 124, side: 'additions' } });
      expect(bridge.getLineSelection(A.name)).toEqual({ start: 121, end: 124, side: 'RIGHT' });
    });

    it('a selection that starts on a line the patch does not show: not put back, then put back once the contents are in', () => {
      render(diffEntry(A));
      upgrade();
      gesture(A.name, [124, 122, 121]);
      render(diffEntry(A));
      expect(viewer().selection).toBeNull();
      expect(bridge.getLineSelection(A.name)).toBeNull();
      upgrade();
      expect(viewer().selection).toEqual({ id: A.name, range: { start: 124, end: 121, side: 'additions' } });
    });

    it('a mounted file: the rest once the diff of the contents is drawn, not before', async () => {
      render(diffEntry(A));
      upgrade();
      gesture(A.name, [121, 124]);
      render(diffEntry(A));
      const patch = bridge.files.get(A.name).metadata;
      const instance = mount(A.name);
      instance.getRenderedDiff = () => patch;
      upgrade();
      // Still the patch's diff on screen.
      expect(viewer().selection.range).toEqual({ start: 121, end: 123, side: 'additions' });
      // Drawn: the viewer's next pass.
      instance.getRenderedDiff = () => bridge.files.get(A.name).metadata;
      const host = bridge.files.get(A.name)._element;
      bridge.codeView.options.onPostRender(host, instance, 'update', { item: { id: A.name }, element: host, instance });
      await vi.waitFor(() => expect(viewer().selection.range).toEqual({ start: 121, end: 124, side: 'additions' }));
      // The selection the reader made is whole again.
      expect(bridge._selectionSource.range).toEqual({ start: 121, end: 124, side: 'additions' });
    });

    it('two list writes before the contents: the selection wanted is the first one', () => {
      render(diffEntry(A));
      upgrade();
      gesture(A.name, [124, 121]);
      render(diffEntry(A));
      render(diffEntry(A));
      expect(viewer().selection).toBeNull();
      upgrade();
      expect(viewer().selection.range).toEqual({ start: 124, end: 121, side: 'additions' });
    });

    describe('any later action of the reader\'s in the pane ends the wait: nothing appears as its consequence', () => {
      const B = changedFileFixture('src/b.js');
      // Dropped (it starts on 124, which the patch does not show) or cut (121-123 of 121-124).
      const setUp = (points) => {
        render(diffEntry(A), diffEntry(B));
        upgrade();
        gesture(A.name, points);
        render(diffEntry(A), diffEntry(B));
      };
      const press = (target) => target.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
      const key = (target) => target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      const actions = {
        'a comment form opened and cancelled in another file': () => {
          bridge.addAnnotation(B.name, { type: 'comment-form', lineNumber: 120, side: 'RIGHT', id: 'form-b' });
          bridge.removeAnnotation(B.name, 'form-b');
        },
        'a press in the pane': () => press(bridge.root),
        'a key the pane gets': () => {
          const inside = document.createElement('div');
          bridge.root.appendChild(inside);
          key(inside);
        },
        'a navigation to a file': () => bridge.scrollToItem(B.name),
        'a navigation to a line': () => bridge.scrollToLine(B.name, 120, 'RIGHT'),
      };
      for (const [name, act] of Object.entries(actions)) {
        it(`${name}: a dropped selection stays dropped, a cut one stays cut`, () => {
          setUp([124, 121]);
          expect(viewer().selection).toBeNull();
          act();
          upgrade();
          expect(viewer().selection).toBeNull();

          setUp([121, 124]);
          expect(viewer().selection.range).toEqual({ start: 121, end: 123, side: 'additions' });
          act();
          upgrade();
          expect(viewer().selection.range).toEqual({ start: 121, end: 123, side: 'additions' });
        });
      }

      it('not ended by what is not an action in the pane: a key elsewhere, a layout or theme switch, cards that load', () => {
        setUp([124, 121]);
        key(document.body);
        bridge.setDiffStyle('split');
        bridge.setDiffStyle('unified');
        bridge.setTheme('dark');
        bridge.addAnnotation(A.name, { type: 'user-comment', lineNumber: 122, side: 'RIGHT', id: 'card-a' });
        upgrade();
        expect(viewer().selection.range).toEqual({ start: 124, end: 121, side: 'additions' });
      });
    });

    it('a selection the reader or the page makes meanwhile is not replaced', () => {
      render(diffEntry(A));
      upgrade();
      gesture(A.name, [121, 124]);
      render(diffEntry(A));
      gesture(A.name, [118, 119]);
      upgrade();
      expect(viewer().selection.range).toEqual({ start: 118, end: 119, side: 'additions' });

      gesture(A.name, [121, 124]);
      render(diffEntry(A));
      bridge.clearLineSelection(A.name);
      upgrade();
      expect(viewer().selection).toBeNull();

      upgrade();
      gesture(A.name, [124, 121]);
      render(diffEntry(A));
      bridge.selectLines(A.name, 250, 248, 'RIGHT');
      upgrade();
      expect(viewer().selection.range).toEqual({ start: 250, end: 248, side: 'additions' });
    });

    it('a file whose new diff hides lines for good: what it shows, and nothing held once its contents are in', () => {
      // One hunk of lines 100-130, then a diff that hides 111-119.
      const patch = (hunks) => [
        'diff --git a/src/w.js b/src/w.js', '--- a/src/w.js', '+++ b/src/w.js',
        ...hunks.flatMap(([from, to]) => [`@@ -${from},${to - from + 1} +${from},${to - from + 1} @@`,
          ...Array.from({ length: to - from + 1 }, (_, i) => ` line ${from + i}`)]),
        '',
      ].join('\n');
      render({ id: 'src/w.js', kind: 'diff', patch: patch([[100, 130]]), status: 'modified' });
      gesture('src/w.js', [105, 115, 125]);
      render({ id: 'src/w.js', kind: 'diff', patch: patch([[100, 110], [120, 130]]), status: 'modified' });
      expect(viewer().selection.range).toEqual({ start: 105, end: 110, side: 'additions' });
      // Contents that differ at 105 only: their diff shows 101-109, the
      // patch's lines (100-110, 120-130) stay shown with them.
      const lines = numberedLines(200);
      const changed = lines.slice();
      changed[104] = 'changed 105';
      bridge.upgradeFileContents('src/w.js', { name: 'src/w.js', contents: `${lines.join('\n')}\n` },
        { name: 'src/w.js', contents: `${changed.join('\n')}\n` });
      expect(bridge.isLineInDiff('src/w.js', 115, 'RIGHT')).toBe(false);
      expect(viewer().selection.range).toEqual({ start: 105, end: 110, side: 'additions' });
      // The file shows all it will: from now on the selection is what it
      // shows, and lines the reader reveals later are not selected again.
      expect(bridge._selectionSource.range).toEqual({ start: 105, end: 110, side: 'additions' });
      bridge.addContextRanges('src/w.js', [{ startLine: 111, endLine: 119 }]);
      expect(bridge.isLineInDiff('src/w.js', 115, 'RIGHT')).toBe(true);
      expect(viewer().selection.range).toEqual({ start: 105, end: 110, side: 'additions' });
    });
  });

  it('getLineSelection answers the shown part of a selection the viewer holds over hidden lines', () => {
    // As the viewer holds one between its own wrapper and the bridge's
    // correction, or after a re-render it applied without telling anyone
    // (CodeView syncSelection).
    render(diffEntry(A));
    viewer().selection = { id: A.name, range: { start: 250, end: 121, side: 'additions' } };
    expect(bridge.getLineSelection(A.name)).toEqual({ start: 247, end: 250, side: 'RIGHT' });
    viewer().selection = { id: A.name, range: { start: 200, end: 250, side: 'additions' } };
    expect(bridge.getLineSelection(A.name)).toBeNull();
  });
});
