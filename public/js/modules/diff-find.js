// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Find in the diff: the page's side of the viewer's find panel.
 *
 * The browser's find sees only what is in the document, and the viewer keeps
 * only the files near the reader there. The viewer's own panel searches the
 * lines of every file, so Cmd/Ctrl+F opens that one, on both review pages.
 * The browser's find is still there: press the shortcut again.
 */
(function () {
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');

  class DiffFind {
    /** The shortcut as the help overlay and the button name it. */
    static KEY_LABEL = IS_MAC ? '\u2318F' : 'Ctrl+F';

    /** @param {Object} prManager - the page's PRManager */
    constructor(prManager) {
      this.prManager = prManager;
      this.button = document.getElementById('diff-find-btn');
      this.notice = document.getElementById('diff-find-notice');
      this._returnFocusTo = null;
      this._loading = false;

      // Capture: before the panel's own handler of the same key.
      document.addEventListener('keydown', (event) => this._onKeyDown(event), { capture: true });
      if (this.button) {
        this.button.title = `Find in diff (${DiffFind.KEY_LABEL})`;
        this.button.addEventListener('click', () => {
          if (this.bridge?.isFindOpen()) this.bridge.closeFind();
          else this.open();
        });
      }
    }

    get bridge() {
      return this.prManager.pierreBridge;
    }

    /**
     * Open the panel, or focus it when it is open.
     * @returns {boolean} false when there is no diff to search
     */
    open() {
      if (!this.bridge) return false;
      if (!this.bridge.isFindOpen()) {
        const focused = document.activeElement;
        this._returnFocusTo = focused?.matches('textarea, input, [contenteditable="true"]') ? focused : null;
      }
      return this.bridge.openFind();
    }

    /** @private */
    _onKeyDown(event) {
      const primary = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primary || event.altKey || event.shiftKey || event.key?.toLowerCase() !== 'f') return;
      // Pressed again: the browser's find. The panel would take the key.
      if (this.bridge?.isFindFocused()) {
        event.stopImmediatePropagation();
        return;
      }
      // A dialog, the help overlay or the chat is what the reader is looking
      // at, and the browser's find reaches all of it.
      if (window.ModalDetection?.isModalOpen() || this.prManager.keyboardShortcuts?.isHelpVisible) return;
      if (event.target.closest?.('.chat-panel')) return;
      if (this.open()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }

    /**
     * The panel opened, its query or matches changed, or it closed.
     * @param {Object|undefined} state - undefined: closed
     */
    onChange(state) {
      this.button?.setAttribute('aria-pressed', String(!!state));
      this._updateNotice(!!state);
      if (state) return;
      // Closed from its own keyboard: the viewer has put the focus on the
      // pane. Back to the text the reader was writing, if they were.
      const field = this._returnFocusTo;
      this._returnFocusTo = null;
      const root = this.bridge?.root;
      if (document.activeElement !== root) return;
      // On the pane, for the keys that scroll it, without a focus ring
      // around it: the reader did not go there.
      root.style.outline = 'none';
      root.addEventListener('blur', () => { root.style.outline = ''; }, { once: true });
      if (field) this._focusWhenBack(field, performance.now() + 1000);
    }

    /**
     * Focus a field of the diff once it is in view. Closing takes a reader
     * who has only looked at the first match back to where they were, a
     * frame or two later. One who stepped on or scrolled stays where they
     * are, and must not type into a field they cannot see.
     * @private
     */
    _focusWhenBack(field, until) {
      const root = this.bridge?.root;
      if (document.activeElement !== root) return;
      const pane = root.getBoundingClientRect();
      const box = field.getBoundingClientRect(); // all 0 while it is not on the page
      const inView = box.height > 0 && box.bottom > pane.top && box.top < pane.bottom;
      if (inView) field.focus({ preventScroll: true });
      else if (performance.now() < until) requestAnimationFrame(() => this._focusWhenBack(field, until));
    }

    /** The files whose lines the viewer does not have yet ("Large diff ... Load diff"). */
    _unloadedFiles() {
      return [...(this.bridge?.files.values() || [])].filter(record => record.deferred).map(record => record.id);
    }

    /** @private */
    _updateNotice(open) {
      if (!this.notice) return;
      const count = open ? this._unloadedFiles().length : 0;
      this.notice.hidden = count === 0;
      if (count === 0) {
        this.notice.replaceChildren();
        return;
      }
      if (!this.notice.firstChild) {
        const box = document.createElement('div');
        box.className = 'diff-find-notice-box';
        const text = document.createElement('span');
        text.setAttribute('role', 'status');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm btn-secondary';
        button.addEventListener('click', () => this._loadAndSearch());
        box.append(text, button);
        this.notice.appendChild(box);
      }
      const [text, button] = this.notice.firstChild.children;
      const message = count === 1 ? '1 large diff is not searched' : `${count} large diffs are not searched`;
      if (text.textContent !== message) text.textContent = message;
      button.textContent = this._loading ? 'Loading...' : 'Load and search';
      button.disabled = this._loading;
    }

    /** @private */
    async _loadAndSearch() {
      if (this._loading) return;
      this._loading = true;
      this._updateNotice(true);
      try {
        const files = this._unloadedFiles();
        // Comments and suggestions are put on the loaded diffs once, at the end.
        for (const [index, file] of files.entries()) {
          await this.prManager._materializeDeferredDiff(file, { reanchor: index === files.length - 1 });
        }
      } finally {
        this._loading = false;
        const open = !!this.bridge?.isFindOpen();
        this._updateNotice(open);
        if (open) this.bridge.openFind();
      }
    }
  }

  window.DiffFind = DiffFind;
  if (typeof module !== 'undefined') module.exports = DiffFind;
})();
