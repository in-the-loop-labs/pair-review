// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

window.reviewModal = {}; // The tests create modal instances explicitly.
const { PRManager } = require('../../public/js/pr.js');
const { ReviewModal } = require('../../public/js/components/ReviewModal.js');
const { CommentManager } = require('../../public/js/modules/comment-manager.js');
const { FileCommentManager } = require('../../public/js/modules/file-comment-manager.js');
const { createBridgeHarness, restoreBridgeHarnesses, hunk } = require('../utils/pierre-bridge-harness.js');
const { AIPanel } = require('../../public/js/components/AIPanel.js');
const { getPostedCommentIcon, shouldHidePostedComment } = require('../../public/js/utils/posted-comment.js');
const PostedComment = require('../../public/js/utils/posted-comment.js');

let comments, fetchMock;

let vendor;
beforeAll(async () => {
  vendor = await import('@pierre/diffs');
});

beforeEach(() => {
  localStorage.clear();
  PostedComment.setShowPostedOverride(null);
  document.body.innerHTML = `
    <button id="review-button"><span class="review-button-text"></span></button>
    <button id="clear-comments-btn"></button>
    <div id="diff"></div>
    <div class="file-comments-zone"><div class="file-comments-container"></div></div>`;
  window.aiPanel = { setComments: vi.fn(), updateFindingStatus: vi.fn() };
  window.toast = { showSuccess: vi.fn(), showWarning: vi.fn(), showError: vi.fn() };
  window.CommentManager = CommentManager;
  window.PostedComment = PostedComment;
  window.getPostedCommentIcon = getPostedCommentIcon;
  window.shouldHidePostedComment = shouldHidePostedComment;
  window.escapeHtmlAttribute = text => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  comments = [
    { id: 1, status: 'active', file: 'src/a.js', line_start: 10, body: 'New line' },
    { id: 2, status: 'active', publication: { state: 'posted' }, file: 'src/a.js', line_start: 11, body: 'Old line' },
    { id: 3, status: 'active', is_file_level: 1, file: 'src/b.js', body: 'New file' },
    { id: 4, status: 'active', publication: { state: 'posted' }, is_file_level: 1, file: 'src/b.js', body: 'Old file' },
    { id: 5, status: 'active', publication: { state: 'draft' }, is_file_level: 1, file: 'src/b.js', body: 'Saved draft' },
  ];
  fetchMock = vi.fn(async (url, options) => {
    if (url === '/api/pr/acme/widget/7/submit-review' && options?.method === 'POST') {
      const state = JSON.parse(options.body).event === 'DRAFT' ? 'draft' : 'posted';
      comments = comments.map(c => c.status === 'active' && (!c.publication || c.publication.state === 'draft') ? { ...c, publication: { state } } : c);
      return { ok: true, json: async () => ({ message: 'Posted' }) };
    }
    if (url === '/api/reviews/42/comments' || url === '/api/reviews/42/comments?includeDismissed=true') {
      return { ok: true, json: async () => ({ comments }) };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  restoreBridgeHarnesses();
  delete window.PostedComment;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * A page manager over the production bridge (on a viewer that never
 * renders), with src/a.js in the pane showing lines 10 and 11. The viewer's
 * part is stood in for here: after every change of the file's annotations
 * the cards of its line comments are the children of #diff, the same card
 * elements the bridge would hand the viewer, so the tests can look at what a
 * reader would see.
 */
function makeManager() {
  const manager = Object.create(PRManager.prototype);
  manager.currentPR = { id: 42, owner: 'acme', repo: 'widget', number: 7 };
  // What the constructor sets and fileKind reads: no context file in the pane.
  manager._contextItemIds = new Set();
  manager.ensureLinesVisible = vi.fn();
  manager.findFileElement = () => document.querySelector('#diff');
  manager.commentManager = new CommentManager(manager);
  window.prManager = manager;
  const bridge = createBridgeHarness(vi, vendor, { files: [{ name: 'src/a.js', hunks: [hunk(10, 11)] }] });
  const draw = () => {
    document.querySelector('#diff').replaceChildren(...bridge.getAnnotations('src/a.js', 'comment')
      .map(annotation => bridge.getAnnotationElement('src/a.js', annotation.metadata.id, { create: true })));
  };
  for (const method of ['addAnnotation', 'addAnnotations', 'removeAnnotation', 'removeAnnotationsByType']) {
    const change = bridge[method];
    bridge[method] = (...args) => {
      const result = change.apply(bridge, args);
      draw();
      return result;
    };
  }
  manager.pierreBridge = bridge;
  manager.fileCommentManager = new FileCommentManager(manager);
  // Zones are found through the registry, never in the document.
  const zone = document.querySelector('.file-comments-zone');
  manager.fileCommentManager._registerZone(zone, zone.dataset.fileName || 'src/b.js', false);
  manager.fileCommentManager.findZoneForFile = () => zone;
  manager.splitButton = { updateCommentCount: vi.fn() };
  manager.updatePendingDraftIndicator = vi.fn();
  return manager;
}

/** Open a comment form on a line of src/a.js and save it, as the form's Save button does. */
async function saveLineComment(manager, line, body) {
  manager.showCommentForm('src/a.js', line, null, null, 'RIGHT');
  const [form] = manager.pierreBridge.getAnnotations('src/a.js', 'comment-form');
  await manager._handleCommentFormSubmit('src/a.js', form.metadata.id, form.metadata.data, body);
}

function makeModal() {
  const modal = Object.create(ReviewModal.prototype);
  modal.createModal();
  modal.setupEventListeners();
  modal.setSubmittingState = vi.fn();
  modal.restoreAssistedByToggle = vi.fn();
  modal.updateAISummaryLink = vi.fn();
  modal.applyHostName = vi.fn();
  modal.applySubmitButtonIcon = vi.fn();
  window.prManager.reviewModal = modal;
  return modal;
}

function selectEvent(modal, event) {
  modal.modal.querySelector(`input[value="${event}"]`).checked = true;
  modal.updateTextareaState();
}

describe('posted comment UI', () => {
  it('shows posted line/file comments with icons by default, counting only active data', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    expect(document.querySelectorAll('.user-comment-row')).toHaveLength(2);
    expect(document.querySelectorAll('.file-comment-card')).toHaveLength(3);
    expect(document.querySelectorAll('.posted-comment-icon[title="Posted comment"]')).toHaveLength(2);
    expect(document.querySelectorAll('.posted-comment-icon[title="In pending draft review"]')).toHaveLength(1);
    expect(document.querySelector('.review-button-text').textContent).toBe('2 comments');
    expect(manager.splitButton.updateCommentCount).toHaveBeenLastCalledWith(2);
    expect(window.aiPanel.setComments.mock.lastCall[0]).toHaveLength(5);
    const panel = Object.create(AIPanel.prototype);
    expect(panel.renderCommentItem(comments[1], 0)).toContain('title="Posted comment"');
    expect(panel.renderCommentItem(comments[0], 0)).not.toContain('posted-comment-icon');

    const modal = makeModal();
    modal.show();
    expect(modal.modal.querySelector('.review-comment-count').textContent).toContain('2 comments will be submitted');
    // Unrenderable active comments still belong to the pending review.
    manager.registerUserComment({ id: 6, file: 'not-in-diff.js', body: 'Not rendered' });
    expect(document.querySelector('.review-button-text').textContent).toBe('3 comments');
    expect(modal.modal.querySelector('.review-comment-count').textContent).toContain('3 comments will be submitted');
  });

  it('applies the preference immediately, survives cancellation/reload, and never hides saved drafts', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    const modal = makeModal();
    modal.show();
    const checkbox = modal.modal.querySelector('#hide-posted-comments');
    expect(checkbox.checked).toBe(false);
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.querySelectorAll('.file-comment-card:not(.posted-comment-hidden)')).toHaveLength(2);
    modal.handleCloseClick();
    expect(localStorage.getItem('pair-review-hide-posted-comments')).toBe('true');
    expect(document.querySelectorAll('.user-comment-row:not(.posted-comment-hidden)')).toHaveLength(1);
    expect(document.querySelectorAll('.file-comment-card:not(.posted-comment-hidden)')).toHaveLength(2);
    expect(window.aiPanel.setComments.mock.lastCall[0].map(c => c.id)).toEqual([1, 3, 5]);
    expect(fetchMock.mock.calls.every(([, options]) => !options)).toBe(true);

    const reloaded = makeManager();
    await reloaded.loadUserComments();
    const reopened = makeModal();
    reopened.show();
    expect(reopened.modal.querySelector('#hide-posted-comments').checked).toBe(true);
    expect(document.querySelector('.review-button-text').textContent).toBe('2 comments');
    selectEvent(reopened, 'DRAFT');
    expect(reopened.modal.querySelector('.hide-posted-comments-option').hidden).toBe(true);
    selectEvent(reopened, 'COMMENT');
    expect(reopened.modal.querySelector('.hide-posted-comments-option').hidden).toBe(false);
    reopened.modal.querySelector('#hide-posted-comments').checked = false;
    await reopened.handleHidePostedToggle();
    reopened.handleCloseClick();
    expect(document.querySelectorAll('.posted-comment-icon')).toHaveLength(3);
    expect(document.querySelectorAll('.posted-comment-hidden')).toHaveLength(0);
    expect(localStorage.getItem('pair-review-hide-posted-comments')).toBe('false');
  });

  it('the dialog shows the review override and toggling clears it through the filter menu', async () => {
    // A real comment panel, with this review showing posted comments while the
    // browser-wide setting hides them
    Element.prototype.scrollIntoView = vi.fn();
    const segmentControl = document.createElement('div');
    segmentControl.className = 'segment-control';
    segmentControl.id = 'segment-control';
    segmentControl.innerHTML = '<button class="segment-btn" data-segment="comments">User</button>';
    const findingsList = document.createElement('div');
    findingsList.id = 'findings-list';
    document.body.append(segmentControl, findingsList);
    localStorage.setItem('pair-review-hide-posted-comments', 'true');
    localStorage.setItem('pair-review-show-posted_acme/widget#7', 'true');
    const panel = new AIPanel();
    panel.setPR('acme', 'widget', 7);
    window.aiPanel = panel;
    const funnel = document.querySelector('.comment-filter-btn');
    const showPosted = document.querySelector('input[data-filter="showPosted"]');
    expect(showPosted.checked).toBe(true);
    expect(funnel.classList.contains('has-active-filter')).toBe(true);

    const manager = makeManager();
    await manager.loadUserComments();
    const modal = makeModal();
    modal.show();
    const checkbox = modal.modal.querySelector('#hide-posted-comments');
    const hint = modal.modal.querySelector('.hide-posted-override-hint');
    // What applies to this review, not the browser-wide setting
    expect(checkbox.checked).toBe(false);
    expect(hint.hidden).toBe(false);

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));

    expect(localStorage.getItem('pair-review-show-posted_acme/widget#7')).toBeNull();
    expect(localStorage.getItem('pair-review-hide-posted-comments')).toBe('true');
    expect(PostedComment.getShowPostedOverride()).toBeNull();
    expect(showPosted.checked).toBe(false);
    expect(funnel.classList.contains('has-active-filter')).toBe(false);
    expect(hint.hidden).toBe(true);
    expect(document.querySelectorAll('.user-comment-row:not(.posted-comment-hidden)')).toHaveLength(1);
  });

  it('refreshes file-comment header state and minimize indicators when hiding posted comments', async () => {
    comments = comments.filter(c => c.id === 4); // one submitted file-level comment
    const manager = makeManager();
    manager.commentMinimizer = { refreshIndicators: vi.fn() };
    const zone = document.querySelector('.file-comments-zone');
    zone.headerButton = document.createElement('button');
    await manager.loadUserComments();
    expect(zone.headerButton.classList.contains('has-comments')).toBe(true);
    const refreshesAfterLoad = manager.commentMinimizer.refreshIndicators.mock.calls.length;

    const modal = makeModal();
    modal.show();
    const checkbox = modal.modal.querySelector('#hide-posted-comments');
    checkbox.checked = true;
    modal.handleHidePostedToggle();
    expect(zone.headerButton.classList.contains('has-comments')).toBe(false);
    expect(manager.commentMinimizer.refreshIndicators.mock.calls.length).toBe(refreshesAfterLoad + 1);

    checkbox.checked = false;
    modal.handleHidePostedToggle();
    expect(zone.headerButton.classList.contains('has-comments')).toBe(true);
    expect(manager.commentMinimizer.refreshIndicators.mock.calls.length).toBe(refreshesAfterLoad + 2);
  });

  it('keeps the latest preference when toggled while comments are loading', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    let release;
    manager.ensureLinesVisible.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const loading = manager.loadUserComments();
    await vi.waitFor(() => expect(manager.ensureLinesVisible).toHaveBeenCalledTimes(2));
    const modal = makeModal();
    modal.show();
    const checkbox = modal.modal.querySelector('#hide-posted-comments');
    for (const checked of [true, false, true]) {
      checkbox.checked = checked;
      modal.handleHidePostedToggle();
    }
    release();
    await loading;
    expect(document.querySelectorAll('.user-comment-row')).toHaveLength(2);
    expect(document.querySelectorAll('.user-comment-row:not(.posted-comment-hidden)')).toHaveLength(1);
    expect(document.querySelectorAll('.file-comment-card:not(.posted-comment-hidden)')).toHaveLength(2);
    expect(localStorage.getItem('pair-review-hide-posted-comments')).toBe('true');
  });

  it('does not discard unsaved active or draft edits when toggled and cancelled', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    await manager.editUserComment(1);
    const textarea = document.querySelector('#edit-comment-1');
    textarea.value = 'Unsaved active edit';
    const zone = document.querySelector('.file-comments-zone');
    manager.fileCommentManager.editFileComment(zone, comments[4]);
    const draftTextarea = zone.querySelector('[data-comment-id="5"] textarea');
    draftTextarea.value = 'Unsaved draft edit';
    const modal = makeModal();
    modal.show();
    const checkbox = modal.modal.querySelector('#hide-posted-comments');
    checkbox.checked = true;
    modal.handleHidePostedToggle();
    checkbox.checked = false;
    modal.handleHidePostedToggle();
    modal.handleCloseClick();
    expect(document.querySelector('#edit-comment-1')).toBe(textarea);
    expect(textarea.value).toBe('Unsaved active edit');
    expect(zone.querySelector('[data-comment-id="5"] textarea')).toBe(draftTextarea);
    expect(draftTextarea.value).toBe('Unsaved draft edit');
    expect(manager.ensureLinesVisible).toHaveBeenCalledTimes(1);
  });

  it('gives posted comments to the viewer as annotations, and a card built later is built hidden while submitted comments are hidden', async () => {
    const manager = makeManager();
    const bridge = manager.pierreBridge;
    const annotations = document.querySelector('#diff');
    await manager.loadUserComments();
    expect(bridge.getAnnotations('src/a.js', 'comment').map(a => a.metadata.data.id)).toEqual([1, 2]);
    expect(annotations.querySelectorAll('.user-comment-row')).toHaveLength(2);
    expect(annotations.querySelectorAll('.posted-comment-icon')).toHaveLength(1);
    localStorage.setItem('pair-review-hide-posted-comments', 'true');
    manager.applyPostedCommentVisibility();
    expect(annotations.querySelectorAll('.user-comment-row:not(.posted-comment-hidden)')).toHaveLength(1);
    expect(annotations.querySelectorAll('.user-comment-row:not(.posted-comment-hidden) .posted-comment-icon')).toHaveLength(0);
    // The viewer asks for a card again whenever it draws the file: a posted
    // comment's card comes back hidden.
    const [, posted] = bridge.getAnnotations('src/a.js', 'comment');
    const drawn = bridge._renderAnnotation(posted, { item: { id: 'src/a.js' } });
    const card = drawn.matches('.user-comment-row') ? drawn : drawn.querySelector('.user-comment-row');
    expect(card.classList.contains('posted-comment-hidden')).toBe(true);
  });

  it.each(['COMMENT', 'DRAFT'])('refreshes pending counts after %s submission and reload', async event => {
    const manager = makeManager();
    await manager.loadUserComments();
    const modal = makeModal();
    modal.show();
    selectEvent(modal, event);
    await modal.submitReview();
    expect(fetchMock).toHaveBeenCalledWith('/api/pr/acme/widget/7/submit-review', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ event, body: '' }),
    }));
    expect(document.querySelector('.review-button-text').textContent).toBe('0 comments');
    expect(document.querySelectorAll('.posted-comment-icon')).toHaveLength(5);
    modal.show();
    expect(modal.modal.querySelector('.review-comment-count').style.display).toBe('none');
    const reloaded = makeManager();
    await reloaded.loadUserComments();
    expect(reloaded.getPendingCommentCount()).toBe(0);
    expect(document.querySelectorAll('.posted-comment-icon')).toHaveLength(5);
  });

  it('uses active data for the large-review warning and request-changes validation', async () => {
    const manager = makeManager();
    manager.userComments = [...Array.from({ length: 51 }, (_, id) => ({ id, status: 'active' })), ...comments];
    const modal = makeModal();
    modal.show();
    expect(modal.modal.querySelector('#large-review-warning').style.display).toBe('block');
    manager.userComments = [...comments, ...Array.from({ length: 60 }, (_, id) => ({ id: id + 10, status: 'active', publication: { state: 'posted' } }))];
    modal.updateCommentCount();
    expect(modal.modal.querySelector('#large-review-warning').style.display).toBe('none');
    expect(modal.modal.querySelector('.review-comment-count').textContent).toContain('2 comments will be submitted');
    manager.userComments = manager.userComments.filter(c => c.publication?.state === 'posted');
    modal.updateCommentCount();
    expect(modal.modal.querySelector('#large-review-warning').style.display).toBe('none');
    selectEvent(modal, 'REQUEST_CHANGES');
    await modal.submitReview();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(modal.modal.querySelector('#review-error-message').textContent).toContain('Please add comments');
  });

  it('lets Request Changes publish a pending draft that holds the only comments', async () => {
    const manager = makeManager();
    manager.userComments = comments.filter(c => c.publication?.state === 'draft');
    const modal = makeModal();
    modal.show();
    // Nothing new to submit, so the label stays hidden...
    expect(modal.modal.querySelector('.review-comment-count').style.display).toBe('none');
    selectEvent(modal, 'REQUEST_CHANGES');
    await modal.submitReview();
    // ...but the pending draft's comments are published with the review.
    expect(modal.modal.querySelector('#review-error-message').textContent).toBe('');
    expect(fetchMock).toHaveBeenCalledWith('/api/pr/acme/widget/7/submit-review', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ event: 'REQUEST_CHANGES', body: '' }),
    }));
  });

  it('hides every published comment after a submit publishes the pending draft', async () => {
    localStorage.setItem('pair-review-hide-posted-comments', 'true');
    const manager = makeManager();
    await manager.loadUserComments();
    await makeModal().submitReview();
    expect(manager.getPendingCommentCount()).toBe(0);
    expect(window.aiPanel.setComments.mock.lastCall[0]).toEqual([]);
    expect(document.querySelectorAll('.user-comment-row:not(.posted-comment-hidden)')).toHaveLength(0);
    expect(document.querySelectorAll('.file-comment-card:not(.posted-comment-hidden)')).toHaveLength(0);
    await makeManager().loadUserComments();
    expect(document.querySelectorAll('.file-comment-card:not(.posted-comment-hidden)')).toHaveLength(0);
  });

  it('updates the pending data on line/file creation, adoption, edit and dismissal', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    // A line comment is saved on the server and the comments are read again.
    fetchMock.mockImplementationOnce(async () => {
      comments = [...comments, { id: 6, status: 'active', file: 'src/a.js', line_start: 10, body: 'Created line' }];
      return { ok: true, json: async () => ({ commentId: 6 }) };
    });
    await saveLineComment(manager, 10, 'Created line');
    expect(manager.pierreBridge.getAnnotations('src/a.js', 'comment-form')).toEqual([]);
    expect(document.querySelector('.user-comment-row[data-comment-id="6"]')).not.toBeNull();
    expect(manager.getPendingCommentCount()).toBe(3);
    const zone = document.querySelector('.file-comments-zone');
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ commentId: 7 }) });
    await manager.fileCommentManager.saveFileComment(zone, 'src/b.js', 'Created file');
    expect(manager.getPendingCommentCount()).toBe(4);
    const body = zone.querySelector('[data-comment-id="7"] .user-comment-body');
    fetchMock.mockResolvedValueOnce({ ok: true });
    await manager.fileCommentManager.saveEditedComment(zone, 7, 'Edited file', body);
    manager.applyPostedCommentVisibility();
    expect(manager.userComments.find(c => c.id === 7).body).toBe('Edited file');
    expect(zone.querySelector('[data-comment-id="7"] .user-comment-body').textContent).toBe('Edited file');
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    await manager.fileCommentManager.deleteFileComment(zone, 7);
    expect(manager.getPendingCommentCount()).toBe(3);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    await manager.deleteUserComment(6);
    expect(manager.getPendingCommentCount()).toBe(2);
    manager._notifyAdoption(9, { id: 8, parent_id: 9, body: 'Adopted' });
    expect(manager.getPendingCommentCount()).toBe(3);
  });

  it('caches file-level adoptions and line-level edits', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    const zone = document.querySelector('.file-comments-zone');
    const suggestion = { id: 20, file: 'src/b.js', type: 'bug', title: 'Bug' };

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ userCommentId: 21, formattedBody: 'Adopted' }) });
    await manager.fileCommentManager.adoptAISuggestion(zone, suggestion);
    expect(manager.userComments.find(c => c.id === 21)).toMatchObject({ status: 'active', parent_id: 20, body: 'Adopted' });
    expect(manager.getPendingCommentCount()).toBe(3);

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ userCommentId: 22, formattedBody: 'Adopted, edited' }) });
    await manager.fileCommentManager.adoptWithEdit(zone, { ...suggestion, id: 23 }, 'Adopted, edited');
    expect(manager.userComments.find(c => c.id === 22)).toMatchObject({ status: 'active', parent_id: 23, body: 'Adopted, edited' });
    expect(manager.getPendingCommentCount()).toBe(4);
    expect(document.querySelector('.review-button-text').textContent).toBe('4 comments');

    await manager.editUserComment(1);
    document.querySelector('#edit-comment-1').value = 'Edited line';
    fetchMock.mockResolvedValueOnce({ ok: true });
    await manager.saveEditedUserComment(1);
    expect(manager.userComments.find(c => c.id === 1).body).toBe('Edited line');
  });

  it('keeps a comment saved while a reload is waiting on the diff', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    let release;
    manager.ensureLinesVisible.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const reload = manager.loadUserComments();
    await vi.waitFor(() => expect(manager.ensureLinesVisible).toHaveBeenCalledTimes(2));

    // Saved meanwhile: on the server, so a fresh fetch includes it
    fetchMock.mockImplementationOnce(async () => {
      comments = [...comments, { id: 6, status: 'active', file: 'src/a.js', line_start: 10, body: 'Saved mid-reload' }];
      return { ok: true, json: async () => ({ commentId: 6 }) };
    });
    await saveLineComment(manager, 10, 'Saved mid-reload');

    release();
    expect(await reload).toBe(true);
    expect(document.querySelector('.user-comment-row[data-comment-id="6"]')).not.toBeNull();
    expect(manager.userComments.map(c => c.id)).toContain(6);
    expect(manager.getPendingCommentCount()).toBe(3);
  });

  it('lets the newest reload win when two overlap', async () => {
    const manager = makeManager();
    let release;
    manager.ensureLinesVisible.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const first = manager.loadUserComments();
    await vi.waitFor(() => expect(manager.ensureLinesVisible).toHaveBeenCalledTimes(1));
    comments = comments.filter(c => c.id !== 1);
    const second = manager.loadUserComments();
    expect(await second).toBe(true);
    release();
    expect(await first).toBe(true);
    // The overtaken load did not render its stale list over the newer one
    expect(document.querySelector('.user-comment-row[data-comment-id="1"]')).toBeNull();
    expect(manager.userComments.map(c => c.id)).not.toContain(1);
  });

  it('does not resurrect dismissed panel comments when the preference changes', async () => {
    const manager = makeManager();
    await manager.loadUserComments();
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    await manager.deleteUserComment(1);
    manager.applyPostedCommentVisibility();
    expect(window.aiPanel.setComments.mock.lastCall[0].map(c => c.id)).not.toContain(1);
    window.aiPanel.showDismissedComments = true;
    manager.applyPostedCommentVisibility();
    expect(window.aiPanel.setComments.mock.lastCall[0].find(c => c.id === 1).status).toBe('inactive');
  });

  it('does not render inactive comments or count them as pending', async () => {
    comments = [{ id: 8, status: 'inactive', file: 'src/a.js', line_start: 10, body: 'Dismissed' }];
    const manager = makeManager();
    await manager.loadUserComments();
    expect(document.querySelectorAll('.user-comment-row, .file-comment-card')).toHaveLength(0);
    expect(manager.getPendingCommentCount()).toBe(0);
  });

  it.each(['http', 'network'])('does not report a failed submit when the post-submit refresh fails (%s)', async failure => {
    const manager = makeManager();
    await manager.loadUserComments();
    const originalFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url, options) => {
      if (!options) {
        if (failure === 'network') return Promise.reject(new Error('offline'));
        return Promise.resolve({ ok: false });
      }
      return originalFetch(url, options);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const modal = makeModal();
    await modal.submitReview();
    expect(window.toast.showSuccess).toHaveBeenCalled();
    expect(window.toast.showWarning).toHaveBeenCalledWith(expect.stringContaining('Review posted'));
    expect(modal.modal.querySelector('#review-error-message').textContent).toBe('');
    expect(manager.updatePendingDraftIndicator).toHaveBeenCalledWith(null);
  });
});
