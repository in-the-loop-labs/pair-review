// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Split Button Component
 * A button with a main action area and a dropdown menu for additional actions
 */
class SplitButton {
  // localStorage key for persisting default action preference
  static STORAGE_KEY = 'pair-review-split-button-default-action';

  constructor(options = {}) {
    this.container = null;
    this.dropdown = null;
    this.isOpen = false;
    this.commentCount = 0;
    // In local mode, submit is hidden until a PR is linked (setSubmitAvailable)
    const isLocalMode = window.PAIR_REVIEW_LOCAL_MODE === true;
    this.hideSubmit = isLocalMode || options.hideSubmit === true;
    // Local mode remembers its own choice
    this.storageKey = SplitButton.STORAGE_KEY + (isLocalMode ? '-local' : '');

    // Determine default action: local mode always uses preview,
    // otherwise check localStorage for saved preference
    if (isLocalMode) {
      this.defaultAction = 'preview';
    } else {
      const savedAction = this.loadSavedAction();
      this.defaultAction = savedAction || options.defaultAction || 'submit';
    }
    this.onSubmit = options.onSubmit || (() => {});
    this.onPreview = options.onPreview || (() => {});
    this.onClear = options.onClear || (() => {});
    this.onShare = options.onShare || (() => {});
    // Review history lists what was posted to the host: PR mode only
    this.onHistory = options.onHistory || null;
    this.onSetDefault = options.onSetDefault || (() => {});
    this.shareUrl = options.shareUrl || null;
    // Custom icon SVG, label, and description for share menu item
    this.shareIcon = options.shareIcon || null;
    this.shareLabel = options.shareLabel || 'Share';
    this.shareDescription = options.shareDescription || null;

    // Bind methods
    this.handleMainClick = this.handleMainClick.bind(this);
    this.handleDropdownClick = this.handleDropdownClick.bind(this);
    this.handleOutsideClick = this.handleOutsideClick.bind(this);
    this.handleMenuItemClick = this.handleMenuItemClick.bind(this);
  }

