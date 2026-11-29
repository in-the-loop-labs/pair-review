// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * AnalysisConfigModal: an initialization of an earlier show() does not run
 * after the modal was hidden or shown again, and the initial focus of the
 * instructions textarea leaves a focus the reader has already put inside
 * the modal (#647; the same rule as ReviewModal.show).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { AnalysisConfigModal } = require('../../public/js/components/AnalysisConfigModal.js');

/** A modal of the real class, without its constructor's DOM: the parts these paths read. */
function makeModal() {
  const modal = Object.create(AnalysisConfigModal.prototype);
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="analysis-config-body">
      <button class="analysis-tab" data-tab="council">Council</button>
      <textarea id="custom-instructions"></textarea>
    </div>`;
  document.body.appendChild(root);
  Object.assign(modal, {
    modal: root,
    isVisible: true,
    _showGen: 1,
    _initialFocusTimer: null,
    escapeHandler: () => {},
    onCancel: null,
    selectedPresets: new Set(),
  });
  return modal;
}

const outside = () => {
  const button = document.createElement('button');
  document.body.appendChild(button);
  button.focus();
  return button;
};

describe('AnalysisConfigModal: a stale initialization and the initial focus', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const [what, change] of [
    ['hidden', (modal) => { modal.isVisible = false; }],
    ['shown again', (modal) => { modal._showGen = 2; }],
  ]) {
    it(`an initialization whose modal was ${what} while the providers loaded draws nothing and focuses nothing`, async () => {
      const modal = makeModal();
      let loaded;
      modal.loadProviders = () => new Promise((resolve) => { loaded = resolve; });
      modal.renderProviderButtons = vi.fn();
      modal._scheduleInitialFocus = vi.fn();
      const init = AnalysisConfigModal.prototype._initializeContent.call(modal, {}, 1);
      change(modal);
      loaded();
      await init;
      expect(modal.renderProviderButtons).not.toHaveBeenCalled();
      expect(modal._scheduleInitialFocus).not.toHaveBeenCalled();
    });
  }

  it('focuses the textarea after 50 ms when the focus is outside the modal', () => {
    vi.useFakeTimers();
    try {
      const modal = makeModal();
      outside();
      modal._scheduleInitialFocus();
      vi.advanceTimersByTime(49);
      expect(document.activeElement.id).not.toBe('custom-instructions');
      vi.advanceTimersByTime(1);
      expect(document.activeElement.id).toBe('custom-instructions');
      expect(modal._initialFocusTimer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a focus the reader put inside the modal before the timer', () => {
    vi.useFakeTimers();
    try {
      const modal = makeModal();
      outside();
      modal._scheduleInitialFocus();
      const tab = modal.modal.querySelector('.analysis-tab');
      tab.focus();
      vi.advanceTimersByTime(50);
      expect(document.activeElement).toBe(tab);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hide() cancels it, and a second schedule replaces the first', () => {
    vi.useFakeTimers();
    try {
      const modal = makeModal();
      const opener = outside();
      // jsdom may have timers of its own pending.
      const before = vi.getTimerCount();
      modal._scheduleInitialFocus();
      modal._scheduleInitialFocus();
      expect(vi.getTimerCount()).toBe(before + 1);
      modal.hide();
      expect(modal._initialFocusTimer).toBeNull();
      vi.advanceTimersByTime(50);
      expect(document.activeElement).toBe(opener);
    } finally {
      vi.useRealTimers();
    }
  });
});
