// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * CouncilConfigTab - what the two council tabs of the analysis dialog share:
 * loading, selecting, saving and deleting councils, the provider and model
 * dropdowns, unsaved-changes tracking and the per-review instructions.
 *
 * A subclass renders its own config shape through _buildHTML(),
 * _setupListeners(panel), _defaultConfig(), _readConfigFromUI(),
 * _applyConfigToUI(config, saved) and _validateConfig(config), and defines:
 *   static COUNCIL_TYPE     - 'council' or 'advanced', the saved type
 *   static AUTO_SAVE_PREFIX - name prefix of a council saved automatically
 *   static ID_PREFIX        - element id prefixes: { actions, text, orchestration }
 *   static INFO_TIP_PREFIX  - prefix that keeps info-tip ids unique on the page
 *   static TIMEOUT_DOM      - see utils/council-timeout.js
 *   static ownsCouncil(c)   - whether this tab can edit a saved council
 *
 * The form cannot show everything a council may hold: a provider can be
 * unavailable, a model gone, a key unknown. So a row filled from a saved council
 * keeps its saved voice, and reading the form changes only the fields the user
 * changed (see _fillVoice and _readVoice).
 *
 * The settings page hosts a tab outside the dialog, to edit one council. A hosted
 * tab has no council selector, none of the buttons next to it, and no per-review
 * instructions: its host decides which council it shows and when it is saved.
 */
class CouncilConfigTab {
  /** Info circle SVG icon for section tooltips */
  static INFO_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>`;

  /** Speech bubble SVG icon (outline) */
  static SPEECH_BUBBLE_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.5 0v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25H2.75a.25.25 0 0 0-.25.25Z"/></svg>`;

  /** Speech bubble SVG icon (solid/filled) */
  static SPEECH_BUBBLE_SVG_SOLID = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2.75 1C1.784 1 1 1.784 1 2.75v7.5c0 .966.784 1.75 1.75 1.75H4v1.543a1.458 1.458 0 0 0 2.487 1.03L9.06 12h4.19A1.75 1.75 0 0 0 15 10.25v-7.5A1.75 1.75 0 0 0 13.25 1H2.75Z"/></svg>`;

  /** Clock SVG icon for per-voice timeout toggle */
  static CLOCK_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z"/></svg>`;

  /** Default timeout in milliseconds (10 minutes) */
  static DEFAULT_TIMEOUT = 600000;

  /** How long a request to the councils API may take, in milliseconds */
  static REQUEST_TIMEOUT = 15000;

  /**
   * Build an info-tip toggle button
   * @param {string} id - Unique identifier for aria-controls linkage
   * @returns {string} HTML string
   */
  static buildInfoTipButton(id) {
    return `<button class="info-tip-toggle" aria-controls="info-tip-${this.INFO_TIP_PREFIX}${id}" aria-expanded="false" title="More info">${this.INFO_ICON_SVG}</button>`;
  }

  /**
   * Build a hidden info-tip content block
   * @param {string} id - Unique identifier matching the toggle button
   * @param {string} text - Explanation text (may contain HTML)
   * @returns {string} HTML string
   */
  static buildInfoTipContent(id, text) {
    return `<div class="info-tip-content" id="info-tip-${this.INFO_TIP_PREFIX}${id}" style="display:none">${text}</div>`;
  }

  /**
   * @param {HTMLElement} modal - Element that contains the tab's panel
   * @param {Object} [host] - Set outside the analysis dialog
   * @param {function(string): Promise<string|null>} host.askName - Asks for the name
   *   of a new council, given a suggestion; null when the user cancels
   */
  constructor(modal, host = null) {
    this.modal = modal;
    this._host = host;
    this.councils = [];
    this.selectedCouncilId = null;
    this.providers = {};
    this._injected = false;
    this._councilsLoaded = false;

    // Dirty state tracking
    this._isDirty = false;

    this._savedConfig = null; // config of the saved council on screen
    this._shown = '';         // the form as it was filled, to detect edits
    this._pending = null;     // the running request; the panel is locked meanwhile
    this._resets = 0;         // tells a request that the dialog was closed or opened again

    // Character limit constants for custom instructions
    this.CHAR_LIMIT = 5000;
    this.CHAR_WARNING_THRESHOLD = 4500;

    // Default orchestration fallback
    this._defaultProvider = 'claude';
    this._defaultModel = 'sonnet';
  }

