// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * CouncilConfigTab - what the two council tabs of the analysis dialog share:
 * loading, selecting, saving and deleting councils, the provider and model
 * dropdowns, unsaved-changes tracking and the per-review instructions.
 *
 * A subclass renders its own config shape through _buildHTML(),
 * _setupListeners(panel), _defaultConfig(), _readConfigFromUI(),
 * _applyConfigToUI(config) and _validateConfig(config), and defines:
 *   static COUNCIL_TYPE     - 'council' or 'advanced', the saved type
 *   static AUTO_SAVE_PREFIX - name prefix of a council saved automatically
 *   static ID_PREFIX        - element id prefixes: { actions, text, orchestration }
 *   static INFO_TIP_PREFIX  - prefix that keeps info-tip ids unique on the page
 *   static TIMEOUT_DOM      - see utils/council-timeout.js
 *   static ownsCouncil(c)   - whether this tab can edit a saved council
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

  constructor(modal) {
    this.modal = modal;
    this.councils = [];
    this.selectedCouncilId = null;
    this.providers = {};
    this._injected = false;
    this._councilsLoaded = false;

    // Dirty state tracking
    this._isDirty = false;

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
    }
  }

  /**
   * Load saved councils from the API, keeping those this tab can edit
   */
  async loadCouncils() {
    try {
      const response = await fetch('/api/councils');
      if (!response.ok) throw new Error('Failed to fetch councils');
      const data = await response.json();
      this.councils = (data.councils || []).filter(c => this.constructor.ownsCouncil(c));
      this._councilsLoaded = true;
      this._renderCouncilSelector();
    } catch (error) {
      console.error('Error loading councils:', error);
      this.councils = [];
      if (window.toast) {
        window.toast.showError('Failed to load saved councils');
      }
    }
  }

  /**
   * Get the current council config for submission, in the tab's API format.
   * @returns {Object}
   */
  getCouncilConfig() {
    return this._readConfigFromUI();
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
    const config = this._readConfigFromUI();
    const result = this._validateConfig(config);
    if (!result.valid && window.toast) {
      window.toast.showWarning(result.error);
    }
    return result.valid;
  }

  /**
   * Auto-save council if dirty before analysis starts.
   */
  async autoSaveIfDirty() {
    if (!this._isDirty && this.selectedCouncilId) return;

    const config = this._readConfigFromUI();
    const { valid } = this._validateConfig(config);
    if (!valid) return;

    try {
      const timestamp = this._formatTimestamp(new Date());
      let name;
      if (this.selectedCouncilId) {
        const existing = this.councils.find(c => c.id === this.selectedCouncilId);
        const baseName = (existing?.name || this.constructor.AUTO_SAVE_PREFIX).replace(/\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/, '').trim();
        name = `${baseName} ${timestamp}`;
      } else {
        name = `${this.constructor.AUTO_SAVE_PREFIX} ${timestamp}`;
      }
      await this._postCouncil(name, config);
    } catch (error) {
      console.error('Auto-save council failed (non-blocking):', error);
      if (window.toast) {
        window.toast.showWarning('Council auto-save failed');
      }
    }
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
   * Set the default council ID to pre-select
   */
  setDefaultCouncilId(councilId) {
    this._pendingDefaultCouncilId = councilId;
    // On a cached reopen the councils are already loaded, so loadCouncils() —
    // and the _renderCouncilSelector() call that applies the pending default —
    // will not run again (the modal instance is reused; see AnalysisConfigModal
    // caching on window.analysisConfigModal). Apply it now so the saved/default
    // council is restored instead of being silently dropped onto a blank
    // "+ New Council" selection.
    if (this._councilsLoaded && this._injected) {
      this._renderCouncilSelector();
    }
  }

  /**
   * Reset selection and editor state for a fresh modal open.
   *
   * The AnalysisConfigModal (and therefore this tab) is reused across runs — and
   * in the index/bulk flow, across different repositories. Without this reset a
   * council selected in a previous run (or its pending default / dirty edits)
   * would carry over and could be displayed or submitted for the next batch.
   */
  reset() {
    this.selectedCouncilId = null;
    this._pendingDefaultCouncilId = null;
    this._isDirty = false;
    if (!this._injected) return;
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (selector) {
      selector.value = '';
      selector.classList.add('new-council-selected');
    }
    this._applyConfigToUI(this._defaultConfig());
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

  _populateProviderDropdown(select) {
    const currentValue = select.value;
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

    if (currentValue && providerIds.includes(currentValue)) {
      select.value = currentValue;
    } else if (providerIds.length > 0) {
      select.value = providerIds[0];
    }

    this._updateModelDropdown(select);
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
    const providerId = providerSelect.value;
    const provider = this.providers[providerId];
    if (!provider) return;

    const container = providerSelect.closest('.voice-row');
    const modelSelect = container?.querySelector('.voice-model');
    if (!modelSelect) return;

    const currentModel = modelSelect.value;
    const models = [...(provider.models || [])].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    modelSelect.innerHTML = '';
    for (const model of models) {
      const opt = document.createElement('option');
      opt.value = model.id;
      opt.textContent = model.name;
      opt.dataset.tier = model.tier;
      modelSelect.appendChild(opt);
    }

    if (currentModel && models.some(m => m.id === currentModel)) {
      modelSelect.value = currentModel;
    } else {
      const defaultModel = models.find(m => m.default) || models[0];
      if (defaultModel) modelSelect.value = defaultModel.id;
    }

    // Auto-set tier
    const tierSelect = container?.querySelector('.voice-tier');
    if (tierSelect) {
      const selectedModel = models.find(m => m.id === modelSelect.value);
      if (selectedModel) tierSelect.value = selectedModel.tier || 'balanced';
    }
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

    const currentValue = selector.value;
    selector.innerHTML = '<option value="" class="council-option-new">+ New Council</option>';
    for (const council of this.councils) {
      const opt = document.createElement('option');
      opt.value = council.id;
      opt.textContent = council.name;
      selector.appendChild(opt);
    }

    // Apply pending default
    if (this._pendingDefaultCouncilId) {
      const pendingId = this._pendingDefaultCouncilId;
      this._pendingDefaultCouncilId = null;

      const council = this.councils.find(c => c.id === pendingId);
      if (council) {
        selector.value = pendingId;
        this.selectedCouncilId = pendingId;
        selector.classList.remove('new-council-selected');
        this._applyConfigToUI(council.config);
        this._markClean();
        return;
      }
    }

    if (currentValue) selector.value = currentValue;
    selector.classList.toggle('new-council-selected', !selector.value);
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

    if (saveBtn) {
      saveBtn.disabled = !this._isDirty || !this.selectedCouncilId;
    }
    if (saveAsBtn) {
      const config = this._readConfigFromUI();
      const { valid } = this._validateConfig(config);
      saveAsBtn.disabled = !valid;
    }
    if (deleteBtn) {
      deleteBtn.disabled = !this.selectedCouncilId;
    }

    this._updateDirtyHint();
  }

  _updateDirtyHint() {
    const container = this.modal.querySelector('#council-footer-left');
    if (!container) return;
    // The activeTab check is handled by AnalysisConfigModal now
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

  async _saveCouncil() {
    const config = this._readConfigFromUI();
    const { valid } = this._validateConfig(config);
    if (!valid) {
      if (window.toast) window.toast.showWarning('At least one review level must be enabled.');
      return;
    }
    if (this.selectedCouncilId) {
      try {
        await this._putCouncil(this.selectedCouncilId, config);
      } catch (error) {
        console.error('Error saving council:', error);
        if (window.toast) window.toast.showError('Failed to save council');
      }
    } else {
      this._saveCouncilAs();
    }
  }

  async _saveCouncilAs() {
    const config = this._readConfigFromUI();
    const { valid } = this._validateConfig(config);
    if (!valid) {
      if (window.toast) window.toast.showWarning('At least one review level must be enabled.');
      return;
    }

    const dialog = window.textInputDialog;
    if (!dialog) return;
    const currentCouncil = this.selectedCouncilId
      ? this.councils.find(c => c.id === this.selectedCouncilId)
      : null;
    let name;
    while (true) {
      name = await dialog.show({
        title: 'Save Council As',
        label: 'Council name',
        placeholder: 'Enter a name for this council',
        value: name || currentCouncil?.name || '',
        confirmText: 'Save',
        confirmClass: 'btn-primary'
      });
      if (!name) return;
      const duplicate = this.councils.find(c => c.name.toLowerCase() === name.toLowerCase());
      if (!duplicate) break;
      if (window.toast) window.toast.showWarning('A council with that name already exists.');
    }
    try {
      await this._postCouncil(name, config);
    } catch (error) {
      console.error('Error saving council:', error);
      if (window.toast) window.toast.showError('Failed to save council');
    }
  }

  async _putCouncil(councilId, config) {
    const response = await fetch(`/api/councils/${councilId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, type: this.constructor.COUNCIL_TYPE })
    });
    if (!response.ok) {
      throw new Error(`PUT /api/councils/${councilId} failed: ${response.status}`);
    }
    this._markClean();
    await this.loadCouncils();
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (selector) {
      selector.value = this.selectedCouncilId;
      selector.classList.remove('new-council-selected');
    }
  }

  async _postCouncil(name, config) {
    const response = await fetch('/api/councils', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, config, type: this.constructor.COUNCIL_TYPE })
    });
    if (!response.ok) {
      throw new Error(`POST /api/councils failed: ${response.status}`);
    }
    const data = await response.json();
    this.selectedCouncilId = data.council.id;
    this._markClean();
    await this.loadCouncils();
    const selector = this.modal.querySelector(this._id('actions', 'selector'));
    if (selector) {
      selector.value = this.selectedCouncilId;
      selector.classList.remove('new-council-selected');
    }
  }

  async _exportCouncil() {
    const config = this._readConfigFromUI();
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      if (window.toast) window.toast.showSuccess('Council config copied to clipboard');
    } catch (error) {
      console.error('Failed to copy to clipboard:', error);
      if (window.toast) window.toast.showError('Failed to copy to clipboard');
    }
  }

  async _deleteCouncil() {
    if (!this.selectedCouncilId) return;

    const council = this.councils.find(c => c.id === this.selectedCouncilId);
    const councilName = council?.name || 'this council';

    const confirmDlg = window.confirmDialog;
    if (!confirmDlg) return;
    const result = await confirmDlg.show({
      title: 'Delete Council',
      message: `Are you sure you want to delete "${councilName}"?`,
      confirmText: 'Delete',
      confirmClass: 'btn-danger'
    });
    if (result !== 'confirm') return;

    try {
      const response = await fetch(`/api/councils/${this.selectedCouncilId}`, { method: 'DELETE' });
      if (!response.ok) {
        throw new Error(`DELETE /api/councils/${this.selectedCouncilId} failed: ${response.status}`);
      }

      this.selectedCouncilId = null;
      this._applyConfigToUI(this._defaultConfig());
      this._markClean();
      await this.loadCouncils();

      const selector = this.modal.querySelector(this._id('actions', 'selector'));
      if (selector) {
        selector.value = '';
        selector.classList.add('new-council-selected');
      }
      this._updateSaveButtonStates();

      if (window.toast) window.toast.showSuccess('Council deleted');
    } catch (error) {
      console.error('Error deleting council:', error);
      if (window.toast) window.toast.showError('Failed to delete council');
    }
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