  /**
   * Create and return the split button element
   * @returns {HTMLElement} The split button container element
   */
  render() {
    // Create container
    this.container = document.createElement('div');
    this.container.className = 'split-button-container';
    this.container.id = 'comment-split-button';

    // Create main button
    const mainButton = document.createElement('button');
    mainButton.className = 'split-button-main';
    mainButton.id = 'split-button-main';
    mainButton.type = 'button';
    mainButton.addEventListener('click', this.handleMainClick);

    // Create button text span
    const buttonText = document.createElement('span');
    buttonText.className = 'split-button-text';
    buttonText.id = 'split-button-text';
    buttonText.textContent = this.getButtonText();
    mainButton.appendChild(buttonText);

    // Create dropdown toggle button
    const dropdownToggle = document.createElement('button');
    dropdownToggle.className = 'split-button-dropdown-toggle';
    dropdownToggle.id = 'split-button-dropdown-toggle';
    dropdownToggle.type = 'button';
    dropdownToggle.setAttribute('aria-label', 'Open comment actions menu');
    dropdownToggle.setAttribute('aria-haspopup', 'true');
    dropdownToggle.setAttribute('aria-expanded', 'false');
    dropdownToggle.addEventListener('click', this.handleDropdownClick);

    // Add dropdown arrow icon
    dropdownToggle.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
        <path d="M4.427 7.427l3.396 3.396a.25.25 0 00.354 0l3.396-3.396A.25.25 0 0011.396 7H4.604a.25.25 0 00-.177.427z"/>
      </svg>
    `;

    // Create dropdown menu
    this.dropdown = document.createElement('div');
    this.dropdown.className = 'split-button-dropdown';
    this.dropdown.id = 'split-button-dropdown';
    this.dropdown.setAttribute('role', 'menu');
    this.dropdown.style.display = 'none';

    // Use event delegation for menu items - attach handler to dropdown container
    // This prevents issues when updateDropdownMenu() replaces innerHTML while dropdown is open
    this.dropdown.addEventListener('click', this.handleMenuItemClick);

    this.updateDropdownMenu();

    // Assemble the split button
    this.container.appendChild(mainButton);
    this.container.appendChild(dropdownToggle);
    this.container.appendChild(this.dropdown);

    return this.container;
  }

  /**
   * Update the dropdown menu items based on current state
   */
  updateDropdownMenu() {
    if (!this.dropdown) return;

    const isSubmitDefault = this.defaultAction === 'submit';
    const isPreviewDefault = this.defaultAction === 'preview';

    // Build menu items - conditionally include Submit Review
    let menuItems = '';

    if (!this.hideSubmit) {
      menuItems += `
      <button class="split-button-menu-item" data-action="submit" role="menuitem">
        <span class="menu-item-check">${isSubmitDefault ? '&#10003;' : ''}</span>
        <span class="menu-item-text">Submit Review</span>
      </button>`;
    }

    menuItems += `
      <button class="split-button-menu-item" data-action="preview" role="menuitem">
        <span class="menu-item-check">${isPreviewDefault ? '&#10003;' : ''}</span>
        <span class="menu-item-text">Preview</span>
      </button>`;

    if (!this.hideSubmit && this.onHistory) {
      menuItems += `
      <div class="split-button-menu-separator"></div>
      <button class="split-button-menu-item" data-action="history" role="menuitem">
        <span class="menu-item-check"></span>
        <span class="menu-item-text">Review history</span>
      </button>`;
    }

    if (this.shareUrl) {
      // Icon renders on the right side of the label (unlike checkmarks which are on the left)
      const iconHtml = this.shareIcon
        ? `<span class="menu-item-icon">${this.shareIcon}</span>`
        : '';
      // Add title attribute for tooltip if description is provided
      const titleAttr = this.shareDescription
        ? ` title="${this.escapeHtml(this.shareDescription)}"`
        : '';
      menuItems += `
      <div class="split-button-menu-separator"></div>
      <button class="split-button-menu-item" data-action="share" role="menuitem"${titleAttr}>
        <span class="menu-item-check"></span>
        <span class="menu-item-text">${this.escapeHtml(this.shareLabel)}</span>
        ${iconHtml}
      </button>`;
    }

    menuItems += `
      <div class="split-button-menu-separator"></div>
      <button class="split-button-menu-item split-button-menu-item-danger" data-action="clear" role="menuitem" ${this.commentCount === 0 ? 'disabled' : ''}>
        <span class="menu-item-check"></span>
        <span class="menu-item-text">Clear All</span>
      </button>
    `;

    this.dropdown.innerHTML = menuItems;
    // Event delegation is used - handler attached to dropdown container in render()
  }

  /**
   * Handle click on the main button area
   */
  handleMainClick() {
    if (this.defaultAction === 'submit') {
      this.onSubmit();
    } else {
      this.onPreview();
    }
  }

  /**
   * Handle click on the dropdown toggle
   * @param {Event} event - Click event
   */
  handleDropdownClick(event) {
    event.stopPropagation();
    this.toggleDropdown();
  }

  /**
   * Handle click on a menu item (via event delegation from dropdown container)
   * @param {Event} event - Click event
   */
  handleMenuItemClick(event) {
    // Find the menu item button from the click target (event delegation)
    const button = event.target.closest('.split-button-menu-item');
    if (!button || button.disabled) return;

    const action = button.dataset.action;

    switch (action) {
      case 'submit':
        if (this.defaultAction !== 'submit') {
          this.setDefaultAction('submit');
        }
        this.onSubmit();
        break;
      case 'preview':
        if (this.defaultAction !== 'preview') {
          this.setDefaultAction('preview');
        }
        this.onPreview();
        break;
      case 'share':
        this.onShare();
        break;
      case 'history':
        this.onHistory?.();
        break;
      case 'clear':
        this.onClear();
        break;
    }

    this.closeDropdown();
  }

  /**
   * Toggle dropdown open/close state
   */
  toggleDropdown() {
    if (this.isOpen) {
      this.closeDropdown();
    } else {
      this.openDropdown();
    }
  }

  /**
   * Open the dropdown menu
   */
  openDropdown() {
    if (!this.dropdown) return;

    this.isOpen = true;
    this.dropdown.style.display = 'block';

    const toggleButton = this.container?.querySelector('#split-button-dropdown-toggle');
    if (toggleButton) {
      toggleButton.setAttribute('aria-expanded', 'true');
    }

    this.container?.classList.add('split-button-open');

    // Add outside click listener
    setTimeout(() => {
      document.addEventListener('click', this.handleOutsideClick);
    }, 0);
  }

  /**
   * Close the dropdown menu
   */
  closeDropdown() {
    if (!this.dropdown) return;

    this.isOpen = false;
    this.dropdown.style.display = 'none';

    const toggleButton = this.container?.querySelector('#split-button-dropdown-toggle');
    if (toggleButton) {
      toggleButton.setAttribute('aria-expanded', 'false');
    }

    this.container?.classList.remove('split-button-open');

    // Remove outside click listener
    document.removeEventListener('click', this.handleOutsideClick);
  }

  /**
   * Handle clicks outside the dropdown to close it
   * @param {Event} event - Click event
   */
  handleOutsideClick(event) {
    if (this.container && !this.container.contains(event.target)) {
      this.closeDropdown();
    }
  }

  /**
   * Set the default action for the main button
   * @param {string} action - 'submit' or 'preview'
   */
  setDefaultAction(action) {
    if (action !== 'submit' && action !== 'preview') return;

    // While submit is hidden, don't allow setting it as default
    if (this.hideSubmit && action === 'submit') {
      action = 'preview';
    }

    this.defaultAction = action;
    this.updateDropdownMenu();
    this.updateButtonText();
    this.onSetDefault(action);

    // Persist to localStorage (only while submit is available)
    if (!this.hideSubmit) {
      this.saveAction(action);
    }
  }

  /** Local mode: offer Submit Review while a PR is linked. */
  setSubmitAvailable(available) {
    if (this.hideSubmit === !available) return;
    this.hideSubmit = !available;
    this.defaultAction = (available && this.loadSavedAction()) || 'preview';
    this.updateDropdownMenu();
    this.updateButtonText();
  }

  /**
   * Load saved action preference from localStorage
   * @returns {string|null} Saved action or null if not found
   */
  loadSavedAction() {
    try {
      const saved = localStorage.getItem(this.storageKey);
      if (saved === 'submit' || saved === 'preview') {
        return saved;
      }
    } catch {
      // localStorage may be unavailable (private browsing, etc.)
    }
    return null;
  }

  /**
   * Save action preference to localStorage
   * @param {string} action - 'submit' or 'preview'
   */
  saveAction(action) {
    try {
      localStorage.setItem(this.storageKey, action);
    } catch {
      // localStorage may be unavailable (private browsing, etc.)
    }
  }

  /**
   * Get the button text based on default action and comment count
   * @returns {string} Button text
   */
  getButtonText() {
    const actionText = this.defaultAction === 'submit' ? 'Submit Review' : 'Preview';
    if (this.commentCount > 0) {
      return `${actionText} (${this.commentCount})`;
    }
    return actionText;
  }

  /**
   * Update the button text display
   */
  updateButtonText() {
    const textSpan = this.container?.querySelector('#split-button-text');
    if (textSpan) {
      textSpan.textContent = this.getButtonText();
    }
  }

  /**
   * Update the comment count display
   * @param {number} count - Number of comments
   */
  updateCommentCount(count) {
    this.commentCount = count;
    this.updateButtonText();

    // Update button styling based on count
    const mainButton = this.container?.querySelector('#split-button-main');
    const dropdownToggle = this.container?.querySelector('#split-button-dropdown-toggle');

    if (mainButton) {
      if (count > 0) {
        mainButton.classList.add('has-comments');
      } else {
        mainButton.classList.remove('has-comments');
      }
    }

    if (dropdownToggle) {
      if (count > 0) {
        dropdownToggle.classList.add('has-comments');
      } else {
        dropdownToggle.classList.remove('has-comments');
      }
    }

    // Update the Clear All menu item disabled state
    this.updateDropdownMenu();
  }

  /**
   * Get the current comment count
   * @returns {number} Current comment count
   */
  getCommentCount() {
    return this.commentCount;
  }

  /**
   * Update the share configuration (URL, icon, label, description)
   * @param {Object|null} config - Share config with url, icon, label, description properties or null to hide
   */
  setShareConfig(config) {
    if (config && config.url) {
      this.shareUrl = config.url;
      this.shareIcon = config.icon || null;
      this.shareLabel = config.label || 'Share';
      this.shareDescription = config.description || null;
    } else {
      this.shareUrl = null;
      this.shareIcon = null;
      this.shareLabel = 'Share';
      this.shareDescription = null;
    }
    this.updateDropdownMenu();
  }

  /**
   * Escape HTML special characters to prevent XSS
   * @param {string} str - String to escape
   * @returns {string} Escaped string
   */
  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML.replace(/"/g, '&quot;');
  }

  /**
   * Destroy the component and clean up event listeners
   */
  destroy() {
    document.removeEventListener('click', this.handleOutsideClick);

    // Remove delegated event listener from dropdown
    if (this.dropdown) {
      this.dropdown.removeEventListener('click', this.handleMenuItemClick);
    }

    if (this.container) {
      this.container.remove();
      this.container = null;
    }

    this.dropdown = null;
  }
}

// Export for use in other modules
if (typeof window !== 'undefined') {
  window.SplitButton = SplitButton;
}

// Export for Node.js/test environments
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SplitButton };
}
