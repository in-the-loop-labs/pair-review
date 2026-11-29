// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * Unit tests for TourRenderer.
 *
 * Verifies anchor lookup by (file_path, side, line_start), annotation row
 * structure, body class toggling, active-stop highlighting, and graceful
 * handling of missing anchors / collapsed files.
 */

import { describe, it, expect, beforeEach, vi, beforeAll, afterEach } from 'vitest';

const { TourRenderer } = require('../../public/js/modules/tour-renderer.js');
const { createBridgeHarness, restoreBridgeHarnesses, hunk } = require('../utils/pierre-bridge-harness.js');
const { makePageManager } = require('../utils/page-manager.js');

let vendor;
beforeAll(async () => {
  vendor = await import('@pierre/diffs');
});
afterEach(() => restoreBridgeHarnesses());

/** The bridge of the file buildDiff built last (a test's page manager reads it through `withBridge`). */
let currentBridge = null;

/**
 * A page manager object for the renderer whose `pierreBridge` is the bridge
 * buildDiff built last.
 */
function withBridge(manager = {}) {
  Object.defineProperty(manager, 'pierreBridge', { get: () => currentBridge, configurable: true });
  return manager;
}

/**
 * The page manager of a pane whose changed files are `paths`, over `bridge`:
 * PRManager's own isFileCollapsed and setFileCollapsed (tests/utils/
 * page-manager.js), so a file is collapsed and opened the way the page does
 * it, in the page's data and in the bridge's record. No file has an element:
 * the renderer must decide from data.
 */
function pageManagerFor(bridge, paths, extra = {}) {
  const page = makePageManager({ changedFilesByPath: new Map(paths.map((path) => [path, { file: path }])), _tourGen: 1, ...extra });
  Object.defineProperty(page, 'pierreBridge', { get: () => bridge, configurable: true });
  return page;
}

/**
 * Build one file of the diff pane: a bridge that holds the file with the
 * given lines shown (the production bridge without the vendor,
 * tests/utils/pierre-bridge-harness.js; nothing is ever drawn), the page
 * manager of the pane (pageManagerFor), and the file's element in the
 * document (a file the viewer has mounted; whether it is collapsed is not
 * read from it). `collapsed` collapses the file through the page's writer.
 */
async function buildDiff(filePath = 'src/foo.js', extra = {}) {
  document.body.innerHTML = '';
  const wrapper = document.createElement('div');
  wrapper.className = 'd2h-file-wrapper';
  wrapper.dataset.fileName = filePath;
  document.body.appendChild(wrapper);

  const lines = extra.lines || [
    { line: 10, side: 'RIGHT' },
    { line: 11, side: 'RIGHT' },
    { line: 12, side: 'RIGHT' },
    { line: 7,  side: 'LEFT' },
  ];
  // Runs of consecutive line numbers become one hunk each.
  const numbers = [...new Set(lines.map(({ line }) => line))].sort((x, y) => x - y);
  const hunks = [];
  for (const line of numbers) {
    const last = hunks[hunks.length - 1];
    if (last && line === last.end + 1) last.end = line;
    else hunks.push(hunk(line, line));
  }
  currentBridge = createBridgeHarness(vi, vendor, { files: [{ name: filePath, hunks }] });
  const page = pageManagerFor(currentBridge, [filePath]);
  if (extra.collapsed) await page.setFileCollapsed(filePath, true);
  return {
    wrapper,
    page,
    bridge: currentBridge,
    isCollapsed: () => page.isFileCollapsed(filePath),
    stopAnnotations: () => currentBridge.getAnnotations(filePath, 'tour-stop'),
  };
}

function makeStop(overrides = {}) {
  return {
    file_path: 'src/foo.js',
    side: 'RIGHT',
    line_start: 11,
    line_end: 11,
    title: 'Stop title',
    description: 'Stop description',
    ...overrides,
  };
}

