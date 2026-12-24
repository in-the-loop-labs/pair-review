// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Advanced (Level-Centric) Council Configuration Tab
 *
 * Provides the "Advanced" tab in the AnalysisConfigModal. An advanced council
 * configuration that enables per-level, multi-voice, multi-provider analysis
 * where each review level can have different participants.
 *
 * This was formerly the only council tab ("Review Council"); the simpler
 * voice-centric tab is now the default "Council" tab.
 */
class AdvancedConfigTab extends ((typeof window !== 'undefined' && window.CouncilConfigTab) || require('./CouncilConfigTab.js').CouncilConfigTab) {
  static COUNCIL_TYPE = 'advanced';
  static AUTO_SAVE_PREFIX = 'Config';
  static ID_PREFIX = { actions: 'council', text: 'council', orchestration: 'adv' };
  static INFO_TIP_PREFIX = '';

  /** Also takes councils without a type: they are level-centric. */
  static ownsCouncil(council) {
    return !council.type || council.type === 'advanced';
  }

  /** DOM shape for the shared timeout mixin (see utils/council-timeout.js) */
  static TIMEOUT_DOM = {
    panelId: 'tab-panel-advanced',
    voiceWrapperClass: 'participant-wrapper',
    voiceKeys: ['level', 'index'],
    timeoutClass: 'adv-timeout',
    orchestrationTimeoutId: 'adv-orchestration-timeout',
    orchestrationToggleId: 'adv-orchestration-timeout-toggle',
    orchestrationRowId: 'orchestration-voice',
  };

  /**
   * Validate council config. At least one level must be enabled.
   * @param {Object} config - Council config to validate
   * @returns {{ valid: boolean, error: string|null }}
   */
  _validateConfig(config) {
    const hasEnabledLevel = Object.values(config.levels).some(l => l.enabled);
    if (!hasEnabledLevel) {
      return { valid: false, error: 'At least one review level must be enabled.' };
    }
    return { valid: true, error: null };
  }

  // --- Private methods ---

  _defaultConfig() {
    const provider = this._defaultProvider || 'claude';
    const model = this._defaultModel || 'sonnet';
    const timeout = this._getProviderDefaultTimeout(provider);
    // Seed one reviewer voice per enabled level. The server validator rejects an
    // enabled level with an empty voices array (councils.js: "voices must be a
    // non-empty array when enabled"), and _applyConfigToUI() wipes a level's row
    // list when voices is empty — so an empty default would leave every level
    // enabled with zero reviewer rows and fail at analysis kickoff. A fresh voice
    // object per level avoids shared-reference aliasing.
    const seedVoice = () => ({ provider, model, tier: 'balanced', timeout });
    return {
      levels: {
        '1': { enabled: true, voices: [seedVoice()] },
        '2': { enabled: true, voices: [seedVoice()] },
        '3': { enabled: true, voices: [seedVoice()] }
      },
      consolidation: { provider, model, tier: 'balanced', timeout }
    };
  }

