// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Voice-Centric Council Configuration Tab
 *
 * Provides the "Council" tab in the AnalysisConfigModal. This is a simpler
 * alternative to the Advanced (level-centric) tab: reviewers are listed flat,
 * and global level toggles (L1/L2/L3) apply to every reviewer uniformly.
 */
class VoiceCentricConfigTab extends ((typeof window !== 'undefined' && window.CouncilConfigTab) || require('./CouncilConfigTab.js').CouncilConfigTab) {
  static COUNCIL_TYPE = 'council';
  static AUTO_SAVE_PREFIX = 'Council';
  static ID_PREFIX = { actions: 'vc-council', text: 'vc', orchestration: 'vc' };
  static INFO_TIP_PREFIX = 'vc-';

  static ownsCouncil(council) {
    return council.type === 'council';
  }

  /** DOM shape for the shared timeout mixin (see utils/council-timeout.js) */
  static TIMEOUT_DOM = {
    panelId: 'tab-panel-council',
    voiceWrapperClass: 'vc-reviewer',
    voiceKeys: ['index'],
    timeoutClass: 'vc-timeout',
    orchestrationTimeoutId: 'vc-orchestration-timeout',
    orchestrationToggleId: 'vc-orchestration-timeout-toggle',
    orchestrationRowId: 'vc-orchestration-voice',
  };

  /**
   * @param {Object} config
   * @returns {{ valid: boolean, error: string|null }}
   */
  _validateConfig(config) {
    // At least one level must be enabled
    // Voice-centric format: levels values are booleans (true/false)
    const hasEnabledLevel = Object.values(config.levels).some(l =>
      typeof l === 'boolean' ? l : l?.enabled
    );
    if (!hasEnabledLevel) {
      return { valid: false, error: 'At least one review level must be enabled.' };
    }
    // Must have at least one reviewer
    const reviewerCount = this._getReviewerCount();
    if (reviewerCount === 0) {
      return { valid: false, error: 'At least one reviewer is required.' };
    }
    return { valid: true, error: null };
  }

  // --- Private methods ---

