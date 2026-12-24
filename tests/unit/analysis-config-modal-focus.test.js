// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * AnalysisConfigModal: an initialization of an earlier show() does not run
 * after the modal was hidden or shown again.
 */
import { describe, it, expect, vi } from 'vitest';

const { AnalysisConfigModal } = require('../../public/js/components/AnalysisConfigModal.js');

describe('AnalysisConfigModal: a stale initialization', () => {
  it.each([
    ['hidden', (modal) => { modal.isVisible = false; }],
    ['shown again', (modal) => { modal._showGen = 2; }],
  ])('draws nothing when the modal was %s while the providers loaded', async (_what, change) => {
    // The real class without its constructor's DOM: only the parts this path reads.
    const modal = Object.create(AnalysisConfigModal.prototype);
    let loaded;
    Object.assign(modal, {
      isVisible: true,
      _showGen: 1,
      loadProviders: () => new Promise((resolve) => { loaded = resolve; }),
      renderProviderButtons: vi.fn(() => { throw new Error('drew a stale opening'); }),
    });
    const init = modal._initializeContent({}, 1);
    change(modal);
    loaded();
    await init;
    expect(modal.renderProviderButtons).not.toHaveBeenCalled();
  });
});