  /** The tab's own panel inside the dialog. */
  _panel() {
    return this.modal.querySelector(`#${this.constructor.TIMEOUT_DOM.panelId}`);
  }

  /** Selector for one of the tab's elements; `group` is a key of ID_PREFIX. */
  _id(group, name) {
    return `#${this.constructor.ID_PREFIX[group]}-${name}`;
  }

  /**
   * Build the tab inside its panel.
   * Called by AnalysisConfigModal after the tab panels are created.
   * @param {HTMLElement} panel - The tab's panel element
   */
  inject(panel) {
    if (this._injected) return;
    if (!panel) return;

    panel.innerHTML = this._buildHTML();
    this._mountTimeoutSelects(panel);
    this._setupListeners(panel);
    this._injected = true;
    this._markClean();
  }

  /**
   * Load providers data (reuses the modal's loaded providers)
   * @param {Object} providers - Provider definitions from AnalysisConfigModal
   */
  setProviders(providers) {
    this.providers = providers || {};
    if (this._injected) {
      this._updateAllVoiceDropdowns();
      this._updateSaveButtonStates();
    }
  }

  /**
   * Load saved councils from the API, keeping those this tab can edit. A failed
   * load keeps the councils known so far.
   */
  async loadCouncils() {
    await this.whenIdle();
    return this._locked(async () => {
      const resets = this._resets;
      try {
        const response = await this._fetch('/api/councils');
        if (!response.ok) throw new Error('Failed to fetch councils');
        const data = await response.json();
        if (resets !== this._resets) return; // the dialog was opened again, and loads its own
        this.councils = (data.councils || []).filter(c => this.constructor.ownsCouncil(c));
        this._councilsLoaded = true;
      } catch (error) {
        console.error('Error loading councils:', error);
        if (resets !== this._resets) return;
        if (window.toast) window.toast.showError('Failed to load saved councils');
      }
      this._renderCouncilSelector();
    });
  }

  /** fetch() that gives up after REQUEST_TIMEOUT, so that the panel always unlocks. */
  _fetch(url, options) {
    return fetch(url, { ...options, signal: AbortSignal.timeout(this.constructor.REQUEST_TIMEOUT) });
  }

  /** The dialog closed: what still runs may finish, but not prompt or change the form. */
  detach() {
    this._resets++;
  }

  /** Resolves once no request is running. */
  async whenIdle() {
    while (this._pending) await this._pending;
  }

  /**
   * Run a request with the panel locked, so nothing can be edited or selected
   * that the request's result would then overwrite. Does nothing while another
   * request runs.
   * @param {function(): Promise} work
   * @returns {Promise} What `work` resolves to
   */
  async _locked(work) {
    if (this._pending) return;
    const panel = this._panel();
    if (panel) panel.inert = true;
    const running = work();
    this._pending = running.catch(() => {});
    try {
      return await running;
    } finally {
      this._pending = null;
      if (panel) panel.inert = false;
    }
  }

  _selectedCouncil() {
    return this.councils.find(c => c.id === this.selectedCouncilId);
  }

  /**
   * Get the current council config for submission: a saved council without edits
   * as it is stored, otherwise what the form says.
   * @returns {Object}
   */
  getCouncilConfig() {
    const council = this._isDirty ? null : this._selectedCouncil();
    return council ? council.config : this._readConfigFromUI();
  }

  /**
   * Get selected council ID
   * @returns {string|null}
   */
  getSelectedCouncilId() {
    return this.selectedCouncilId;
  }

  /**
   * Validate the current config.
   * @returns {boolean} true if valid
   */
  validate() {
    return !!this._validConfig();
  }

  /**
   * Save the council on screen as a new one before an analysis, unless it is
   * already saved as it is.
   */
  async autoSaveIfDirty() {
    await this.whenIdle();
    if (!this._isDirty && this.selectedCouncilId) return;

    const config = this._readConfigFromUI();
    if (!this._validateConfig(config).valid) return;

    const prefix = this.constructor.AUTO_SAVE_PREFIX;
    const baseName = (this._selectedCouncil()?.name || prefix).replace(/\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/, '').trim();
    await this._locked(async () => {
      try {
        await this._postCouncil(`${baseName} ${this._formatTimestamp(new Date())}`, config);
      } catch (error) {
        console.error('Auto-save council failed (non-blocking):', error);
        if (window.toast) window.toast.showWarning('Council auto-save failed');
      }
    });
  }