  _buildHTML() {
    return `
      <section class="config-section">
        <h4 class="section-title">Council ${VoiceCentricConfigTab.buildInfoTipButton('council')}</h4>
        ${VoiceCentricConfigTab.buildInfoTipContent('council', 'A Review Council runs your code review through multiple AI models in parallel, then consolidates their findings. Different models catch different issues, giving you broader coverage than a single reviewer.')}
        <div class="council-selector-row">
          <select id="vc-council-selector" class="council-select new-council-selected">
            <option value="" class="council-option-new">+ New Council</option>
          </select>
          <button class="btn btn-sm btn-save-council" id="vc-council-save-btn" title="Save" disabled>Save</button>
          <button class="btn btn-sm btn-secondary" id="vc-council-save-as-btn" title="Save As" disabled>Save As</button>
          <button class="btn btn-sm btn-secondary" id="vc-council-export-btn" title="Copy config JSON to clipboard">Export</button>
          <button class="btn btn-sm btn-icon-danger" id="vc-council-delete-btn" title="Delete council" disabled>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d="M11 1.75V3h2.25a.75.75 0 010 1.5H2.75a.75.75 0 010-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75zM6.5 1.75a.25.25 0 01.25-.25h2.5a.25.25 0 01.25.25V3h-3V1.75zM4.496 6.675l.66 6.6a.25.25 0 00.249.225h5.19a.25.25 0 00.249-.225l.66-6.6a.75.75 0 011.492.149l-.66 6.6A1.748 1.748 0 0110.595 15h-5.19a1.75 1.75 0 01-1.741-1.575l-.66-6.6a.75.75 0 111.492-.15z"/>
            </svg>
          </button>
        </div>
      </section>

      <section class="config-section">
        <h4 class="section-title">Reviewers ${VoiceCentricConfigTab.buildInfoTipButton('reviewers')}</h4>
        ${VoiceCentricConfigTab.buildInfoTipContent('reviewers', 'Each reviewer runs the analysis independently using its own AI model. Adding multiple reviewers with different models gives broader coverage &mdash; different models catch different issues.')}
        <div class="voice-list" id="vc-reviewer-list">
          ${this._buildReviewerRowHTML(0)}
        </div>
        <button class="btn btn-sm btn-icon add-voice-btn" id="vc-add-reviewer-btn" title="Add Reviewer">+</button>
      </section>

      <section class="config-section">
        <h4 class="section-title">Review Levels ${VoiceCentricConfigTab.buildInfoTipButton('levels')}</h4>
        ${VoiceCentricConfigTab.buildInfoTipContent('levels', 'Select which analysis levels to run. All reviewers will run the same levels. Level 1 focuses on the diff itself, Level 2 adds file context, and Level 3 analyzes against the full codebase.')}
        <div class="vc-level-toggles">
          <label class="remember-toggle vc-level-toggle">
            <input type="checkbox" class="vc-level-checkbox" data-level="1" checked />
            <span class="toggle-switch"></span>
            <span class="toggle-label">Level 1 &mdash; Changes in Isolation</span>
          </label>
          <label class="remember-toggle vc-level-toggle">
            <input type="checkbox" class="vc-level-checkbox" data-level="2" checked />
            <span class="toggle-switch"></span>
            <span class="toggle-label">Level 2 &mdash; File Context</span>
          </label>
          <label class="remember-toggle vc-level-toggle">
            <input type="checkbox" class="vc-level-checkbox" data-level="3" checked />
            <span class="toggle-switch"></span>
            <span class="toggle-label">Level 3 &mdash; Codebase Context</span>
          </label>
        </div>
      </section>

      <section class="config-section">
        <h4 class="section-title">Consolidation ${VoiceCentricConfigTab.buildInfoTipButton('consolidation')}</h4>
        ${VoiceCentricConfigTab.buildInfoTipContent('consolidation', 'The consolidation model merges findings from all reviewers into a single coherent review.')}
        <p class="section-hint-text">Model used for cross-reviewer consolidation</p>
        <div class="orchestration-card" id="vc-orchestration-card">
          <div class="voice-row" id="vc-orchestration-voice">
            <select class="voice-provider" data-target="orchestration"></select>
            <select class="voice-model" data-target="orchestration"></select>
            <select class="voice-tier" data-target="orchestration">
              <option value="fast">Fast</option>
              <option value="balanced" selected>Balanced</option>
              <option value="thorough">Thorough</option>
            </select>
            <span class="vc-timeout-mount" id="vc-orchestration-timeout-mount"></span>
            <button class="toggle-timeout-icon" id="vc-orchestration-timeout-toggle" title="Consolidation timeout">${VoiceCentricConfigTab.CLOCK_SVG}</button>
            <button class="toggle-instructions-icon" id="vc-orchestration-instructions-toggle" title="Consolidation instructions">${VoiceCentricConfigTab.SPEECH_BUBBLE_SVG}</button>
          </div>
          <div class="voice-instructions-area" id="vc-orchestration-instructions-area" style="display:none">
            <textarea class="voice-instructions-input" id="vc-orchestration-instructions" placeholder="Consolidation instructions (e.g., Prefer security findings over style nits)" rows="2"></textarea>
          </div>
        </div>
      </section>

      ${this._buildInstructionsHTML()}
    `;
  }

  _buildReviewerRowHTML(index) {
    return `
      <div class="participant-wrapper vc-reviewer" data-index="${index}">
        <div class="participant-card">
          <div class="voice-row" data-index="${index}">
            <select class="voice-provider" data-index="${index}"></select>
            <select class="voice-model" data-index="${index}"></select>
            <select class="voice-tier" data-index="${index}">
              <option value="fast">Fast</option>
              <option value="balanced" selected>Balanced</option>
              <option value="thorough">Thorough</option>
            </select>
            <span class="vc-timeout-mount" data-index="${index}"></span>
            <button class="toggle-timeout-icon" data-index="${index}" title="Per-reviewer timeout">${VoiceCentricConfigTab.CLOCK_SVG}</button>
            <button class="toggle-instructions-icon" data-index="${index}" title="Per-reviewer instructions">${VoiceCentricConfigTab.SPEECH_BUBBLE_SVG}</button>
          </div>
          <div class="voice-instructions-area" data-index="${index}" style="display:none">
            <textarea class="voice-instructions-input" data-index="${index}" placeholder="Per-reviewer instructions (e.g., Focus on security)" rows="2"></textarea>
          </div>
        </div>
        <button class="btn btn-sm btn-icon remove-voice-btn" data-index="${index}" title="Remove Reviewer">&minus;</button>
      </div>
    `;
  }

