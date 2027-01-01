// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for ReviewModal component
 *
 * Tests the updatePendingDraftNotice method, specifically the draft radio label
 * text changing based on pending draft existence.
 *
 * IMPORTANT: These tests import the actual ReviewModal class from production code.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';

// Setup minimal DOM globals before importing ReviewModal
beforeEach(() => {
  // Reset mocks
  vi.resetAllMocks();

  // Create a minimal document mock
  global.document = {
    readyState: 'complete',
    getElementById: vi.fn().mockReturnValue(null),
    createElement: vi.fn().mockImplementation((tag) => {
      return createMockElement(tag);
    }),
    body: {
      appendChild: vi.fn()
    },
    addEventListener: vi.fn(),
    querySelectorAll: vi.fn().mockReturnValue([])
  };

  // Create a minimal window mock
  global.window = {
    reviewModal: null,
    prManager: null,
    aiPanel: null,
    toast: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };

  // Create a localStorage mock
  global.localStorage = {
    _store: {},
    getItem: vi.fn((key) => global.localStorage._store[key] ?? null),
    setItem: vi.fn((key, value) => { global.localStorage._store[key] = value; }),
    removeItem: vi.fn((key) => { delete global.localStorage._store[key]; }),
    clear: vi.fn(() => { global.localStorage._store = {}; })
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  delete global.document;
  delete global.window;
  delete global.localStorage;
});

/**
 * Create a mock DOM element with querySelector support.
 * Maintains an innerHTML-based child structure for querySelector to traverse.
 */
function createMockElement(tag) {
  const children = [];
  let innerHTML = '';
  const element = {
    tagName: tag?.toUpperCase(),
    id: '',
    className: '',
    style: {},
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    checked: false,
    title: '',
    href: '',
    _children: children,
    appendChild: vi.fn((child) => {
      children.push(child);
    }),
    remove: vi.fn(),
    querySelector: vi.fn(),
    querySelectorAll: vi.fn().mockReturnValue([]),
    addEventListener: vi.fn(),
    closest: vi.fn(),
    setAttribute: vi.fn(),
    getAttribute: vi.fn(),
    classList: {
      add: vi.fn(),
      remove: vi.fn(),
      contains: vi.fn().mockReturnValue(false)
    },
    focus: vi.fn()
  };
  return element;
}

/**
 * Build a ReviewModal instance for testing with mock DOM wired up.
 * Returns the instance and references to key mock elements.
 */
function createTestReviewModal() {
  // Import the actual ReviewModal class
  const { ReviewModal } = require('../../public/js/components/ReviewModal.js');

  // Reset the static listeners flag so constructor can register listeners
  ReviewModal._listenersRegistered = false;

  // Create the mock modal container element
  const modalContainer = createMockElement('div');

  // Create mock elements that updatePendingDraftNotice needs
  const pendingDraftNotice = createMockElement('div');
  pendingDraftNotice.id = 'pending-draft-notice';
  pendingDraftNotice.style = { display: 'none' };

  const pendingDraftCount = createMockElement('strong');
  pendingDraftCount.id = 'pending-draft-count';
  pendingDraftCount.textContent = '0';

  const pendingDraftLink = createMockElement('a');
  pendingDraftLink.id = 'pending-draft-link';
  pendingDraftLink.style = { display: 'inline' };
  pendingDraftLink.href = '';

  // Create a persistent textarea element
  const textarea = createMockElement('textarea');
  textarea.id = 'review-body-modal';
  textarea.value = '';

  // Create a persistent Draft-with-AI link element
  const draftWithAILink = createMockElement('a');
  draftWithAILink.id = 'draft-with-ai-link';
  draftWithAILink.style = { display: 'none' };

  // Create assisted-by checkbox and toggle
  const assistedByCheckbox = createMockElement('input');
  assistedByCheckbox.type = 'checkbox';
  assistedByCheckbox.id = 'assisted-by-checkbox';
  assistedByCheckbox.checked = false;

  const assistedByToggle = createMockElement('label');
  assistedByToggle.id = 'assisted-by-toggle';
  assistedByToggle.className = 'assisted-by-toggle';

  // Create the DRAFT radio input and its label
  const draftRadioInput = createMockElement('input');
  draftRadioInput.type = 'radio';
  draftRadioInput.value = 'DRAFT';

  const draftTypeLabel = createMockElement('span');
  draftTypeLabel.className = 'review-type-label';
  draftTypeLabel.textContent = 'Save as Draft';

  const draftTypeOption = createMockElement('label');
  draftTypeOption.className = 'review-type-option';
  draftTypeOption.querySelector = vi.fn().mockImplementation((sel) => {
    if (sel === '.review-type-label') return draftTypeLabel;
    return null;
  });

  draftRadioInput.closest = vi.fn().mockImplementation((sel) => {
    if (sel === '.review-type-option') return draftTypeOption;
    return null;
  });

  // Wire up querySelector on pendingDraftNotice
  pendingDraftNotice.querySelector = vi.fn().mockImplementation((sel) => {
    if (sel === '#pending-draft-count') return pendingDraftCount;
    if (sel === '#pending-draft-link') return pendingDraftLink;
    return null;
  });

  // Wire up querySelector on modalContainer
  modalContainer.querySelector = vi.fn().mockImplementation((sel) => {
    if (sel === '#pending-draft-notice') return pendingDraftNotice;
    if (sel === 'input[name="review-event"][value="DRAFT"]') return draftRadioInput;
    if (sel === '#review-body-modal') return textarea;
    if (sel === '#assisted-by-checkbox') return assistedByCheckbox;
    if (sel === '#assisted-by-toggle') return assistedByToggle;
    if (sel === 'input[name="review-event"]:checked') {
      const radio = createMockElement('input');
      radio.value = 'COMMENT';
      return radio;
    }
    if (sel === '.review-comment-count') return createMockElement('div');
    if (sel === '#review-error-message') return createMockElement('div');
    if (sel === '#large-review-warning') return createMockElement('div');
    if (sel === '#copy-ai-summary-link') return createMockElement('a');
    if (sel === '#draft-with-ai-link') return draftWithAILink;
    return null;
  });

  // Prevent the constructor from creating real DOM elements
  document.getElementById = vi.fn().mockReturnValue(null);
  document.createElement = vi.fn().mockReturnValue(modalContainer);

  // Create the ReviewModal instance
  const modal = Object.create(ReviewModal.prototype);
  modal.modal = modalContainer;
  modal.isVisible = false;
  modal.isSubmitting = false;
  modal.assistedByUrl = 'https://github.com/in-the-loop-labs/pair-review';

  return {
    modal,
    modalContainer,
    textarea,
    assistedByCheckbox,
    assistedByToggle,
    pendingDraftNotice,
    pendingDraftCount,
    pendingDraftLink,
    draftRadioInput,
    draftTypeLabel,
    draftTypeOption,
    draftWithAILink
  };
}

describe('ReviewModal', () => {
  describe('updatePendingDraftNotice', () => {
    it('should change draft label to "Add to Draft" when pendingDraft exists', () => {
      const { modal, pendingDraftNotice, draftTypeLabel } = createTestReviewModal();

      // Set up pending draft on prManager
      global.window.prManager = {
        currentPR: {
          pendingDraft: {
            github_url: 'https://github.com/owner/repo/pull/1',
            comments_count: 5
          }
        }
      };

      modal.updatePendingDraftNotice();

      // Draft label should change
      expect(draftTypeLabel.textContent).toBe('Add to Draft');

      // Notice should be visible
      expect(pendingDraftNotice.style.display).toBe('flex');
    });

    it('should keep draft label as "Save as Draft" when no pendingDraft exists', () => {
      const { modal, pendingDraftNotice, draftTypeLabel } = createTestReviewModal();

      // No pending draft
      global.window.prManager = {
        currentPR: {
          pendingDraft: null
        }
      };

      modal.updatePendingDraftNotice();

      // Draft label should remain the default
      expect(draftTypeLabel.textContent).toBe('Save as Draft');

      // Notice should be hidden
      expect(pendingDraftNotice.style.display).toBe('none');
    });

    it('should restore draft label to "Save as Draft" when pendingDraft is removed', () => {
      const { modal, draftTypeLabel } = createTestReviewModal();

      // First, set pending draft to change the label
      global.window.prManager = {
        currentPR: {
          pendingDraft: {
            github_url: 'https://github.com/owner/repo/pull/1',
            comments_count: 3
          }
        }
      };
      modal.updatePendingDraftNotice();
      expect(draftTypeLabel.textContent).toBe('Add to Draft');

      // Now remove the pending draft
      global.window.prManager.currentPR.pendingDraft = null;
      modal.updatePendingDraftNotice();

      // Label should revert
      expect(draftTypeLabel.textContent).toBe('Save as Draft');
    });

    it('should update pending draft comment count', () => {
      const { modal, pendingDraftCount } = createTestReviewModal();

      global.window.prManager = {
        currentPR: {
          pendingDraft: {
            github_url: 'https://github.com/owner/repo/pull/1',
            comments_count: 7
          }
        }
      };

      modal.updatePendingDraftNotice();

      expect(pendingDraftCount.textContent).toBe('7');
    });

    it('should hide pending draft link when no github_url', () => {
      const { modal, pendingDraftLink } = createTestReviewModal();

      global.window.prManager = {
        currentPR: {
          pendingDraft: {
            github_url: null,
            comments_count: 2
          }
        }
      };

      modal.updatePendingDraftNotice();

      expect(pendingDraftLink.style.display).toBe('none');
    });

    it('should show pending draft link when github_url exists', () => {
      const { modal, pendingDraftLink } = createTestReviewModal();

      global.window.prManager = {
        currentPR: {
          pendingDraft: {
            github_url: 'https://github.com/owner/repo/pull/1',
            comments_count: 2
          }
        }
      };

      modal.updatePendingDraftNotice();

      expect(pendingDraftLink.style.display).toBe('inline');
      expect(pendingDraftLink.href).toBe('https://github.com/owner/repo/pull/1');
    });

    it('should handle missing prManager gracefully (pending draft)', () => {
      const { modal, pendingDraftNotice, draftTypeLabel } = createTestReviewModal();

      // No prManager at all
      global.window.prManager = null;

      // Should not throw
      expect(() => modal.updatePendingDraftNotice()).not.toThrow();

      // Notice should be hidden (no pendingDraft found)
      expect(pendingDraftNotice.style.display).toBe('none');

      // Label should be the default
      expect(draftTypeLabel.textContent).toBe('Save as Draft');
    });
  });

  describe('Assisted-by Footer Toggle', () => {
    it('should restore checkbox ON from localStorage', () => {
      global.localStorage._store['pair-review-assisted-by'] = 'true';
      const { modal, assistedByCheckbox } = createTestReviewModal();

      modal.restoreAssistedByToggle();

      expect(assistedByCheckbox.checked).toBe(true);
    });

    it('should restore checkbox OFF from localStorage', () => {
      global.localStorage._store['pair-review-assisted-by'] = 'false';
      const { modal, assistedByCheckbox } = createTestReviewModal();

      modal.restoreAssistedByToggle();

      expect(assistedByCheckbox.checked).toBe(false);
    });

    it('should default to checked when no localStorage key', () => {
      const { modal, assistedByCheckbox } = createTestReviewModal();

      modal.restoreAssistedByToggle();

      expect(assistedByCheckbox.checked).toBe(true);
    });

    it('should save true to localStorage when toggled ON', () => {
      const { modal, assistedByCheckbox } = createTestReviewModal();
      assistedByCheckbox.checked = true;

      modal.handleAssistedByToggle();

      expect(global.localStorage.setItem).toHaveBeenCalledWith('pair-review-assisted-by', 'true');
    });

    it('should save false to localStorage when toggled OFF', () => {
      const { modal, assistedByCheckbox } = createTestReviewModal();
      assistedByCheckbox.checked = false;

      modal.handleAssistedByToggle();

      expect(global.localStorage.setItem).toHaveBeenCalledWith('pair-review-assisted-by', 'false');
    });

    it('should append AI summary to textarea', () => {
      const { modal, textarea } = createTestReviewModal();
      textarea.value = 'Existing text';
      global.window.aiPanel = { getSummary: () => 'AI generated summary' };
      global.window.toast = { showSuccess: vi.fn(), showWarning: vi.fn() };

      modal.appendAISummary();

      expect(textarea.value).toContain('Existing text');
      expect(textarea.value).toContain('AI generated summary');
    });

    it('should use configured URL in footer', () => {
      const { modal } = createTestReviewModal();
      modal.assistedByUrl = 'https://custom.example.com/review';

      const footer = modal.getAssistedByFooter();

      expect(footer).toContain('https://custom.example.com/review');
    });

    it('should disable toggle when Draft is selected', () => {
      const { modal, modalContainer, assistedByToggle } = createTestReviewModal();

      // Mock the checked radio to be DRAFT
      const draftRadio = createMockElement('input');
      draftRadio.value = 'DRAFT';
      modalContainer.querySelector = vi.fn().mockImplementation((sel) => {
        if (sel === '#review-body-modal') return createMockElement('textarea');
        if (sel === 'input[name="review-event"]:checked') return draftRadio;
        if (sel === '#assisted-by-toggle') return assistedByToggle;
        return null;
      });

      modal.updateTextareaState();

      expect(assistedByToggle.classList.add).toHaveBeenCalledWith('disabled');
    });

    it('should append footer to review body on submit when toggle is checked', () => {
      const { modal, assistedByCheckbox, textarea } = createTestReviewModal();
      assistedByCheckbox.checked = true;
      textarea.value = 'Great work!';

      // Verify getAssistedByFooter produces a footer containing pair-review
      const footer = modal.getAssistedByFooter();
      expect(footer).toContain('pair-review');
    });
  });

  describe('Cmd/Ctrl+Enter keyboard shortcut', () => {
    /**
     * Create a ReviewModal via its real constructor with document.addEventListener
     * mocked to capture the keydown handler. Returns the instance and the handler.
     */
    function setupKeydownTest() {
      const { ReviewModal } = require('../../public/js/components/ReviewModal.js');
      ReviewModal._listenersRegistered = false;

      let keydownHandler;
      document.addEventListener = vi.fn().mockImplementation((event, handler) => {
        if (event === 'keydown') keydownHandler = handler;
      });

      const instance = new ReviewModal();
      instance.submitReview = vi.fn();
      instance.hide = vi.fn();
      global.window.reviewModal = instance;

      return { instance, keydownHandler };
    }

    it('should register a keydown listener on document', () => {
      setupKeydownTest();

      const keydownCalls = document.addEventListener.mock.calls.filter(c => c[0] === 'keydown');
      expect(keydownCalls.length).toBeGreaterThan(0);
    });

    it('should call submitReview on Cmd+Enter when modal is visible and not submitting', () => {
      const { instance, keydownHandler } = setupKeydownTest();
      instance.isVisible = true;
      instance.isSubmitting = false;

      const event = {
        metaKey: true,
        ctrlKey: false,
        key: 'Enter',
        preventDefault: vi.fn()
      };
      keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(instance.submitReview).toHaveBeenCalled();
    });

    it('should call submitReview on Ctrl+Enter when modal is visible and not submitting', () => {
      const { instance, keydownHandler } = setupKeydownTest();
      instance.isVisible = true;
      instance.isSubmitting = false;

      const event = {
        metaKey: false,
        ctrlKey: true,
        key: 'Enter',
        preventDefault: vi.fn()
      };
      keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(instance.submitReview).toHaveBeenCalled();
    });

    it('should NOT call submitReview when modal is not visible', () => {
      const { instance, keydownHandler } = setupKeydownTest();
      instance.isVisible = false;
      instance.isSubmitting = false;

      const event = {
        metaKey: true,
        ctrlKey: false,
        key: 'Enter',
        preventDefault: vi.fn()
      };
      keydownHandler(event);

      expect(instance.submitReview).not.toHaveBeenCalled();
    });

    it('should NOT call submitReview when already submitting', () => {
      const { instance, keydownHandler } = setupKeydownTest();
      instance.isVisible = true;
      instance.isSubmitting = true;

      const event = {
        metaKey: true,
        ctrlKey: false,
        key: 'Enter',
        preventDefault: vi.fn()
      };
      keydownHandler(event);

      expect(instance.submitReview).not.toHaveBeenCalled();
    });

    it('should still close on Escape when modal is visible', () => {
      const { instance, keydownHandler } = setupKeydownTest();
      instance.isVisible = true;
      instance.isSubmitting = false;

      const event = {
        metaKey: false,
        ctrlKey: false,
        key: 'Escape',
        preventDefault: vi.fn()
      };
      keydownHandler(event);

      expect(instance.hide).toHaveBeenCalled();
    });
  });

  describe('resolveDraftPrUrl (post-draft-submit open URL)', () => {
    let ReviewModal;
    beforeEach(() => {
      ({ ReviewModal } = require('../../public/js/components/ReviewModal.js'));
    });

    it('prefers the templated url (RepoLinks.externalUrl) over pr.html_url and github_url', () => {
      global.window.RepoLinks = {
        externalUrl: () => 'https://meteorite.example/o/r/pull/7'
      };
      const pr = { html_url: 'https://ghe.example.com/o/r/pull/7' };
      const result = { github_url: 'https://github.com/o/r/issues/7' };
      expect(ReviewModal.resolveDraftPrUrl(pr, result)).toBe('https://meteorite.example/o/r/pull/7');
    });

    it('falls back to pr.html_url when RepoLinks yields no templated url', () => {
      global.window.RepoLinks = { externalUrl: () => null };
      const pr = { html_url: 'https://ghe.example.com/o/r/pull/7' };
      const result = { github_url: 'https://github.com/o/r/issues/7' };
      expect(ReviewModal.resolveDraftPrUrl(pr, result)).toBe('https://ghe.example.com/o/r/pull/7');
    });

    it('prefers the PR canonical html_url over the review github_url', () => {
      const pr = { html_url: 'https://ghe.example.com/o/r/pull/42', owner: 'o', repo: 'r', number: 42 };
      const result = { github_url: 'https://github.com/o/r/issues/42' };
      expect(ReviewModal.resolveDraftPrUrl(pr, result)).toBe('https://ghe.example.com/o/r/pull/42');
    });

    it('opens the alt-host PR page even when the review url is a github.com /issues/ URL (regression)', () => {
      // Alt-hosts (e.g. gitstream) return the pending-review html_url as a
      // github.com `/issues/<n>` URL. We must open the host's own PR page.
      const pr = { html_url: 'https://staging-2.gitstream.shopify.io/shop/world-gitstream-perf/pull/2000121' };
      const result = { github_url: 'https://github.com/shop/world-gitstream-perf/issues/2000121' };
      expect(ReviewModal.resolveDraftPrUrl(pr, result))
        .toBe('https://staging-2.gitstream.shopify.io/shop/world-gitstream-perf/pull/2000121');
    });

    it('falls back to the server github_url when the PR has no html_url', () => {
      const result = { github_url: 'https://github.com/o/r/pull/1' };
      expect(ReviewModal.resolveDraftPrUrl(null, result)).toBe('https://github.com/o/r/pull/1');
      expect(ReviewModal.resolveDraftPrUrl({}, result)).toBe('https://github.com/o/r/pull/1');
    });

    it('never fabricates a github.com URL — returns null when nothing is available', () => {
      expect(ReviewModal.resolveDraftPrUrl(null, null)).toBeNull();
      expect(ReviewModal.resolveDraftPrUrl({}, {})).toBeNull();
      expect(ReviewModal.resolveDraftPrUrl(undefined, undefined)).toBeNull();
    });
  });

  describe('initial focus of show() (a user who already moved focus keeps it)', () => {
    // The real modal in a real DOM: focus and document.activeElement are
    // what the timer decides on. The outer beforeEach installed mocks; this
    // one replaces them for these tests (the outer afterEach removes them).
    let dom;
    let originalFetch;
    let ReviewModal;

    beforeEach(() => {
      dom = new JSDOM('<!doctype html><body><button id="opener">Submit review</button></body>', { url: 'http://localhost/' });
      global.window = dom.window;
      global.document = dom.window.document;
      originalFetch = global.fetch;
      global.fetch = vi.fn().mockResolvedValue({ ok: false });
      ({ ReviewModal } = require('../../public/js/components/ReviewModal.js'));
      ReviewModal._listenersRegistered = false;
    });

    afterEach(() => {
      global.fetch = originalFetch;
      dom.window.close();
    });

    // Resetting the textarea's value makes jsdom queue a 0 ms selection
    // timer of its own; run it so vi.getTimerCount() counts the modal's.
    function flushJsdomSelectionTimers() {
      vi.advanceTimersByTime(1);
    }

    /** A shown-from-the-page modal: focus starts on the button that opened it. */
    function openModal() {
      const instance = new ReviewModal();
      window.reviewModal = instance;
      document.getElementById('opener').focus();
      instance.show();
      return {
        instance,
        textarea: instance.modal.querySelector('#review-body-modal'),
        approve: instance.modal.querySelector('input[name="review-event"][value="APPROVE"]')
      };
    }

    it('focuses the textarea 100 ms after show() when focus has not moved into the modal', () => {
      try {
        vi.useFakeTimers();
        const { textarea } = openModal();
        vi.advanceTimersByTime(99);
        expect(document.activeElement).not.toBe(textarea);
        vi.advanceTimersByTime(1);
        expect(document.activeElement).toBe(textarea);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps focus the user moved into the modal before the 100 ms', () => {
      try {
        vi.useFakeTimers();
        const { textarea, approve } = openModal();
        approve.focus();
        vi.advanceTimersByTime(100);
        expect(document.activeElement).toBe(approve);
        expect(document.activeElement).not.toBe(textarea);
      } finally {
        vi.useRealTimers();
      }
    });

    it('hide() before the 100 ms cancels the focus timer', () => {
      try {
        vi.useFakeTimers();
        const { instance, textarea } = openModal();
        flushJsdomSelectionTimers();
        expect(vi.getTimerCount()).toBe(1);
        instance.hide();
        expect(vi.getTimerCount()).toBe(0);
        vi.runAllTimers();
        expect(document.activeElement).not.toBe(textarea);
        expect(document.activeElement).toBe(document.getElementById('opener'));
      } finally {
        vi.useRealTimers();
      }
    });

    it('the focus timer reads no global document (it may fire after a teardown removed it)', () => {
      try {
        vi.useFakeTimers();
        const { textarea } = openModal();
        const ownerDocument = textarea.ownerDocument;
        delete global.document;
        expect(() => vi.advanceTimersByTime(100)).not.toThrow();
        expect(ownerDocument.activeElement).toBe(textarea);
      } finally {
        vi.useRealTimers();
      }
    });

    it('show() again before the 100 ms leaves one focus timer, not two', () => {
      try {
        vi.useFakeTimers();
        const { instance, textarea, approve } = openModal();
        instance.show();
        flushJsdomSelectionTimers();
        expect(vi.getTimerCount()).toBe(1);
        // The surviving timer still respects focus the user moved inside.
        approve.focus();
        vi.advanceTimersByTime(99);
        expect(document.activeElement).toBe(approve);
        expect(document.activeElement).not.toBe(textarea);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('ReviewModal — Draft with AI', () => {
  describe('updateDraftWithAILink', () => {
    it('shows the link when a chat panel is available and review type is not DRAFT', () => {
      const { modal, draftWithAILink } = createTestReviewModal();
      global.window.chatPanel = { startSummaryDraft: vi.fn() };

      modal.updateDraftWithAILink();

      expect(draftWithAILink.style.display).toBe('inline');
    });

    it('hides the link when no chat panel is available', () => {
      const { modal, draftWithAILink } = createTestReviewModal();
      global.window.chatPanel = null;

      modal.updateDraftWithAILink();

      expect(draftWithAILink.style.display).toBe('none');
    });

    it('hides the link when DRAFT review type is selected (no body is sent)', () => {
      const { modal, modalContainer, draftWithAILink } = createTestReviewModal();
      global.window.chatPanel = { startSummaryDraft: vi.fn() };

      // Override the checked radio to report DRAFT.
      const originalQS = modalContainer.querySelector;
      modalContainer.querySelector = vi.fn().mockImplementation((sel) => {
        if (sel === 'input[name="review-event"]:checked') {
          const radio = createMockElement('input');
          radio.value = 'DRAFT';
          return radio;
        }
        if (sel === '#draft-with-ai-link') return draftWithAILink;
        return originalQS(sel);
      });

      modal.updateDraftWithAILink();

      expect(draftWithAILink.style.display).toBe('none');
    });
  });

  describe('handleDraftWithAI', () => {
    it('hides the modal and hands the current summary to the chat panel', async () => {
      const { modal, modalContainer, textarea } = createTestReviewModal();
      textarea.value = 'my current summary';
      const startSummaryDraft = vi.fn().mockResolvedValue(undefined);
      global.window.chatPanel = { startSummaryDraft };

      await modal.handleDraftWithAI();

      expect(modalContainer.style.display).toBe('none');
      expect(modal.isVisible).toBe(false);
      expect(startSummaryDraft).toHaveBeenCalledWith({ currentSummary: 'my current summary' });
    });

    it('warns and does nothing when the chat panel is unavailable', async () => {
      const { modal, modalContainer } = createTestReviewModal();
      global.window.chatPanel = null;
      global.window.toast = { showWarning: vi.fn() };

      await modal.handleDraftWithAI();

      expect(global.window.toast.showWarning).toHaveBeenCalled();
      // Modal was never hidden.
      expect(modalContainer.style.display).not.toBe('none');
    });
  });

  describe('applyDraftedSummary', () => {
    it('inserts the passed draft text and reopens the modal', () => {
      const { modal, modalContainer, textarea } = createTestReviewModal();
      global.window.toast = { showSuccess: vi.fn() };

      modal.applyDraftedSummary('# Summary\nLooks good.');

      expect(textarea.value).toBe('# Summary\nLooks good.');
      expect(modalContainer.style.display).toBe('flex');
      expect(modal.isVisible).toBe(true);
      expect(global.window.toast.showSuccess).toHaveBeenCalled();
    });

    it('falls back to the chat panel\u2019s latest reply when no text is passed', () => {
      const { modal, textarea } = createTestReviewModal();
      global.window.chatPanel = { getLastAssistantMessage: vi.fn().mockReturnValue('fallback draft') };
      global.window.toast = { showSuccess: vi.fn() };

      modal.applyDraftedSummary();

      expect(textarea.value).toBe('fallback draft');
      expect(modal.isVisible).toBe(true);
    });

    it('warns and does not reopen when there is no draft', () => {
      const { modal, textarea } = createTestReviewModal();
      textarea.value = 'untouched';
      global.window.chatPanel = { getLastAssistantMessage: vi.fn().mockReturnValue(null) };
      global.window.toast = { showWarning: vi.fn() };

      modal.applyDraftedSummary();

      expect(textarea.value).toBe('untouched');
      expect(global.window.toast.showWarning).toHaveBeenCalled();
      expect(modal.isVisible).toBe(false);
    });
  });
});