  /**
   * Set repo instructions in the council tab
   */
  setRepoInstructions(text) {
    const panel = this._panel();
    if (!panel) return;

    const banner = panel.querySelector(this._id('text', 'repo-instructions-banner'));
    const repoText = panel.querySelector(this._id('text', 'repo-instructions-text'));

    if (text) {
      if (banner) banner.style.display = 'flex';
      if (repoText) repoText.textContent = text;
    } else {
      if (banner) banner.style.display = 'none';
    }
  }

  /**
   * Set last used custom instructions
   */
  setLastInstructions(text) {
    const panel = this._panel();
    if (!panel) return;

    const textarea = panel.querySelector(this._id('text', 'custom-instructions'));
    if (textarea) {
      textarea.value = text || '';
      this._updateCharCount(textarea.value.length);
    }
  }

  /**
   * Set default orchestration provider/model
   */
  setDefaultOrchestration(provider, model) {
    this._defaultProvider = provider || 'claude';
    this._defaultModel = model || 'sonnet';
  }

  /**
   * Set the council to pre-select once the councils are loaded.
   */
  setDefaultCouncilId(councilId) {
    this._pendingDefaultCouncilId = councilId;
  }

  /**
   * Reset selection and editor state for a fresh modal open.
   *
   * The AnalysisConfigModal (and therefore this tab) is reused across runs — and
   * in the index/bulk flow, across different repositories. Without this reset a
   * council selected in a previous run (or its pending default / dirty edits)
   * would carry over and could be displayed or submitted for the next batch.
   * The councils are loaded again too: they may have been changed elsewhere.
   */
  reset() {
    this.selectedCouncilId = null;
    this._pendingDefaultCouncilId = null;
    this._councilsLoaded = false;
    this._resets++;
    this._isDirty = false;
    if (!this._injected) return;
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (selector) {
      selector.value = '';
      selector.classList.add('new-council-selected');
    }
    this._show(this._defaultConfig());
    this._markClean();
  }

  /**
   * Whether the config has unsaved changes
   */
  get isDirty() {
    return this._isDirty;
  }

