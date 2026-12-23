// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom

/**
 * Progress rows of a saved council whose reviewer model is an alias (#670).
 *
 * The analysis dialog resolves the alias for its dropdowns, but the server runs
 * the stored config and reports progress under the alias. The rows must
 * therefore come from the config the launch response returns.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { PRManager } = require('../../public/js/pr.js');
const { LocalManager } = require('../../public/js/local.js');
const { CouncilProgressModal } = require('../../public/js/components/CouncilProgressModal.js');

const councilConfig = (configType, model) => {
  const voices = [
    { provider: 'claude', model, tier: 'thorough' },
    { provider: 'codex', model: 'other-model', tier: 'thorough' }
  ];
  return configType === 'council'
    ? { voices, levels: { 1: true, 2: false, 3: false } }
    : { levels: { 1: { enabled: true, voices }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } } };
};

const startPr = async (config) => {
  const manager = Object.create(PRManager.prototype);
  manager.clearFindingsForNewAnalysis = vi.fn();
  manager.setButtonAnalyzing = vi.fn();
  manager.showError = vi.fn();
  manager.resetButton = vi.fn();
  await manager.startAnalysis('owner', 'repo', 1, null, config);
  expect(manager.showError).not.toHaveBeenCalled();
};

const startLocal = async (config) => {
  window.prManager = {
    clearFindingsForNewAnalysis: vi.fn(),
    setButtonAnalyzing: vi.fn(),
    setButtonComplete: vi.fn(),
    showError: vi.fn(),
    resetButton: vi.fn()
  };
  const manager = Object.create(LocalManager.prototype);
  manager.reviewId = 42;
  await manager.startLocalAnalysis(null, config);
  expect(window.prManager.showError).not.toHaveBeenCalled();
};

describe('council progress rows for a saved model alias', () => {
  let modal;

  beforeEach(() => {
    document.body.innerHTML = '';
    delete window.prManager;
    delete window.localManager;
    modal = new CouncilProgressModal();
    vi.spyOn(modal, 'startProgressMonitoring').mockImplementation(() => {});
    vi.spyOn(modal, 'hide').mockImplementation(() => {});
    window.councilProgressModal = modal;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete window.councilProgressModal;
    delete window.prManager;
  });

  it.each([
    ['PR', 'council', startPr],
    ['PR', 'advanced', startPr],
    ['Local', 'council', startLocal],
    ['Local', 'advanced', startLocal]
  ])('%s mode, %s council: a failed reviewer stays failed after completion', async (_mode, configType, start) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ analysisId: 'a1', runId: 'a1', isCouncil: true, councilConfig: councilConfig(configType, 'opus') })
    })));

    // The dialog's copy names the canonical id.
    await start({
      isCouncil: true,
      configType,
      councilId: 'c1',
      councilName: 'Saved',
      councilConfig: councilConfig(configType, 'opus-5.6-high')
    });

    // The server's ids: see buildVoiceContext and runCouncilAnalysis in analyzer.js.
    const prefix = configType === 'council' ? '' : 'L1-';
    const failedId = `${prefix}claude-opus`;
    const okId = `${prefix}codex-other-model-1`;
    const statusOf = id => modal.modal
      .querySelector(`[data-vc-voice="${id}"][data-vc-level="1"], [data-voice-id="${id}"]`)
      ?.querySelector('.council-voice-status');

    const levels = {
      1: { status: 'running', voices: { [failedId]: { status: 'failed' }, [okId]: { status: 'completed' } } }
    };
    modal.updateProgress({ id: 'a1', status: 'running', levels });
    expect(statusOf(failedId)?.classList.contains('failed')).toBe(true);

    modal.updateProgress({ id: 'a1', status: 'completed', levels });
    expect(statusOf(failedId).classList.contains('failed')).toBe(true);
    expect(statusOf(okId).classList.contains('completed')).toBe(true);
  });
});
