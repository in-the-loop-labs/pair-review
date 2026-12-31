// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * CouncilManager - the "Councils" section of the global settings page: the list
 * of all councils, and an editor for one of them at a time.
 *
 * The editor is the matching council tab of the analysis dialog, hosted here (see
 * CouncilConfigTab). Councils from files are read-only: they can be duplicated and
 * exported.
 *
 * While something runs or a dialog is open, the section is inert, so there is only
 * ever one action at a time. Names are untrusted text and never become HTML.
 */

/* global window, document, fetch, module */

class CouncilManager {
  /**
   * @param {HTMLElement} container
   * @param {Object} page - What the page knows
   * @param {function(): Array<Object>} page.getProviders - Analysis providers
   * @param {function(): {provider: string, model: string}} page.getDefaultModel - What
   *   the first reviewer of a new council runs
   * @param {function(string): boolean} page.isDefault - Whether a council is the
   *   default for analysis
   * @param {function(string, string): Object} page.resolveModelDisplay - see CouncilCard
   * @param {function(Array<Object>)} page.onCouncils - Called with every loaded list
   */
  constructor(container, page) {
    this._page = page;
    this._councils = [];
    this._failed = false;   // whether the last load failed
    this._expanded = new Set();
    this._editor = null;    // { council, tab, element, heading, save } while one is open

    this._root = this._element('div', 'council-manager');
    this._root.append(this._element('p', 'council-manager__note', 'Loading councils…'));
    container.replaceChildren(this._root);

    this._onBeforeUnload = (event) => {
      if (this._editor?.tab._hasEdits()) event.preventDefault();
    };
    window.addEventListener('beforeunload', this._onBeforeUnload);

    this.ready = this._load().then(() => this._render());
  }

  destroy() {
    window.removeEventListener('beforeunload', this._onBeforeUnload);
    this._editor?.tab.detach();
    this._editor = null;
    this._root.remove();
  }

  // --- Requests ---

