// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * FileCommentManager - File-level comment UI handling
 * Handles file-level comments zone rendering, forms, and interactions.
 */

class FileCommentManager {
  /**
   * public/js/utils/suggestion-block.js, a hard dependency: the pages load
   * its <script> tag before this file; unit tests load it via require().
   */
  static SuggestionBlock = (typeof window !== 'undefined' && window.SuggestionBlock) || require('../utils/suggestion-block.js');

  constructor(prManagerRef) {
    // Reference to parent PRManager for API calls and state access
    this.prManager = prManagerRef;
    // Track file-level comments by file path
    this.fileComments = new Map();

    // Event delegation for "Ask about this" chat button on file-level suggestions
    document.addEventListener('click', (e) => {
      const chatBtn = e.target.closest('.file-comments-zone .ai-action-chat');
      if (chatBtn && window.chatPanel) {
        e.stopPropagation();
        const suggestionCard = chatBtn.closest('.ai-suggestion');
        const bodyText = suggestionCard?.dataset?.formattedBody
          ? JSON.parse(suggestionCard.dataset.formattedBody)
          : suggestionCard?.dataset?.originalBody
            ? JSON.parse(suggestionCard.dataset.originalBody) : '';
        window.chatPanel.open({
          reviewId: this.prManager?.currentPR?.id,
          suggestionId: chatBtn.dataset.suggestionId,
          suggestionContext: {
            suggestionId: chatBtn.dataset.suggestionId || null,
            title: chatBtn.dataset.title || '',
            body: bodyText,
            type: suggestionCard?.querySelector('.ai-suggestion-badge')?.dataset?.type || '',
            file: chatBtn.dataset.file || '',
            line_start: null,
            line_end: null,
            side: suggestionCard?.dataset?.side || 'RIGHT',
            reasoning: null
          }
        });
      }
    });

    // Event delegation for "Ask about this" chat button on file-level user comments
    document.addEventListener('click', (e) => {
      const chatBtn = e.target.closest('.file-comments-zone .btn-chat-comment');
      if (chatBtn && window.chatPanel) {
        e.stopPropagation();
        const commentCard = chatBtn.closest('.file-comment-card');
        const bodyEl = commentCard?.querySelector('.user-comment-body');
        const originalMarkdown = bodyEl?.dataset?.originalMarkdown || bodyEl?.textContent || '';
        window.chatPanel.open({
          reviewId: this.prManager?.currentPR?.id,
          commentContext: {
            commentId: chatBtn.dataset.chatCommentId,
            body: originalMarkdown,
            file: chatBtn.dataset.chatFile || '',
            line_start: null,
            line_end: null,
            parentId: chatBtn.dataset.chatParentId || null,
            source: 'user',
            isFileLevel: true
          }
        });
      }
    });
  }

  /**
   * Get emoji for suggestion category
   * @param {string} category - Category name
   * @returns {string} Emoji character
   */
  getCategoryEmoji(category) {
    return window.CategoryEmoji?.getEmoji(category) || '\u{1F4AC}';
  }

  /**
   * Get the appropriate API endpoint and request body for file-level comments
   * @private
   * @param {string} operation - Operation type: 'create', 'update', 'delete'
   * @param {Object} options - Options object with commentId, file, body, etc.
   * @returns {Object} Object with endpoint and requestBody
   */
  _getFileCommentEndpoint(operation, options = {}) {
    const reviewId = this.prManager?.currentPR?.id;
    const headSha = this.prManager?.currentPR?.head_sha;

    let endpoint;
    let requestBody = null;

    switch (operation) {
      case 'create':
        endpoint = `/api/reviews/${reviewId}/comments`;

        requestBody = {
          file: options.file,
          body: options.body,
          commit_sha: headSha,
          parent_id: options.parent_id,
          type: options.type,
          title: options.title
        };
        break;

      case 'update':
        endpoint = `/api/reviews/${reviewId}/comments/${options.commentId}`;

        requestBody = { body: options.body };
        break;

      case 'delete':
        endpoint = `/api/reviews/${reviewId}/comments/${options.commentId}`;

        // No body needed for DELETE
        break;

      default:
        throw new Error(`Unknown operation: ${operation}`);
    }

    return { endpoint, requestBody };
  }

  /**
   * Create the file comments zone element for a file
   * File comments are always visible (no collapsible behavior).
   * The comment icon button in the file header directly adds a new comment.
   * @param {string} fileName - The file path
   * @returns {HTMLElement} The file comments zone element
   */
  createFileCommentsZone(fileName, { context = false } = {}) {
    const zone = document.createElement('div');
    zone.className = 'file-comments-zone';
    zone.dataset.fileName = fileName;

    // Comments container (no header with toggle/add buttons - always visible)
    const container = document.createElement('div');
    container.className = 'file-comments-container';

    zone.appendChild(container);

    this._registerZone(zone, fileName, context);
    return zone;
  }

  // ─── Zone registry ────────────────────────────────────────────────
  //
  // Every file-comment zone is created here and held here until the file it
  // belongs to leaves the diff pane. The registry, not the document, is how a
  // zone is found: a zone holds open forms and in-place edit state, and it
  // need not be attached to the document for its cards to be loaded, counted
  // or cleared. `getZone` and `forEachZone` are the only lookups; nothing
  // else may query the document for `.file-comments-zone`.

  /** @private */
  _zoneKey(fileName, context) {
    return `${context ? 'context' : 'diff'}:${fileName}`;
  }

  /** @private */
  _registerZone(zone, fileName, context) {
    if (!this._zones) this._zones = new Map();
    this._zones.set(this._zoneKey(fileName, context), { zone, fileName, context: !!context });
  }

  /**
   * The file-comment zone of a file, attached to the document or not.
   * Tried in order of trust, and each form against the changed files'
   * zones and then the context entries' before the next form is tried:
   * the path as given; its repository-relative form
   * (DiffRenderer.normalizeRepoPath, the rule the server reads a stored
   * comment by: whitespace is part of a file name); the tolerant form for
   * a path a model wrote (DiffRenderer.normalizeFilePath: trimmed, rename
   * syntax resolved); a suffix match (DiffRenderer.pathsMatch).
   *
   * So a zone that carries exactly the path asked for wins over every
   * tolerant match, for a context entry too: a context file 'sp.js ' is
   * not the changed file 'sp.js', and 'vendor/src/a.js' ends like
   * 'src/a.js' and is another file, with a zone of its own. Only for one
   * and the same path does a changed file's zone win over a context
   * entry's.
   * @param {string} fileName - The file path
   * @returns {HTMLElement|null}
   */
  getZone(fileName) {
    if (!fileName || !this._zones || this._zones.size === 0) return null;
    const DiffRenderer = window.DiffRenderer;
    const candidates = [fileName];
    for (const normalize of [DiffRenderer?.normalizeRepoPath, DiffRenderer?.normalizeFilePath]) {
      const candidate = typeof normalize === 'function' ? normalize(fileName) : '';
      if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
    }
    for (const candidate of candidates) {
      for (const context of [false, true]) {
        const entry = this._zones.get(this._zoneKey(candidate, context));
        if (entry) return entry.zone;
      }
    }
    if (typeof DiffRenderer?.pathsMatch !== 'function') return null;
    let contextMatch = null;
    for (const entry of this._zones.values()) {
      if (!DiffRenderer.pathsMatch(entry.fileName, fileName)) continue;
      if (!entry.context) return entry.zone;
      if (!contextMatch) contextMatch = entry.zone;
    }
    return contextMatch;
  }

  /**
   * Visit every file-comment zone, in the order the zones were created
   * (which is the order of the files in the diff pane).
   * @param {Function} fn - (zone, fileName) => void
   */
  forEachZone(fn) {
    if (typeof fn !== 'function' || !this._zones) return;
    for (const entry of [...this._zones.values()]) fn(entry.zone, entry.fileName);
  }