  _formatTimestamp(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  /**
   * Mount all TimeoutSelect instances on the panel.
   * Called after HTML is injected into the DOM.
   * @param {HTMLElement} panel
   */
  _mountTimeoutSelects(panel) {
    // Orchestration timeout (mounted first so its mount-point is removed from the DOM)
    const orchMount = panel.querySelector(this._id('orchestration', 'orchestration-timeout-mount'));
    if (orchMount) {
      TimeoutSelect.mount(orchMount, {
        className: this.constructor.TIMEOUT_DOM.timeoutClass,
        id: this.constructor.TIMEOUT_DOM.orchestrationTimeoutId,
        title: 'Consolidation timeout',
      });
    }

    // Per-reviewer timeouts (any that exist from default config).
    // The orchestration mount is already removed above, so no exclusion needed.
    panel.querySelectorAll(`.${this.constructor.TIMEOUT_DOM.timeoutClass}-mount`).forEach(mount => {
      TimeoutSelect.mount(mount, {
        className: this.constructor.TIMEOUT_DOM.timeoutClass,
        title: 'Per-reviewer timeout',
      });
    });
  }

  _buildInstructionsHTML() {
    if (this._host) return '';
    return `
      <div class="council-review-divider">
        <span class="divider-label">This Review</span>
      </div>
      <section class="config-section">
        <h4 class="section-title">
          Custom Instructions
          <span class="section-hint">(optional)</span>
          ${this.constructor.buildInfoTipButton('custom-instructions')}
        </h4>
        ${this.constructor.buildInfoTipContent('custom-instructions', 'Free-form guidance sent to every reviewer in this review. Use this to focus the review on what matters most &mdash; e.g., "Pay extra attention to error handling" or "This is a security-critical change."')}
        <div class="instructions-container">
          <div class="repo-instructions-banner" id="${this.constructor.ID_PREFIX.text}-repo-instructions-banner" style="display: none;">
            <div class="banner-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                <path d="M2 2.5A2.5 2.5 0 014.5 0h8.75a.75.75 0 01.75.75v12.5a.75.75 0 01-.75.75h-2.5a.75.75 0 110-1.5h1.75v-2h-8a1 1 0 00-.714 1.7.75.75 0 01-1.072 1.05A2.495 2.495 0 012 11.5v-9zm10.5-1h-8a1 1 0 00-1 1v6.708A2.486 2.486 0 014.5 9h8V1.5zM5 12.25v3.25a.25.25 0 00.4.2l1.45-1.087a.25.25 0 01.3 0L8.6 15.7a.25.25 0 00.4-.2v-3.25a.25.25 0 00-.25-.25h-3.5a.25.25 0 00-.25.25z"/>
              </svg>
            </div>
            <div class="banner-content">
              <span class="banner-label">Repository default instructions active</span>
              <button class="banner-toggle" id="${this.constructor.ID_PREFIX.text}-toggle-repo-instructions" title="Show repository instructions">
                <span>View</span>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M6.22 3.22a.75.75 0 011.06 0l4.25 4.25a.75.75 0 010 1.06l-4.25 4.25a.75.75 0 01-1.06-1.06L9.94 8 6.22 4.28a.75.75 0 010-1.06z"/>
                </svg>
              </button>
            </div>
          </div>
          <div class="repo-instructions-expanded" id="${this.constructor.ID_PREFIX.text}-repo-instructions-expanded" style="display: none;">
            <div class="expanded-header">
              <span>Repository Instructions</span>
              <button class="collapse-btn" id="${this.constructor.ID_PREFIX.text}-collapse-repo-instructions" title="Collapse">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M3.72 8.72a.75.75 0 011.06 0L8 11.94l3.22-3.22a.75.75 0 111.06 1.06l-4.25 4.25a.75.75 0 01-1.06 0L3.72 9.78a.75.75 0 010-1.06z"/>
                </svg>
              </button>
            </div>
            <div class="expanded-content" id="${this.constructor.ID_PREFIX.text}-repo-instructions-text"></div>
          </div>
          <textarea
            id="${this.constructor.ID_PREFIX.text}-custom-instructions"
            class="instructions-textarea"
            data-no-dirty
            placeholder="Add specific guidance for this review...&#10;&#10;Examples:&#10;&#8226; Pay extra attention to the authentication logic&#10;&#8226; Check for proper error handling in the API calls&#10;&#8226; This is a performance-critical section"
            rows="4"
          ></textarea>
          <div class="instructions-footer">
            <span class="char-count" id="${this.constructor.ID_PREFIX.text}-char-count-container">
              <span id="${this.constructor.ID_PREFIX.text}-char-count">0</span> / 5,000 characters
            </span>
          </div>
        </div>
      </section>
    `;
  }

  _updateOrchestrationInstructionsIcon(panel, value) {
    const iconBtn = panel.querySelector(this._id('orchestration', 'orchestration-instructions-toggle'));
    if (!iconBtn) return;

    const hasContent = value.trim().length > 0;
    iconBtn.innerHTML = hasContent
      ? this.constructor.SPEECH_BUBBLE_SVG_SOLID
      : this.constructor.SPEECH_BUBBLE_SVG;
    iconBtn.classList.toggle('has-instructions', hasContent);
  }

  _updateAllVoiceDropdowns() {
    const panel = this._panel();
    if (!panel) return;

    panel.querySelectorAll('.voice-provider').forEach(select => {
      this._populateProviderDropdown(select);
    });
  }

  /**
   * Fill the form from a config.
   * @param {Object} config
   * @param {boolean} [saved] - Whether it is a saved council's config, which the
   *   form must not lose anything of
   */
  _show(config, saved = false) {
    this._savedConfig = saved ? config : null;
    this._applyConfigToUI(config, saved);
    this._panel()?.querySelectorAll('.voice-row').forEach(row => {
      if (row._saved) row._saved.form = this._formVoice(row);
    });
    this._shown = JSON.stringify(this._readConfigFromUI());
  }

  /** Whether the user changed the form since it was filled or saved. */
  _hasEdits() {
    return this._isDirty && JSON.stringify(this._readConfigFromUI()) !== this._shown;
  }

  /**
   * Fill a row's provider, model and tier. A saved voice is remembered on the
   * row, and shown even if its provider or model can no longer be chosen.
   */
  _fillVoice(row, voice, saved) {
    const providerSelect = row.querySelector('.voice-provider');
    const modelSelect = row.querySelector('.voice-model');
    const tierSelect = row.querySelector('.voice-tier');
    row._saved = saved ? { voice } : null;
    if (modelSelect) modelSelect.innerHTML = '';
    this._populateProviderDropdown(providerSelect, voice.provider);
    providerSelect.dataset.previousProvider = providerSelect.value;
    const modelId = this._savedModelId(providerSelect, voice.model);
    if (modelSelect && [...modelSelect.options].some(o => o.value === modelId)) modelSelect.value = modelId;
    if (tierSelect) tierSelect.value = voice.tier || 'balanced';
  }

  /** What a row's controls say, whether or not it was filled from a saved voice. */
  _formVoice(row) {
    const { orchestrationRowId, orchestrationTimeoutId, timeoutClass, voiceWrapperClass } = this.constructor.TIMEOUT_DOM;
    const panel = this._panel();
    const isOrchestration = row.id === orchestrationRowId;
    const wrapper = isOrchestration ? panel : row.closest(`.${voiceWrapperClass}`);
    const timeoutEl = wrapper.querySelector(isOrchestration ? `#${orchestrationTimeoutId}` : `.${timeoutClass}`);
    const instructions = wrapper.querySelector(isOrchestration
      ? this._id('orchestration', 'orchestration-instructions')
      : '.voice-instructions-input');
    const provider = row.querySelector('.voice-provider')?.value;
    return {
      provider,
      model: row.querySelector('.voice-model')?.value,
      tier: row.querySelector('.voice-tier')?.value,
      timeout: timeoutEl ? parseInt(timeoutEl.value, 10) : this.constructor.DEFAULT_TIMEOUT,
      customInstructions: (isOrchestration || this._takesInstructions(provider)) && instructions?.value?.trim() || undefined
    };
  }

  /** Whether a reviewer on this provider can have its own instructions. */
  _takesInstructions(_providerId) {
    return true;
  }

  /** The voice a row stands for: its saved voice with the fields the user changed. */
  _readVoice(row) {
    const form = this._formVoice(row);
    const saved = row._saved;
    const voice = { ...saved?.voice };
    const newProvider = form.provider !== saved?.form?.provider;
    for (const [key, value] of Object.entries(form)) {
      if (!newProvider && value === saved.form[key]) continue;
      if (value === undefined) delete voice[key];
      else voice[key] = value;
    }
    return voice;
  }

  /** The voices of the given rows, without rows that have nothing to choose. */
  _readVoices(rows) {
    return [...rows].map(row => this._readVoice(row)).filter(v => v.provider && v.model);
  }

  /** The consolidation row's voice, or the default when it has nothing to choose. */
  _readConsolidation(fallback) {
    const row = this._panel().querySelector(`#${this.constructor.TIMEOUT_DOM.orchestrationRowId}`);
    return (row && this._readVoices([row])[0]) || fallback;
  }

  _populateProviderDropdown(select, wanted = select.value) {
    const isConsolidation = select.dataset.target === 'orchestration';
    select.innerHTML = '';
    const providerIds = Object.keys(this.providers).filter(id => {
      const p = this.providers[id];
      if (p.availability && !p.availability.available) return false;
      if (isConsolidation && p.capabilities?.consolidation === false) return false;
      return true;
    }).sort((a, b) => (this.providers[a].name || a).localeCompare(this.providers[b].name || b));

    for (const id of providerIds) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = this.providers[id].name;
      select.appendChild(opt);
    }

    const savedId = select.closest('.voice-row')?._saved?.voice.provider;
    if (savedId && !providerIds.includes(savedId)) {
      this._addUnavailable(select, savedId, this.providers[savedId]?.name);
      providerIds.push(savedId);
    }

    if (wanted && providerIds.includes(wanted)) {
      select.value = wanted;
    } else if (providerIds.length > 0) {
      select.value = providerIds[0];
    }

    this._updateModelDropdown(select);
  }