describe('TourRenderer', () => {
  let renderer;

  beforeEach(() => {
    document.body.classList.remove('tour-active');
    document.body.innerHTML = '';
    currentBridge = null;
    renderer = new TourRenderer(withBridge({}));
  });

  describe('setActive', () => {
    it('toggles the body.tour-active class', () => {
      renderer.setActive(true);
      expect(document.body.classList.contains('tour-active')).toBe(true);
      renderer.setActive(false);
      expect(document.body.classList.contains('tour-active')).toBe(false);
    });
  });

  describe('mountStop', () => {

    it('mounts a stop as an annotation on its line, and looks the line up by side as well as number', async () => {
      const { stopAnnotations } = await buildDiff();
      renderer.setStops([makeStop({ line_start: 11 }), makeStop({ side: 'LEFT', line_start: 7, line_end: 7 })]);
      const row = await renderer.mountStop(0);
      expect(row).toBeTruthy();
      expect(row.classList.contains('tour-annotation-row')).toBe(true);
      expect(await renderer.mountStop(1)).toBeTruthy();
      expect(stopAnnotations().map((a) => [a.lineNumber, a.side])).toEqual([[11, 'additions'], [7, 'deletions']]);
    });

    it('renders title and description from the stop', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ title: 'My title', description: 'My description.' })]);
      const row = await renderer.mountStop(0);
      expect(row.querySelector('.tour-annotation-title').textContent).toBe('My title');
      expect(row.querySelector('.tour-annotation-description').textContent).toBe('My description.');
    });

    it('includes a per-stop "Stop N of M" marker', async () => {
      await buildDiff();
      renderer.setStops([
        makeStop({ line_start: 10 }),
        makeStop({ line_start: 11 }),
        makeStop({ line_start: 12 }),
      ]);
      const row = await renderer.mountStop(1);
      expect(row.querySelector('.tour-stop-marker').textContent).toMatch(/Stop 2 of 3/);
    });

    it('returns null when no wrapper exists for the file', async () => {
      await buildDiff('src/other.js');
      renderer.setStops([makeStop({ file_path: 'src/missing.js' })]);
      const row = await renderer.mountStop(0);
      expect(row).toBeNull();
    });

    it('returns null when the anchor row is missing', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 9999 })]);
      const row = await renderer.mountStop(0);
      expect(row).toBeNull();
    });

    it('opens a collapsed file before mounting', async () => {
      // Collapsed through the page's writer: the page's data and the
      // bridge's record say so; the file's element carries nothing.
      const { page, bridge, isCollapsed, stopAnnotations } = await buildDiff('src/foo.js', { collapsed: true });
      expect(bridge.files.get('src/foo.js').collapsed).toBe(true);
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 11 })]);
      expect(await renderer.mountStop(0)).toBeTruthy();
      expect(isCollapsed()).toBe(false);
      expect(bridge.files.get('src/foo.js').collapsed).toBe(false);
      expect(stopAnnotations().map((a) => a.lineNumber)).toEqual([11]);
    });

    it('opens it through prManager.setFileCollapsed, the page\'s one writer', async () => {
      const { page } = await buildDiff('src/foo.js', { collapsed: true });
      const writer = vi.spyOn(page, 'setFileCollapsed');
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 11 })]);
      await renderer.mountStop(0);
      expect(writer.mock.calls).toEqual([['src/foo.js', false]]);
    });

    it('is idempotent — remount of the same index returns the existing row', async () => {
      const { stopAnnotations } = await buildDiff();
      renderer.setStops([makeStop({ line_start: 11 })]);
      const first = await renderer.mountStop(0);
      const second = await renderer.mountStop(0);
      expect(second).toBe(first);
      expect(stopAnnotations()).toHaveLength(1);
    });
  });

  describe('"Chat about" button', () => {
    it('renders a chat button on every mounted stop annotation', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 11 })]);
      const row = await renderer.mountStop(0);
      const btn = row.querySelector('.tour-annotation-chat-btn');
      expect(btn).toBeTruthy();
      // Reuses the shared ai-action / ai-action-chat classes so it matches
      // the comment/suggestion variants visually.
      expect(btn.classList.contains('ai-action')).toBe(true);
      expect(btn.classList.contains('ai-action-chat')).toBe(true);
      expect(btn.getAttribute('title')).toMatch(/chat/i);
      expect(btn.dataset.stopIndex).toBe('0');
    });

    it('invokes window.chatPanel.open with the stop context on click', async () => {
      await buildDiff();
      const opened = [];
      window.chatPanel = {
        open: (opts) => opened.push(opts),
      };
      const pm = { currentPR: { id: 'review-42' } };
      renderer = new TourRenderer(withBridge(pm));
      renderer.setStops([
        makeStop({
          line_start: 11,
          line_end: 13,
          title: 'A stop',
          description: 'Describe the change.',
          file_path: 'src/foo.js',
          side: 'RIGHT',
        }),
        makeStop({ line_start: 12 }),
      ]);
      const row = await renderer.mountStop(0);
      const btn = row.querySelector('.tour-annotation-chat-btn');
      btn.click();

      expect(opened).toHaveLength(1);
      const call = opened[0];
      expect(call.reviewId).toBe('review-42');
      expect(call.tourContext).toEqual({
        stopIndex: 0,
        totalStops: 2,
        title: 'A stop',
        description: 'Describe the change.',
        file: 'src/foo.js',
        line_start: 11,
        line_end: 13,
        side: 'RIGHT',
      });

      delete window.chatPanel;
    });

    it('is a no-op when window.chatPanel is missing', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 11 })]);
      const row = await renderer.mountStop(0);
      const btn = row.querySelector('.tour-annotation-chat-btn');
      // Must not throw even without a chat panel mounted (e.g. very early
      // in startup, or in test harnesses).
      expect(() => btn.click()).not.toThrow();
    });
  });

  describe('unmountStop / unmountAll', () => {
    it('removes a specific stop row', async () => {
      const { stopAnnotations } = await buildDiff();
      renderer.setStops([makeStop({ line_start: 11 })]);
      await renderer.mountStop(0);
      expect(stopAnnotations()).toHaveLength(1);
      expect(renderer.unmountStop(0)).toBe(true);
      expect(stopAnnotations()).toHaveLength(0);
      // Second call is a no-op now that the row is gone.
      expect(renderer.unmountStop(0)).toBe(false);
    });

    it('removes every mounted row', async () => {
      const { stopAnnotations } = await buildDiff();
      renderer.setStops([
        makeStop({ line_start: 10 }),
        makeStop({ line_start: 11 }),
        makeStop({ line_start: 12 }),
      ]);
      await renderer.mountStop(0);
      await renderer.mountStop(1);
      await renderer.mountStop(2);
      expect(stopAnnotations()).toHaveLength(3);
      renderer.unmountAll();
      expect(stopAnnotations()).toHaveLength(0);
      expect(renderer._mounted.size).toBe(0);
      expect(renderer._pierreMounts.size).toBe(0);
    });
  });

  describe('highlightActive', () => {
    it('moves the active-stop class to the indexed row', async () => {
      await buildDiff();
      renderer.setStops([
        makeStop({ line_start: 10 }),
        makeStop({ line_start: 11 }),
        makeStop({ line_start: 12 }),
      ]);
      const rows = [await renderer.mountStop(0), await renderer.mountStop(1), await renderer.mountStop(2)];

      renderer.highlightActive(1);
      expect(rows[0].classList.contains('active-stop')).toBe(false);
      expect(rows[1].classList.contains('active-stop')).toBe(true);
      expect(rows[2].classList.contains('active-stop')).toBe(false);

      renderer.highlightActive(2);
      expect(rows[1].classList.contains('active-stop')).toBe(false);
      expect(rows[2].classList.contains('active-stop')).toBe(true);
    });
  });

  describe('setStops', () => {
    it('unmounts every previously-mounted row when stops are replaced', async () => {
      const { stopAnnotations } = await buildDiff();
      renderer.setStops([
        makeStop({ line_start: 10 }),
        makeStop({ line_start: 11 }),
      ]);
      await renderer.mountStop(0);
      await renderer.mountStop(1);
      expect(stopAnnotations()).toHaveLength(2);

      renderer.setStops([makeStop({ line_start: 12 })]);
      // Stale annotations from the old indices must be gone — otherwise
      // they would stay in the diff, since the mounts are keyed by index
      // and the index map silently remaps to the new stops list.
      expect(stopAnnotations()).toHaveLength(0);
    });

    it('clears the internal _mounted map on replace', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 10 })]);
      await renderer.mountStop(0);
      expect(renderer._mounted.size).toBe(1);

      renderer.setStops([]);
      expect(renderer._mounted.size).toBe(0);
    });
  });

  describe('mountStop does not expand wrappers when anchor is missing', () => {
    it('leaves a collapsed file collapsed when no line of the stop is in its diff', async () => {
      const { page, isCollapsed } = await buildDiff('src/foo.js', { collapsed: true });
      const writer = vi.spyOn(page, 'setFileCollapsed');
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 9999 })]);
      const row = await renderer.mountStop(0);
      expect(row).toBeNull();
      // Critical: we must not have expanded the file just to learn the
      // anchor was missing — that would visually disrupt the page for nothing.
      expect(isCollapsed()).toBe(true);
      expect(writer).not.toHaveBeenCalled();
    });
  });

  describe('auto-expanded files are restored on tour exit', () => {
    it('records the path in _autoExpanded and opens the file exactly once', async () => {
      const { page, isCollapsed } = await buildDiff('src/foo.js', { collapsed: true });
      const writer = vi.spyOn(page, 'setFileCollapsed');
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 11 })]);
      await renderer.mountStop(0);
      expect(writer.mock.calls).toEqual([['src/foo.js', false]]);
      expect(renderer._autoExpanded.has('src/foo.js')).toBe(true);
      expect(isCollapsed()).toBe(false);
    });

    it('unmountAll re-collapses everything in _autoExpanded and clears it', async () => {
      const { page, bridge, isCollapsed } = await buildDiff('src/foo.js', { collapsed: true });
      const writer = vi.spyOn(page, 'setFileCollapsed');
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 11 })]);
      await renderer.mountStop(0);
      expect(isCollapsed()).toBe(false);

      await renderer.unmountAll();
      // Opened on mount, closed again on unmountAll, through the one writer.
      expect(writer.mock.calls).toEqual([['src/foo.js', false], ['src/foo.js', true]]);
      expect(isCollapsed()).toBe(true);
      expect(bridge.files.get('src/foo.js').collapsed).toBe(true);
      expect(renderer._autoExpanded.size).toBe(0);
    });

    it('mountStop refuses to open the file another way when the page has no setFileCollapsed', async () => {
      const { page, bridge, isCollapsed } = await buildDiff('src/foo.js', { collapsed: true });
      // A page without the writer: the renderer must NOT open the file
      // itself (the viewer's record would disagree with the page's
      // collapsedFiles). It should bail and skip the stop.
      page.setFileCollapsed = undefined;
      renderer = new TourRenderer(page);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        renderer.setStops([makeStop({ line_start: 11 })]);
        const row = await renderer.mountStop(0);
        expect(row).toBeNull();
        expect(isCollapsed()).toBe(true);
        expect(bridge.files.get('src/foo.js').collapsed).toBe(true);
        expect(renderer._autoExpanded.size).toBe(0);
      } finally {
        warnSpy.mockRestore();
      }
    });

    // ------------------------------------------------------------------
    // Regression: mountStop must be staleness-aware against `_tourGen`,
    // exactly like prepareStop. Making mountStop async (it awaits the lazy
    // body render in `toggleFileCollapse`) introduced a suspension window.
    // If the tour exits while that await is in flight, `unmountAll` runs
    // against a snapshot that does NOT include this stop — so recording
    // `_autoExpanded` / `_mounted` and inserting the annotation row on
    // resume would leak an expanded file and an orphaned row that nothing
    // ever cleans up.
    // ------------------------------------------------------------------
    it('bails without leaking state when the tour exits during the expand await', async () => {
      const { page: pm, stopAnnotations } = await buildDiff('src/foo.js', { collapsed: true });
      let resolveToggle;
      const write = pm.setFileCollapsed.bind(pm);
      // Park the page's writer: the expand is held open to simulate a
      // mid-await exit, and done by the real writer when it is let go.
      pm.setFileCollapsed = (path, collapsed) => new Promise((res) => {
        resolveToggle = () => res(write(path, collapsed));
      });
      renderer = new TourRenderer(pm);
      renderer.setStops([makeStop({ line_start: 11 })]);

      // Kick off mountStop WITHOUT awaiting — it parks on toggleFileCollapse.
      const mountPromise = renderer.mountStop(0);

      // Tour exits while the expand is in flight: `_tourGen` bumps and
      // unmountAll snapshots an empty `_autoExpanded` / `_mounted`.
      pm._tourGen += 1;
      await renderer.unmountAll();

      // The expand finally resolves; mountStop's continuation runs on a
      // stale tour and must bail.
      resolveToggle();
      const row = await mountPromise;

      expect(row).toBeNull();
      // No orphaned annotation left.
      expect(stopAnnotations()).toHaveLength(0);
      expect(document.querySelectorAll('.tour-annotation-row')).toHaveLength(0);
      // The file must NOT be recorded as auto-expanded — unmountAll already
      // ran with an empty snapshot, so this entry would orphan and
      // mis-collapse on the next exit.
      expect(renderer._autoExpanded.has('src/foo.js')).toBe(false);
      // And the stop must not be tracked as mounted for the dead generation.
      expect(renderer._mounted.has(0)).toBe(false);
    });

    it('unmountAll honors a user manually re-collapsing during the tour', async () => {
      const { page, isCollapsed } = await buildDiff('src/foo.js', { collapsed: true });
      renderer = new TourRenderer(page);
      renderer.setStops([makeStop({ line_start: 11 })]);
      await renderer.mountStop(0);
      // User manually re-collapses mid-tour (the header's chevron):
      await page.toggleFileCollapse('src/foo.js');
      expect(isCollapsed()).toBe(true);
      const writer = vi.spyOn(page, 'setFileCollapsed');

      await renderer.unmountAll();
      // Since the file is already collapsed, we should NOT write again.
      expect(writer).not.toHaveBeenCalled();
      expect(isCollapsed()).toBe(true);
    });
  });

  describe('mountStop range anchor lookup (line_start..line_end)', () => {

    it('warns and returns null when no row in [line_start, line_end] exists', async () => {
      await buildDiff('src/foo.js', {
        lines: [
          { line: 100, side: 'RIGHT' }
        ]
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        renderer.setStops([makeStop({ line_start: 11, line_end: 13 })]);
        const row = await renderer.mountStop(0);
        expect(row).toBeNull();
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe('scrollToStop honors prefers-reduced-motion', () => {
    it('uses behavior:auto when prefers-reduced-motion is set', async () => {
      // Mock matchMedia BEFORE constructing the renderer (the value is
      // cached on the instance for the lifetime of the tour).
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = (q) => ({
        matches: q === '(prefers-reduced-motion: reduce)',
        media: q,
        addEventListener() {},
        removeEventListener() {},
      });
      try {
        await buildDiff();
        const revealInDiff = vi.fn(async () => ({ element: null, cancelled: false }));
        const motionRenderer = new TourRenderer(withBridge({ revealInDiff }));
        motionRenderer.setStops([makeStop({ line_start: 11 })]);
        await motionRenderer.mountStop(0);
        await motionRenderer.scrollToStop(0);
        expect(revealInDiff.mock.calls[0][0].scroll).toEqual({ behavior: 'auto', block: 'center' });
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });

    it('uses behavior:smooth when prefers-reduced-motion is NOT set', async () => {
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = (q) => ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
      });
      try {
        await buildDiff();
        const revealInDiff = vi.fn(async () => ({ element: null, cancelled: false }));
        const motionRenderer = new TourRenderer(withBridge({ revealInDiff }));
        motionRenderer.setStops([makeStop({ line_start: 11 })]);
        await motionRenderer.mountStop(0);
        await motionRenderer.scrollToStop(0);
        expect(revealInDiff.mock.calls[0][0].scroll).toEqual({ behavior: 'smooth', block: 'center' });
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });
  });

  // ----------------------------------------------------------------------
  // prepareStop — the async "ensure mountable" step the navigator awaits
  // before mountStop. Two concerns: (1) unfold folded gaps so anchor rows
  // exist (ensureLinesVisible), and (2) auto-add files that aren't in the
  // PR diff at all (ensureContextFile). Both routed through PRManager so
  // the tour doesn't reimplement file-fetch / DB plumbing.
  // ----------------------------------------------------------------------
  describe('prepareStop', () => {
    it('returns false when prManager is missing', async () => {
      await buildDiff();
      const r = new TourRenderer(null);
      r.setStops([makeStop({ line_start: 11 })]);
      expect(await r.prepareStop(0)).toBe(false);
    });

    it('returns false when the stop index is out of range', async () => {
      const pm = { ensureLinesVisible: vi.fn().mockResolvedValue() };
      const r = new TourRenderer(pm);
      r.setStops([]);
      expect(await r.prepareStop(0)).toBe(false);
      expect(pm.ensureLinesVisible).not.toHaveBeenCalled();
    });

    it('returns false when file_path or line_start is missing', async () => {
      const pm = { ensureLinesVisible: vi.fn().mockResolvedValue() };
      const r = new TourRenderer(pm);
      r.setStops([{ side: 'RIGHT', line_start: 11 }]); // no file_path
      expect(await r.prepareStop(0)).toBe(false);
      r.setStops([{ file_path: 'src/foo.js', side: 'RIGHT' }]); // no line_start
      expect(await r.prepareStop(0)).toBe(false);
      expect(pm.ensureLinesVisible).not.toHaveBeenCalled();
    });

    it('calls ensureLinesVisible to unfold a gap covering the stop range', async () => {
      await buildDiff();
      const pm = {
        ensureLinesVisible: vi.fn().mockResolvedValue(),
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/foo.js', line_start: 11, line_end: 14, side: 'RIGHT' })]);
      await r.prepareStop(0);
      expect(pm.ensureLinesVisible).toHaveBeenCalledWith([
        { file: 'src/foo.js', line_start: 11, line_end: 14, side: 'RIGHT' },
      ]);
    });

    it('does NOT call ensureContextFile for a file the bridge holds that has no element (a virtualized viewer far from it)', async () => {
      await buildDiff('src/other.js'); // the only element in the document is another file's
      for (const kind of ['diff', 'context']) {
        const pm = {
          ensureContextFile: vi.fn().mockResolvedValue({ type: 'context', contextFile: { id: 99 } }),
          ensureLinesVisible: vi.fn().mockResolvedValue(),
          contextFiles: kind === 'context' ? [{ id: 7, file: 'src/far.js', line_start: 1, line_end: 5 }] : [],
          pierreBridge: { files: new Map([['src/far.js', { kind }]]) },
        };
        const r = new TourRenderer(pm);
        r.setStops([makeStop({ file_path: 'src/far.js', line_start: 11, line_end: 12 })]);
        expect(await r.prepareStop(0)).toBe(true);
        // No request, no stored range changed, nothing for the tour to remove on exit.
        expect(pm.ensureContextFile).not.toHaveBeenCalled();
        expect(r._autoAddedContextFileIds.size).toBe(0);
        expect(pm.ensureLinesVisible).toHaveBeenCalledWith([
          { file: 'src/far.js', line_start: 11, line_end: 12, side: 'RIGHT' },
        ]);
      }
    });

    it('calls ensureContextFile when the file wrapper is missing', async () => {
      await buildDiff('src/other.js'); // wrapper present for a DIFFERENT file
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 42, file: 'src/missing.js', line_start: 11, line_end: 11 },
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        contextFiles: [], // file is NOT a pre-existing context file
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/missing.js', line_start: 11, line_end: 11 })]);
      await r.prepareStop(0);
      expect(pm.ensureContextFile).toHaveBeenCalledWith('src/missing.js', 11, 11);
    });

    it('tracks the auto-added context-file id for tour-exit cleanup', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 42, file: 'src/missing.js' },
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/missing.js', line_start: 11 })]);
      await r.prepareStop(0);
      expect(r._autoAddedContextFileIds.has(42)).toBe(true);
    });

    it('does NOT track ids of context files that were already user-added', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 99, file: 'src/already.js' },
          expanded: true,
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        // User had already added this file as a context file before the
        // tour started; the tour's PATCH-to-expand-range should NOT cause
        // the file to be removed on exit.
        contextFiles: [{ id: 99, file: 'src/already.js', line_start: 1, line_end: 5 }],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/already.js', line_start: 11 })]);
      await r.prepareStop(0);
      expect(r._autoAddedContextFileIds.has(99)).toBe(false);
    });

    it('does NOT track the id of a user-added context file that the stop names with a leading ./ (#647)', async () => {
      // ensureContextFile normalizes `./src/already.js` and answers the
      // reader's own row; the tour must not take it for one it added.
      await buildDiff('src/other.js');
      const { DiffRenderer } = require('../../public/js/modules/diff-renderer.js');
      const saved = window.DiffRenderer;
      window.DiffRenderer = DiffRenderer;
      try {
        const pm = {
          ensureContextFile: vi.fn().mockResolvedValue({
            type: 'context',
            contextFile: { id: 99, file: 'src/already.js' },
          }),
          ensureLinesVisible: vi.fn().mockResolvedValue(),
          contextFiles: [{ id: 99, file: 'src/already.js', line_start: 1, line_end: 20 }],
        };
        const r = new TourRenderer(pm);
        r.setStops([makeStop({ file_path: './src/already.js', line_start: 11 })]);
        await r.prepareStop(0);
        expect(pm.ensureContextFile).toHaveBeenCalledWith('./src/already.js', 11, 11);
        expect(r._autoAddedContextFileIds.has(99)).toBe(false);
      } finally {
        window.DiffRenderer = saved;
      }
    });

    // Fix round 2 (M1): whitespace is part of a file name. A stop on
    // `src/new.js ` that ensureContextFile adds is the tour's own, even when
    // the reader has a row on `src/new.js`.
    it('tracks the id of the row it added for `src/new.js ` while the reader has `src/new.js`', async () => {
      await buildDiff('src/other.js');
      const { DiffRenderer } = require('../../public/js/modules/diff-renderer.js');
      const saved = window.DiffRenderer;
      window.DiffRenderer = DiffRenderer;
      try {
        const pm = {
          ensureContextFile: vi.fn().mockResolvedValue({ type: 'context', contextFile: { id: 7, file: 'src/new.js ' } }),
          ensureLinesVisible: vi.fn().mockResolvedValue(),
          contextFiles: [{ id: 3, file: 'src/new.js', line_start: 1, line_end: 20 }],
        };
        const r = new TourRenderer(pm);
        r.setStops([makeStop({ file_path: 'src/new.js ', line_start: 11 })]);
        await r.prepareStop(0);
        expect(r._autoAddedContextFileIds.has(7)).toBe(true);
      } finally {
        window.DiffRenderer = saved;
      }
    });

    it('swallows ensureContextFile errors and still attempts ensureLinesVisible', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockRejectedValue(new Error('network')),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/missing.js', line_start: 11 })]);
      const result = await r.prepareStop(0);
      expect(result).toBe(true);
      expect(pm.ensureLinesVisible).toHaveBeenCalled();
    });

    it('swallows ensureLinesVisible errors so mountStop still gets a chance', async () => {
      await buildDiff();
      const pm = {
        ensureLinesVisible: vi.fn().mockRejectedValue(new Error('boom')),
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ line_start: 11 })]);
      expect(await r.prepareStop(0)).toBe(true);
    });

    it('defaults line_end to line_start when missing', async () => {
      await buildDiff();
      const pm = { ensureLinesVisible: vi.fn().mockResolvedValue() };
      const r = new TourRenderer(pm);
      r.setStops([{ file_path: 'src/foo.js', side: 'RIGHT', line_start: 11 }]);
      await r.prepareStop(0);
      expect(pm.ensureLinesVisible).toHaveBeenCalledWith([
        { file: 'src/foo.js', line_start: 11, line_end: 11, side: 'RIGHT' },
      ]);
    });

    // --------------------------------------------------------------------
    // Regression: prepareStop must be staleness-aware against `_tourGen`.
    // The old code unconditionally tracked the auto-added id AFTER the
    // ensureContextFile await — but unmountAll runs synchronously on
    // exit and snapshots `_autoAddedContextFileIds` at that moment.
    // An add after the snapshot would orphan the context file forever.
    // --------------------------------------------------------------------
    it('rolls back the auto-added context file when the tour exits during the POST', async () => {
      await buildDiff('src/other.js'); // wrapper missing for src/missing.js
      let resolvePost;
      const ensureCalls = [];
      const pm = {
        _tourGen: 1,
        contextFiles: [],
        ensureContextFile: vi.fn((file, ls, le) => {
          ensureCalls.push({ file, ls, le });
          return new Promise((res) => {
            resolvePost = () => res({
              type: 'context',
              contextFile: { id: 77, file, line_start: ls, line_end: le },
            });
          });
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        removeContextFile: vi.fn().mockResolvedValue(),
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/missing.js', line_start: 11 })]);

      // Start prepareStop — it parks on the ensureContextFile POST.
      const prep = r.prepareStop(0);

      // Tour exits while POST is in flight: unmountAll snapshots an empty
      // `_autoAddedContextFileIds`, then `_tourGen` bumps.
      r.unmountAll();
      pm._tourGen += 1;

      // POST resolves; prepareStop's continuation runs on a stale tour.
      resolvePost();
      const result = await prep;

      expect(result).toBe(false);
      // The just-created id MUST be rolled back directly — unmountAll
      // already ran with an empty snapshot and won't see it.
      expect(pm.removeContextFile).toHaveBeenCalledWith(77);
      // And it must NOT have been added to the tracking set after the
      // staleness check.
      expect(r._autoAddedContextFileIds.has(77)).toBe(false);
      // And ensureLinesVisible MUST be skipped — no UI churn for a
      // dead tour.
      expect(pm.ensureLinesVisible).not.toHaveBeenCalled();
    });

    it('skips ensureLinesVisible after a stale exit on the wasAlreadyContext path', async () => {
      // wasAlreadyContext=true → ensureContextFile resolves but the
      // tracking branch is skipped (no id-add, no rollback). The SECOND
      // isStale gate (before ensureLinesVisible) is the only thing that
      // can catch a mid-await exit on this path.
      await buildDiff('src/other.js'); // wrapper missing for src/already.js
      let resolvePost;
      const pm = {
        _tourGen: 1,
        contextFiles: [{ id: 99, file: 'src/already.js', line_start: 1, line_end: 5 }],
        ensureContextFile: vi.fn(() => new Promise((res) => {
          resolvePost = () => res({
            type: 'context',
            contextFile: { id: 99, file: 'src/already.js' },
          });
        })),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        removeContextFile: vi.fn().mockResolvedValue(),
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'src/already.js', line_start: 11 })]);

      const prep = r.prepareStop(0);
      // Resolve the POST; bump gen BEFORE the await continuation runs.
      resolvePost();
      pm._tourGen += 1;
      const result = await prep;

      expect(result).toBe(false);
      // User-owned context file — must NOT be removed.
      expect(pm.removeContextFile).not.toHaveBeenCalled();
      // And no gap-unfold churn on a dead tour.
      expect(pm.ensureLinesVisible).not.toHaveBeenCalled();
    });
  });

  // ----------------------------------------------------------------------
  // unmountAll cleanup — the tour-exit hook must DELETE any context files
  // it auto-added so the user's persistent context-files list isn't
  // polluted with transient tour state.
  // ----------------------------------------------------------------------
  describe('unmountAll auto-added context-file cleanup', () => {
    it('calls removeContextFile for every auto-added id', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn()
          .mockResolvedValueOnce({ type: 'context', contextFile: { id: 10, file: 'a.js' } })
          .mockResolvedValueOnce({ type: 'context', contextFile: { id: 11, file: 'b.js' } }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        removeContextFile: vi.fn().mockResolvedValue(),
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([
        makeStop({ file_path: 'a.js', line_start: 5 }),
        makeStop({ file_path: 'b.js', line_start: 6 }),
      ]);
      await r.prepareStop(0);
      await r.prepareStop(1);
      r.unmountAll();
      expect(pm.removeContextFile).toHaveBeenCalledTimes(2);
      expect(pm.removeContextFile).toHaveBeenCalledWith(10);
      expect(pm.removeContextFile).toHaveBeenCalledWith(11);
    });

    it('clears _autoAddedContextFileIds after cleanup', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 42, file: 'a.js' },
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        removeContextFile: vi.fn().mockResolvedValue(),
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'a.js', line_start: 5 })]);
      await r.prepareStop(0);
      expect(r._autoAddedContextFileIds.size).toBe(1);
      r.unmountAll();
      expect(r._autoAddedContextFileIds.size).toBe(0);
    });

    it('survives a rejected removeContextFile promise without throwing', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 42, file: 'a.js' },
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        removeContextFile: vi.fn().mockRejectedValue(new Error('boom')),
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'a.js', line_start: 5 })]);
      await r.prepareStop(0);
      expect(() => r.unmountAll()).not.toThrow();
    });

    it('is a no-op when removeContextFile is unavailable', async () => {
      await buildDiff('src/other.js');
      const pm = {
        ensureContextFile: vi.fn().mockResolvedValue({
          type: 'context',
          contextFile: { id: 42, file: 'a.js' },
        }),
        ensureLinesVisible: vi.fn().mockResolvedValue(),
        // intentionally no removeContextFile
        contextFiles: [],
      };
      const r = new TourRenderer(pm);
      r.setStops([makeStop({ file_path: 'a.js', line_start: 5 })]);
      await r.prepareStop(0);
      expect(() => r.unmountAll()).not.toThrow();
      // The ids stay tracked since we couldn't clean them up.
      expect(r._autoAddedContextFileIds.has(42)).toBe(true);
    });
  });

  // ----------------------------------------------------------------------
  // Tour and hunk-summary annotations are independent — both can render
  // simultaneously when `body.tour-active` is set. The previous behavior
  // hid `.hunk-summary-row` via CSS during a tour; that exclusion was
  // removed so the user can toggle each independently.
  // ----------------------------------------------------------------------
  // ----------------------------------------------------------------------
  // Descriptions are always shown in full. There is no truncation, no
  // line-clamp wrapper, and no "Show more" toggle — stops are short by
  // design, so the full text renders inline. (The prose width is capped in
  // CSS to a readable measure; that is not observable in jsdom.)
  // ----------------------------------------------------------------------
  describe('description always shows in full', () => {
    const LONG_DESC =
      'This stop deserves a longer explanation because the surrounding code ' +
      'carries a lot of subtle invariants that only become visible when you ' +
      'read through every branch carefully and consider unexpected inputs. ' +
      'The reviewer should pay particular attention to the error-handling ' +
      'path, where a silent swallow could mask a real upstream bug.';

    it('renders the full description text with no clamp wrapper', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 11, description: LONG_DESC })]);
      const row = await renderer.mountStop(0);
      const p = row.querySelector('.tour-annotation-description');
      expect(p).toBeTruthy();
      // Full text, verbatim — no truncation.
      expect(p.textContent).toBe(LONG_DESC);
      // The old clamp wrapper is gone; the <p> is a direct child of the card.
      expect(row.querySelector('.tour-annotation-description-wrap')).toBeNull();
      expect(p.parentElement.classList.contains('tour-annotation')).toBe(true);
    });

    it('never renders a Show more button, even for a long description', async () => {
      await buildDiff();
      renderer.setStops([makeStop({ line_start: 11, description: LONG_DESC })]);
      const row = await renderer.mountStop(0);
      expect(row.querySelector('.tour-annotation-show-more-btn')).toBeNull();
      // No leftover footer stub either.
      expect(row.querySelector('.tour-annotation-footer')).toBeNull();
    });

    it('drops the overflow/expansion machinery entirely', () => {
      // These methods and state were removed with the Show-more feature.
      expect(renderer._expandedDescriptions).toBeUndefined();
      expect(renderer._evaluateDescriptionOverflow).toBeUndefined();
      expect(renderer._appendShowMoreButton).toBeUndefined();
      expect(renderer._toggleDescriptionExpansion).toBeUndefined();
      expect(renderer._scheduleOverflowCheck).toBeUndefined();
    });
  });

  describe('coexistence with hunk-summary rows under body.tour-active', () => {
    const fs = require('fs');
    const path = require('path');

    it('CSS file has no rule hiding .hunk-summary-row under body.tour-active', () => {
      const cssPath = path.resolve(__dirname, '../../public/css/pr.css');
      const css = fs.readFileSync(cssPath, 'utf8');
      // Strip CSS comments so a commented-out rule never trips the assertion.
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
      // Match any selector that combines `tour-active` with `hunk-summary-row`
      // followed by a block setting `display: none`. Whitespace-tolerant.
      const offender = /body\.tour-active\s+\.hunk-summary-row\s*\{[^}]*display\s*:\s*none/;
      expect(stripped).not.toMatch(offender);
    });
  });
});

