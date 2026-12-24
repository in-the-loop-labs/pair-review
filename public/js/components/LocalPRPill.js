// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The GitHub PR of a local review, in the page header: a link to it, and a
 * menu to unlink it or choose another.
 */
class LocalPRPill {
  /**
   * @param {HTMLElement} container - The header item; hidden while there is nothing to show
   * @param {number|string} reviewId
   * @param {(answer: Object) => void} [onAnswer] - Told what the server says about the PR
   */
  constructor(container, reviewId, onAnswer = () => {}) {
    this.container = container;
    this.onAnswer = onAnswer;
    this.url = `/api/local/${reviewId}/associated-pr`;
    this.answer = null;
    this.latest = 0;
    this.busy = false;
    this.menu = null;
    this.closeMenu = null;
  }

  /** Show what the review already stores, until the first lookup answers. */
  showStored(associatedPR) {
    if (associatedPR) this._render({ associatedPR, candidates: [], stored: true });
  }

  /** Ask GitHub again. A lookup never overtakes something the user is doing. */
  async lookUp() {
    if (this.busy) return;
    try {
      await this._request('POST', '/lookup', {});
    } catch (error) {
      console.warn('Could not look up the PR of this review:', error.message);
    }
  }

  async _request(method, path = '', body = undefined) {
    const request = ++this.latest;
    const response = await fetch(this.url + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    const answer = await response.json();
    // A failed lookup still says what is stored for the branch.
    if (request === this.latest && 'associatedPR' in answer) this._render(answer);
    if (!response.ok) throw new Error(answer.error || 'The request failed');
    return answer;
  }

  /** Run something the user asked for, and say so when it did not work. */
  async _act(...request) {
    if (this.busy) return;
    this.busy = true;
    let failed = false;
    try {
      const answer = await this._request(...request);
      if (answer.reason) window.toast?.showError(answer.message);
    } catch (error) {
      failed = true;
      window.toast?.showError(`Could not change the PR: ${error.message}`);
    } finally {
      this.busy = false;
    }
    // This request may have pushed aside a lookup that was still running.
    if (failed) await this.lookUp();
  }

  async _enterNumber() {
    const input = await window.textInputDialog?.show({
      title: 'Link a PR',
      label: 'PR number or URL',
      placeholder: '123',
      confirmText: 'Link'
    });
    this.container.querySelector('button')?.focus();
    if (!input) return;
    const [, number] = input.match(/^#?(\d+)$/) || [];
    await this._act('PUT', '', number ? { number: Number(number) } : { url: input });
  }

  _render(answer) {
    const hadFocus = [this.container, this.menu].some((element) => element?.contains(document.activeElement));
    this.answer = answer;
    this.onAnswer(answer);
    this.closeMenu?.();
    this.container.replaceChildren();
    const { associatedPR: pr, candidates = [], reason } = answer;
    // Nothing to offer: not on GitHub, no token, or not on the review's branch.
    const hidden = !pr && reason && !['host-unknown', 'host-not-configured'].includes(reason);
    this.container.hidden = Boolean(hidden);
    if (hidden) return;

    const pill = document.createElement('span');
    pill.className = 'local-pr-pill';
    this.container.append(pill);

    if (pr) pill.append(this._link(pr));

    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.className = 'local-pr-menu-button';
    menuButton.setAttribute('aria-expanded', 'false');
    if (pr) {
      menuButton.setAttribute('aria-label', 'Change the linked PR');
      menuButton.title = 'Change the linked PR';
    } else {
      pill.classList.add('empty');
      menuButton.append(reason ? 'PR unavailable' : candidates.length > 1 ? `${candidates.length} open PRs` : 'Link PR');
    }
    menuButton.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M4.427 7.427l3.396 3.396a.25.25 0 00.354 0l3.396-3.396A.25.25 0 0011.396 7H4.604a.25.25 0 00-.177.427z"/></svg>');
    menuButton.addEventListener('click', () => (this.closeMenu ? this.closeMenu() : this._openMenu(menuButton)));
    pill.append(menuButton);
    if (hadFocus) menuButton.focus();
  }

  _link(pr) {
    const state = pr.merged ? 'merged' : pr.state;
    const link = document.createElement('a');
    link.className = `local-pr-link state-${state}`;
    // The host is configurable, so its answers do not decide what a click runs.
    if (/^https?:\/\//i.test(pr.url || '')) link.href = pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = `${pr.title || 'PR'} (${state})${pr.author ? ` by ${pr.author}` : ''}`;
    link.setAttribute('aria-label', `PR #${pr.number}: ${link.title}`);
    link.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/></svg>';
    const number = document.createElement('span');
    number.className = 'local-pr-number';
    number.textContent = `#${pr.number}`;
    const title = document.createElement('span');
    title.className = 'local-pr-title';
    title.textContent = pr.title || '';
    link.append(number, title);
    if (state !== 'open') {
      const label = document.createElement('span');
      label.className = 'local-pr-state';
      label.textContent = state;
      link.append(label);
    }
    const drift = state === 'open' && this._drift(pr.drift);
    if (drift) {
      const label = document.createElement('span');
      label.className = 'local-pr-state';
      label.textContent = drift.text;
      link.append(label);
      link.title += `. ${drift.title}`;
      link.setAttribute('aria-label', `PR #${pr.number}: ${link.title}`);
    }
    return link;
  }

  /** How the checkout and the PR differ, or null when they are on the same commit. */
  _drift(drift) {
    if (!drift) return null;
    const { ahead, behind } = drift;
    if (behind === null) return { text: 'behind', title: 'The PR has commits that are not in this checkout' };
    const commits = (n) => `${n} ${n === 1 ? 'commit' : 'commits'}`;
    const text = [ahead && `${ahead} ahead`, behind && `${behind} behind`].filter(Boolean).join(', ');
    const title = [ahead && `This checkout has ${commits(ahead)} the PR does not`,
      behind && `The PR has ${commits(behind)} this checkout does not`].filter(Boolean).join('. ');
    return text ? { text, title } : null;
  }

  /** The header clips what overflows it, so the menu hangs on the page. */
  _openMenu(button) {
    const { associatedPR: pr, candidates = [], unlinked, reason, message } = this.answer;
    const menu = document.createElement('div');
    menu.className = 'local-pr-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', message || 'PR of this review');
    if (!pr && reason) {
      const why = document.createElement('p');
      why.textContent = message;
      menu.append(why);
    }
    const add = (label, action) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = label;
      item.addEventListener('click', () => { this.closeMenu?.(); button.focus(); action(); });
      menu.append(item);
    };
    for (const { number, title } of candidates) add(`Link #${number} ${title}`, () => this._act('PUT', '', { number }));
    add(pr ? 'Link another PR…' : 'Link a PR…', () => this._enterNumber());
    if (pr?.chosen || unlinked || reason === 'host-not-configured') add('Find the PR of this branch', () => this._act('POST', '/lookup', { reset: true }));
    if (pr) add('Unlink this PR', () => this._act('DELETE'));
    document.body.append(menu);
    this.menu = menu;

    const { left, bottom } = button.getBoundingClientRect();
    menu.style.top = `${bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
    button.setAttribute('aria-expanded', 'true');

    const onClick = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) this.closeMenu?.(); };
    const onKey = (event) => {
      const items = [...menu.querySelectorAll('button')];
      const leaving = event.key === 'Tab' && document.activeElement === items.at(event.shiftKey ? 0 : -1);
      if (event.key !== 'Escape' && !leaving) return;
      if (event.key === 'Escape') event.stopPropagation();
      this.closeMenu?.();
      button.focus();
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    this.closeMenu = () => {
      this.closeMenu = null;
      this.menu = null;
      menu.remove();
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
    };
    menu.querySelector('button').focus();
  }
}

window.LocalPRPill = LocalPRPill;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { LocalPRPill };
}