  /** Offer a saved choice that cannot be chosen anew. */
  _addUnavailable(select, id, name) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = `${name || id} (unavailable)`;
    select.appendChild(opt);
  }

  /**
   * The canonical id for a saved model under the row's provider: a saved council
   * may name an alias (an older generation kept as an alias of its successor),
   * and the dropdown lists only canonical ids.
   */
  _savedModelId(providerSelect, modelId) {
    const models = this.providers[providerSelect.value]?.models;
    const resolve = (typeof window !== 'undefined' && window.canonicalModelId) || require('../utils/provider-model.js').canonicalModelId;
    return resolve(models, modelId) || modelId;
  }

  _updateModelDropdown(providerSelect) {
    const row = providerSelect.closest('.voice-row');
    const modelSelect = row?.querySelector('.voice-model');
    if (!modelSelect) return;

    const currentModel = modelSelect.value;
    const models = [...(this.providers[providerSelect.value]?.models || [])].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    modelSelect.innerHTML = '';
    for (const model of models) {
      const opt = document.createElement('option');
      opt.value = model.id;
      opt.textContent = model.name;
      opt.dataset.tier = model.tier || 'balanced';
      modelSelect.appendChild(opt);
    }

    const ids = models.map(m => m.id);
    let fallback = (models.find(m => m.default) || models[0])?.id;
    const saved = row._saved?.voice;
    if (saved?.model && saved.provider === providerSelect.value) {
      fallback = this._savedModelId(providerSelect, saved.model);
      if (!ids.includes(fallback)) {
        this._addUnavailable(modelSelect, fallback);
        ids.push(fallback);
      }
    }
    modelSelect.value = ids.includes(currentModel) ? currentModel : (fallback ?? '');

    // A new model brings its own tier; refilling the list must not reset a chosen one.
    if (modelSelect.value !== currentModel) this._syncTierToModel(modelSelect);
  }

  /**
   * Sync the tier dropdown to the selected model's recommended tier.
   * Called when the user manually changes the model dropdown.
   * @param {HTMLSelectElement} modelSelect - The model dropdown that changed
   */
  _syncTierToModel(modelSelect) {
    const container = modelSelect.closest('.voice-row');
    const tierSelect = container?.querySelector('.voice-tier');
    if (!tierSelect) return;

    const selectedOption = modelSelect.options[modelSelect.selectedIndex];
    const tier = selectedOption?.dataset?.tier;
    if (tier) {
      tierSelect.value = tier;
    }
  }

  _renderCouncilSelector() {
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (!selector) return;

    selector.innerHTML = '<option value="" class="council-option-new">+ New Council</option>';
    for (const council of this.councils) {
      const opt = document.createElement('option');
      opt.value = council.id;
      opt.textContent = council.source === 'file' ? `${council.name} (shared)` : council.name;
      selector.appendChild(opt);
    }

    // Councils kept from an earlier open may be out of date: wait for the new list.
    const pendingId = this._councilsLoaded ? this._pendingDefaultCouncilId : null;
    if (this._councilsLoaded) this._pendingDefaultCouncilId = null;
    if (pendingId && this.councils.some(c => c.id === pendingId) && !this._hasEdits()) {
      this._selectCouncil(pendingId);
      return;
    }

    if (this.selectedCouncilId && !this._selectedCouncil()) {
      this.selectedCouncilId = null;
      this._markDirty();
    }
    this._syncSelector();
  }

  _syncSelector() {
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (!selector) return;
    selector.value = this.selectedCouncilId || '';
    selector.classList.toggle('new-council-selected', !this.selectedCouncilId);
  }

  /** Show a saved council, or a blank one for null. */
  _selectCouncil(councilId) {
    this.selectedCouncilId = councilId;
    const council = this._selectedCouncil();
    if (council) {
      this._show(council.config, true);
      this._markClean();
    } else {
      this._show(this._defaultConfig());
      this._markDirty();
    }
    this._syncSelector();
  }

  /** The user picked another council: ask before dropping unsaved edits. */
  async _onCouncilPicked(councilId) {
    if (this._pending) return this._syncSelector();
    if (this._hasEdits()) {
      this._syncSelector();
      const resets = this._resets;
      const discard = await this._confirm({
        title: 'Discard changes?',
        message: 'The changes to this council have not been saved.',
        confirmText: 'Discard'
      });
      if (!discard || resets !== this._resets) return;
    }
    this._selectCouncil(councilId);
  }

  async _confirm(options) {
    if (!window.confirmDialog) return false;
    return await window.confirmDialog.show({ confirmClass: 'btn-danger', focusCancel: true, ...options }) === 'confirm';
  }

  _markDirty() {
    this._isDirty = true;
    this._updateSaveButtonStates();
  }

  _markClean() {
    this._isDirty = false;
    this._updateSaveButtonStates();
  }

  _updateSaveButtonStates() {
    const panel = this._panel();
    if (!panel) return;

    const saveBtn = panel.querySelector(this._id('actions', 'save-btn'));
    const saveAsBtn = panel.querySelector(this._id('actions', 'save-as-btn'));
    const deleteBtn = panel.querySelector(this._id('actions', 'delete-btn'));

    // A council from a file is read-only: Save As makes an own copy.
    const isShared = this._selectedCouncil()?.source === 'file';
    if (saveBtn) {
      saveBtn.disabled = !this._isDirty || !this.selectedCouncilId || isShared;
    }
    if (saveAsBtn) {
      const config = this._readConfigFromUI();
      const { valid } = this._validateConfig(config);
      saveAsBtn.disabled = !valid;
    }
    if (deleteBtn) {
      deleteBtn.disabled = !this.selectedCouncilId || isShared;
    }

    this._updateDirtyHint();
  }

  _updateDirtyHint() {
    const container = this.modal.querySelector('#council-footer-left');
    // Both tabs share the footer: only the open one may change it.
    if (!container || this._panel()?.style.display === 'none') return;
    container.style.display = this._isDirty ? '' : 'none';
  }

  _updateCharCount(count) {
    const panel = this._panel();
    if (!panel) return;

    const charCountEl = panel.querySelector(this._id('text', 'char-count'));
    const charCountContainer = panel.querySelector(this._id('text', 'char-count-container'));
    const textarea = panel.querySelector(this._id('text', 'custom-instructions'));
    const submitBtn = this.modal.querySelector('[data-action="submit"]');

    if (charCountEl) {
      charCountEl.textContent = count.toLocaleString();
    }

    const isOverLimit = count > this.CHAR_LIMIT;
    const isNearLimit = count > this.CHAR_WARNING_THRESHOLD && count <= this.CHAR_LIMIT;

    if (charCountContainer) {
      charCountContainer.classList.remove('char-count-warning', 'char-count-error');
      if (isOverLimit) charCountContainer.classList.add('char-count-error');
      else if (isNearLimit) charCountContainer.classList.add('char-count-warning');
    }

    if (textarea) {
      textarea.classList.remove('textarea-warning', 'textarea-error');
      if (isOverLimit) textarea.classList.add('textarea-error');
      else if (isNearLimit) textarea.classList.add('textarea-warning');
    }

    if (submitBtn) {
      submitBtn.disabled = isOverLimit;
      submitBtn.title = isOverLimit
        ? 'Custom instructions exceed 5,000 character limit'
        : 'Start Analysis (Cmd/Ctrl+Enter)';
    }
  }

  /** @returns {Promise<boolean>} Whether the council was really saved */
  async _saveCouncil() {
    return this._locked(() => this._save());
  }

  async _saveCouncilAs() {
    return this._locked(() => this._saveAs());
  }

  /** The form's config, or null after telling the user why it cannot be saved. */
  _validConfig() {
    const config = this._readConfigFromUI();
    const { valid, error } = this._validateConfig(config);
    if (valid) return config;
    if (window.toast) window.toast.showWarning(error);
    return null;
  }

  async _save() {
    const council = this._selectedCouncil();
    if (!council) return this._saveAs();
    if (council.source === 'file') return this._saveAs(`${council.name} (copy)`);
    const config = this._validConfig();
    if (!config) return false;

    const resets = this._resets;
    try {
      const url = `/api/councils/${encodeURIComponent(council.id)}`;
      const response = await this._fetch(url);
      const deleted = response.status === 404;
      if (!response.ok && !deleted) throw new Error(`GET ${url} failed: ${response.status}`);
      const current = deleted ? null : (await response.json()).council;
      // The same config as ours is an earlier save of it whose answer got lost.
      const changed = deleted || ![council.config, config].some(c => JSON.stringify(c) === JSON.stringify(current.config));

      if (changed && resets !== this._resets) {
        // The dialog was closed meanwhile: too late to ask.
        if (window.toast) window.toast.showWarning(`"${council.name}" was not saved: it was changed or deleted elsewhere.`);
        return false;
      }
      if (deleted) {
        if (window.toast) window.toast.showWarning('This council was deleted. Save it as a new one to keep it.');
        this.councils = this.councils.filter(c => c.id !== council.id);
        this._renderCouncilSelector();
        return await this._saveAs(council.name, resets);
      }
      if (changed && !await this._confirm({
        title: 'Overwrite newer changes?',
        message: `"${council.name}" was changed elsewhere since you opened it. Saving replaces those changes.`,
        confirmText: 'Overwrite'
      })) return false;
      await this._putCouncil(council.id, config, resets);
      return true;
    } catch (error) {
      console.error('Error saving council:', error);
      if (window.toast) window.toast.showError('Failed to save council');
      return false;
    }
  }

  async _saveAs(name = this._selectedCouncil()?.name || '', resets = this._resets) {
    const config = this._validConfig();
    if (!config) return false;

    name = await this._askName(name);
    if (!name) return false;
    try {
      await this._postCouncil(name, config, resets);
      return true;
    } catch (error) {
      console.error('Error saving council:', error);
      if (window.toast) window.toast.showError('Failed to save council');
      return false;
    }
  }

  /** Ask for a name no other council has; null when the user cancels. */
  async _askName(name) {
    if (this._host) return this._host.askName(name);
    const dialog = window.textInputDialog;
    if (!dialog) return null;
    while (true) {
      name = await dialog.show({
        title: 'Save Council As',
        label: 'Council name',
        placeholder: 'Enter a name for this council',
        value: name,
        confirmText: 'Save',
        confirmClass: 'btn-primary'
      });
      if (!name) return null;
      if (!this.councils.some(c => c.name.toLowerCase() === name.toLowerCase())) return name;
      if (window.toast) window.toast.showWarning('A council with that name already exists.');
    }
  }

  async _putCouncil(councilId, config, resets) {
    const url = `/api/councils/${encodeURIComponent(councilId)}`;
    const response = await this._fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, type: this.constructor.COUNCIL_TYPE })
    });
    if (!response.ok) throw new Error(`PUT ${url} failed: ${response.status}`);
    this._showSaved((await response.json()).council, resets);
  }

  async _postCouncil(name, config, resets = this._resets) {
    const response = await this._fetch('/api/councils', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, config, type: this.constructor.COUNCIL_TYPE })
    });
    if (!response.ok) throw new Error(`POST /api/councils failed: ${response.status}`);
    this._showSaved((await response.json()).council, resets);
  }

  /** The council on screen is now saved as this one, unless the dialog was closed meanwhile. */
  _showSaved(council, resets) {
    this.councils = [council, ...this.councils.filter(c => c.id !== council.id)];
    if (resets !== this._resets) return;
    this.selectedCouncilId = council.id;
    this._show(council.config, true);
    this._markClean();
    this._renderCouncilSelector();
  }

  /** Download the council on screen as a council document, and copy it. */
  async _exportCouncil() {
    const council = this._selectedCouncil();
    const config = council && !this._isDirty ? council.config : this._validConfig();
    if (!config) return;
    await CouncilConfigTab.exportCouncil({ name: council?.name || 'Untitled Council', type: this.constructor.COUNCIL_TYPE, config });
  }

  /** @param {{name: string, type: string, config: Object}} council */
  static async exportCouncil(council) {
    const { buildCouncilDocument, councilFilename } = (typeof window !== 'undefined' && window.CouncilDocument) || require('../utils/council-document.js');
    const json = JSON.stringify(buildCouncilDocument(council), null, 2);

    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = councilFilename(council.name);
    link.click();
    // Not at once: that can cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    let copied = true;
    try {
      await navigator.clipboard.writeText(json);
    } catch {
      copied = false;
    }
    if (window.toast) window.toast.showSuccess(copied ? 'Council exported and copied to clipboard' : 'Council exported');
  }

  async _deleteCouncil() {
    return this._locked(async () => {
      const council = this._selectedCouncil();
      const resets = this._resets;
      if (!council || !await this._confirm({
        title: 'Delete Council',
        message: `Are you sure you want to delete "${council.name}"?`,
        confirmText: 'Delete'
      })) return;

      try {
        const url = `/api/councils/${encodeURIComponent(council.id)}`;
        const response = await this._fetch(url, { method: 'DELETE' });
        if (!response.ok && response.status !== 404) throw new Error(`DELETE ${url} failed: ${response.status}`);
      } catch (error) {
        console.error('Error deleting council:', error);
        if (window.toast) window.toast.showError('Failed to delete council');
        return;
      }
      this.councils = this.councils.filter(c => c.id !== council.id);
      if (resets !== this._resets) return;
      this.selectedCouncilId = null;
      this._show(this._defaultConfig());
      this._markClean();
      this._renderCouncilSelector();
      if (window.toast) window.toast.showSuccess('Council deleted');
    });
  }
}

// Shared timeout methods (public/js/utils/council-timeout.js). In the browser the
// util's <script> tag loads first; unit tests load it via require().
((typeof window !== 'undefined' && window.CouncilTimeout) || require('../utils/council-timeout.js')).mixInto(CouncilConfigTab);

if (typeof window !== 'undefined') {
  window.CouncilConfigTab = CouncilConfigTab;
}

// Export for unit testing (Node/CommonJS environment)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CouncilConfigTab };
}