  _buildHTML() {
    return `
      <section class="config-section">
        <h4 class="section-title">Council ${AdvancedConfigTab.buildInfoTipButton('council')}</h4>
        ${AdvancedConfigTab.buildInfoTipContent('council', 'An advanced council configuration that runs your code review through multiple AI models in parallel at each review level, then consolidates their findings. Different models catch different issues, giving you broader coverage than a single reviewer.')}
        <div class="council-selector-row">
          <select id="council-selector" class="council-select new-council-selected">
            <option value="" class="council-option-new">+ New Council</option>
          </select>
          <button class="btn btn-sm btn-save-council" id="council-save-btn" title="Save" disabled>Save</button>
          <button class="btn btn-sm btn-secondary" id="council-save-as-btn" title="Save As" disabled>Save As</button>
          <button class="btn btn-sm btn-secondary" id="council-export-btn" title="Copy config JSON to clipboard">Export</button>
          <button class="btn btn-sm btn-icon-danger" id="council-delete-btn" title="Delete council" disabled>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d="M11 1.75V3h2.25a.75.75 0 010 1.5H2.75a.75.75 0 010-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75zM6.5 1.75a.25.25 0 01.25-.25h2.5a.25.25 0 01.25.25V3h-3V1.75zM4.496 6.675l.66 6.6a.25.25 0 00.249.225h5.19a.25.25 0 00.249-.225l.66-6.6a.75.75 0 011.492.149l-.66 6.6A1.748 1.748 0 0110.595 15h-5.19a1.75 1.75 0 01-1.741-1.575l-.66-6.6a.75.75 0 111.492-.15z"/>
            </svg>
          </button>
        </div>
      </section>

      ${this._buildLevelSection(1, 'Changes in Isolation', true)}
      ${this._buildLevelSection(2, 'File Context', true)}
      ${this._buildLevelSection(3, 'Codebase Context', true)}

      <section class="config-section">
        <h4 class="section-title">Consolidation ${AdvancedConfigTab.buildInfoTipButton('orchestration')}</h4>
        ${AdvancedConfigTab.buildInfoTipContent('orchestration', 'The consolidation model merges findings from all reviewers into a single coherent review.')}
        <p class="section-hint-text">Model used for consolidation passes</p>
        <div class="participant-wrapper consolidation-wrapper" id="adv-orchestration-card">
          <div class="participant-card">
            <div class="voice-row" id="orchestration-voice">
              <select class="voice-provider" data-target="orchestration"></select>
              <select class="voice-model" data-target="orchestration"></select>
              <select class="voice-tier" data-target="orchestration">
                <option value="fast">Fast</option>
                <option value="balanced" selected>Balanced</option>
                <option value="thorough">Thorough</option>
              </select>
              <span class="adv-timeout-mount" id="adv-orchestration-timeout-mount"></span>
              <button class="toggle-timeout-icon" id="adv-orchestration-timeout-toggle" title="Orchestration timeout">${AdvancedConfigTab.CLOCK_SVG}</button>
              <button class="toggle-instructions-icon" id="adv-orchestration-instructions-toggle" title="Orchestration instructions">${AdvancedConfigTab.SPEECH_BUBBLE_SVG}</button>
            </div>
            <div class="voice-instructions-area" id="adv-orchestration-instructions-area" style="display:none">
              <textarea class="voice-instructions-input" id="adv-orchestration-instructions" placeholder="Orchestration instructions (e.g., Prefer security findings over style nits)" rows="2"></textarea>
            </div>
          </div>
          <div class="remove-voice-btn-spacer"></div>
        </div>
      </section>

      ${this._buildInstructionsHTML()}
    `;
  }

  /**
   * Build the level section with slider toggle instead of checkbox
   */
  _buildLevelSection(level, description, enabledByDefault) {
    const levelTips = {
      1: 'Analyzes only the changed lines themselves. Catches bugs, typos, and logic errors in the diff without needing surrounding context.',
      2: 'Analyzes changes within their full file context. Catches inconsistencies with nearby code, naming conventions, and patterns within the same file.',
      3: 'Analyzes changes against the broader codebase. Catches architectural issues, duplicated logic elsewhere, and violations of project-wide conventions.'
    };
    return `
      <section class="config-section council-level-section" data-level="${level}">
        <h4 class="section-title">
          <label class="remember-toggle level-toggle">
            <input type="checkbox" class="level-checkbox" data-level="${level}" ${enabledByDefault ? 'checked' : ''} />
            <span class="toggle-switch"></span>
            <span class="toggle-label">Level ${level} &mdash; ${description}</span>
          </label>
          ${AdvancedConfigTab.buildInfoTipButton('level-' + level)}
        </h4>
        ${AdvancedConfigTab.buildInfoTipContent('level-' + level, levelTips[level])}
        <div class="level-voices" id="level-${level}-voices" ${!enabledByDefault ? 'style="display:none"' : ''}>
          <div class="voice-list" id="level-${level}-voice-list">
            ${enabledByDefault ? this._buildVoiceRowHTML(level, 0) : ''}
          </div>
          <button class="btn btn-sm btn-icon add-voice-btn" data-level="${level}" title="Add Reviewer">+</button>
        </div>
      </section>
    `;
  }