// ----------------------------------------------------------------------
// Pierre-rendered files (@pierre/diffs). These files have NO light-DOM
// <tr> rows — lines live in a shadow-DOM <diffs-container>. Tour stops
// mount as a custom 'tour-stop' annotation via PierreBridge. The bridge
// here is the real one without the vendor (tests/utils/
// pierre-bridge-harness.js): its annotation list, visibility oracle and
// element cache are production code, and nothing is ever drawn. The
// renderer must therefore decide from the oracle and take the stop's
// element from the bridge; an element that is not attached to the
// document is still the stop's element.
// ----------------------------------------------------------------------
describe('TourRenderer — pierre-rendered files (annotation path)', () => {
  /**
   * Build a bridge with one file whose diff shows exactly `visibleLines`
   * ('SIDE:line' strings), plus the file's `.d2h-file-wrapper`.
   */
  function makePierreEnv({ visibleLines = [], filePath = 'src/pierre.js' } = {}) {
    document.body.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'd2h-file-wrapper';
    wrapper.dataset.fileName = filePath;
    document.body.appendChild(wrapper);

    const hunks = visibleLines.map((entry) => {
      const line = Number(entry.split(':')[1]);
      return hunk(line, line);
    });
    const bridge = createBridgeHarness(vi, vendor, { files: [{ name: filePath, hunks }] });
    const stopElement = (index) => bridge.getAnnotationElement(filePath, `tour-stop-${index}`);
    const stopAnnotations = () => bridge.getAnnotations(filePath, 'tour-stop');
    return { bridge, wrapper, filePath, stopElement, stopAnnotations };
  }

  it('routes to the pierre path and mounts a <div> tour-annotation-row as an annotation', async () => {
    const { bridge, stopElement, stopAnnotations } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11, line_end: 11 })]);

    const row = await r.mountStop(0);
    expect(row).toBeTruthy();
    expect(row.tagName).toBe('DIV');
    expect(row.classList.contains('tour-annotation-row')).toBe(true);
    expect(row.dataset.stopIndex).toBe('0');
    // It is the element the bridge holds for the annotation. It is not in
    // the document (nothing draws here) and the mount is a success all the
    // same: whether the line is shown was asked of the oracle.
    expect(stopElement(0)).toBe(row);
    expect(row.isConnected).toBe(false);
    expect(stopAnnotations()).toHaveLength(1);
    expect(stopAnnotations()[0]).toMatchObject({ lineNumber: 11, side: 'additions' });
    expect(bridge.removeAnnotation).not.toHaveBeenCalled();
    // Same inner card as the legacy variant.
    expect(row.querySelector('.tour-annotation-title').textContent).toBe('Stop title');
    expect(row.querySelector('.tour-annotation-chat-btn')).toBeTruthy();
    // Tracked as a pierre mount, not a legacy one.
    expect(r._pierreMounts.has(0)).toBe(true);
    expect(r._pierreMounts.get(0).id).toBe('tour-stop-0');
  });

  it('renders the full description with no clamp/footer/Show-more on the pierre path', async () => {
    // Parity insurance: `_buildAnnotationInner` is shared, but assert the
    // pierre-slotted card directly so a future pierre-specific divergence
    // (or a regression of the removed truncation DOM) is caught here too.
    const LONG_DESC =
      'A deliberately long description that would once have been clamped to ' +
      'three lines and hidden behind a Show more toggle; it must now render ' +
      'in full inside the pierre-slotted annotation card, verbatim.';
    const { bridge } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([
      makeStop({ file_path: 'src/pierre.js', line_start: 11, line_end: 11, description: LONG_DESC }),
    ]);

    const row = await r.mountStop(0);
    const p = row.querySelector('.tour-annotation-description');
    expect(p).toBeTruthy();
    expect(p.textContent).toBe(LONG_DESC);
    // The <p> is a direct child of the card — no clamp wrapper in between.
    expect(p.parentElement.classList.contains('tour-annotation')).toBe(true);
    // None of the removed truncation DOM exists on the pierre card.
    expect(row.querySelector('.tour-annotation-description-wrap')).toBeNull();
    expect(row.querySelector('.tour-annotation-footer')).toBeNull();
    expect(row.querySelector('.tour-annotation-show-more-btn')).toBeNull();
  });

  it('anchors at line_end, scanning back through the range to the first visible line', async () => {
    // Only line 13 renders; range is [11, 13]. Anchor should land on 13.
    const { bridge } = makePierreEnv({ visibleLines: ['RIGHT:13'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11, line_end: 13 })]);
    await r.mountStop(0);
    expect(r._pierreMounts.get(0).anchorLine).toBe(13);
  });

  it('returns null when no line in the range is visible', async () => {
    const { bridge, stopAnnotations } = makePierreEnv({ visibleLines: ['RIGHT:100'] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
      r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11, line_end: 13 })]);
      const row = await r.mountStop(0);
      expect(row).toBeNull();
      expect(r._pierreMounts.has(0)).toBe(false);
      expect(stopAnnotations()).toHaveLength(0);
      expect(bridge.addAnnotation).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('unmountStop removes the annotation via the bridge (not direct DOM removal)', async () => {
    const { bridge, stopElement, stopAnnotations } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);
    await r.mountStop(0);

    expect(r.unmountStop(0)).toBe(true);
    expect(bridge.removeAnnotation).toHaveBeenCalledWith('src/pierre.js', 'tour-stop-0');
    expect(stopAnnotations()).toHaveLength(0);
    expect(stopElement(0)).toBeNull();
    expect(r._pierreMounts.has(0)).toBe(false);
    // Second call is a no-op now.
    expect(r.unmountStop(0)).toBe(false);
  });

  it('unmountAll clears every pierre annotation and its tracking', async () => {
    const { bridge, stopAnnotations } = makePierreEnv({ visibleLines: ['RIGHT:11', 'RIGHT:12'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([
      makeStop({ file_path: 'src/pierre.js', line_start: 11 }),
      makeStop({ file_path: 'src/pierre.js', line_start: 12 }),
    ]);
    await r.mountStop(0);
    await r.mountStop(1);
    expect(stopAnnotations()).toHaveLength(2);

    r.unmountAll();
    expect(stopAnnotations()).toHaveLength(0);
    expect(r._pierreMounts.size).toBe(0);
    expect(r._activeIndex).toBe(-1);
  });

  it('highlightActive marks the element the bridge holds for the stop, across other stops coming and going', async () => {
    const { bridge, stopElement } = makePierreEnv({ visibleLines: ['RIGHT:11', 'RIGHT:12'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([
      makeStop({ file_path: 'src/pierre.js', line_start: 11 }),
      makeStop({ file_path: 'src/pierre.js', line_start: 12 }),
    ]);
    const row0 = await r.mountStop(0);
    // Mounting stop 1 on the same file publishes the file's annotations
    // again. Stop 0 keeps its element: the bridge builds a card once.
    await r.mountStop(1);
    expect(stopElement(0)).toBe(row0);

    r.highlightActive(0);
    expect(stopElement(0).classList.contains('active-stop')).toBe(true);
    expect(stopElement(1).classList.contains('active-stop')).toBe(false);

    // Unmounting stop 1 must leave the active highlight on stop 0.
    r.unmountStop(1);
    expect(stopElement(0)).toBe(row0);
    expect(row0.classList.contains('active-stop')).toBe(true);
  });

  it('remounting a stop reuses its element while the file has the annotation, and re-adds it when the file lost it', async () => {
    const { bridge, stopAnnotations, filePath } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);
    const first = await r.mountStop(0);

    expect(await r.mountStop(0)).toBe(first);
    expect(bridge.addAnnotation).toHaveBeenCalledTimes(1);

    // The file was re-rendered from scratch: its annotations are gone.
    bridge.files.get(filePath).annotations = [];
    const again = await r.mountStop(0);
    expect(again).toBeTruthy();
    expect(bridge.addAnnotation).toHaveBeenCalledTimes(2);
    expect(stopAnnotations()).toHaveLength(1);
  });

  it('skips the stop and rolls back when the bridge has no such file to annotate', async () => {
    const { bridge, filePath } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The oracle says the line is shown, and the file's record goes away
    // before the annotation is added.
    vi.spyOn(bridge, 'isLineInDiff').mockImplementation(() => {
      const record = bridge.files.get(filePath);
      bridge.files.clear();
      bridge.files.set('other.js', record);
      return true;
    });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);
    // _isPierreFile routed here before the record went away.
    const row = await r._mountStopPierre(0, r._stops[0], filePath, 'RIGHT', 11, 11);

    expect(row).toBeNull();
    expect(r._pierreMounts.has(0)).toBe(false);
    warnSpy.mockRestore();
  });

  it('scrollToStop goes through prManager.revealInDiff with the stop\'s annotation id', async () => {
    const { bridge, filePath } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const attached = document.createElement('div');
    const revealInDiff = vi.fn(async () => ({ element: attached, cancelled: false }));
    const pm = { pierreBridge: bridge, _tourGen: 1, revealInDiff };
    const r = new TourRenderer(pm);
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);
    await r.mountStop(0);

    await r.scrollToStop(0);

    expect(revealInDiff).toHaveBeenCalledTimes(1);
    const target = revealInDiff.mock.calls[0][0];
    expect(target).toMatchObject({
      file: filePath,
      annotationId: 'tour-stop-0',
      scroll: { behavior: 'smooth', block: 'center' },
      expandMinimized: false,
    });
    // The card is the bridge's to resolve, by the annotation id: the
    // renderer hands the helper no lookup of its own.
    expect(target.findElement).toBeUndefined();
    // Cancelled when the tour is left or reopened.
    expect(target.isCancelled()).toBe(false);
    pm._tourGen += 1;
    expect(target.isCancelled()).toBe(true);
    expect(r._mounted.get(0)).toBe(attached);
  });

  it('scrollToStop does nothing for a stop that is not mounted, and survives a failing navigation', async () => {
    const { bridge } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const revealInDiff = vi.fn(async () => { throw new Error('boom'); });
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1, revealInDiff });
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);

    expect(r.scrollToStop(0)).toBeUndefined();
    expect(revealInDiff).not.toHaveBeenCalled();

    await r.mountStop(0);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(r.scrollToStop(0)).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('opens a collapsed file through setFileCollapsed and records it', async () => {
    const { bridge } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const pm = pageManagerFor(bridge, ['src/pierre.js']);
    await pm.setFileCollapsed('src/pierre.js', true);
    const r = new TourRenderer(pm);
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);
    await r.mountStop(0);
    expect(pm.isFileCollapsed('src/pierre.js')).toBe(false);
    expect(bridge.files.get('src/pierre.js').collapsed).toBe(false);
    expect(r._autoExpanded.has('src/pierre.js')).toBe(true);
    expect(r._pierreMounts.has(0)).toBe(true);
  });

  it('bails without leaking state when the tour exits during the collapse-expand await', async () => {
    const { bridge, stopAnnotations } = makePierreEnv({ visibleLines: ['RIGHT:11'] });
    const pm = pageManagerFor(bridge, ['src/pierre.js']);
    await pm.setFileCollapsed('src/pierre.js', true);
    let resolveToggle;
    const write = pm.setFileCollapsed.bind(pm);
    pm.setFileCollapsed = (path, collapsed) => new Promise((res) => {
      resolveToggle = () => res(write(path, collapsed));
    });
    const r = new TourRenderer(pm);
    r.setStops([makeStop({ file_path: 'src/pierre.js', line_start: 11 })]);

    const mountPromise = r.mountStop(0);
    // Tour exits mid-await: bump the generation.
    pm._tourGen += 1;
    resolveToggle();
    const row = await mountPromise;

    expect(row).toBeNull();
    // No annotation added, nothing tracked, no auto-expand recorded.
    expect(stopAnnotations()).toHaveLength(0);
    expect(r._pierreMounts.has(0)).toBe(false);
    expect(r._autoExpanded.has('src/pierre.js')).toBe(false);
  });

  it('skips a stop whose file the bridge does not hold, with a warning, and mounts nothing', async () => {
    // The file could not be added to the pane (prepareStop's ensureContextFile
    // failed): there is no line to mount the stop under.
    const { bridge } = makePierreEnv({ visibleLines: ['RIGHT:11'], filePath: 'src/pierre.js' });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = new TourRenderer({ pierreBridge: bridge, _tourGen: 1 });
    r.setStops([makeStop({ file_path: 'src/elsewhere.js', line_start: 11 })]);

    expect(await r.mountStop(0)).toBeNull();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('src/elsewhere.js'));
    expect(bridge.addAnnotation).not.toHaveBeenCalled();
    expect(r._pierreMounts.has(0)).toBe(false);
    expect(r._mounted.has(0)).toBe(false);
    // Nothing to scroll to, nothing to unmount.
    expect(r.scrollToStop(0)).toBeUndefined();
    expect(r.unmountStop(0)).toBe(false);
    warnSpy.mockRestore();
  });
});
