// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Review Submission Modal Component
 * Allows users to submit their review with comments to GitHub
 */

const ASSISTED_BY_STORAGE_KEY = 'pair-review-assisted-by';
const DEFAULT_ASSISTED_BY_URL = 'https://github.com/in-the-loop-labs/pair-review';

class ReviewModal {
  constructor() {
    this.modal = null;
    this.isVisible = false;
    this.isSubmitting = false;
    // Local mode: the linked PR the dialog was opened for
    this.openedFor = null;
    this.prChanged = false;
    // The pending initial focus of show() (cancelInitialFocus clears it)
    this._initialFocusTimer = null;
    this.assistedByUrl = DEFAULT_ASSISTED_BY_URL;
    fetch('/api/config')
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data?.assisted_by_url) {
          this.assistedByUrl = data.assisted_by_url;
        }
      })
      .catch(() => {});  // Use default on failure
    this.createModal();
    this.setupEventListeners();
  }

  /**
   * Create the modal DOM structure
   */
  createModal() {
    // Remove existing modal if it exists
    const existing = document.getElementById('review-modal');
    if (existing) {
      existing.remove();
    }

    // Create modal container
    const modalContainer = document.createElement('div');
    modalContainer.id = 'review-modal';
    modalContainer.className = 'modal-overlay review-modal-overlay';
    modalContainer.style.display = 'none';
    
    modalContainer.innerHTML = `
      <div class="modal-backdrop" onclick="reviewModal.handleBackdropClick()"></div>
      <div class="modal-container review-modal-container">
        <div class="modal-header">
          <h3>Submit Review</h3>
          <button class="modal-close-btn" onclick="reviewModal.handleCloseClick()" title="Close" id="close-review-btn">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d="M3.72 3.72a.75.75 0 011.06 0L8 6.94l3.22-3.22a.75.75 0 111.06 1.06L9.06 8l3.22 3.22a.75.75 0 11-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 01-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 010-1.06z"/>
            </svg>
          </button>
        </div>
        
        <div class="modal-body review-modal-body">
          <div class="review-form">
            <!-- Pending draft notice -->
            <div class="pending-draft-notice" id="pending-draft-notice" style="display: none;">
              <div class="pending-draft-notice-icon">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Z"/>
                </svg>
              </div>
              <div class="pending-draft-notice-content">
                <span class="pending-draft-notice-text">
                  You have a pending draft review on <span class="rm-host-name">GitHub</span> with <strong id="pending-draft-count">0</strong> comments.
                  Submitting here will add to or complete this review.
                  <a href="#" id="pending-draft-link" target="_blank" rel="noopener noreferrer">Manage on <span class="rm-host-name">GitHub</span></a>.
                </span>
              </div>
            </div>

            <div class="review-summary-section">
              <div class="review-label-row">
                <label for="review-body-modal" class="review-label">Review Summary</label>
                <span class="review-summary-actions">
                  <a href="#" class="draft-with-ai-link" id="draft-with-ai-link" style="display: none;">✨ Draft with AI</a>
                  <a href="#" class="copy-ai-summary-link" id="copy-ai-summary-link" style="display: none;">Copy AI summary</a>
                </span>
              </div>
              <textarea
                class="review-body-textarea"
                id="review-body-modal"
                placeholder="Leave a comment about this pull request..."
                rows="2"
              ></textarea>
              <label class="remember-toggle assisted-by-toggle" id="assisted-by-toggle">
                <input type="checkbox" id="assisted-by-checkbox" />
                <span class="toggle-switch"></span>
                <span class="toggle-label">Append pair-review footer</span>
              </label>
            </div>
            
            <div class="review-comment-summary">
              <div class="review-comment-count"></div>
            </div>
            <label class="remember-toggle update-edited-comments-option" hidden>
              <input type="checkbox" id="update-edited-comments" checked>
              <span class="toggle-switch"></span>
              <span class="toggle-label update-edited-comments-text"></span>
            </label>

            <div class="review-type-section">
              <label class="review-label">Review Type</label>
              <div class="review-type-options">
                <label class="review-type-option">
                  <input type="radio" name="review-event" value="COMMENT" checked>
                  <div class="review-type-content">
                    <span class="review-type-label">Comment</span>
                    <span class="review-type-desc">Submit general feedback without explicit approval.</span>
                  </div>
                </label>

                <label class="review-type-option">
                  <input type="radio" name="review-event" value="APPROVE">
                  <div class="review-type-content">
                    <span class="review-type-label">Approve</span>
                    <span class="review-type-desc">Submit feedback and approve merging these changes.</span>
                  </div>
                </label>

                <label class="review-type-option">
                  <input type="radio" name="review-event" value="REQUEST_CHANGES">
                  <div class="review-type-content">
                    <span class="review-type-label">Request changes</span>
                    <span class="review-type-desc">Submit feedback suggesting changes.</span>
                  </div>
                </label>

                <label class="review-type-option">
                  <input type="radio" name="review-event" value="DRAFT">
                  <div class="review-type-content">
                    <span class="review-type-label">Save as Draft</span>
                    <span class="review-type-desc">Save your review as a draft on <span class="rm-host-name">GitHub</span> to finish later.</span>
                  </div>
                </label>
              </div>
            </div>
            
            <label class="remember-toggle hide-posted-comments-option">
              <input type="checkbox" id="hide-posted-comments">
              <span class="toggle-switch"></span>
              <span class="toggle-label">Hide comments after posting</span>
              <span class="hide-posted-override-hint" hidden>(set for this review in the comment filter; changing it here applies to all reviews)</span>
            </label>
            
            <!-- Warning dialog for large reviews -->
            <div class="warning-dialog" id="large-review-warning" style="display: none;">
              <div class="warning-dialog-title">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/>
                </svg>
                Large Review Warning
              </div>
              <div class="warning-dialog-content">
                This review contains more than 50 comments. Large reviews may take longer to submit and could be harder for reviewers to process. Consider breaking down your feedback into smaller, more focused reviews.
              </div>
            </div>
            
            <!-- Error display -->
            <div class="modal-error-message" id="review-error-message" role="alert" style="display: none;"></div>
          </div>
        </div>
        
        <div class="modal-footer review-modal-footer">
          <button class="btn btn-secondary" onclick="reviewModal.handleCloseClick()" id="cancel-review-btn">Cancel</button>
          <button class="btn btn-primary" id="submit-review-btn-modal" onclick="reviewModal.submitReview()" title="Submit review (Cmd/Ctrl+Enter)">
            Submit review
          </button>
        </div>
      </div>
    `;
    
    document.body.appendChild(modalContainer);
    this.modal = modalContainer;

    
    // Store reference globally for onclick handlers
    window.reviewModal = this;
  }

  /**
   * Setup event listeners
   * Uses static class-level handlers to prevent duplicate listeners when multiple instances are created
   */
  setupEventListeners() {
    // Skip if listeners are already registered (class-level flag)
    if (ReviewModal._listenersRegistered) {
      return;
    }
    ReviewModal._listenersRegistered = true;

    // Handle keyboard shortcuts - uses window.reviewModal to get the current instance
    document.addEventListener('keydown', (e) => {
      const instance = window.reviewModal;
      if (!instance?.isVisible) return;

      if (e.key === 'Escape' && !instance.isSubmitting) {
        instance.hide();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !instance.isSubmitting) {
        e.preventDefault();
        instance.submitReview();
      }
    });

    // Handle copy AI summary / draft-with-AI links (delegated since modal is recreated)
    document.addEventListener('click', (e) => {
      if (e.target.closest('#copy-ai-summary-link')) {
        e.preventDefault();
        window.reviewModal?.appendAISummary();
      }
      if (e.target.closest('#draft-with-ai-link')) {
        e.preventDefault();
        window.reviewModal?.handleDraftWithAI();
      }
    });

    // Handle review type selection change (delegated since modal is recreated)
    document.addEventListener('change', (e) => {
      if (e.target.matches('input[name="review-event"]')) {
        window.reviewModal?.updateTextareaState();
      }
      if (e.target.matches('#assisted-by-checkbox')) {
        window.reviewModal?.handleAssistedByToggle();
      }
      if (e.target.matches('#hide-posted-comments')) {
        window.reviewModal?.handleHidePostedToggle();
      }
    });
  }

  /**
   * Update textarea disabled state based on selected review type
   * Disables the textarea when Draft is selected since GitHub doesn't include
   * the review body for draft reviews
   */
  updateTextareaState() {
    const textarea = this.modal?.querySelector('#review-body-modal');
    const selectedOption = this.modal?.querySelector('input[name="review-event"]:checked');
    const toggle = this.modal?.querySelector('#assisted-by-toggle');

    if (!textarea || !selectedOption) return;

    const isDraft = selectedOption.value === 'DRAFT';
    const hidePostedOption = this.modal.querySelector('.hide-posted-comments-option');
    if (hidePostedOption) hidePostedOption.hidden = isDraft;

    textarea.disabled = isDraft;

    if (isDraft) {
      textarea.title = 'Review summary is not included with draft reviews';
      textarea.classList.add('disabled-textarea');
      if (toggle) {
        toggle.classList.add('disabled');
      }
    } else {
      textarea.title = '';
      textarea.classList.remove('disabled-textarea');
      if (toggle) {
        toggle.classList.remove('disabled');
      }
    }

    // Drafting a summary makes no sense for DRAFT reviews (no body is sent).
    this.updateDraftWithAILink();
  }

  /**
   * Show the modal
   */
  show() {
    if (!this.modal) return;
    if (window.PAIR_REVIEW_LOCAL_MODE && !window.prManager?.linkedPR) {
      window.toast?.showError('This review is not linked to a PR.');
      return;
    }

    this.openedFor = window.prManager?.linkedPR || null;
    this.prChanged = false;
    const submitBtn = this.modal.querySelector('#submit-review-btn-modal');
    if (submitBtn) submitBtn.disabled = false;
    
    // Update comment count
    this.updateCommentCount();
    const hidePosted = this.modal.querySelector('#hide-posted-comments');
    // Show what applies to this review: its "Show posted" override, if any,
    // else the browser-wide setting. Toggling writes the browser-wide setting
    // and clears the override (handleHidePostedToggle), so the box always
    // matches what happens.
    if (hidePosted) hidePosted.checked = window.PostedComment?.isHidePostedInEffect() || false;
    this.updateHidePostedOverrideHint();
    const updateEdited = this.modal.querySelector('#update-edited-comments');
    if (updateEdited) updateEdited.checked = true;
    
    // Reset form
    const textarea = this.modal.querySelector('#review-body-modal');
    if (textarea) {
      textarea.value = '';
    }
    
    const radioButtons = this.modal.querySelectorAll('input[name="review-event"]');
    radioButtons.forEach(radio => {
      if (radio.value === 'COMMENT') {
        radio.checked = true;
      }
    });

    // Update textarea state (ensures it's enabled since COMMENT is selected by default)
    this.updateTextareaState();

    // Restore assisted-by toggle from localStorage
    this.restoreAssistedByToggle();

    // Clear any errors or warnings
    this.hideError();
    
    // Show modal
    this.modal.style.display = 'flex';
    this.isVisible = true;
    
    // Focus the textarea once the modal is up, unless the user has already
    // moved focus into the modal (a keyboard user who tabbed to a review
    // type within the 100 ms would otherwise have it taken away, and a key
    // meant for the radio would land in the textarea). One timer per modal:
    // a second show() replaces it and hide() cancels it.
    this.cancelInitialFocus();
    this._initialFocusTimer = setTimeout(() => {
      this._initialFocusTimer = null;
      if (!this.isVisible || !textarea) return;
      // The modal's own document, not the global: the timer may outlive the
      // page's `document` binding (a unit test's teardown removes it).
      if (this.modal.contains(this.modal.ownerDocument?.activeElement)) return;
      textarea.focus();
    }, 100);

    // Update AI summary link visibility
    this.updateAISummaryLink();
    // Update Draft-with-AI link visibility
    this.updateDraftWithAILink();

    // Apply the configured remote-host display name + icon (resolves
    // asynchronously after the modal HTML was built).
    this.applyHostName();
    this.applySubmitButtonIcon();

    // Update pending draft notice
    this.updatePendingDraftNotice();
  }

  /**
   * Update pending draft notice visibility and content
   * Shows a notice if there's a pending draft review on GitHub
   */
  updatePendingDraftNotice() {
    const notice = this.modal?.querySelector('#pending-draft-notice');
    if (!notice) return;

    // Get pending draft from the current PR data
    const pendingDraft = window.prManager?.currentPR?.pendingDraft;

    // Update the DRAFT radio option label based on pending draft existence
    const draftRadioLabel = this.modal?.querySelector('input[name="review-event"][value="DRAFT"]')
      ?.closest('.review-type-option')
      ?.querySelector('.review-type-label');

    if (pendingDraft) {
      // Update the comment count
      const countElement = notice.querySelector('#pending-draft-count');
      if (countElement) {
        countElement.textContent = String(pendingDraft.comments_count || 0);
      }

      // Update the link. Prefer the URL built from the repo's configured
      // url_template (host-correct) over the server-reported github_url,
      // which some alt-hosts return as a wrong-host github.com/issues URL.
      const linkElement = notice.querySelector('#pending-draft-link');
      if (linkElement) {
        const templatedUrl = (typeof window !== 'undefined' && window.RepoLinks
          && typeof window.RepoLinks.externalUrl === 'function')
          ? window.RepoLinks.externalUrl() : null;
        const manageUrl = templatedUrl || pendingDraft.github_url;
        if (manageUrl) {
          linkElement.href = manageUrl;
          linkElement.style.display = 'inline';
        } else {
          linkElement.style.display = 'none';
        }
      }

      notice.style.display = 'flex';

      // Change draft label to indicate adding to existing draft
      if (draftRadioLabel) {
        draftRadioLabel.textContent = 'Add to Draft';
      }
    } else {
      notice.style.display = 'none';

      // Restore original draft label
      if (draftRadioLabel) {
        draftRadioLabel.textContent = 'Save as Draft';
      }
    }
  }

  /**
   * Local mode: another PR was linked, or none is any more. An open dialog
   * must not submit there; what the user typed stays.
   */
  followLinkedPR() {
    if (!this.isVisible || this.isSubmitting || !this.openedFor) return;
    const linked = window.prManager?.linkedPR;
    const changed = !this.isStillLinked(this.openedFor);
    if (changed === this.prChanged) return;
    this.prChanged = changed;
    this.modal.querySelector('#submit-review-btn-modal').disabled = changed;
    if (changed) {
      this.showError(linked
        ? `This review is now linked to PR #${linked.number}, not #${this.openedFor.number}. Close this dialog and open it again to submit there.`
        : `This review is no longer linked to PR #${this.openedFor.number}.`);
    } else {
      this.hideError();
    }
  }

  /** Whether the page still shows the PR a review was opened for; always in PR mode. */
  isStillLinked(openedFor) {
    const linked = window.prManager?.linkedPR;
    return !openedFor || (linked?.number === openedFor.number && linked.url === openedFor.url);
  }

  /** Send the review. Local mode names the PR it is meant for, and the commit the page shows. */
  async postReview(pr, review) {
    const linked = this.openedFor;
    const url = linked ? `/api/local/${pr.id}/submit-review`
      : `/api/pr/${pr.owner}/${pr.repo}/${pr.number}/submit-review`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(linked ? {
        ...review, pr: { number: linked.number, url: linked.url }, shownHead: window.prManager.shownHeadSha
      } : review)
    });
    if (response.ok) return response.json();

    const { error, code, comments } = await response.json();
    if (code !== 'comments_lose_line') {
      throw new Error(error || `Failed to ${review.event === 'DRAFT' ? 'submit draft' : 'submit'} review`);
    }
    const choice = await window.confirmDialog.show({
      title: 'Post without line numbers?',
      message: error,
      confirmText: 'Submit anyway',
      confirmClass: 'btn-primary',
      focusCancel: true
    });
    // Only for the comments that were asked about; the server asks again for others.
    return choice === 'confirm' ? this.postReview(pr, { ...review, allowFileLevel: comments }) : null;
  }

  /**
   * Handle backdrop click - only close if not submitting
   */
  handleBackdropClick() {
    if (!this.isSubmitting) {
      this.hide();
    }
  }

  /**
   * Handle close button click - only close if not submitting
   */
  handleCloseClick() {
    if (!this.isSubmitting) {
      this.hide();
    }
  }

  /**
   * Hide the modal
   */
  hide() {
    if (!this.modal || this.isSubmitting) return;

    this.cancelInitialFocus();
    this.modal.style.display = 'none';
    this.isVisible = false;
  }

  /**
   * Cancel the pending initial focus of show(), if any.
   */
  cancelInitialFocus() {
    if (this._initialFocusTimer) {
      clearTimeout(this._initialFocusTimer);
      this._initialFocusTimer = null;
    }
  }

  /**
   * Update comment count display in modal
   */
  updateCommentCount() {
    const userComments = window.prManager?.getPendingCommentCount?.() || 0;
    const countElement = this.modal.querySelector('.review-comment-count');
    const summary = this.modal.querySelector('.review-comment-summary');
    if (summary) summary.style.display = userComments > 0 ? 'flex' : 'none';
    
    if (countElement) {
      if (userComments > 0) {
        countElement.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" class="comment-icon">
            <path d="M2.678 11.894a1 1 0 0 1 .287.801 10.97 10.97 0 0 1-.398 2c1.395-.323 2.247-.697 2.634-.893a1 1 0 0 1 .71-.074A8.06 8.06 0 0 0 8 14c3.996 0 7-2.807 7-6 0-3.192-3.004-6-7-6S1 4.808 1 8c0 1.468.617 2.83 1.678 3.894z"/>
          </svg>
          <strong>${userComments}</strong> ${userComments === 1 ? 'comment' : 'comments'} will be submitted with this review
        `;
        countElement.style.display = 'flex';
      } else {
        countElement.style.display = 'none';
      }
    }
    
    // Update large review warning
    this.updateLargeReviewWarning(userComments);
    this.updateEditedCommentsOption();
  }

  /**
   * Posted comments edited since they were posted. They are updated in place
   * on the host after the submit, never posted again, so they are not part
   * of the "will be submitted" count.
   * @returns {Array<Object>}
   */
  getEditedPostedComments() {
    return window.PostedComment?.getUpdatableComments(window.prManager?.userComments) || [];
  }

  /** Show "Also update N edited comments on GitHub" when there are any. */
  updateEditedCommentsOption() {
    const option = this.modal?.querySelector('.update-edited-comments-option');
    if (!option) return;
    const count = this.getEditedPostedComments().length;
    option.hidden = count === 0;
    const text = option.querySelector('.update-edited-comments-text');
    if (text) {
      text.textContent = `Also update ${count} edited ${count === 1 ? 'comment' : 'comments'} on ${ReviewModal.hostName()}`;
    }
  }

  /**
   * Update edited posted comments on the host, one at a time, after the
   * review was submitted. Each goes through the same in-place update as the
   * comment's own "Update on GitHub" action; none is ever re-posted.
   * @param {Array<number>} commentIds
   * @returns {Promise<{updated: number, failed: Array<{id: number, error: Object}>}>}
   */
  async updateEditedComments(commentIds) {
    const failed = [];
    let updated = 0;
    const submitBtn = this.modal?.querySelector('#submit-review-btn-modal');
    for (const [index, id] of commentIds.entries()) {
      if (submitBtn) {
        submitBtn.innerHTML = `<div class="loading-spinner-small"></div> Updating edited comments (${index + 1}/${commentIds.length})...`;
      }
      const result = await window.prManager?.updatePostedCommentOnHost?.(id)
        || { ok: false, error: { message: 'Comment updates are unavailable' } };
      if (result.ok) updated++;
      else failed.push({ id, error: result.error });
    }
    return { updated, failed };
  }

  /** Show the override hint while this review has its own "Show posted" setting. */
  updateHidePostedOverrideHint() {
    const hint = this.modal?.querySelector('.hide-posted-override-hint');
    if (hint) hint.hidden = (window.PostedComment?.getShowPostedOverride() ?? null) === null;
  }

  handleHidePostedToggle() {
    const checked = this.modal.querySelector('#hide-posted-comments').checked;
    window.PostedComment.setHidePostedEnabled(checked);
    // The reviewer just chose the browser-wide setting, so this review
    // follows it again instead of its own "Show posted" override.
    window.aiPanel?.clearShowPostedOverride?.();
    this.updateHidePostedOverrideHint();
    try {
      window.prManager?.applyPostedCommentVisibility();
    } catch (error) {
      console.error('Error updating comment visibility:', error);
      window.toast?.showError('Could not update comment visibility. Please reload the page.');
    }
  }

  /**
   * Show error message in modal
   */
  showError(message) {
    const errorElement = this.modal.querySelector('#review-error-message');
    if (errorElement) {
      errorElement.textContent = message;
      errorElement.style.display = 'block';
    }
  }

  /**
   * Hide error message
   */
  hideError() {
    const errorElement = this.modal.querySelector('#review-error-message');
    if (errorElement) {
      errorElement.style.display = 'none';
    }
  }

  /**
   * Show/hide large review warning
   */
  updateLargeReviewWarning(commentCount) {
    const warningElement = this.modal.querySelector('#large-review-warning');
    if (warningElement) {
      warningElement.style.display = commentCount > 50 ? 'block' : 'none';
    }
  }

  /**
   * Set modal submitting state
   */
  setSubmittingState(isSubmitting, reviewEvent = null) {
    this.isSubmitting = isSubmitting;
    
    // Update UI elements
    const submitBtn = this.modal.querySelector('#submit-review-btn-modal');
    const cancelBtn = this.modal.querySelector('#cancel-review-btn');
    const closeBtn = this.modal.querySelector('#close-review-btn');
    
    if (isSubmitting) {
      // Show loading state based on review type
      const isDraft = reviewEvent === 'DRAFT';
      submitBtn.innerHTML = `
        <div class="loading-spinner-small"></div>
        ${isDraft ? 'Submitting Draft...' : 'Submitting review...'}
      `;
      submitBtn.disabled = true;
      cancelBtn.style.display = 'none';
      closeBtn.style.display = 'none';
    } else {
      // Restore normal state
      submitBtn.innerHTML = 'Submit review';
      submitBtn.disabled = false;
      cancelBtn.style.display = 'inline-block';
      closeBtn.style.display = 'inline-block';
      // innerHTML reset drops any host icon — re-apply it.
      this.applySubmitButtonIcon();
    }
  }

  /**
   * Submit the review
   */
  async submitReview() {
    if (this.isSubmitting || this.prChanged) return;
    
    const reviewBody = this.modal.querySelector('#review-body-modal').value.trim();
    const assistedByCheckbox = this.modal.querySelector('#assisted-by-checkbox');
    const finalBody = assistedByCheckbox?.checked
      ? reviewBody + this.getAssistedByFooter()
      : reviewBody;
    const selectedOption = this.modal.querySelector('input[name="review-event"]:checked');
    const reviewEvent = selectedOption ? selectedOption.value : 'COMMENT';
    const commentCount = window.prManager?.getPendingCommentCount?.() || 0;
    // Comments saved to the pending draft are published with this review too
    const submittableCount = window.prManager?.getSubmittableCommentCount?.() || 0;
    // Decided now: comments edited after this point are not part of this submit
    const updateEditedBox = this.modal.querySelector('#update-edited-comments');
    const editedIds = updateEditedBox?.checked && !updateEditedBox.closest('label')?.hidden
      ? this.getEditedPostedComments().map(c => c.id) : [];
    
    // Hide any previous errors
    this.hideError();
    
    // Validate
    if (reviewEvent === 'REQUEST_CHANGES' && !reviewBody && submittableCount === 0) {
      this.showError('Please add comments or a review summary when requesting changes.');
      return;
    }
    
    // Show large review warning if needed but still allow submission
    this.updateLargeReviewWarning(commentCount);
    
    // Set submitting state
    this.setSubmittingState(true, reviewEvent);
    
    // Prevent navigation during submission for drafts
    const isDraft = reviewEvent === 'DRAFT';
    let handleBeforeUnload;
    if (isDraft) {
      handleBeforeUnload = (e) => {
        e.preventDefault();
        e.returnValue = 'Review submission in progress. Are you sure you want to leave?';
        return e.returnValue;
      };
      window.addEventListener('beforeunload', handleBeforeUnload);
    }
    
    try {
      // Get current PR from prManager
      const pr = window.prManager?.currentPR;
      if (!pr) {
        throw new Error('No PR loaded');
      }
      
      const { openedFor } = this;
      const result = await this.postReview(pr, { event: reviewEvent, body: finalBody });
      if (!result) {
        // The user went back to the dialog.
        this.setSubmittingState(false);
        this.modal.querySelector('#submit-review-btn-modal').focus();
        this.followLinkedPR();
        if (handleBeforeUnload) window.removeEventListener('beforeunload', handleBeforeUnload);
        return;
      }
      // A draft read before this submit no longer counts.
      if (window.prManager && this.isStillLinked(openedFor)) window.prManager.draftGeneration = (window.prManager.draftGeneration || 0) + 1;

      // The review is on the host now; edits to posted comments follow it
      const editedUpdates = editedIds.length > 0
        ? await this.updateEditedComments(editedIds)
        : { updated: 0, failed: [] };
      
      // Show appropriate success message
      if (window.toast) {
        const reviewUrl = result.reviewUrl || result.github_url;
        if (isDraft) {
          window.toast.showSuccess(
            `Draft review submitted to ${ReviewModal.hostName()} successfully!`,
            {
              duration: 5000
            }
          );
        } else {
          window.toast.showSuccess(
            'Review submitted successfully!',
            {
              link: reviewUrl,
              linkText: `View on ${ReviewModal.hostName()}`,
              duration: 5000
            }
          );
        }
      }
      
      if (editedUpdates.failed.length > 0) {
        const count = editedUpdates.failed.length;
        const first = editedUpdates.failed[0].error?.message || 'Update failed';
        window.toast?.showWarning(
          `Review submitted, but ${count} edited ${count === 1 ? 'comment' : 'comments'} could not be updated on ${ReviewModal.hostName()}: ${first}`,
          8000
        );
      }

      // Clear submitting state before hiding modal
      this.setSubmittingState(false);
      
      // Hide modal
      this.hide();
      
      // Reset form
      this.modal.querySelector('#review-body-modal').value = '';
      const commentRadio = this.modal.querySelector('input[value="COMMENT"]');
      if (commentRadio) {
        commentRadio.checked = true;
      }
      this.hideError();
      this.updateLargeReviewWarning(0);
      
      // Remove beforeunload handler if it was added
      if (isDraft && handleBeforeUnload) {
        window.removeEventListener('beforeunload', handleBeforeUnload);
      }

      // loadUserComments catches its own errors and resolves false when the
      // reload failed. It resolves undefined when no PR is loaded, which is
      // not a failure, so compare with false rather than testing !refreshed.
      const refreshed = await window.prManager?.loadUserComments();
      if (refreshed === false) {
        console.error('Review posted, but comment refresh failed');
        window.toast?.showWarning('Review posted, but comments could not be refreshed. Please reload the page.');
      }

      // Update the pending draft indicator and modal state
      if (window.prManager?.currentPR && this.isStillLinked(openedFor)) {
        if (isDraft) {
          // Draft submission: update pending draft with new info from server
          const pendingDraft = {
            github_url: result.github_url,
            comments_count: result.comments_submitted ?? commentCount
          };
          window.prManager.currentPR.pendingDraft = pendingDraft;
          window.prManager.updatePendingDraftIndicator(pendingDraft);
        } else {
          // Non-draft submission (COMMENT/APPROVE/REQUEST_CHANGES): draft was consumed
          window.prManager.currentPR.pendingDraft = null;
          window.prManager.updatePendingDraftIndicator(null);
        }
      }

      if (isDraft) {
        // After 2 seconds, open the PR page for drafts. Use the PR's canonical
        // html_url (correct host + `/pull/`) rather than the review's html_url,
        // which some alt-hosts return as a github.com `/issues/<n>` URL. Never
        // assume github.com — see resolveDraftPrUrl.
        const prUrl = openedFor ? window.PostedComment.safeUrl(openedFor.url) : ReviewModal.resolveDraftPrUrl(pr, result);
        if (prUrl) {
          setTimeout(() => {
            window.open(prUrl, '_blank');
          }, 2000);
        }
      }
      
    } catch (error) {
      console.error(`Error ${isDraft ? 'submitting draft' : 'submitting'} review:`, error);
      this.showError(error.message);
      // Restore normal state on error
      this.setSubmittingState(false);
      this.followLinkedPR();
      // The PR or the draft may be the reason: show them as they are now.
      if (this.openedFor) window.prManager.refreshLinkedPR?.();
      // Remove beforeunload handler on error
      if (isDraft && handleBeforeUnload) {
        window.removeEventListener('beforeunload', handleBeforeUnload);
      }
    }
  }

  /**
   * Update AI summary link visibility
   * Shows the link only when an AI summary is available
   */
  updateAISummaryLink() {
    const link = this.modal?.querySelector('#copy-ai-summary-link');
    if (!link) return;

    // Check if AI summary is available via the AI panel
    const summary = window.aiPanel?.getSummary?.();
    link.style.display = summary ? 'inline' : 'none';
  }

  /**
   * Append AI summary to the review textarea
   */
  appendAISummary() {
    const textarea = this.modal?.querySelector('#review-body-modal');
    if (!textarea) return;

    const summary = window.aiPanel?.getSummary?.();
    if (!summary) {
      if (window.toast) {
        window.toast.showWarning('No AI summary available');
      }
      return;
    }

    // Append to existing text (with newline if there's existing content)
    const currentValue = textarea.value.trim();
    if (currentValue) {
      textarea.value = currentValue + '\n\n' + summary;
    } else {
      textarea.value = summary;
    }

    // Show success feedback
    if (window.toast) {
      window.toast.showSuccess('AI summary added to review');
    }
  }

  /**
   * Show the "Draft with AI" link only when a chat panel is available and the
   * selected review type includes a body (i.e. not DRAFT, whose body GitHub
   * ignores). Mirrors updateAISummaryLink's visibility handling.
   */
  updateDraftWithAILink() {
    const link = this.modal?.querySelector('#draft-with-ai-link');
    if (!link) return;

    const selectedOption = this.modal?.querySelector('input[name="review-event"]:checked');
    const isDraft = selectedOption?.value === 'DRAFT';
    const chatAvailable = typeof window !== 'undefined'
      && !!window.chatPanel
      && typeof window.chatPanel.startSummaryDraft === 'function';

    link.style.display = (chatAvailable && !isDraft) ? 'inline' : 'none';
  }

  /**
   * Open the chat panel to draft the review summary. Hides the modal so the
   * side-by-side chat panel is usable; the chat's action bar then shows a
   * "Use as review summary" button (like the findings-chat "Create comment"
   * action) which calls applyDraftedSummary() to bring the draft back. The
   * current summary text (if any) is handed to the chat so the agent refines
   * rather than starting from scratch.
   */
  async handleDraftWithAI() {
    if (this.isSubmitting) return;

    const chatPanel = (typeof window !== 'undefined') ? window.chatPanel : null;
    if (!chatPanel || typeof chatPanel.startSummaryDraft !== 'function') {
      window.toast?.showWarning?.('Chat is not available for drafting.');
      return;
    }

    const textarea = this.modal?.querySelector('#review-body-modal');
    const currentSummary = (textarea?.value || '').trim();

    // Hide the modal so the chat panel is interactive; the chat's action-bar
    // "Use as review summary" button re-opens it via applyDraftedSummary().
    this.hide();

    try {
      await chatPanel.startSummaryDraft({ currentSummary });
    } catch (err) {
      console.error('[ReviewModal] Failed to start summary draft:', err);
      window.toast?.showError?.('Could not start the drafting chat.');
    }
  }

  /**
   * Put a drafted summary into the review summary field and re-open the modal.
   * Called by ChatPanel's "Use as review summary" action. Re-displays without
   * running show()'s form reset, preserving the selected review type. Falls
   * back to reading the chat's latest reply when no text is passed.
   *
   * @param {string} [text] - Draft summary text to insert
   */
  applyDraftedSummary(text) {
    const draft = (typeof text === 'string' && text)
      ? text
      : (typeof window !== 'undefined' ? window.chatPanel?.getLastAssistantMessage?.() : null);
    if (!draft) {
      window.toast?.showWarning?.('No draft yet — wait for the AI to respond, then try again.');
      return;
    }

    const textarea = this.modal?.querySelector('#review-body-modal');
    if (textarea) {
      textarea.value = draft;
    }

    // Re-display without show()'s reset so the injected draft and the selected
    // review type both survive.
    if (this.modal) {
      this.modal.style.display = 'flex';
      this.isVisible = true;
      if (textarea && typeof textarea.focus === 'function') {
        setTimeout(() => textarea.focus(), 50);
      }
    }

    window.toast?.showSuccess?.('Draft added to review summary');
  }

  /**
   * Get the "assisted by" footer string
   */
  getAssistedByFooter() {
    const url = this.assistedByUrl || DEFAULT_ASSISTED_BY_URL;
    return `\n\n---\n_Review assisted by [pair-review](${url})_`;
  }

  /**
   * Restore the assisted-by toggle state from localStorage
   */
  restoreAssistedByToggle() {
    const checkbox = this.modal?.querySelector('#assisted-by-checkbox');
    if (!checkbox) return;

    const stored = localStorage.getItem(ASSISTED_BY_STORAGE_KEY);
    checkbox.checked = stored !== 'false';
  }

  /**
   * Handle the assisted-by checkbox toggle
   */
  handleAssistedByToggle() {
    const checkbox = this.modal?.querySelector('#assisted-by-checkbox');
    if (!checkbox) return;

    localStorage.setItem(ASSISTED_BY_STORAGE_KEY, String(checkbox.checked));
  }

  /**
   * Display name of the remote code host, for user-facing text in place of
   * the literal "GitHub". Reads the configured `links.external.name` via
   * `window.RepoLinks.hostName()`, falling back to "GitHub".
   *
   * @returns {string}
   */
  static hostName() {
    if (typeof window !== 'undefined' && window.RepoLinks
        && typeof window.RepoLinks.hostName === 'function') {
      return window.RepoLinks.hostName();
    }
    return 'GitHub';
  }

  /**
   * Resolve the URL to open in a new tab after a draft submit.
   *
   * Precedence:
   *   1. The URL built from the repo's configured `links.external.url_template`
   *      (`window.RepoLinks.externalUrl()`) — authoritative and host-correct.
   *   2. The PR's canonical `html_url` (the host's own PR page).
   *   3. The server-reported `github_url` as a last resort.
   *
   * Some alt-hosts return the pending-review `html_url` as a
   * `github.com/.../issues/<n>` URL, which lands on the wrong host and page.
   * We must never assume github.com, so there is no hardcoded fallback host:
   * if none of the above yields a URL we open nothing.
   *
   * @param {{html_url?: string}|null|undefined} pr - current PR (from prManager)
   * @param {{github_url?: string}|null|undefined} result - submit-review response
   * @returns {string|null} URL to open, or null if none is available
   */
  static resolveDraftPrUrl(pr, result) {
    if (typeof window !== 'undefined' && window.RepoLinks
        && typeof window.RepoLinks.externalUrl === 'function') {
      const templated = window.RepoLinks.externalUrl();
      if (templated) return templated;
    }
    if (pr && pr.html_url) return pr.html_url;
    if (result && result.github_url) return result.github_url;
    return null;
  }

  /**
   * Update host-name-dependent static text in the modal (the pending-draft
   * notice and the "Save as Draft" description) to the configured host name.
   * Called from `show()` because the name resolves asynchronously after the
   * modal HTML is built. No-op when the modal isn't present.
   */
  applyHostName() {
    if (!this.modal) return;
    const name = ReviewModal.hostName();
    const spans = this.modal.querySelectorAll('.rm-host-name');
    spans.forEach((el) => { el.textContent = name; });
  }

  /**
   * Prepend the configured external-host icon to the submit button, when an
   * icon is configured for the repo. The icon is parsed via
   * `window.RepoLinks.parseSvgIcon` (DOMParser + attribute stripping) and
   * inserted as a DOM node — never via innerHTML. Idempotent: any previously
   * inserted icon is removed first. No-op for plain github.com repos.
   */
  applySubmitButtonIcon() {
    const submitBtn = this.modal?.querySelector('#submit-review-btn-modal');
    if (!submitBtn) return;

    const existing = submitBtn.querySelector?.('.submit-host-icon');
    if (existing) existing.remove();

    if (typeof window === 'undefined' || !window.RepoLinks
        || typeof window.RepoLinks.externalIcon !== 'function'
        || typeof window.RepoLinks.parseSvgIcon !== 'function') {
      return;
    }
    const iconStr = window.RepoLinks.externalIcon();
    if (!iconStr) return;
    const svg = window.RepoLinks.parseSvgIcon(iconStr);
    if (!svg) return;

    svg.classList.add('submit-host-icon');
    if (!svg.getAttribute('width')) svg.setAttribute('width', '16');
    if (!svg.getAttribute('height')) svg.setAttribute('height', '16');
    submitBtn.insertBefore(svg, submitBtn.firstChild);
  }

}

// Initialize when DOM is ready if not already initialized
if (typeof window !== 'undefined' && !window.reviewModal) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      window.reviewModal = new ReviewModal();
    });
  } else {
    window.reviewModal = new ReviewModal();
  }
}

// Export for testing
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ReviewModal };
}