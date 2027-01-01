// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Both page loaders pass the state of the shown run to the side panel, which
 * decides what it says when there are no findings (#704, #709).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const savedGlobals = { window: global.window, document: global.document, fetch: global.fetch };
global.window = {};
global.document = { getElementById: () => null, addEventListener: () => {} };
const { PRManager } = require('../../public/js/pr.js');
const { LocalManager } = require('../../public/js/local.js');

let manager;
let check;

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  manager = Object.create(PRManager.prototype);
  manager.currentPR = { id: 7, owner: 'o', repo: 'r', number: 1 };
  manager.displayAISuggestions = vi.fn().mockResolvedValue(undefined);
  global.window = {
    prManager: manager,
    aiPanel: { setAnalysisState: vi.fn(), setSummaryData: vi.fn() }
  };
  check = { ok: true };
  global.fetch = vi.fn(async (url) => url.startsWith('/api/reviews/7/suggestions/check?runId=run-1')
    ? { ok: check.ok, json: async () => ({ analysisHasRun: true, analysisState: check.state }) }
    : { ok: true, json: async () => ({ suggestions: [] }) });
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(global, savedGlobals);
});

describe.each(['PR', 'Local'])('%s mode: loadAISuggestions()', (mode) => {
  beforeEach(() => {
    if (mode === 'Local') {
      const local = Object.create(LocalManager.prototype);
      local.reviewId = 7;
      local.patchPRManager();
    }
  });

  it.each(['complete', 'incomplete', 'failed', 'unknown'])('passes on the state "%s"', async (state) => {
    check.state = state;
    await manager.loadAISuggestions(null, 'run-1');
    expect(window.aiPanel.setAnalysisState.mock.calls).toEqual([[state]]);
  });

  it('does not keep the state of the run shown before when the check fails', async () => {
    check.ok = false;
    check.state = 'complete';
    await manager.loadAISuggestions(null, 'run-1');
    expect(window.aiPanel.setAnalysisState.mock.calls).toEqual([['unknown']]);
  });
});