  _setupListeners(panel) {
    // Council selector
    panel.querySelector('#vc-council-selector')?.addEventListener('change', (e) => {
      this.selectedCouncilId = e.target.value || null;
      e.target.classList.toggle('new-council-selected', !this.selectedCouncilId);
      if (this.selectedCouncilId) {
        const council = this.councils.find(c => c.id === this.selectedCouncilId);
        if (council) {
          this._applyConfigToUI(council.config);
          this._markClean();
        }
      } else {
        this._applyConfigToUI(this._defaultConfig());
        this._markDirty();
      }
      this._updateSaveButtonStates();
    });

    // Save button
    panel.querySelector('#vc-council-save-btn')?.addEventListener('click', () => this._saveCouncil());
    // Save As button
    panel.querySelector('#vc-council-save-as-btn')?.addEventListener('click', () => this._saveCouncilAs());
    // Export button
    panel.querySelector('#vc-council-export-btn')?.addEventListener('click', () => this._exportCouncil());
    // Delete button
    panel.querySelector('#vc-council-delete-btn')?.addEventListener('click', () => this._deleteCouncil());

    // Add reviewer button
    panel.querySelector('#vc-add-reviewer-btn')?.addEventListener('click', () => this._addReviewer());

    // Delegate remove reviewer and toggle instructions
    panel.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.remove-voice-btn');
      if (removeBtn) {
        this._removeReviewer(removeBtn.dataset.index);
      }

      const toggleBtn = e.target.closest('.toggle-instructions-icon');
      if (toggleBtn) {
        // Orchestration instructions toggle (no data-index)
        if (toggleBtn.id === 'vc-orchestration-instructions-toggle') {
          const area = panel.querySelector('#vc-orchestration-instructions-area');
          if (area) {
            const isHidden = area.style.display === 'none';
            area.style.display = isHidden ? '' : 'none';
            if (isHidden) {
              const textarea = area.querySelector('#vc-orchestration-instructions');
              if (textarea) textarea.focus();
            }
          }
        } else {
          // Per-reviewer instructions toggle
          const idx = toggleBtn.dataset.index;
          const wrapper = panel.querySelector(`.vc-reviewer[data-index="${idx}"]`);
          const area = wrapper?.querySelector(`.voice-instructions-area[data-index="${idx}"]`);
          if (area) {
            const isHidden = area.style.display === 'none';
            area.style.display = isHidden ? '' : 'none';
            if (isHidden) {
              const textarea = area.querySelector('.voice-instructions-input');
              if (textarea) textarea.focus();
            }
          }
        }
      }

      // Toggle timeout dropdown via clock icon
      const clockBtn = e.target.closest('.toggle-timeout-icon');
      if (clockBtn) {
        // Orchestration timeout toggle
        if (clockBtn.id === 'vc-orchestration-timeout-toggle') {
          const timeoutSelect = panel.querySelector('#vc-orchestration-timeout');
          if (timeoutSelect) {
            const isHidden = timeoutSelect.style.display === 'none';
            timeoutSelect.style.display = isHidden ? '' : 'none';
          }
        } else {
          const idx = clockBtn.dataset.index;
          const wrapper = panel.querySelector(`.vc-reviewer[data-index="${idx}"]`);
          const timeoutSelect = wrapper?.querySelector(`.vc-timeout[data-index="${idx}"]`);
          if (timeoutSelect) {
            const isHidden = timeoutSelect.style.display === 'none';
            timeoutSelect.style.display = isHidden ? '' : 'none';
          }
        }
      }

      // Info-tip toggles
      const infoBtn = e.target.closest('.info-tip-toggle');
      if (infoBtn) {
        const targetId = infoBtn.getAttribute('aria-controls');
        const content = panel.querySelector(`#${targetId}`);
        if (content) {
          const isHidden = content.style.display === 'none';
          content.style.display = isHidden ? '' : 'none';
          infoBtn.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
          infoBtn.classList.toggle('active', isHidden);
        }
      }
    });

    // Update speech bubble icon based on textarea content
    panel.addEventListener('input', (e) => {
      if (e.target.classList.contains('voice-instructions-input')) {
        // Orchestration instructions textarea
        if (e.target.id === 'vc-orchestration-instructions') {
          this._updateOrchestrationInstructionsIcon(panel, e.target.value);
        } else {
          const idx = e.target.dataset.index;
          this._updateInstructionsIcon(panel, idx, e.target.value);
        }
      }
    });

    // Provider change -> update model dropdowns + executable state + timeout default
    panel.addEventListener('change', (e) => {
      if (e.target.classList.contains('voice-provider')) {
        this._updateModelDropdown(e.target);
        this._updateExecutableState(e.target);
        this._updateLevelToggleState();
        this._applyProviderDefaultTimeout(e.target);
      }
      // Model change -> update tier to match model's recommended tier
      if (e.target.classList.contains('voice-model')) {
        this._syncTierToModel(e.target);
      }
      // Timeout change -> update clock icon styling
      if (e.target.classList.contains('vc-timeout')) {
        if (e.target.id === 'vc-orchestration-timeout') {
          this._updateOrchestrationTimeoutIcon(panel, e.target.value);
        } else {
          const idx = e.target.dataset.index;
          this._updateTimeoutIcon(panel, { index: idx }, e.target.value);
        }
      }
    });

    // Dirty state tracking
    panel.addEventListener('change', (e) => {
      if (e.target.id === 'vc-council-selector') return; // council selector has its own clean/dirty logic
      if (e.target.matches('select, input[type="checkbox"]') || e.target.classList.contains('vc-timeout')) {
        this._markDirty();
      }
    });
    panel.addEventListener('input', (e) => {
      if (e.target.matches('textarea') && !('noDirty' in e.target.dataset)) {
        this._markDirty();
      }
    });

    // Custom instructions char count
    const customTextarea = panel.querySelector('#vc-custom-instructions');
    customTextarea?.addEventListener('input', () => {
      this._updateCharCount(customTextarea.value.length);
    });

    // Repo instructions toggle
    panel.querySelector('#vc-toggle-repo-instructions')?.addEventListener('click', () => {
      panel.querySelector('#vc-repo-instructions-banner').style.display = 'none';
      panel.querySelector('#vc-repo-instructions-expanded').style.display = 'block';
    });
    panel.querySelector('#vc-collapse-repo-instructions')?.addEventListener('click', () => {
      panel.querySelector('#vc-repo-instructions-banner').style.display = 'flex';
      panel.querySelector('#vc-repo-instructions-expanded').style.display = 'none';
    });
  }

  _getReviewerCount() {
    const list = this.modal.querySelector('#vc-reviewer-list');
    return list ? list.querySelectorAll('.vc-reviewer').length : 0;
  }

  _addReviewer() {
    const list = this.modal.querySelector('#vc-reviewer-list');
    if (!list) return;

    const index = list.querySelectorAll('.vc-reviewer').length;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this._buildReviewerRowHTML(index);
    while (wrapper.firstChild) {
      list.appendChild(wrapper.firstChild);
    }

    // Mount the TimeoutSelect for the new reviewer
    const mount = list.querySelector(`.vc-timeout-mount[data-index="${index}"]`);
    if (mount) {
      TimeoutSelect.mount(mount, { className: 'vc-timeout', title: 'Per-reviewer timeout' });
    }

    // Populate provider dropdown and update executable state
    const newProviderSelect = list.querySelector(`.voice-provider[data-index="${index}"]`);
    if (newProviderSelect) {
      this._populateProviderDropdown(newProviderSelect);
      this._applyProviderDefaultTimeout(newProviderSelect);
      this._updateExecutableState(newProviderSelect);
    }

    this._updateRemoveButtonVisibility();
    this._updateLevelToggleState();
    this._markDirty();
  }

  _removeReviewer(index) {
    const list = this.modal.querySelector('#vc-reviewer-list');
    if (!list) return;

    const reviewers = list.querySelectorAll('.vc-reviewer');
    if (reviewers.length <= 1) return;

    const wrapper = list.querySelector(`.vc-reviewer[data-index="${index}"]`);
    if (wrapper) wrapper.remove();

    this._reindexReviewers();
    this._updateRemoveButtonVisibility();
    this._updateLevelToggleState();
    this._markDirty();
  }

  _reindexReviewers() {
    const list = this.modal.querySelector('#vc-reviewer-list');
    if (!list) return;

    list.querySelectorAll('.vc-reviewer').forEach((wrapper, newIndex) => {
      wrapper.dataset.index = newIndex;
      wrapper.querySelectorAll('[data-index]').forEach(el => {
        el.dataset.index = newIndex;
      });
    });
  }

  _updateRemoveButtonVisibility() {
    const list = this.modal.querySelector('#vc-reviewer-list');
    if (!list) return;

    const reviewers = list.querySelectorAll('.vc-reviewer');
    const single = reviewers.length <= 1;
    reviewers.forEach(wrapper => {
      const btn = wrapper.querySelector('.remove-voice-btn');
      if (btn) btn.style.visibility = single ? 'hidden' : 'visible';
    });
  }

  _updateInstructionsIcon(panel, index, value) {
    const wrapper = panel.querySelector(`.vc-reviewer[data-index="${index}"]`);
    const iconBtn = wrapper?.querySelector(`.toggle-instructions-icon[data-index="${index}"]`);
    if (!iconBtn) return;

    const hasContent = value.trim().length > 0;
    iconBtn.innerHTML = hasContent
      ? VoiceCentricConfigTab.SPEECH_BUBBLE_SVG_SOLID
      : VoiceCentricConfigTab.SPEECH_BUBBLE_SVG;
    iconBtn.classList.toggle('has-instructions', hasContent);
  }

  // --- Dropdown / model management ---

  /**
   * Update UI state for a reviewer row based on whether its provider is executable.
   * Hides the tier dropdown and shows a note for executable providers.
   * @param {HTMLSelectElement} providerSelect - The provider dropdown that changed
   */
  _updateExecutableState(providerSelect) {
    const providerId = providerSelect.value;
    const provider = this.providers[providerId];
    const isExecutable = provider?.isExecutable || false;
    const noCustomInstructions = provider?.capabilities?.custom_instructions === false;
    const container = providerSelect.closest('.voice-row');
    if (!container) return;

    const tierSelect = container.querySelector('.voice-tier');
    if (tierSelect) {
      tierSelect.style.display = isExecutable ? 'none' : '';
    }

    // Hide per-reviewer instructions toggle and area when provider doesn't support them
    const idx = providerSelect.dataset?.index;
    const instrToggle = container.querySelector(`.toggle-instructions-icon[data-index="${idx}"]`);
    if (instrToggle) {
      instrToggle.style.display = noCustomInstructions ? 'none' : '';
    }
    const instrArea = container.querySelector(`.voice-instructions-area[data-index="${idx}"]`);
    if (instrArea && noCustomInstructions) {
      instrArea.style.display = 'none';
    }

    // Add or remove the executable note
    let note = container.querySelector('.executable-note');
    if (isExecutable && !note) {
      note = document.createElement('span');
      note.className = 'executable-note';
      note.textContent = 'External tool';
      note.title = 'External tool \u2014 runs its own analysis pipeline';
      container.appendChild(note);
    } else if (!isExecutable && note) {
      note.remove();
    }
  }

  /**
   * Update level toggle state based on whether all voices are executable.
   * If all voices are executable, disable level checkboxes and show a note.
   * If any native voice is present, re-enable.
   */
  _updateLevelToggleState() {
    const panel = this.modal.querySelector('#tab-panel-council');
    if (!panel) return;

    const reviewers = panel.querySelectorAll('.vc-reviewer');
    let allExecutable = reviewers.length > 0;
    reviewers.forEach(wrapper => {
      const providerSelect = wrapper.querySelector('.voice-provider');
      const providerId = providerSelect?.value;
      const provider = this.providers[providerId];
      if (!provider?.isExecutable) {
        allExecutable = false;
      }
    });

    const checkboxes = panel.querySelectorAll('.vc-level-checkbox');
    checkboxes.forEach(cb => {
      cb.disabled = allExecutable;
    });

    // Add or remove the all-executable note
    const togglesContainer = panel.querySelector('.vc-level-toggles');
    if (!togglesContainer) return;
    let note = togglesContainer.querySelector('.vc-levels-disabled-note');
    if (allExecutable && !note) {
      note = document.createElement('p');
      note.className = 'vc-levels-disabled-note section-hint-text';
      note.textContent = 'Level selection does not apply when all reviewers are external tools';
      togglesContainer.appendChild(note);
    } else if (!allExecutable && note) {
      note.remove();
    }
  }

  // --- Config read/write ---

  _defaultConfig() {
    const defaultTimeout = this._getProviderDefaultTimeout(this._defaultProvider);
    return {
      voices: [{ provider: this._defaultProvider, model: this._defaultModel, tier: 'balanced', timeout: defaultTimeout }],
      enabledLevels: [1, 2, 3],
      orchestration: { provider: this._defaultProvider, model: this._defaultModel, tier: 'balanced', timeout: defaultTimeout }
    };
  }

  /**
   * Read voice-centric config from UI.
   * Returns the voice-centric API format:
   *   { voices: [...], levels: { '1': true/false, ... }, consolidation: {...} }
   */
  _readConfigFromUI() {
    const panel = this.modal.querySelector('#tab-panel-council');
    if (!panel) return this._toVoiceCentricAPIFormat(this._defaultConfig());

    // Read reviewers
    const voices = [];
    const reviewers = panel.querySelectorAll('.vc-reviewer');
    reviewers.forEach(wrapper => {
      const row = wrapper.querySelector('.voice-row');
      const provider = row?.querySelector('.voice-provider')?.value;
      const model = row?.querySelector('.voice-model')?.value;
      const tier = row?.querySelector('.voice-tier')?.value;
      const timeoutSelect = row?.querySelector('.vc-timeout');
      const timeout = timeoutSelect ? parseInt(timeoutSelect.value, 10) : VoiceCentricConfigTab.DEFAULT_TIMEOUT;
      const idx = wrapper.dataset.index;
      const instrInput = wrapper.querySelector(`.voice-instructions-input[data-index="${idx}"]`);
      const providerInfo = this.providers[provider];
      const supportsCustomInstructions = providerInfo?.capabilities?.custom_instructions !== false;
      const customInstructions = supportsCustomInstructions ? (instrInput?.value?.trim() || undefined) : undefined;

      if (provider && model) {
        const voice = { provider, model, tier, timeout };
        if (customInstructions) voice.customInstructions = customInstructions;
        voices.push(voice);
      }
    });

    // Read enabled levels as boolean map
    const levels = {};
    for (const level of [1, 2, 3]) {
      const checkbox = panel.querySelector(`.vc-level-checkbox[data-level="${level}"]`);
      levels[String(level)] = checkbox ? checkbox.checked : false;
    }

    // Read consolidation (orchestration)
    const orchRow = panel.querySelector('#vc-orchestration-voice');
    const orchTimeoutSelect = panel.querySelector('#vc-orchestration-timeout');
    const orchInstrInput = panel.querySelector('#vc-orchestration-instructions');
    const orchTimeout = orchTimeoutSelect ? parseInt(orchTimeoutSelect.value, 10) : VoiceCentricConfigTab.DEFAULT_TIMEOUT;
    const orchCustomInstructions = orchInstrInput?.value?.trim() || undefined;
    const consolidation = orchRow ? {
      provider: orchRow.querySelector('.voice-provider')?.value || 'claude',
      model: orchRow.querySelector('.voice-model')?.value || 'sonnet-5.5-high',
      tier: orchRow.querySelector('.voice-tier')?.value || 'balanced',
      timeout: orchTimeout,
      ...(orchCustomInstructions ? { customInstructions: orchCustomInstructions } : {})
    } : { provider: 'claude', model: 'sonnet-5.5-high', tier: 'balanced', timeout: VoiceCentricConfigTab.DEFAULT_TIMEOUT };

    return { voices, levels, consolidation };
  }

  /**
   * Convert internal default config format to voice-centric API format.
   * Internal: { voices, enabledLevels: [1,2,3], orchestration }
   * API:      { voices, levels: { '1': true, ... }, consolidation }
   */
  _toVoiceCentricAPIFormat(vcConfig) {
    const levels = {};
    for (const level of [1, 2, 3]) {
      levels[String(level)] = (vcConfig.enabledLevels || []).includes(level);
    }
    return {
      voices: vcConfig.voices || [],
      levels,
      consolidation: vcConfig.orchestration || {}
    };
  }

  /**
   * Normalize a voice-centric config to internal format for UI rendering.
   * Handles both API format (levels as boolean map, consolidation) and
   * internal format (enabledLevels array, orchestration).
   */
  _normalizeVoiceCentricConfig(config) {
    // If it already has enabledLevels, it's the internal format
    if (Array.isArray(config.enabledLevels)) {
      return config;
    }

    // Convert API format (levels boolean map) to internal format (enabledLevels array)
    const enabledLevels = [];
    if (config.levels && typeof config.levels === 'object') {
      for (const [key, val] of Object.entries(config.levels)) {
        if (val === true) enabledLevels.push(parseInt(key, 10));
      }
    }

    return {
      voices: config.voices || [],
      enabledLevels,
      orchestration: config.consolidation || config.orchestration || {}
    };
  }

  /**
   * Apply config to UI. Accepts either voice-centric format or levels format.
   */
  _applyConfigToUI(config) {
    const panel = this.modal.querySelector('#tab-panel-council');
    if (!panel) return;

    // Detect format and normalize to internal voice-centric format
    // Internal format: { voices, enabledLevels: [1,2,3], orchestration }
    let vcConfig;
    if (config.voices && Array.isArray(config.voices)) {
      // Voice-centric format — may be API format (levels as boolean map, consolidation)
      // or internal format (enabledLevels array, orchestration). Normalize to internal.
      vcConfig = this._normalizeVoiceCentricConfig(config);
    } else if (config.levels) {
      // Level-centric (advanced) format — convert back to voice-centric
      vcConfig = this._convertFromLevelsFormat(config);
    } else {
      vcConfig = this._defaultConfig();
    }

    // Apply reviewers
    const list = panel.querySelector('#vc-reviewer-list');
    if (list) {
      list.innerHTML = '';
      const voices = vcConfig.voices || [];
      if (voices.length === 0) {
        voices.push({ provider: this._defaultProvider, model: this._defaultModel, tier: 'balanced', timeout: this._getProviderDefaultTimeout(this._defaultProvider) });
      }
      voices.forEach((voice, i) => {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = this._buildReviewerRowHTML(i);
        while (wrapper.firstChild) {
          list.appendChild(wrapper.firstChild);
        }

        const reviewerWrapper = list.querySelector(`.vc-reviewer[data-index="${i}"]`);
        const row = reviewerWrapper?.querySelector('.voice-row');
        const providerSelect = row?.querySelector('.voice-provider');
        if (providerSelect) {
          this._populateProviderDropdown(providerSelect);
          providerSelect.value = voice.provider;
          providerSelect.dataset.previousProvider = voice.provider;
          this._updateModelDropdown(providerSelect);
          this._updateExecutableState(providerSelect);
          const modelSelect = row.querySelector('.voice-model');
          if (modelSelect) modelSelect.value = this._savedModelId(providerSelect, voice.model);
          const tierSelect = row.querySelector('.voice-tier');
          if (tierSelect) tierSelect.value = voice.tier || 'balanced';
          // Mount the TimeoutSelect from its placeholder
          const mount = row.querySelector(`.vc-timeout-mount[data-index="${i}"]`);
          if (mount) {
            TimeoutSelect.mount(mount, { className: 'vc-timeout', title: 'Per-reviewer timeout' });
          }
          const timeoutEl = row.querySelector('.vc-timeout');
          this._restoreVoiceTimeout(panel, { index: String(i) }, timeoutEl, voice);
        }

        if (voice.customInstructions) {
          const instrInput = reviewerWrapper?.querySelector(`.voice-instructions-input[data-index="${i}"]`);
          if (instrInput) instrInput.value = voice.customInstructions;
          const instrArea = reviewerWrapper?.querySelector(`.voice-instructions-area[data-index="${i}"]`);
          if (instrArea) instrArea.style.display = '';
          this._updateInstructionsIcon(panel, String(i), voice.customInstructions);
        }
      });

      this._updateRemoveButtonVisibility();
      this._updateLevelToggleState();
    }

    // Apply level toggles
    const enabledLevels = vcConfig.enabledLevels || [];
    for (const level of [1, 2, 3]) {
      const checkbox = panel.querySelector(`.vc-level-checkbox[data-level="${level}"]`);
      if (checkbox) checkbox.checked = enabledLevels.includes(level);
    }

    // Apply orchestration
    if (vcConfig.orchestration) {
      const orchRow = panel.querySelector('#vc-orchestration-voice');
      if (orchRow) {
        const providerSelect = orchRow.querySelector('.voice-provider');
        if (providerSelect) {
          this._populateProviderDropdown(providerSelect);
          providerSelect.value = vcConfig.orchestration.provider;
          providerSelect.dataset.previousProvider = vcConfig.orchestration.provider;
          this._updateModelDropdown(providerSelect);
          const modelSelect = orchRow.querySelector('.voice-model');
          if (modelSelect) modelSelect.value = this._savedModelId(providerSelect, vcConfig.orchestration.model);
          const tierSelect = orchRow.querySelector('.voice-tier');
          if (tierSelect) tierSelect.value = vcConfig.orchestration.tier || 'balanced';
        }
      }

      // Restore orchestration timeout
      this._restoreOrchestrationTimeout(panel, vcConfig.orchestration);

      // Restore orchestration custom instructions
      const orchInstrInput = panel.querySelector('#vc-orchestration-instructions');
      const orchInstrArea = panel.querySelector('#vc-orchestration-instructions-area');
      if (vcConfig.orchestration.customInstructions) {
        if (orchInstrInput) orchInstrInput.value = vcConfig.orchestration.customInstructions;
        if (orchInstrArea) orchInstrArea.style.display = '';
        this._updateOrchestrationInstructionsIcon(panel, vcConfig.orchestration.customInstructions);
      } else {
        if (orchInstrInput) orchInstrInput.value = '';
        if (orchInstrArea) orchInstrArea.style.display = 'none';
        this._updateOrchestrationInstructionsIcon(panel, '');
      }
    }
  }

  /**
   * Convert levels format back to voice-centric format.
   * Takes the voices from the first enabled level as the shared reviewer set.
   */
  _convertFromLevelsFormat(config) {
    const enabledLevels = [];
    let voices = [];

    for (const level of [1, 2, 3]) {
      const levelConfig = config.levels?.[String(level)];
      if (levelConfig?.enabled) {
        enabledLevels.push(level);
        // Use the voices from the first enabled level
        if (voices.length === 0 && levelConfig.voices?.length > 0) {
          voices = levelConfig.voices;
        }
      }
    }

    return {
      voices,
      enabledLevels,
      orchestration: config.consolidation || config.orchestration || {}
    };
  }

  // --- Council selector ---

  // --- Dirty state ---

  // --- Char count ---

  // --- Council CRUD ---

}

// Export for use in other modules
if (typeof window !== 'undefined') {
  window.VoiceCentricConfigTab = VoiceCentricConfigTab;
}

// Export for unit testing (Node/CommonJS environment)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { VoiceCentricConfigTab };
}