  /**
   * Forget a zone whose file has left the diff pane (a context file that was
   * dismissed or removed).
   * @param {HTMLElement|null} zone
   */
  releaseZone(zone) {
    if (!zone || !this._zones) return;
    for (const [key, entry] of this._zones) {
      if (entry.zone === zone) this._zones.delete(key);
    }
  }

  /** Forget every zone: the diff pane is being rendered from scratch. */
  releaseAllZones() {
    this._zones?.clear();
  }


  /**
   * Show the comment form for a file
   * @param {HTMLElement} zone - The file comments zone
   * @param {string} fileName - The file path
   */
  showCommentForm(zone, fileName) {
    const container = zone.querySelector('.file-comments-container');

    // Close any existing form in this zone
    const existingForm = container.querySelector('.file-comment-form');
    if (existingForm) {
      existingForm.remove();
    }

    // Create form
    const form = document.createElement('div');
    form.className = 'file-comment-form';
    form.innerHTML = `
      <div class="file-comment-form-header">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25v-7.5z"/>
        </svg>
        <label>Add file-level comment</label>
      </div>
      <textarea
        class="file-comment-textarea"
        placeholder="Write a comment about this file... (Ctrl+Enter to save)"
        data-file="${window.escapeHtmlAttribute(fileName)}"
      ></textarea>
      <div class="file-comment-form-footer">
        <button class="file-comment-form-btn submit submit-btn" disabled>Save</button>
        <button class="ai-action ai-action-chat btn-chat-from-comment" title="Chat about this file">
          <svg viewBox="0 0 16 16" fill="currentColor" width="16" height="16"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/></svg>
          Chat
        </button>
        <button class="file-comment-form-btn cancel cancel-btn">Cancel</button>
      </div>
    `;

    container.appendChild(form);

    // Get elements
    const textarea = form.querySelector('.file-comment-textarea');
    const submitBtn = form.querySelector('.submit-btn');
    const cancelBtn = form.querySelector('.cancel-btn');

    // Focus textarea
    textarea.focus();

    // Attach emoji picker for autocomplete
    if (window.emojiPicker) {
      window.emojiPicker.attach(textarea);
    }

    // Focus/blur for styling
    textarea.addEventListener('focus', () => form.classList.add('focused'));
    textarea.addEventListener('blur', () => form.classList.remove('focused'));

    // Enable/disable submit based on content
    textarea.addEventListener('input', () => {
      submitBtn.disabled = !textarea.value.trim();
    });

    // Keyboard shortcuts
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.hideCommentForm(zone);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && textarea.value.trim()) {
        this.saveFileComment(zone, fileName, textarea.value.trim());
      }
    });

    // Cancel button
    cancelBtn.addEventListener('click', () => this.hideCommentForm(zone));

    // Submit button
    submitBtn.addEventListener('click', () => {
      if (textarea.value.trim()) {
        this.saveFileComment(zone, fileName, textarea.value.trim());
      }
    });

    // Chat button handler - opens chat panel with file-level context
    const chatFromCommentBtn = form.querySelector('.btn-chat-from-comment');
    if (chatFromCommentBtn) {
      chatFromCommentBtn.addEventListener('click', () => {
        if (!window.chatPanel) return;
        const unsavedText = textarea.value.trim();
        this.hideCommentForm(zone);
        window.chatPanel.open({
          commentContext: {
            type: 'line',
            body: unsavedText || null,
            file: fileName || '',
            line_start: null,
            line_end: null,
            source: 'user',
            isFileLevel: true
          }
        });
      });
    }

  }

  /**
   * Hide the comment form
   * @param {HTMLElement} zone - The file comments zone
   */
  hideCommentForm(zone) {
    const container = zone.querySelector('.file-comments-container');
    const form = container.querySelector('.file-comment-form');

    if (form) {
      form.remove();
    }
  }

  /**
   * Save a file-level comment
   * @param {HTMLElement} zone - The file comments zone
   * @param {string} fileName - The file path
   * @param {string} body - The comment body
   */
  async saveFileComment(zone, fileName, body) {
    // Prevent duplicate saves from rapid clicks or Cmd+Enter
    const container = zone.querySelector('.file-comments-container');
    const submitBtn = container?.querySelector('.file-comment-form .submit-btn');
    if (submitBtn?.dataset.saving === 'true') {
      return;
    }
    if (submitBtn) submitBtn.dataset.saving = 'true';
    if (submitBtn) submitBtn.disabled = true;

    try {
      const { endpoint, requestBody } = this._getFileCommentEndpoint('create', {
        file: fileName,
        body: body
      });

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      });

      if (!response.ok) {
        throw new Error('Failed to save file-level comment');
      }

      const result = await response.json();

      // Build comment object
      const commentData = {
        id: result.commentId,
        file: fileName,
        body: body,
        source: 'user',
        is_file_level: 1,
        created_at: new Date().toISOString()
      };

      // Display the new comment
      this.displayUserComment(zone, commentData);

      // Hide the form
      this.hideCommentForm(zone);

      // Update count badge
      this.updateCommentCount(zone);

      // Cache it and refresh the AI panel, counts and minimize-mode indicators
      this.prManager?.registerUserComment?.(commentData);
      this.expandNewCardForMinimizer(zone, commentData.id);

      window.chatPanel?.queueUserActionHint(`[User Action: created comment ${result.commentId}]`);

    } catch (error) {
      console.error('Error saving file-level comment:', error);
      if (window.toast) {
        window.toast.showError('Failed to save file-level comment');
      }
      // Re-enable save button on failure so the user can retry
      if (submitBtn) {
        submitBtn.dataset.saving = 'false';
        submitBtn.disabled = false;
      }
    }
  }

  /**
   * Display a user file-level comment
   * Note: Dismissed comments are never rendered in the diff view per design decision.
   * They only appear in the AI/Review Panel. Posted comments can remain visible here.
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} comment - The comment data
   */
  displayUserComment(zone, comment) {
    const container = zone.querySelector('.file-comments-container');

    const card = document.createElement('div');
    // Match line-level: add adopted-comment and comment-ai-origin classes when AI-originated
    const isAIOrigin = !!comment.parent_id;
    card.className = `file-comment-card user-comment ${isAIOrigin ? 'adopted-comment comment-ai-origin' : 'comment-user-origin'}`;
    card.dataset.commentId = comment.id;
    window.PostedComment?.stampCommentStatus(card, comment);

    const renderedBody = window.renderMarkdown
      ? window.renderMarkdown(comment.body)
      : this.escapeHtml(comment.body);

    // Choose icon based on comment origin (AI-adopted vs user-originated) - matches line-level
    const commentIcon = isAIOrigin
      ? window.CommentManager.AI_ICON_SVG
      : window.CommentManager.PERSON_ICON_SVG;

    // Praise badge for "Nice Work" comments - matches line-level
    const praiseBadge = comment.type === 'praise'
      ? `<span class="adopted-praise-badge" title="Nice Work"><svg viewBox="0 0 16 16" width="12" height="12"><path d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25z"/></svg>Nice Work</span>`
      : '';

    // Title for AI-adopted comments - matches line-level
    const titleHtml = comment.title
      ? `<span class="adopted-title">${this.escapeHtml(comment.title)}</span>`
      : '';

    // Use same structure as line-level user comments
    card.innerHTML = `
      <div class="user-comment-header">
        <div class="user-comment-header-left">
          <span class="comment-origin-icon">
            ${commentIcon}
          </span>
          <span class="file-comment-badge" title="Comment applies to the entire file">File comment</span>
          ${window.getPostedCommentIcon?.(comment, { link: true }) || ''}
          ${praiseBadge}
          ${titleHtml}
        </div>
        <div class="user-comment-actions">
          <button class="btn-chat-comment" title="Chat about comment" data-chat-comment-id="${comment.id}" data-chat-file="${this.escapeHtml(comment.file || '')}" data-chat-parent-id="${comment.parent_id || ''}">
            <svg viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/></svg>
          </button>
          <button class="btn-edit-comment" title="Edit comment">
            <svg class="octicon" viewBox="0 0 16 16" width="16" height="16">
              <path fill-rule="evenodd" d="M11.013 1.427a1.75 1.75 0 012.474 0l1.086 1.086a1.75 1.75 0 010 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 01-.927-.928l.929-3.25a1.75 1.75 0 01.445-.758l8.61-8.61zm1.414 1.06a.25.25 0 00-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 000-.354l-1.086-1.086zM11.189 6.25L9.75 4.81l-6.286 6.287a.25.25 0 00-.064.108l-.558 1.953 1.953-.558a.249.249 0 00.108-.064l6.286-6.286z"></path>
            </svg>
          </button>
          <button class="btn-delete-comment" title="Dismiss comment">
            <svg class="octicon" viewBox="0 0 16 16" width="16" height="16">
              <path fill-rule="evenodd" d="M6.5 1.75a.25.25 0 01.25-.25h2.5a.25.25 0 01.25.25V3h-3V1.75zm4.5 0V3h2.25a.75.75 0 010 1.5H2.75a.75.75 0 010-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75zM4.496 6.675a.75.75 0 10-1.492.15l.66 6.6A1.75 1.75 0 005.405 15h5.19c.9 0 1.652-.681 1.741-1.576l.66-6.6a.75.75 0 00-1.492-.149l-.66 6.6a.25.25 0 01-.249.225h-5.19a.25.25 0 01-.249-.225l-.66-6.6z"></path>
            </svg>
          </button>
        </div>
      </div>
      <div class="user-comment-body" data-original-markdown="${window.escapeHtmlAttribute(comment.body)}">${renderedBody}</div>
      ${window.PostedComment?.getEditedSincePostedHtml(comment) || ''}
    `;

    // Wire up edit/delete buttons
    const editBtn = card.querySelector('.btn-edit-comment');
    const deleteBtn = card.querySelector('.btn-delete-comment');

    editBtn.addEventListener('click', () => this.editFileComment(zone, comment));
    deleteBtn.addEventListener('click', () => this.deleteFileComment(zone, comment.id));

    // Insert before form if present, otherwise append
    const form = container.querySelector('.file-comment-form');
    if (form) {
      container.insertBefore(card, form);
    } else {
      container.appendChild(card);
    }
  }

  /**
   * Display an AI file-level suggestion
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} suggestion - The suggestion data
   */
  displayAISuggestion(zone, suggestion) {
    const container = zone.querySelector('.file-comments-container');

    // Use the same structure as line-level AI suggestions for consistency
    const card = document.createElement('div');
    // Include ai-type-${type} class for proper category styling (especially praise badge)
    card.className = `file-comment-card ai-suggestion ai-type-${suggestion.type || 'suggestion'}`;
    card.dataset.suggestionId = suggestion.id;
    // Store original markdown body for adopt functionality via extractSuggestionData
    // Use JSON.stringify to preserve newlines and special characters (matches line-level suggestions)
    card.dataset.originalBody = JSON.stringify(suggestion.body || '');
    card.dataset.formattedBody = JSON.stringify(suggestion.formattedBody || '');

    // Store target info on the card for reliable retrieval in getFileAndLineInfo
    // File-level suggestions don't have line numbers, just the file name
    card.dataset.fileName = suggestion.file || '';
    card.dataset.lineNumber = '';
    card.dataset.side = '';
    card.dataset.diffPosition = '';
    card.dataset.isFileLevel = 'true';

    // Check if this suggestion was adopted by looking at status or user comments with matching parent_id
    // This mirrors the behavior in suggestion-manager.js for line-level suggestions
    const userComments = this.prManager?.userComments || [];
    const suggestionIdNum = parseInt(suggestion.id);
    const wasAdopted = userComments.some(comment =>
      // A dismissed comment no longer adopts its suggestion (dismissing it
      // dismisses the suggestion); the cache keeps dismissed comments.
      comment.status !== 'inactive' && comment.parent_id &&
        (comment.parent_id === suggestion.id || comment.parent_id === suggestionIdNum)
    );

    // Determine if suggestion should be collapsed based on status or adoption
    const isAdopted = wasAdopted || suggestion.status === 'adopted';
    const isDismissed = suggestion.status === 'dismissed';

    // Apply collapsed class if the suggestion is dismissed or was adopted
    if (isAdopted || isDismissed) {
      card.classList.add('collapsed');
    }

    // Collapsed-bar state tooltip (replaces the old inline state text).
    const collapsedStateLabel = isAdopted ? 'Adopted' : (isDismissed ? 'Dismissed' : '');

    // The reasoning brain button surfaces both the reasoning steps and, when the
    // suggestion was dismissed with a recorded reason, that reason. Show the
    // button when either is present. data-reasoning holds the steps;
    // data-dismissal-reason holds the (agent-controlled) reason, encoded so
    // quotes/angle brackets cannot break out of the attribute.
    const hasReasoning = Array.isArray(suggestion.reasoning) && suggestion.reasoning.length > 0;
    const dismissalReasonAttr = suggestion.status_reason ? encodeURIComponent(suggestion.status_reason) : '';
    const reasoningDataAttr = hasReasoning ? encodeURIComponent(JSON.stringify(suggestion.reasoning)) : '';
    const showReasoningBtn = hasReasoning || !!suggestion.status_reason;

    // Get category label for display (same as line-level)
    const categoryLabel = suggestion.type || suggestion.category || '';

    const displayBody = suggestion.formattedBody || suggestion.body || '';
    const renderedBody = window.renderMarkdown
      ? window.renderMarkdown(displayBody)
      : this.escapeHtml(displayBody);

    // Use exact same HTML structure as line-level suggestions (suggestion-manager.js)
    card.innerHTML = `
      <div class="ai-suggestion-header">
        <div class="ai-suggestion-header-left">
          ${suggestion.type === 'praise'
            ? `<span class="praise-badge" title="Nice Work"><svg viewBox="0 0 16 16"><path d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25z"/></svg>Nice Work</span>`
            : `<span class="ai-suggestion-badge" data-type="${suggestion.type}" title="AI Suggestion"><svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><path d="M9.6 2.279a.426.426 0 0 1 .8 0l.407 1.112a6.386 6.386 0 0 0 3.802 3.802l1.112.407a.426.426 0 0 1 0 .8l-1.112.407a6.386 6.386 0 0 0-3.802 3.802l-.407 1.112a.426.426 0 0 1-.8 0l-.407-1.112a6.386 6.386 0 0 0-3.802-3.802L4.279 8.4a.426.426 0 0 1 0-.8l1.112-.407a6.386 6.386 0 0 0 3.802-3.802L9.6 2.279Zm-4.267 8.837a.178.178 0 0 1 .334 0l.169.464a2.662 2.662 0 0 0 1.584 1.584l.464.169a.178.178 0 0 1 0 .334l-.464.169a2.662 2.662 0 0 0-1.584 1.584l-.169.464a.178.178 0 0 1-.334 0l-.169-.464a2.662 2.662 0 0 0-1.584-1.584l-.464-.169a.178.178 0 0 1 0-.334l.464-.169a2.662 2.662 0 0 0 1.584-1.584l.169-.464ZM2.8.14a.213.213 0 0 1 .4 0l.203.556a3.2 3.2 0 0 0 1.901 1.901l.556.203a.213.213 0 0 1 0 .4l-.556.203a3.2 3.2 0 0 0-1.901 1.901L3.2 5.86a.213.213 0 0 1-.4 0l-.203-.556A3.2 3.2 0 0 0 .696 3.403L.14 3.2a.213.213 0 0 1 0-.4l.556-.203A3.2 3.2 0 0 0 2.597.696L2.8.14Z"/></svg>AI Suggestion</span>`}
          <span class="file-comment-badge" title="Comment applies to the entire file">File comment</span>
          ${categoryLabel ? `<span class="ai-suggestion-category">${this.escapeHtml(categoryLabel)}</span>` : ''}
          <span class="ai-title smart-truncate">${this.escapeHtml(suggestion.title || '')}</span>
        </div>
        <div class="ai-suggestion-header-right">
          ${showReasoningBtn ? `
          <button class="btn-reasoning-toggle" title="View reasoning" data-suggestion-id="${suggestion.id}" data-reasoning="${reasoningDataAttr}" data-dismissal-reason="${dismissalReasonAttr}">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M21.33 12.91c.09 1.55-.62 3.04-1.89 3.95l.77 1.49c.23.45.26.98.06 1.45c-.19.47-.58.84-1.06 1l-.79.25a1.69 1.69 0 0 1-1.86-.55L14.44 18c-.89-.15-1.73-.53-2.44-1.1c-.5.15-1 .23-1.5.23c-.88 0-1.76-.27-2.5-.79c-.53.16-1.07.23-1.62.22c-.79.01-1.57-.15-2.3-.45a4.1 4.1 0 0 1-2.43-3.61c-.08-.72.04-1.45.35-2.11c-.29-.75-.32-1.57-.07-2.33C2.3 7.11 3 6.32 3.87 5.82c.58-1.69 2.21-2.82 4-2.7c1.6-1.5 4.05-1.66 5.83-.37c.42-.11.86-.17 1.3-.17c1.36-.03 2.65.57 3.5 1.64c2.04.53 3.5 2.35 3.58 4.47c.05 1.11-.25 2.2-.86 3.13c.07.36.11.72.11 1.09m-5-1.41c.57.07 1.02.5 1.02 1.07a1 1 0 0 1-1 1h-.63c-.32.9-.88 1.69-1.62 2.29c.25.09.51.14.77.21c5.13-.07 4.53-3.2 4.53-3.25a2.59 2.59 0 0 0-2.69-2.49a1 1 0 0 1-1-1a1 1 0 0 1 1-1c1.23.03 2.41.49 3.33 1.3c.05-.29.08-.59.08-.89c-.06-1.24-.62-2.32-2.87-2.53c-1.25-2.96-4.4-1.32-4.4-.4c-.03.23.21.72.25.75a1 1 0 0 1 1 1c0 .55-.45 1-1 1c-.53-.02-1.03-.22-1.43-.56c-.48.31-1.03.5-1.6.56c-.57.05-1.04-.35-1.07-.9a.97.97 0 0 1 .88-1.1c.16-.02.94-.14.94-.77c0-.66.25-1.29.68-1.79c-.92-.25-1.91.08-2.91 1.29C6.75 5 6 5.25 5.45 7.2C4.5 7.67 4 8 3.78 9c1.08-.22 2.19-.13 3.22.25c.5.19.78.75.59 1.29c-.19.52-.77.78-1.29.59c-.73-.32-1.55-.34-2.3-.06c-.32.27-.32.83-.32 1.27c0 .74.37 1.43 1 1.83c.53.27 1.12.41 1.71.4q-.225-.39-.39-.81a1.038 1.038 0 0 1 1.96-.68c.4 1.14 1.42 1.92 2.62 2.05c1.37-.07 2.59-.88 3.19-2.13c.23-1.38 1.34-1.5 2.56-1.5m2 7.47l-.62-1.3l-.71.16l1 1.25zm-4.65-8.61a1 1 0 0 0-.91-1.03c-.71-.04-1.4.2-1.93.67c-.57.58-.87 1.38-.84 2.19a1 1 0 0 0 1 1c.57 0 1-.45 1-1c0-.27.07-.54.23-.76c.12-.1.27-.15.43-.15c.55.03 1.02-.38 1.02-.92"/></svg>
          </button>
          ` : ''}
        </div>
      </div>
      <div class="ai-suggestion-collapsed-content"${collapsedStateLabel ? ` title="${collapsedStateLabel}"` : ''}>
        ${suggestion.type === 'praise'
          ? `<span class="praise-badge" title="Nice Work"><svg viewBox="0 0 16 16"><path d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25z"/></svg>Nice Work</span>`
          : `<span class="ai-suggestion-badge collapsed" data-type="${suggestion.type}" title="AI Suggestion"><svg viewBox="0 0 16 16" fill="currentColor" width="10" height="10"><path d="M9.6 2.279a.426.426 0 0 1 .8 0l.407 1.112a6.386 6.386 0 0 0 3.802 3.802l1.112.407a.426.426 0 0 1 0 .8l-1.112.407a6.386 6.386 0 0 0-3.802 3.802l-.407 1.112a.426.426 0 0 1-.8 0l-.407-1.112a6.386 6.386 0 0 0-3.802-3.802L4.279 8.4a.426.426 0 0 1 0-.8l1.112-.407a6.386 6.386 0 0 0 3.802-3.802L9.6 2.279Zm-4.267 8.837a.178.178 0 0 1 .334 0l.169.464a2.662 2.662 0 0 0 1.584 1.584l.464.169a.178.178 0 0 1 0 .334l-.464.169a2.662 2.662 0 0 0-1.584 1.584l-.169.464a.178.178 0 0 1-.334 0l-.169-.464a2.662 2.662 0 0 0-1.584-1.584l-.464-.169a.178.178 0 0 1 0-.334l.464-.169a2.662 2.662 0 0 0 1.584-1.584l.169-.464ZM2.8.14a.213.213 0 0 1 .4 0l.203.556a3.2 3.2 0 0 0 1.901 1.901l.556.203a.213.213 0 0 1 0 .4l-.556.203a3.2 3.2 0 0 0-1.901 1.901L3.2 5.86a.213.213 0 0 1-.4 0l-.203-.556A3.2 3.2 0 0 0 .696 3.403L.14 3.2a.213.213 0 0 1 0-.4l.556-.203A3.2 3.2 0 0 0 2.597.696L2.8.14Z"/></svg>AI Suggestion</span>`}
        <span class="collapsed-title smart-truncate">${this.escapeHtml(suggestion.title || '')}</span>
        <div class="ai-suggestion-header-right">
          ${showReasoningBtn ? `
          <button class="btn-reasoning-toggle collapsed-reasoning" title="View reasoning" data-suggestion-id="${suggestion.id}" data-reasoning="${reasoningDataAttr}" data-dismissal-reason="${dismissalReasonAttr}">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M21.33 12.91c.09 1.55-.62 3.04-1.89 3.95l.77 1.49c.23.45.26.98.06 1.45c-.19.47-.58.84-1.06 1l-.79.25a1.69 1.69 0 0 1-1.86-.55L14.44 18c-.89-.15-1.73-.53-2.44-1.1c-.5.15-1 .23-1.5.23c-.88 0-1.76-.27-2.5-.79c-.53.16-1.07.23-1.62.22c-.79.01-1.57-.15-2.3-.45a4.1 4.1 0 0 1-2.43-3.61c-.08-.72.04-1.45.35-2.11c-.29-.75-.32-1.57-.07-2.33C2.3 7.11 3 6.32 3.87 5.82c.58-1.69 2.21-2.82 4-2.7c1.6-1.5 4.05-1.66 5.83-.37c.42-.11.86-.17 1.3-.17c1.36-.03 2.65.57 3.5 1.64c2.04.53 3.5 2.35 3.58 4.47c.05 1.11-.25 2.2-.86 3.13c.07.36.11.72.11 1.09m-5-1.41c.57.07 1.02.5 1.02 1.07a1 1 0 0 1-1 1h-.63c-.32.9-.88 1.69-1.62 2.29c.25.09.51.14.77.21c5.13-.07 4.53-3.2 4.53-3.25a2.59 2.59 0 0 0-2.69-2.49a1 1 0 0 1-1-1a1 1 0 0 1 1-1c1.23.03 2.41.49 3.33 1.3c.05-.29.08-.59.08-.89c-.06-1.24-.62-2.32-2.87-2.53c-1.25-2.96-4.4-1.32-4.4-.4c-.03.23.21.72.25.75a1 1 0 0 1 1 1c0 .55-.45 1-1 1c-.53-.02-1.03-.22-1.43-.56c-.48.31-1.03.5-1.6.56c-.57.05-1.04-.35-1.07-.9a.97.97 0 0 1 .88-1.1c.16-.02.94-.14.94-.77c0-.66.25-1.29.68-1.79c-.92-.25-1.91.08-2.91 1.29C6.75 5 6 5.25 5.45 7.2C4.5 7.67 4 8 3.78 9c1.08-.22 2.19-.13 3.22.25c.5.19.78.75.59 1.29c-.19.52-.77.78-1.29.59c-.73-.32-1.55-.34-2.3-.06c-.32.27-.32.83-.32 1.27c0 .74.37 1.43 1 1.83c.53.27 1.12.41 1.71.4q-.225-.39-.39-.81a1.038 1.038 0 0 1 1.96-.68c.4 1.14 1.42 1.92 2.62 2.05c1.37-.07 2.59-.88 3.19-2.13c.23-1.38 1.34-1.5 2.56-1.5m2 7.47l-.62-1.3-.71.16l1 1.25zm-4.65-8.61a1 1 0 0 0-.91-1.03c-.71-.04-1.4.2-1.93.67c-.57.58-.87 1.38-.84 2.19a1 1 0 0 0 1 1c.57 0 1-.45 1-1c0-.27.07-.54.23-.76c.12-.1.27-.15.43-.15c.55.03 1.02-.38 1.02-.92"/></svg>
          </button>
          ` : ''}
          <button class="btn-restore" title="Show suggestion">
            <svg class="octicon octicon-eye" viewBox="0 0 16 16" width="16" height="16">
              <path fill-rule="evenodd" d="M1.679 7.932c.412-.621 1.242-1.75 2.366-2.717C5.175 4.242 6.527 3.5 8 3.5c1.473 0 2.824.742 3.955 1.715 1.124.967 1.954 2.096 2.366 2.717a.119.119 0 010 .136c-.412.621-1.242 1.75-2.366 2.717C10.825 11.758 9.473 12.5 8 12.5c-1.473 0-2.824-.742-3.955-1.715C2.92 9.818 2.09 8.69 1.679 8.068a.119.119 0 010-.136zM8 2c-1.981 0-3.67.992-4.933 2.078C1.797 5.169.88 6.423.43 7.1a1.619 1.619 0 000 1.798c.45.678 1.367 1.932 2.637 3.024C4.329 13.008 6.019 14 8 14c1.981 0 3.67-.992 4.933-2.078 1.27-1.091 2.187-2.345 2.637-3.023a1.619 1.619 0 000-1.798c-.45-.678-1.367-1.932-2.637-3.023C11.671 2.992 9.981 2 8 2zm0 8a2 2 0 100-4 2 2 0 000 4z"></path>
            </svg>
            <span class="btn-text">Show</span>
          </button>
        </div>
      </div>
      <div class="ai-suggestion-body">
        ${renderedBody}
      </div>
      ${window.SuggestionUI?.buildDismissalNoteHtml?.(suggestion.status_reason) || ''}
      <div class="ai-suggestion-actions">
        <button class="ai-action ai-action-adopt">
          <svg viewBox="0 0 16 16" width="16" height="16"><path fill-rule="evenodd" d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z"></path></svg>
          Adopt
        </button>
        <button class="ai-action ai-action-edit">
          <svg viewBox="0 0 16 16" width="16" height="16"><path fill-rule="evenodd" d="M11.013 1.427a1.75 1.75 0 012.474 0l1.086 1.086a1.75 1.75 0 010 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 01-.927-.928l.929-3.25a1.75 1.75 0 01.445-.758l8.61-8.61zm1.414 1.06a.25.25 0 00-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 000-.354l-1.086-1.086zM11.189 6.25L9.75 4.81l-6.286 6.287a.25.25 0 00-.064.108l-.558 1.953 1.953-.558a.249.249 0 00.108-.064l6.286-6.286z"></path></svg>
          Edit
        </button>
        <button class="ai-action ai-action-chat" title="Chat about suggestion" data-suggestion-id="${suggestion.id}" data-file="${this.escapeHtml(suggestion.file || '')}" data-title="${this.escapeHtml(suggestion.title || '')}">
          <svg viewBox="0 0 16 16" fill="currentColor" width="16" height="16"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/></svg>
          Chat
        </button>
        <button class="ai-action ai-action-dismiss">
          <svg viewBox="0 0 16 16" width="16" height="16"><path fill-rule="evenodd" d="M3.72 3.72a.75.75 0 011.06 0L8 6.94l3.22-3.22a.75.75 0 111.06 1.06L9.06 8l3.22 3.22a.75.75 0 11-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 01-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 010-1.06z"></path></svg>
          Dismiss
        </button>
      </div>
    `;

    // Wire up action buttons (using same class names as line-level)
    const adoptBtn = card.querySelector('.ai-action-adopt');
    const dismissBtn = card.querySelector('.ai-action-dismiss');
    const editBtn = card.querySelector('.ai-action-edit');
    const restoreBtn = card.querySelector('.btn-restore');

    adoptBtn.addEventListener('click', () => this.adoptAISuggestion(zone, suggestion));
    dismissBtn.addEventListener('click', () => this.dismissAISuggestion(zone, suggestion.id));
    editBtn.addEventListener('click', () => this.editAndAdoptAISuggestion(zone, suggestion));
    restoreBtn.addEventListener('click', async () => await this.restoreAISuggestion(zone, suggestion.id));

    // Insert at the beginning (AI suggestions shown first)
    const firstUserComment = container.querySelector('.file-comment-card:not(.ai-suggestion)');
    if (firstUserComment) {
      container.insertBefore(card, firstUserComment);
    } else {
      const form = container.querySelector('.file-comment-form');
      if (form) {
        container.insertBefore(card, form);
      } else {
        container.appendChild(card);
      }
    }
  }

  /**
   * Adopt an AI suggestion as a user comment
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} suggestion - The suggestion data
   */
  async adoptAISuggestion(zone, suggestion) {
    try {
      // Use the atomic /adopt endpoint which creates the user comment, sets parent_id
      // linkage, and updates suggestion status to 'adopted' in a single request
      const reviewId = this.prManager?.currentPR?.id;
      const adoptEndpoint = `/api/reviews/${reviewId}/suggestions/${suggestion.id}/adopt`;

      const adoptResponse = await fetch(adoptEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });

      if (!adoptResponse.ok) throw new Error('Failed to adopt suggestion');

      const adoptResult = await adoptResponse.json();

      // Collapse the AI suggestion card instead of removing it
      const suggestionCard = zone.querySelector(`[data-suggestion-id="${suggestion.id}"]`);
      if (suggestionCard) {
        suggestionCard.classList.add('collapsed');
        window.SuggestionUI?.setCollapsedStateTooltip?.(suggestionCard, 'Adopted');
      }

      // Use the server-formatted body — server is the single source of truth
      const formattedBody = adoptResult.formattedBody;

      // Display as user comment with formatted body
      const commentData = {
        id: adoptResult.userCommentId,
        file: suggestion.file,
        body: formattedBody,
        source: 'user',
        parent_id: suggestion.id,
        type: suggestion.type,
        title: suggestion.title,
        is_file_level: 1,
        created_at: new Date().toISOString()
      };

      this.displayUserComment(zone, commentData);
      this.updateCommentCount(zone);

      // Cache it and refresh the AI panel, counts and minimize-mode indicators
      this.prManager?.registerUserComment?.(commentData);
      this.expandNewCardForMinimizer(zone, commentData.id);

      // Update finding status in AI Panel (mark suggestion as adopted)
      if (window.aiPanel?.updateFindingStatus) {
        window.aiPanel.updateFindingStatus(suggestion.id, 'adopted');
      }

      window.chatPanel?.queueUserActionHint(`[User Action: adopted suggestion ${suggestion.id}]`);

    } catch (error) {
      console.error('Error adopting suggestion:', error);
      if (window.toast) {
        window.toast.showError('Failed to adopt suggestion');
      }
    }
  }

  /**
   * Dismiss an AI suggestion
   * @param {HTMLElement} zone - The file comments zone
   * @param {number} suggestionId - The suggestion ID
   */
  async dismissAISuggestion(zone, suggestionId) {
    try {
      // Update the AI suggestion status to dismissed (mode-aware endpoint)
      const endpoint = this._getSuggestionStatusEndpoint(suggestionId);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'dismissed' })
      });

      if (!response.ok) throw new Error('Failed to dismiss suggestion');

      // Collapse the card instead of removing it
      const card = zone.querySelector(`[data-suggestion-id="${suggestionId}"]`);
      if (card) {
        card.classList.add('collapsed');
        window.SuggestionUI?.setCollapsedStateTooltip?.(card, 'Dismissed');
      }

      this.updateCommentCount(zone);

      // Refresh minimize-mode indicators so file-header counts stay current
      if (this.prManager?.commentMinimizer) {
        this.prManager.commentMinimizer.refreshIndicators();
      }

      // Update finding status in AI Panel (mark suggestion as dismissed)
      if (window.aiPanel?.updateFindingStatus) {
        window.aiPanel.updateFindingStatus(suggestionId, 'dismissed');
      }

      window.chatPanel?.queueUserActionHint(`[User Action: dismissed suggestion ${suggestionId}]`);

    } catch (error) {
      console.error('Error dismissing suggestion:', error);
      if (window.toast) {
        window.toast.showError('Failed to dismiss suggestion');
      }
    }
  }

  /**
   * Restore (show) a collapsed AI suggestion
   * @param {HTMLElement} zone - The file comments zone
   * @param {number} suggestionId - The suggestion ID
   */
  async restoreAISuggestion(zone, suggestionId) {
    try {
      // Use shared helper for mode-aware endpoint
      const endpoint = this._getSuggestionStatusEndpoint(suggestionId);

      // Call API to update suggestion status to active
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' })
      });

      if (!response.ok) throw new Error('Failed to restore suggestion');

      // Update the UI - remove collapsed state
      const card = zone.querySelector(`[data-suggestion-id="${suggestionId}"]`);
      if (card) {
        card.classList.remove('collapsed');
        // Restored to active — clear the collapsed-bar state tooltip.
        window.SuggestionUI?.setCollapsedStateTooltip?.(card, '');
        // Strip stale dismissal-reason markup (note + popover attr/brain button)
        // baked in while dismissed; same-tab broadcasts are suppressed so no
        // refetch rescues this card.
        window.SuggestionUI?.clearDismissalReasonUI?.(card);
      }

      // Update finding status in AI Panel (mark suggestion as active)
      if (window.aiPanel?.updateFindingStatus) {
        window.aiPanel.updateFindingStatus(suggestionId, 'active');
      }

      // Update comment count (for consistency with dismissAISuggestion)
      this.updateCommentCount(zone);

      // Refresh minimize-mode indicators so file-header counts stay current
      if (this.prManager?.commentMinimizer) {
        this.prManager.commentMinimizer.refreshIndicators();
      }

      window.chatPanel?.queueUserActionHint(`[User Action: restored suggestion ${suggestionId}]`);

    } catch (error) {
      console.error('Error restoring suggestion:', error);
      if (window.toast) {
        window.toast.showError('Failed to restore suggestion');
      }
    }
  }

  /**
   * Edit and adopt an AI suggestion
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} suggestion - The suggestion data
   */
  editAndAdoptAISuggestion(zone, suggestion) {
    const container = zone.querySelector('.file-comments-container');

    // Close any existing form
    const existingForm = container.querySelector('.file-comment-form');
    if (existingForm) {
      existingForm.remove();
    }

    // Create form with pre-filled content
    const form = document.createElement('div');
    form.className = 'file-comment-form focused';
    form.dataset.suggestionId = suggestion.id;
    form.innerHTML = `
      <div class="file-comment-form-header">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25v-7.5z"/>
        </svg>
        <label>Edit AI suggestion</label>
      </div>
      <textarea
        class="file-comment-textarea"
        placeholder="Edit the suggestion..."
        data-file="${window.escapeHtmlAttribute(suggestion.file)}"
      >${this.escapeHtml(suggestion.formattedBody || suggestion.body)}</textarea>
      <div class="file-comment-form-footer">
        <button class="file-comment-form-btn submit submit-btn">Save</button>
        <button class="file-comment-form-btn cancel cancel-btn">Cancel</button>
      </div>
    `;

    // Insert form after the suggestion card
    const suggestionCard = zone.querySelector(`[data-suggestion-id="${suggestion.id}"]`);
    if (suggestionCard) {
      suggestionCard.after(form);
    } else {
      container.appendChild(form);
    }

    const textarea = form.querySelector('.file-comment-textarea');
    const submitBtn = form.querySelector('.submit-btn');
    const cancelBtn = form.querySelector('.cancel-btn');

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);

    // Attach emoji picker for autocomplete
    if (window.emojiPicker) {
      window.emojiPicker.attach(textarea);
    }

    textarea.addEventListener('focus', () => form.classList.add('focused'));
    textarea.addEventListener('blur', () => form.classList.remove('focused'));

    textarea.addEventListener('input', () => {
      submitBtn.disabled = !textarea.value.trim();
    });

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        form.remove();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && textarea.value.trim()) {
        this.adoptWithEdit(zone, suggestion, textarea.value.trim());
        form.remove();
      }
    });

    cancelBtn.addEventListener('click', () => form.remove());

    submitBtn.addEventListener('click', () => {
      if (textarea.value.trim()) {
        this.adoptWithEdit(zone, suggestion, textarea.value.trim());
        form.remove();
      }
    });
  }

  /**
   * Adopt an AI suggestion with edited body
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} suggestion - The original suggestion
   * @param {string} editedBody - The edited comment body
   */
  async adoptWithEdit(zone, suggestion, editedBody) {
    try {
      // Send raw edited text plus metadata to the server for formatting
      const reviewId = this.prManager?.currentPR?.id;
      const editEndpoint = `/api/reviews/${reviewId}/suggestions/${suggestion.id}/edit`;

      const editResponse = await fetch(editEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'adopt_edited',
          editedText: editedBody
        })
      });

      if (!editResponse.ok) throw new Error('Failed to adopt suggestion with edits');

      const editResult = await editResponse.json();

      // Collapse the AI suggestion card instead of removing it
      const suggestionCard = zone.querySelector(`[data-suggestion-id="${suggestion.id}"]`);
      if (suggestionCard) {
        suggestionCard.classList.add('collapsed');
        window.SuggestionUI?.setCollapsedStateTooltip?.(suggestionCard, 'Adopted');
      }

      // Use the server-formatted body — server is the single source of truth
      const formattedBody = editResult.formattedBody;

      // Display as user comment with formatted body
      const commentData = {
        id: editResult.userCommentId,
        file: suggestion.file,
        body: formattedBody,
        source: 'user',
        parent_id: suggestion.id,
        type: suggestion.type,
        title: suggestion.title,
        is_file_level: 1,
        created_at: new Date().toISOString()
      };

      this.displayUserComment(zone, commentData);
      this.updateCommentCount(zone);

      // Cache it and refresh the AI panel, counts and minimize-mode indicators
      this.prManager?.registerUserComment?.(commentData);
      this.expandNewCardForMinimizer(zone, commentData.id);

      // Update finding status in AI Panel (mark suggestion as adopted)
      if (window.aiPanel?.updateFindingStatus) {
        window.aiPanel.updateFindingStatus(suggestion.id, 'adopted');
      }

      window.chatPanel?.queueUserActionHint(`[User Action: adopted suggestion ${suggestion.id}]`);

    } catch (error) {
      console.error('Error adopting suggestion with edit:', error);
      if (window.toast) {
        window.toast.showError('Failed to adopt suggestion');
      }
    }
  }

  /**
   * Edit a user file-level comment
   * @param {HTMLElement} zone - The file comments zone
   * @param {Object} comment - The comment data
   */
  editFileComment(zone, comment) {
    const card = zone.querySelector(`[data-comment-id="${comment.id}"]`);
    if (!card) return;

    const bodyEl = card.querySelector('.user-comment-body');
    const originalMarkdown = bodyEl.dataset.originalMarkdown || comment.body;

    // Replace body with edit form (matching line-level comment edit form styling)
    bodyEl.innerHTML = `
      <textarea class="file-comment-textarea" style="min-height: 80px;">${this.escapeHtml(originalMarkdown)}</textarea>
      <div class="comment-edit-actions">
        <button class="btn btn-sm btn-primary save-edit-btn">Save</button>
        <button class="btn btn-sm btn-secondary cancel-edit-btn">Cancel</button>
      </div>
    `;

    const textarea = bodyEl.querySelector('.file-comment-textarea');
    const saveBtn = bodyEl.querySelector('.save-edit-btn');
    const cancelBtn = bodyEl.querySelector('.cancel-edit-btn');

    card.classList.add('editing-mode');

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);

    // Attach emoji picker for autocomplete
    if (window.emojiPicker) {
      window.emojiPicker.attach(textarea);
    }

    const restoreView = () => {
      card.classList.remove('editing-mode');
      const renderedBody = window.renderMarkdown
        ? window.renderMarkdown(originalMarkdown)
        : this.escapeHtml(originalMarkdown);
      bodyEl.innerHTML = renderedBody;
      bodyEl.dataset.originalMarkdown = originalMarkdown;
    };

    cancelBtn.addEventListener('click', restoreView);

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        restoreView();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && textarea.value.trim()) {
        this.saveEditedComment(zone, comment.id, textarea.value.trim(), bodyEl);
      }
    });

    saveBtn.addEventListener('click', () => {
      if (textarea.value.trim()) {
        this.saveEditedComment(zone, comment.id, textarea.value.trim(), bodyEl);
      }
    });
  }

  /**
   * Save an edited comment
   * @param {HTMLElement} zone - The file comments zone
   * @param {number} commentId - The comment ID
   * @param {string} newBody - The new comment body
   * @param {HTMLElement} bodyEl - The body element to update
   */
  async saveEditedComment(zone, commentId, newBody, bodyEl) {
    // Prevent duplicate saves from rapid clicks or Cmd+Enter
    const editForm = bodyEl?.closest('.file-comment-card')?.querySelector('.file-comment-edit-form');
    const saveBtn = editForm?.querySelector('.submit-btn');
    if (saveBtn?.dataset.saving === 'true') {
      return;
    }
    if (saveBtn) saveBtn.dataset.saving = 'true';
    if (saveBtn) saveBtn.disabled = true;

    try {
      const { endpoint, requestBody } = this._getFileCommentEndpoint('update', {
        commentId: commentId,
        body: newBody
      });

      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
      });

      if (!response.ok) throw new Error('Failed to update comment');

      // Update the display
      const card = bodyEl?.closest('.file-comment-card');
      if (card) card.classList.remove('editing-mode');
      const renderedBody = window.renderMarkdown
        ? window.renderMarkdown(newBody)
        : this.escapeHtml(newBody);
      bodyEl.innerHTML = renderedBody;
      bodyEl.dataset.originalMarkdown = newBody;

      this.prManager?.patchUserComment?.(commentId, { body: newBody });

    } catch (error) {
      console.error('Error updating comment:', error);
      if (window.toast) {
        window.toast.showError('Failed to update comment');
      }
      // Re-enable save button on failure so the user can retry
      if (saveBtn) {
        saveBtn.dataset.saving = 'false';
        saveBtn.disabled = false;
      }
    }
  }

  /**
   * Delete a user file-level comment
   * @param {HTMLElement} zone - The file comments zone
   * @param {number} commentId - The comment ID
   */
  async deleteFileComment(zone, commentId) {
    try {
      const { endpoint } = this._getFileCommentEndpoint('delete', {
        commentId: commentId
      });

      const response = await fetch(endpoint, {
        method: 'DELETE'
      });

      if (!response.ok) throw new Error('Failed to delete comment');

      const apiResult = await response.json();

      // Remove the card
      const card = zone.querySelector(`[data-comment-id="${commentId}"]`);
      if (card) {
        card.remove();
      }

      this.updateCommentCount(zone);

      // Updates the counts, the minimizer, and the AI panel (dismissed styling
      // when it shows dismissed comments, otherwise removed)
      this.prManager?.patchUserComment?.(commentId, { status: 'inactive' });

      // If a parent suggestion existed, the suggestion card is still collapsed/dismissed in the diff view.
      // Update AIPanel to show the suggestion as 'dismissed' (matching its visual state).
      // User can click "Show" to restore it to active state if they want to re-adopt.
      if (apiResult.dismissedSuggestionId && window.aiPanel?.updateFindingStatus) {
        window.aiPanel.updateFindingStatus(apiResult.dismissedSuggestionId, 'dismissed');
      }

      if (apiResult.dismissedSuggestionId) {
        window.chatPanel?.queueUserActionHint(`[User Action: dismissed suggestion ${apiResult.dismissedSuggestionId}]`);
      }
      window.chatPanel?.queueUserActionHint(`[User Action: dismissed comment ${commentId}]`);

    } catch (error) {
      console.error('Error deleting comment:', error);
      if (window.toast) {
        window.toast.showError('Failed to delete comment');
      }
    }
  }

  /**
   * Get the appropriate API endpoint for updating AI suggestion status
   * Handles both local and PR modes.
   * @private
   * @param {number|string} suggestionId - The suggestion ID
   * @returns {string} The API endpoint URL
   */
  _getSuggestionStatusEndpoint(suggestionId) {
    const reviewId = this.prManager?.currentPR?.id;

    return `/api/reviews/${reviewId}/suggestions/${suggestionId}/status`;
  }

  /**
   * Expand a newly rendered card in minimize mode so it stays visible
   * @param {HTMLElement} zone - The file comments zone
   * @param {number} commentId - The new comment's ID
   */
  expandNewCardForMinimizer(zone, commentId) {
    const minimizer = this.prManager?.commentMinimizer;
    if (!minimizer) return;
    const newCard = zone.querySelector(`.file-comment-card[data-comment-id="${commentId}"]`);
    if (newCard) {
      minimizer.expandForElement(newCard);
    }
  }

  /**
   * Update the zone state based on comment count
   * @param {HTMLElement} zone - The file comments zone
   */
  updateCommentCount(zone) {
    const container = zone.querySelector('.file-comments-container');

    // Hidden posted comments don't count: the reviewer can't see them
    const userComments = container.querySelectorAll('.file-comment-card:not(.ai-suggestion):not(.posted-comment-hidden)').length;
    const aiSuggestions = container.querySelectorAll('.file-comment-card.ai-suggestion').length;
    const total = userComments + aiSuggestions;

    // Update header button icon state (outline vs filled)
    this.updateHeaderButtonState(zone, total);
  }

  /**
   * Update the header button icon state based on comment count.
   *
   * Note: The `zone.headerButton` property is injected externally by pr.js
   * during file header rendering. This coupling allows the file-comment-manager
   * to update the header's comment icon state (outline vs filled) without
   * needing direct access to the header DOM structure.
   *
   * @param {HTMLElement} zone - The file comments zone element
   * @param {number} count - Total comment count (user + AI suggestions)
   */
  updateHeaderButtonState(zone, count) {
    const headerBtn = zone.headerButton;
    if (!headerBtn) return;

    const outlineIcon = headerBtn.querySelector('.comment-icon-outline');
    const filledIcon = headerBtn.querySelector('.comment-icon-filled');

    if (count > 0) {
      // Has comments - show filled icon
      if (outlineIcon) outlineIcon.style.display = 'none';
      if (filledIcon) filledIcon.style.display = '';
      headerBtn.classList.add('has-comments');
      headerBtn.title = `${count} file comment${count > 1 ? 's' : ''} - click to add more`;
    } else {
      // No comments - show outline icon
      if (outlineIcon) outlineIcon.style.display = '';
      if (filledIcon) filledIcon.style.display = 'none';
      headerBtn.classList.remove('has-comments');
      headerBtn.title = 'Add file comment';
    }
  }

  /**
   * Load and display file-level comments for all files.
   *
   * Both arguments follow one rule: any array, including an empty one,
   * replaces that kind of card; null leaves it untouched. A user-comment
   * reload passes null suggestions, and an AI suggestion display passes null
   * comments, so neither wipes the other's cards.
   * @param {Array|null} comments - Replacement list of file-level user
   *   comments, or null to leave the user comment cards alone
   * @param {Array|null} suggestions - Replacement list of file-level AI
   *   suggestions, or null to leave the AI cards alone
   */
  loadFileComments(comments, suggestions) {
    // Group by rendered file comments zone so path variants still attach to the
    // correct file on initial load.
    const commentsByZone = new Map();
    const suggestionsByZone = new Map();

    if (comments) {
      for (const comment of comments) {
        if (comment.is_file_level === 1) {
          const zone = this.findZoneForFile(comment.file);
          if (!zone) {
            continue;
          }
          if (!commentsByZone.has(zone)) {
            commentsByZone.set(zone, []);
          }
          commentsByZone.get(zone).push(comment);
        }
      }
    }

    if (suggestions) {
      for (const suggestion of suggestions) {
        if (suggestion.is_file_level === 1) {
          const zone = this.findZoneForFile(suggestion.file);
          if (!zone) {
            continue;
          }
          if (!suggestionsByZone.has(zone)) {
            suggestionsByZone.set(zone, []);
          }
          suggestionsByZone.get(zone).push(suggestion);
        }
      }
    }

    // Populate every file comment zone, attached to the document or not
    const zones = [];
    this.forEachZone(zone => zones.push(zone));
    for (const zone of zones) {
      const container = zone.querySelector('.file-comments-container');

      // Selectively clear existing cards based on what we're about to reload
      // This prevents user comments from being cleared when only reloading AI suggestions
      if (container) {
        // A supplied suggestions list replaces the previous AI cards, even
        // when it is empty (a new run or level with no file-level findings
        // must not leave the old cards behind). null leaves them alone.
        if (suggestions) {
          const existingAISuggestions = container.querySelectorAll('.file-comment-card.ai-suggestion');
          for (const card of existingAISuggestions) {
            card.remove();
          }
        }

        // Same rule for user comments: a supplied list replaces them, even
        // when empty (the last file-level comment was deleted or dismissed).
        if (comments) {
          const existingUserComments = container.querySelectorAll('.file-comment-card.user-comment');
          for (const card of existingUserComments) {
            card.remove();
          }
        }
      }

      const fileComments = commentsByZone.get(zone) || [];
      const fileSuggestions = suggestionsByZone.get(zone) || [];

      // Display AI suggestions first
      for (const suggestion of fileSuggestions) {
        this.displayAISuggestion(zone, suggestion);
      }

      // Then user comments
      for (const comment of fileComments) {
        this.displayUserComment(zone, comment);
      }

      // Update count
      this.updateCommentCount(zone);
    }
  }

  /**
   * Find the file comments zone for a given file
   * @param {string} fileName - The file path
   * @returns {HTMLElement|null} The zone element or null
   */
  findZoneForFile(fileName) {
    return this.getZone(fileName);
  }

  /**
   * Escape HTML characters
   * @param {string} text - Text to escape
   * @returns {string} Escaped text
   */
  escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * Format timestamp for display
   * @param {string} timestamp - ISO timestamp
   * @returns {string} Formatted timestamp
   */
  formatTimestamp(timestamp) {
    if (!timestamp) return 'Just now';
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} minute${diffMins !== 1 ? 's' : ''} ago`;
    if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`;
    if (diffDays < 7) return `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`;
    return date.toLocaleDateString();
  }

  /**
   * Check if a suggestion block already exists in the textarea
   * @param {string} text - The textarea content
   * @returns {boolean} True if a suggestion block exists
   */
  hasSuggestionBlock(text) {
    // The toolbar's rule, shared with CommentManager and
    // PierreAnnotations.renderForm (public/js/utils/suggestion-block.js).
    return FileCommentManager.SuggestionBlock.hasSuggestionBlock(text);
  }

  /**
   * Update the suggestion button state based on textarea content
   * Disables the button if a suggestion block already exists
   * @param {HTMLTextAreaElement} textarea - The textarea to check
   * @param {HTMLButtonElement} button - The suggestion button
   */
  updateSuggestionButtonState(textarea, button) {
    if (!button) return;
    const hasSuggestion = this.hasSuggestionBlock(textarea.value);
    button.disabled = hasSuggestion;
    button.title = hasSuggestion ? 'Only one suggestion per comment' : 'Insert a suggestion';
  }

  /**
   * Insert a suggestion block into the textarea at cursor position
   * For file-level comments, inserts an empty suggestion block
   * @param {HTMLTextAreaElement} textarea - The textarea to insert into
   * @param {HTMLButtonElement} [button] - Optional suggestion button to disable after insert
   */
  insertSuggestionBlock(textarea, button) {
    // Check if suggestion already exists
    if (this.hasSuggestionBlock(textarea.value)) {
      return;
    }

    // For file-level comments, insert empty suggestion block
    const backticks = '```';
    const suggestionBlock = `${backticks}suggestion\n\n${backticks}`;

    // Get current cursor position
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;

    // Insert at cursor position (or replace selection)
    const before = text.substring(0, start);
    const after = text.substring(end);

    // Add newlines if needed for clean formatting
    const needsNewlineBefore = before.length > 0 && !before.endsWith('\n');
    const needsNewlineAfter = after.length > 0 && !after.startsWith('\n');

    const prefix = needsNewlineBefore ? '\n' : '';
    const suffix = needsNewlineAfter ? '\n' : '';

    textarea.value = before + prefix + suggestionBlock + suffix + after;

    // Position cursor inside the suggestion block
    const newCursorPos = start + prefix.length + backticks.length + 'suggestion\n'.length;
    textarea.setSelectionRange(newCursorPos, newCursorPos);
    textarea.focus();

    // Trigger input event for auto-resize and state updates
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    // Disable the suggestion button
    if (button) {
      button.disabled = true;
      button.title = 'Only one suggestion per comment';
    }
  }
}

// Make FileCommentManager available globally
window.FileCommentManager = FileCommentManager;

// Export for CommonJS testing environments
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { FileCommentManager };
}