  async _request(path, method = 'GET', body = undefined) {
    const response = await fetch(`/api/councils${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(window.CouncilConfigTab.REQUEST_TIMEOUT)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `The server answered ${response.status}`);
    return data;
  }

  /** A failed load keeps the councils known so far. */
  async _load() {
    try {
      const { councils } = await this._request('');
      // Councils saved before there were types have none; they are advanced ones.
      this._councils = councils.map(c => ({ ...c, type: c.type || 'advanced' })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      this._failed = false;
      if (this._root.isConnected) this._page.onCouncils(councils);
    } catch (error) {
      console.error('Error loading councils:', error);
      this._failed = true;
    }
  }

  // --- Actions ---

  /**
   * Run one action with the section inert, then put the focus where it says.
   * @param {function(): Promise<HTMLElement|undefined>} work
   */
  async _run(work) {
    if (this._root.inert) return;
    this._root.inert = true;
    let target;
    try {
      target = await work();
    } finally {
      this._root.inert = false;
    }
    // Not when the user has gone on to another part of the page.
    const active = document.activeElement;
    if (!active || active === document.body || active.closest('.modal-overlay')) target?.focus();
  }

  /** Run a row's action on the council as it is now, not as it was listed. */
  _act(id, action, work) {
    return this._run(async () => {
      const { name } = this._councils.find(c => c.id === id);
      await this._load();
      const council = this._councils.find(c => c.id === id);
      if (council && !this._failed) await work(council);
      else if (!council) window.toast.showWarning(`"${name}" no longer exists.`);
      this._render();
      return this._editor?.heading || this._button(id, action);
    });
  }

  /** Send a change, say how it went, and load what is true now. */
  async _change(request, done, failed) {
    try {
      await request();
      window.toast.showSuccess(done);
    } catch (error) {
      console.error(`${failed}:`, error);
      window.toast.showError(`${failed}: ${error.message}`);
    }
    await this._load();
  }

  /**
   * Ask for a council name that no other council has.
   * @param {string} action - What the name is for: the dialog's title and button
   * @param {string} name - Suggestion
   * @param {string} [ownId] - The council that may keep its name
   * @returns {Promise<string|null>} null when the user cancels
   */
  async _askName(action, name, ownId) {
    const { foldName } = window.CouncilDocument;
    while (true) {
      name = await window.textInputDialog.show({
        title: `${action} council`,
        label: 'Council name',
        placeholder: 'Enter a name for this council',
        value: name,
        confirmText: action
      });
      if (!name) return null;
      await this._load();
      if (!this._councils.some(c => c.id !== ownId && foldName(c.name) === foldName(name))) return name;
      window.toast.showWarning(`Another council is already named "${name}".`);
    }
  }

  async _rename(council) {
    const name = await this._askName('Rename', council.name, council.id);
    if (!name || name === council.name) return;
    await this._change(() => this._request(`/${encodeURIComponent(council.id)}`, 'PUT', { name }),
      `Renamed to "${name}"`, `Failed to rename "${council.name}"`);
  }

  async _duplicate({ name: original, type, config }) {
    const name = await this._askName('Duplicate', `${original} (copy)`);
    if (!name) return;
    const { normalizeCouncilConfig } = window.CouncilDocument;
    await this._change(() => this._request('', 'POST', { name, type, config: normalizeCouncilConfig(config, type) }),
      `"${name}" created`, `Failed to duplicate "${original}"`);
  }

  async _delete({ id, name }) {
    const consequence = this._page.isDefault(id)
      ? '\n\nIt is your default for analysis. Without it, analyses use the default provider and model.'
      : '';
    const answer = await window.confirmDialog.show({
      title: 'Delete council?',
      message: `"${name}" will be deleted. This cannot be undone.${consequence}`,
      confirmText: 'Delete',
      focusCancel: true
    });
    if (answer !== 'confirm') return;
    await this._change(() => this._request(`/${encodeURIComponent(id)}`, 'DELETE'),
      `"${name}" deleted`, `Failed to delete "${name}"`);
  }

  // --- Editor ---

  /** @param {Object} council - A saved council, or only a type for a new one */
  _openEditor(council) {
    const isNew = !council.id;
    const badge = window.CouncilDropdown.typeBadge(council.type);
    const label = isNew ? `new ${badge.label} council` : council.name;

    const element = this._element('div', 'council-manager__editor');
    const heading = this._element('h3', 'council-manager__heading', isNew ? `New ${badge.label} council` : council.name);
    heading.tabIndex = -1;
    const TabClass = window.AdvancedConfigTab.ownsCouncil(council) ? window.AdvancedConfigTab : window.VoiceCentricConfigTab;
    const panel = this._element('div', 'council-manager__panel');
    panel.id = TabClass.TIMEOUT_DOM.panelId;
    const footer = this._element('div', 'council-manager__footer');
    const save = this._element('button', 'council-manager__btn council-manager__btn--primary', 'Save');
    save.setAttribute('aria-label', `Save ${label}`);
    save.addEventListener('click', () => this._saveEditor());
    const back = this._element('button', 'council-manager__btn', 'Back');
    back.setAttribute('aria-label', `Back to the list from ${label}`);
    back.addEventListener('click', () => this._back());
    footer.append(save, back);
    element.append(heading, panel, footer);

    const tab = new TabClass(element, {
      askName: name => this._askName('Save', name || council.name || '')
    });
    tab.inject(panel);
    tab.setProviders(Object.fromEntries(this._page.getProviders().map(p => [p.id, p])));
    const { provider, model } = this._page.getDefaultModel();
    tab.setDefaultOrchestration(provider, model);
    tab.reset();
    if (!isNew) {
      tab.councils = [council];
      tab._selectCouncil(council.id);
    }

    // The tab's own listeners are on the panel, so they have run by now.
    const update = () => { save.disabled = !isNew && !tab._hasEdits(); };
    for (const type of ['input', 'change', 'click']) element.addEventListener(type, update);
    update();

    this._editor = { council, tab, element, heading, save };
  }

  _saveEditor() {
    return this._run(async () => {
      const editor = this._editor;
      const saved = await editor.tab._saveCouncil();
      if (this._editor !== editor) return undefined; // destroyed meanwhile
      if (!saved) return editor.save;
      const { id, name } = editor.tab._selectedCouncil();
      window.toast.showSuccess(`"${name}" saved`);
      return this._closeEditor(id);
    });
  }

  _back() {
    return this._run(async () => {
      const { tab, council, heading } = this._editor;
      if (tab._hasEdits()) {
        const answer = await window.confirmDialog.show({
          title: 'Discard changes?',
          message: council.id ? `The changes to "${council.name}" have not been saved.` : 'The new council has not been saved.',
          confirmText: 'Discard',
          focusCancel: true
        });
        if (answer !== 'confirm') return heading;
      }
      return this._closeEditor(council.id);
    });
  }

  /** @returns {Promise<HTMLElement>} The control to focus in the list */
  async _closeEditor(id) {
    this._editor.tab.detach();
    this._editor = null;
    await this._load();
    this._render();
    return this._button(id, 'edit');
  }

  // --- Rendering ---

  _element(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    if (tag === 'button') element.type = 'button';
    return element;
  }

  /** A row's button, or what is left to press when the row is gone. */
  _button(id, action) {
    return [...this._root.querySelectorAll(`[data-action="${action}"]`)].find(b => b.dataset.id === id)
      || this._root.querySelector('.council-manager__new > summary, .council-manager__retry');
  }

  _render() {
    if (this._editor) this._root.replaceChildren(this._editor.element);
    else if (this._failed) this._root.replaceChildren(...this._buildFailure());
    else this._root.replaceChildren(this._buildList(), this._buildNew());
  }

  _buildFailure() {
    const note = this._element('p', 'council-manager__note council-manager__note--error', 'Your councils could not be loaded.');
    note.setAttribute('role', 'alert');
    const retry = this._element('button', 'council-manager__btn council-manager__retry', 'Try again');
    retry.setAttribute('aria-label', 'Try again to load your councils');
    retry.addEventListener('click', () => this._run(async () => {
      await this._load();
      this._render();
      return this._button();
    }));
    return [note, retry];
  }

  _buildList() {
    if (!this._councils.length) {
      return this._element('p', 'council-manager__note', 'No councils yet. Choose a type to create your first one.');
    }
    const list = this._element('ul', 'council-manager__list');
    list.append(...this._councils.map(council => this._buildRow(council)));
    return list;
  }

  _buildRow(council) {
    const { id, name } = council;
    const row = this._element('li', 'council-manager__row');

    const details = this._element('details', 'council-manager__details');
    details.open = this._expanded.has(id);
    details.addEventListener('toggle', () => this._expanded[details.open ? 'add' : 'delete'](id));
    const summary = this._element('summary', 'council-manager__summary');
    const label = this._element('span', 'council-manager__name', name);
    label.title = name;
    const badge = window.CouncilDropdown.typeBadge(council.type);
    summary.append(label, this._element('span', `council-type-badge ${badge.cssClass}`, badge.label));
    summary.insertAdjacentHTML('beforeend', window.CouncilDropdown.sharedBadge(council));
    const card = this._element('div', 'council-manager__card');
    new window.CouncilCard({ container: card, resolveModelDisplay: this._page.resolveModelDisplay }).render({
      ...council, config: window.CouncilDocument.normalizeCouncilConfig(council.config, council.type)
    });
    details.append(summary, card);

    const actions = this._element('div', 'council-manager__actions');
    const add = (action, text, work) => {
      const button = this._element('button', `council-manager__btn council-manager__btn--${action}`, text);
      button.dataset.id = id;
      button.dataset.action = action;
      button.setAttribute('aria-label', `${text} ${name}`);
      button.addEventListener('click', () => this._act(id, action, work));
      actions.append(button);
    };
    const isShared = council.source === 'file';
    if (!isShared) {
      add('edit', 'Edit', c => this._openEditor(c));
      add('rename', 'Rename', c => this._rename(c));
    }
    add('duplicate', 'Duplicate', c => this._duplicate(c));
    add('export', 'Export', c => window.CouncilConfigTab.exportCouncil(c));
    if (!isShared) add('delete', 'Delete', c => this._delete(c));

    row.append(details, actions);
    return row;
  }

  _buildNew() {
    const details = this._element('details', 'council-manager__new');
    details.open = !this._councils.length;
    const types = this._element('div', 'council-manager__types');
    for (const [type, description] of [
      ['council', 'The same reviewers look at every level of the review.'],
      ['advanced', 'Each level of the review has its own reviewers.']
    ]) {
      const button = this._element('button', 'council-manager__type');
      button.append(
        this._element('strong', '', `${window.CouncilDropdown.typeBadge(type).label} council`),
        this._element('span', '', description)
      );
      button.addEventListener('click', () => this._run(async () => {
        this._openEditor({ type });
        this._render();
        return this._editor.heading;
      }));
      types.append(button);
    }
    details.append(this._element('summary', 'council-manager__btn', 'New council'), types);
    return details;
  }
}

if (typeof window !== 'undefined') {
  window.CouncilManager = CouncilManager;
}

// Export for unit testing (Node/CommonJS environment)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CouncilManager };
}