  /**
   * Build a single participant row with card container layout.
   * Includes a clock icon that toggles an inline timeout dropdown.
   */
  _buildVoiceRowHTML(level, index) {
    return `
      <div class="participant-wrapper" data-level="${level}" data-index="${index}">
        <div class="participant-card">
          <div class="voice-row" data-level="${level}" data-index="${index}">
            <select class="voice-provider" data-level="${level}" data-index="${index}"></select>
            <select class="voice-model" data-level="${level}" data-index="${index}"></select>
            <select class="voice-tier" data-level="${level}" data-index="${index}">
              <option value="fast">Fast</option>
              <option value="balanced" selected>Balanced</option>
              <option value="thorough">Thorough</option>
            </select>
            <span class="adv-timeout-mount" data-level="${level}" data-index="${index}"></span>
            <button class="toggle-timeout-icon" data-level="${level}" data-index="${index}" title="Per-reviewer timeout">${AdvancedConfigTab.CLOCK_SVG}</button>
            <button class="toggle-instructions-icon" data-level="${level}" data-index="${index}" title="Per-reviewer instructions">${AdvancedConfigTab.SPEECH_BUBBLE_SVG}</button>
          </div>
          <div class="voice-instructions-area" data-level="${level}" data-index="${index}" style="display:none">
            <textarea class="voice-instructions-input" data-level="${level}" data-index="${index}" placeholder="Per-reviewer instructions (e.g., Focus on security)" rows="2"></textarea>
          </div>
        </div>
        <button class="btn btn-sm btn-icon remove-voice-btn" data-level="${level}" data-index="${index}" title="Remove Reviewer">&minus;</button>
      </div>
    `;
  }

  _setupListeners(panel) {
    // Council selector
    panel.querySelector('#council-selector')?.addEventListener('change', (e) => {
      this.selectedCouncilId = e.target.value || null;
      e.target.classList.toggle('new-council-selected', !this.selectedCouncilId);
      if (this.selectedCouncilId) {
        const council = this.councils.find(c => c.id === this.selectedCouncilId);
        if (council) {
          this._applyConfigToUI(council.config);
          this._markClean();
        }
      } else {
        // "New Council" selected — reset UI to blank defaults
        this._applyConfigToUI(this._defaultConfig());
        this._markDirty();
      }
      this._updateSaveButtonStates();
    });

    // Save button
    panel.querySelector('#council-save-btn')?.addEventListener('click', () => this._saveCouncil());

    // Save As button
    panel.querySelector('#council-save-as-btn')?.addEventListener('click', () => this._saveCouncilAs());

    // Export button
    panel.querySelector('#council-export-btn')?.addEventListener('click', () => this._exportCouncil());

    // Delete button
    panel.querySelector('#council-delete-btn')?.addEventListener('click', () => this._deleteCouncil());

    // Level toggles (slider toggles that still use .level-checkbox class)
    panel.querySelectorAll('.level-checkbox').forEach(checkbox => {
      checkbox.addEventListener('change', (e) => {
        const level = e.target.dataset.level;
        const voicesContainer = panel.querySelector(`#level-${level}-voices`);
        if (voicesContainer) {
          voicesContainer.style.display = e.target.checked ? '' : 'none';
        }
        // Add a default voice if enabling a level with no voices
        if (e.target.checked) {
          const voiceList = panel.querySelector(`#level-${level}-voice-list`);
          if (voiceList && voiceList.children.length === 0) {
            this._addVoice(level);
          }
        }
        this._markDirty();
      });
    });

    // Add voice buttons
    panel.querySelectorAll('.add-voice-btn').forEach(btn => {
      btn.addEventListener('click', () => this._addVoice(btn.dataset.level));
    });

    // Delegate remove voice, toggle instructions icon, and toggle timeout icon
    panel.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.remove-voice-btn');
      if (removeBtn) {
        this._removeVoice(removeBtn.dataset.level, removeBtn.dataset.index);
      }

      const toggleBtn = e.target.closest('.toggle-instructions-icon');
      if (toggleBtn) {
        // Orchestration instructions toggle (no data-level)
        if (toggleBtn.id === 'adv-orchestration-instructions-toggle') {
          const area = panel.querySelector('#adv-orchestration-instructions-area');
          if (area) {
            const isHidden = area.style.display === 'none';
            area.style.display = isHidden ? '' : 'none';
            if (isHidden) {
              const textarea = area.querySelector('#adv-orchestration-instructions');
              if (textarea) textarea.focus();
            }
          }
        } else {
          const { level, index } = toggleBtn.dataset;
          const wrapper = panel.querySelector(`.participant-wrapper[data-level="${level}"][data-index="${index}"]`);
          const area = wrapper?.querySelector(`.voice-instructions-area[data-level="${level}"][data-index="${index}"]`);
          if (area) {
            const isHidden = area.style.display === 'none';
            area.style.display = isHidden ? '' : 'none';
            // Focus textarea when opening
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
        // Orchestration timeout toggle (no data-level)
        if (clockBtn.id === 'adv-orchestration-timeout-toggle') {
          const timeoutEl = panel.querySelector('#adv-orchestration-timeout');
          if (timeoutEl) {
            const isHidden = timeoutEl.style.display === 'none';
            timeoutEl.style.display = isHidden ? '' : 'none';
          }
        } else {
          const { level, index } = clockBtn.dataset;
          const wrapper = panel.querySelector(`.participant-wrapper[data-level="${level}"][data-index="${index}"]`);
          const timeoutEl = wrapper?.querySelector(`.adv-timeout[data-level="${level}"][data-index="${index}"]`);
          if (timeoutEl) {
            const isHidden = timeoutEl.style.display === 'none';
            timeoutEl.style.display = isHidden ? '' : 'none';
          }
        }
      }

      // Info-tip toggle (section help icons)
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

    // Update speech bubble icon (outline vs solid) based on textarea content
    panel.addEventListener('input', (e) => {
      if (e.target.classList.contains('voice-instructions-input')) {
        // Orchestration instructions textarea
        if (e.target.id === 'adv-orchestration-instructions') {
          this._updateOrchestrationInstructionsIcon(panel, e.target.value);
        } else {
          const { level, index } = e.target.dataset;
          this._updateInstructionsIcon(panel, level, index, e.target.value);
        }
      }
    });

    // Provider change -> update model dropdowns + timeout default
    panel.addEventListener('change', (e) => {
      if (e.target.classList.contains('voice-provider')) {
        this._updateModelDropdown(e.target);
        this._applyProviderDefaultTimeout(e.target);
      }
      // Model change -> update tier to match model's recommended tier
      if (e.target.classList.contains('voice-model')) {
        this._syncTierToModel(e.target);
      }
      // Timeout change -> update clock icon styling
      if (e.target.classList.contains('adv-timeout')) {
        // Orchestration timeout (no data-level)
        if (e.target.id === 'adv-orchestration-timeout') {
          this._updateOrchestrationTimeoutIcon(panel, e.target.value);
        } else {
          const { level, index } = e.target.dataset;
          this._updateTimeoutIcon(panel, { level, index }, e.target.value);
        }
      }
    });

    // Dirty state tracking via event delegation
    panel.addEventListener('change', (e) => {
      if (e.target.id === 'council-selector') return; // council selector has its own clean/dirty logic
      if (e.target.matches('select, input[type="checkbox"]') || e.target.classList.contains('adv-timeout')) {
        this._markDirty();
      }
    });
    panel.addEventListener('input', (e) => {
      // Mark dirty for per-participant instruction textareas (part of council config),
      // but NOT textareas with data-no-dirty (e.g., per-request custom instructions)
      if (e.target.matches('textarea') && !('noDirty' in e.target.dataset)) {
        this._markDirty();
      }
    });

    // Council custom instructions character count
    const councilTextarea = panel.querySelector('#council-custom-instructions');
    councilTextarea?.addEventListener('input', () => {
      this._updateCharCount(councilTextarea.value.length);
    });

    // Council repo instructions toggle
    panel.querySelector('#council-toggle-repo-instructions')?.addEventListener('click', () => {
      panel.querySelector('#council-repo-instructions-banner').style.display = 'none';
      panel.querySelector('#council-repo-instructions-expanded').style.display = 'block';
    });

    panel.querySelector('#council-collapse-repo-instructions')?.addEventListener('click', () => {
      panel.querySelector('#council-repo-instructions-banner').style.display = 'flex';
      panel.querySelector('#council-repo-instructions-expanded').style.display = 'none';
    });
  }

  _addVoice(level) {
    const voiceList = this.modal.querySelector(`#level-${level}-voice-list`);
    if (!voiceList) return;

    // Count existing participant wrappers
    const existingWrappers = voiceList.querySelectorAll(`.participant-wrapper[data-level="${level}"]`);
    const index = existingWrappers.length;

    const wrapper = document.createElement('div');
    wrapper.innerHTML = this._buildVoiceRowHTML(level, index);
    // The _buildVoiceRowHTML returns a single .participant-wrapper, append it
    while (wrapper.firstChild) {
      voiceList.appendChild(wrapper.firstChild);
    }

    // Mount the TimeoutSelect for the new voice
    const mount = voiceList.querySelector(`.adv-timeout-mount[data-level="${level}"][data-index="${index}"]`);
    if (mount) {
      TimeoutSelect.mount(mount, { className: 'adv-timeout', title: 'Per-reviewer timeout' });
    }

    // Populate the new provider dropdown
    const newProviderSelect = voiceList.querySelector(`.voice-provider[data-level="${level}"][data-index="${index}"]`);
    if (newProviderSelect) {
      this._populateProviderDropdown(newProviderSelect);
      this._applyProviderDefaultTimeout(newProviderSelect);
    }

    // Update remove button visibility for this level
    this._updateRemoveButtonVisibility(level);

    // Mark dirty
    this._markDirty();
  }

  _removeVoice(level, index) {
    const voiceList = this.modal.querySelector(`#level-${level}-voice-list`);
    if (!voiceList) return;

    // Don't remove if it's the last voice
    const wrappers = voiceList.querySelectorAll(`.participant-wrapper[data-level="${level}"]`);
    if (wrappers.length <= 1) return;

    // Remove the participant wrapper (card + remove button)
    const wrapper = voiceList.querySelector(`.participant-wrapper[data-level="${level}"][data-index="${index}"]`);
    if (wrapper) wrapper.remove();

    // Re-index remaining voices so indices are sequential starting from 0
    this._reindexVoices(level);

    // Update remove button visibility for this level
    this._updateRemoveButtonVisibility(level);

    // Mark dirty
    this._markDirty();
  }

  _reindexVoices(level) {
    const voiceList = this.modal.querySelector(`#level-${level}-voice-list`);
    if (!voiceList) return;

    const wrappers = voiceList.querySelectorAll(`.participant-wrapper[data-level="${level}"]`);
    wrappers.forEach((wrapper, newIndex) => {
      const oldIndex = wrapper.dataset.index;
      if (String(newIndex) === oldIndex) return;

      // Update the wrapper itself
      wrapper.dataset.index = newIndex;

      // Update all child elements with data-index within this wrapper
      wrapper.querySelectorAll('[data-index]').forEach(el => {
        el.dataset.index = newIndex;
      });
    });
  }

  /**
   * Update remove button visibility - hide when only 1 participant in level.
   * Uses visibility: hidden to preserve layout
   */
  _updateRemoveButtonVisibility(level) {
    const voiceList = this.modal.querySelector(`#level-${level}-voice-list`);
    if (!voiceList) return;

    const wrappers = voiceList.querySelectorAll(`.participant-wrapper[data-level="${level}"]`);
    const singleParticipant = wrappers.length <= 1;

    wrappers.forEach(wrapper => {
      const removeBtn = wrapper.querySelector('.remove-voice-btn');
      if (removeBtn) {
        removeBtn.style.visibility = singleParticipant ? 'hidden' : 'visible';
      }
    });
  }

  /**
   * Update the instructions icon for a participant to outline or solid
   * based on whether the textarea has content.
   * @param {Element} panel - The council panel element
   * @param {string} level - Level number
   * @param {string} index - Voice index
   * @param {string} value - Current textarea value
   */
  _updateInstructionsIcon(panel, level, index, value) {
    const wrapper = panel.querySelector(`.participant-wrapper[data-level="${level}"][data-index="${index}"]`);
    const iconBtn = wrapper?.querySelector(`.toggle-instructions-icon[data-level="${level}"][data-index="${index}"]`);
    if (!iconBtn) return;

    const hasContent = value.trim().length > 0;
    iconBtn.innerHTML = hasContent
      ? AdvancedConfigTab.SPEECH_BUBBLE_SVG_SOLID
      : AdvancedConfigTab.SPEECH_BUBBLE_SVG;
    iconBtn.classList.toggle('has-instructions', hasContent);
  }

  // --- Dirty state tracking ---

  _readConfigFromUI() {
    const panel = this.modal.querySelector('#tab-panel-advanced');
    if (!panel) return this._defaultConfig();

    const config = { levels: {}, consolidation: {} };

    for (const level of [1, 2, 3]) {
      const checkbox = panel.querySelector(`.level-checkbox[data-level="${level}"]`);
      const enabled = checkbox?.checked || false;
      const voices = [];

      if (enabled) {
        const wrappers = panel.querySelectorAll(`.participant-wrapper[data-level="${level}"]`);
        wrappers.forEach(wrapper => {
          const row = wrapper.querySelector('.voice-row');
          const provider = row?.querySelector('.voice-provider')?.value;
          const model = row?.querySelector('.voice-model')?.value;
          const tier = row?.querySelector('.voice-tier')?.value;
          const timeoutSelect = row?.querySelector('.adv-timeout');
          const timeout = timeoutSelect ? parseInt(timeoutSelect.value, 10) : AdvancedConfigTab.DEFAULT_TIMEOUT;
          const idx = wrapper.dataset.index;
          const instructionsArea = wrapper.querySelector(`.voice-instructions-input[data-level="${level}"][data-index="${idx}"]`);
          const customInstructions = instructionsArea?.value?.trim() || undefined;

          if (provider && model) {
            const voice = { provider, model, tier, timeout };
            if (customInstructions) voice.customInstructions = customInstructions;
            voices.push(voice);
          }
        });
      }

      config.levels[String(level)] = { enabled, voices };
    }

    // Orchestration
    const orchRow = panel.querySelector('#orchestration-voice');
    const orchTimeoutSelect = panel.querySelector('#adv-orchestration-timeout');
    const orchInstrInput = panel.querySelector('#adv-orchestration-instructions');
    const orchTimeout = orchTimeoutSelect ? parseInt(orchTimeoutSelect.value, 10) : AdvancedConfigTab.DEFAULT_TIMEOUT;
    const orchCustomInstructions = orchInstrInput?.value?.trim() || undefined;
    if (orchRow) {
      config.consolidation = {
        provider: orchRow.querySelector('.voice-provider')?.value || 'claude',
        model: orchRow.querySelector('.voice-model')?.value || 'sonnet',
        tier: orchRow.querySelector('.voice-tier')?.value || 'balanced',
        timeout: orchTimeout,
        ...(orchCustomInstructions ? { customInstructions: orchCustomInstructions } : {})
      };
    }

    return config;
  }

  _applyConfigToUI(config) {
    const panel = this.modal.querySelector('#tab-panel-advanced');
    if (!panel) return;

    for (const level of [1, 2, 3]) {
      const levelConfig = config.levels?.[String(level)];
      const checkbox = panel.querySelector(`.level-checkbox[data-level="${level}"]`);
      const voicesContainer = panel.querySelector(`#level-${level}-voices`);
      const voiceList = panel.querySelector(`#level-${level}-voice-list`);

      if (checkbox) checkbox.checked = !!levelConfig?.enabled;
      if (voicesContainer) voicesContainer.style.display = levelConfig?.enabled ? '' : 'none';

      if (voiceList && levelConfig?.voices?.length > 0) {
        voiceList.innerHTML = '';
        levelConfig.voices.forEach((voice, i) => {
          const wrapper = document.createElement('div');
          wrapper.innerHTML = this._buildVoiceRowHTML(level, i);
          while (wrapper.firstChild) {
            voiceList.appendChild(wrapper.firstChild);
          }

          // Set values after adding to DOM
          const participantWrapper = voiceList.querySelector(`.participant-wrapper[data-level="${level}"][data-index="${i}"]`);
          const row = participantWrapper?.querySelector('.voice-row');
          const providerSelect = row?.querySelector('.voice-provider');
          if (providerSelect) {
            this._populateProviderDropdown(providerSelect);
            providerSelect.value = voice.provider;
            providerSelect.dataset.previousProvider = voice.provider;
            this._updateModelDropdown(providerSelect);
            const modelSelect = row.querySelector('.voice-model');
            if (modelSelect) modelSelect.value = this._savedModelId(providerSelect, voice.model);
            const tierSelect = row.querySelector('.voice-tier');
            if (tierSelect) tierSelect.value = voice.tier || 'balanced';
          }

          // Mount and restore timeout value
          const mount = row?.querySelector(`.adv-timeout-mount[data-level="${level}"][data-index="${i}"]`);
          if (mount) {
            TimeoutSelect.mount(mount, { className: 'adv-timeout', title: 'Per-reviewer timeout' });
          }
          const timeoutEl = row?.querySelector('.adv-timeout');
          this._restoreVoiceTimeout(panel, { level: String(level), index: String(i) }, timeoutEl, voice);

          if (voice.customInstructions) {
            const instrInput = participantWrapper?.querySelector(`.voice-instructions-input[data-level="${level}"][data-index="${i}"]`);
            if (instrInput) instrInput.value = voice.customInstructions;
            const instrArea = participantWrapper?.querySelector(`.voice-instructions-area[data-level="${level}"][data-index="${i}"]`);
            if (instrArea) instrArea.style.display = '';
            // Set solid icon to indicate instructions are present
            this._updateInstructionsIcon(panel, String(level), String(i), voice.customInstructions);
          }
        });

        // Update remove button visibility after loading
        this._updateRemoveButtonVisibility(level);
      } else if (voiceList) {
        voiceList.innerHTML = '';
      }
    }

    // Consolidation (read from 'consolidation' key, fall back to legacy 'orchestration')
    const consolSection = config.consolidation || config.orchestration;
    if (consolSection) {
      const orchRow = panel.querySelector('#orchestration-voice');
      if (orchRow) {
        const providerSelect = orchRow.querySelector('.voice-provider');
        if (providerSelect) {
          this._populateProviderDropdown(providerSelect);
          providerSelect.value = consolSection.provider;
          providerSelect.dataset.previousProvider = consolSection.provider;
          this._updateModelDropdown(providerSelect);
          const modelSelect = orchRow.querySelector('.voice-model');
          if (modelSelect) modelSelect.value = this._savedModelId(providerSelect, consolSection.model);
          const tierSelect = orchRow.querySelector('.voice-tier');
          if (tierSelect) tierSelect.value = consolSection.tier || 'balanced';
        }
      }

      // Restore consolidation timeout
      this._restoreOrchestrationTimeout(panel, consolSection);

      // Restore consolidation custom instructions
      const orchInstrInput = panel.querySelector('#adv-orchestration-instructions');
      const orchInstrArea = panel.querySelector('#adv-orchestration-instructions-area');
      if (consolSection.customInstructions) {
        if (orchInstrInput) orchInstrInput.value = consolSection.customInstructions;
        if (orchInstrArea) orchInstrArea.style.display = '';
        this._updateOrchestrationInstructionsIcon(panel, consolSection.customInstructions);
      } else {
        if (orchInstrInput) orchInstrInput.value = '';
        if (orchInstrArea) orchInstrArea.style.display = 'none';
        this._updateOrchestrationInstructionsIcon(panel, '');
      }
    }
  }

}

// Export for use in other modules
if (typeof window !== 'undefined') {
  window.AdvancedConfigTab = AdvancedConfigTab;
}

// Export for unit testing (Node/CommonJS environment)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AdvancedConfigTab };
}
