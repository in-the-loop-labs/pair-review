// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * The comment panel's filter menu (issue #610): a funnel button with labeled
 * "Show dismissed" / "Show posted" options, a dot when an option differs from
 * its default, and a notice at the end of the user comment list counting the
 * comments the filters hide.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const PostedComment = require('../../public/js/utils/posted-comment.js');
const { AIPanel } = require('../../public/js/components/AIPanel.js');
const { PRManager } = require('../../public/js/pr.js');

const PR_KEY = 'acme/widget#7';
const DISMISSED_KEY = `pair-review-show-dismissed_${PR_KEY}`;
const POSTED_KEY = `pair-review-show-posted_${PR_KEY}`;

let filterEvents;
function onFilterEvent(e) { filterEvents.push(e.detail); }

beforeEach(() => {
  localStorage.clear();
  PostedComment.setShowPostedOverride(null);
  window.PostedComment = PostedComment;
  window.escapeHtmlAttribute = (text) => String(text ?? '').replace(/"/g, '&quot;');
  delete window.PAIR_REVIEW_LOCAL_MODE;
  // jsdom has no layout; the panel scrolls its selected item into view
  Element.prototype.scrollIntoView = vi.fn();
  document.body.innerHTML = `
    <div id="ai-panel">
      <div class="segment-control" id="segment-control">
        <div class="segment-control-scroll" id="segment-control-scroll">
          <div class="segment-control-inner">
            <button class="segment-btn" data-segment="ai">AI <span class="segment-count">(0)</span></button>
            <button class="segment-btn" data-segment="comments">User <span class="segment-count">(0)</span></button>
            <button class="segment-btn" data-segment="all">All <span class="segment-count">(0)</span></button>
          </div>
        </div>
      </div>
      <div id="findings-nav"></div>
      <div id="findings-list"></div>
    </div>`;
  filterEvents = [];
  document.addEventListener('commentFilterChanged', onFilterEvent);
});

afterEach(() => {
  document.removeEventListener('commentFilterChanged', onFilterEvent);
  delete window.PAIR_REVIEW_LOCAL_MODE;
  delete window.aiPanel;
  vi.restoreAllMocks();
});

function makePanel() {
  const panel = new AIPanel();
  panel.setPR('acme', 'widget', 7);
  return panel;
}

const funnel = () => document.querySelector('.comment-filter-btn');
const menu = () => document.querySelector('.comment-filter-menu');
const option = (name) => document.querySelector(`input[data-filter="${name}"]`);

function check(name, checked) {
  const input = option(name);
  input.checked = checked;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('comment filter menu', () => {
  it('replaces the eye toggle with a funnel that opens labeled options', () => {
    makePanel();
    expect(document.querySelector('.filter-toggle-btn')).toBeNull();
    expect(funnel().getAttribute('aria-expanded')).toBe('false');
    expect(menu().hidden).toBe(true);

    funnel().click();
    expect(menu().hidden).toBe(false);
    expect(funnel().getAttribute('aria-expanded')).toBe('true');
    const labels = [...menu().querySelectorAll('label')].map(l => l.textContent.trim());
    expect(labels).toEqual([
      'File order', 'Severity',
      'Critical', 'Medium', 'Minor', 'No severity',
      'Show dismissed', 'Show posted'
    ]);
    // Focus lands on the first option (the sort choice)
    expect(document.activeElement).toBe(document.querySelector('input[data-severity-sort="file"]'));
  });

  it('closes on Escape (returning focus to the funnel) and on an outside click', () => {
    makePanel();
    funnel().click();
    option('showDismissed').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu().hidden).toBe(true);
    expect(funnel().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(funnel());

    funnel().click();
    menu().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu().hidden).toBe(false);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu().hidden).toBe(true);
  });

  it('local mode has the "Show posted" option too', () => {
    window.PAIR_REVIEW_LOCAL_MODE = true;
    makePanel();
    expect(option('showDismissed')).not.toBeNull();
    expect(option('showPosted')).not.toBeNull();
  });

  it('persists "Show dismissed" per review and dispatches one change event', () => {
    const panel = makePanel();
    check('showDismissed', true);

    expect(localStorage.getItem(DISMISSED_KEY)).toBe('true');
    expect(panel.getCommentFilterState()).toEqual({ includeDismissed: true, showPosted: true });
    expect(filterEvents).toEqual([{ includeDismissed: true, showPosted: true }]);
  });

  it('"Show posted" overrides the browser-wide setting for this review only', () => {
    PostedComment.setHidePostedEnabled(true);
    const panel = makePanel();
    expect(panel.getCommentFilterState().showPosted).toBe(false);
    expect(option('showPosted').checked).toBe(false);

    check('showPosted', true);
    expect(panel.getCommentFilterState().showPosted).toBe(true);
    expect(PostedComment.shouldHidePostedComment({ status: 'active', publication: { state: 'posted' } })).toBe(false);
    expect(localStorage.getItem(POSTED_KEY)).toBe('true');
    // The browser-wide preference is untouched
    expect(PostedComment.isHidePostedEnabled()).toBe(true);
    expect(filterEvents).toEqual([{ includeDismissed: false, showPosted: true }]);

    // Back to the default drops the override, so the review follows the
    // browser-wide setting again
    check('showPosted', false);
    expect(localStorage.getItem(POSTED_KEY)).toBeNull();
    expect(PostedComment.getShowPostedOverride()).toBeNull();
    expect(PostedComment.isHidePostedEnabled()).toBe(true);
  });

  it('restores both options for the review without dispatching', () => {
    PostedComment.setHidePostedEnabled(true);
    localStorage.setItem(DISMISSED_KEY, 'true');
    localStorage.setItem(POSTED_KEY, 'true');
    const dispatch = vi.spyOn(document, 'dispatchEvent');

    const panel = makePanel();

    expect(panel.getCommentFilterState()).toEqual({ includeDismissed: true, showPosted: true });
    expect(option('showDismissed').checked).toBe(true);
    expect(option('showPosted').checked).toBe(true);
    expect(dispatch.mock.calls.filter(([e]) => e.type === 'commentFilterChanged')).toHaveLength(0);
    expect(filterEvents).toHaveLength(0);
  });

  it('another review without an override follows the browser-wide setting', () => {
    PostedComment.setHidePostedEnabled(true);
    localStorage.setItem(POSTED_KEY, 'true');
    const panel = makePanel();
    panel.setPR('acme', 'widget', 8);
    expect(panel.getCommentFilterState().showPosted).toBe(false);
  });

  it('shows the dot only when an option differs from its default', () => {
    makePanel();
    expect(funnel().classList.contains('has-active-filter')).toBe(false);

    check('showDismissed', true);
    expect(funnel().classList.contains('has-active-filter')).toBe(true);
    expect(funnel().getAttribute('aria-label')).toMatch(/filters on/);
    check('showDismissed', false);
    expect(funnel().classList.contains('has-active-filter')).toBe(false);

    // Browser-wide setting shows posted comments: hiding them here is non-default
    check('showPosted', false);
    expect(funnel().classList.contains('has-active-filter')).toBe(true);
  });

  it('the browser-wide posted setting is no filter of this review, in local mode too', () => {
    window.PAIR_REVIEW_LOCAL_MODE = true;
    PostedComment.setHidePostedEnabled(true);
    const panel = makePanel();
    expect(panel.isCommentFilterNonDefault()).toBe(false);
  });

  it('the submit dialog clearing the override resets this review to the browser-wide setting', () => {
    const panel = makePanel();
    check('showPosted', false);
    expect(localStorage.getItem(POSTED_KEY)).toBe('false');

    panel.clearShowPostedOverride();
    expect(localStorage.getItem(POSTED_KEY)).toBeNull();
    expect(panel.getCommentFilterState().showPosted).toBe(true);
    expect(funnel().classList.contains('has-active-filter')).toBe(false);
  });
});

describe('hidden-comments notice', () => {
  const notice = () => document.querySelector('.hidden-comments-notice');

  function showUserSegment(panel) {
    panel.selectedSegment = 'comments';
    panel.renderFindings();
  }

  it('is not rendered when nothing is hidden', () => {
    const panel = makePanel();
    showUserSegment(panel);
    panel.setHiddenCommentCounts({ posted: 0, dismissed: 0 });
    expect(notice()).toBeNull();
  });

  it('counts hidden posted and dismissed comments at the end of the user list', () => {
    const panel = makePanel();
    showUserSegment(panel);
    panel.setComments([{ id: 1, status: 'active', file: 'a.js', line_start: 1, body: 'Visible' }]);
    panel.setHiddenCommentCounts({ posted: 3, dismissed: 2 });

    expect(notice().textContent.replace(/\s+/g, ' ').trim()).toBe('3 posted · 2 dismissed hidden — Show');
    expect(document.querySelector('#findings-list').lastElementChild).toBe(notice());
  });

  it('is not shown in the AI segment', () => {
    const panel = makePanel();
    panel.selectedSegment = 'ai';
    panel.setHiddenCommentCounts({ posted: 1, dismissed: 1 });
    expect(notice()).toBeNull();
  });

  it('shows with the empty state when every user comment is hidden', () => {
    const panel = makePanel();
    showUserSegment(panel);
    panel.setHiddenCommentCounts({ dismissed: 2 });
    expect(notice().textContent).toContain('2 dismissed hidden');
    expect(document.querySelector('.empty-state-title').textContent).toBe('No comments shown');
  });

  it('"Show" turns on the matching options, in one change', () => {
    PostedComment.setHidePostedEnabled(true);
    const panel = makePanel();
    showUserSegment(panel);
    panel.setHiddenCommentCounts({ posted: 1, dismissed: 0 });

    document.querySelector('.hidden-comments-show').click();

    expect(panel.getCommentFilterState()).toEqual({ includeDismissed: false, showPosted: true });
    expect(filterEvents).toEqual([{ includeDismissed: false, showPosted: true }]);

    panel.setHiddenCommentCounts({ posted: 0, dismissed: 4 });
    document.querySelector('.hidden-comments-show').click();
    expect(panel.getCommentFilterState()).toEqual({ includeDismissed: true, showPosted: true });
    expect(filterEvents).toHaveLength(2);
  });
});

describe('PRManager filter wiring', () => {
  const comments = [
    { id: 1, status: 'active', file: 'src/a.js', line_start: 10, body: 'Pending' },
    { id: 2, status: 'active', publication: { state: 'posted' }, file: 'src/a.js', line_start: 11, body: 'Posted' },
    { id: 3, status: 'active', publication: { state: 'posted' }, file: 'src/a.js', line_start: 12, body: 'Posted too' },
    { id: 4, status: 'active', publication: { state: 'draft' }, file: 'src/a.js', line_start: 13, body: 'In draft review' },
    { id: 5, status: 'inactive', publication: { state: 'posted' }, file: 'src/a.js', line_start: 14, body: 'Dismissed' }
  ];

  function makeManager() {
    const manager = Object.create(PRManager.prototype);
    manager.currentPR = { id: 42, owner: 'acme', repo: 'widget', number: 7 };
    manager.ensureLinesVisible = vi.fn();
    manager.findFileElement = () => null;
    manager.updateCommentCount = vi.fn();
    return manager;
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ comments }) })));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('counts hidden comments from the comment data and feeds the notice', async () => {
    PostedComment.setHidePostedEnabled(true);
    window.aiPanel = makePanel();
    window.aiPanel.selectedSegment = 'comments';
    const manager = makeManager();

    await manager.loadUserComments();

    // Drafts stay visible; submitted ones are hidden; the dismissed one is hidden
    expect(manager.getHiddenCommentCounts()).toEqual({ posted: 2, dismissed: 1 });
    expect(window.aiPanel.comments.map(c => c.id)).toEqual([1, 4]);
    expect(document.querySelector('.hidden-comments-notice').textContent).toContain('2 posted · 1 dismissed hidden');
  });

  it('a filter change reloads and shows the comments it turns on', async () => {
    PostedComment.setHidePostedEnabled(true);
    window.aiPanel = makePanel();
    window.aiPanel.selectedSegment = 'comments';
    const manager = makeManager();
    // Stands in for setupEventHandlers' listener (the E2E specs cover the real one)
    document.addEventListener('commentFilterChanged', function reload() {
      document.removeEventListener('commentFilterChanged', reload);
      manager.loadUserComments();
    });
    await manager.loadUserComments();

    document.querySelector('.hidden-comments-show').click();
    await manager._latestUserCommentsLoad;

    expect(window.aiPanel.comments.map(c => c.id)).toEqual([1, 2, 3, 4, 5]);
    expect(manager.getHiddenCommentCounts()).toEqual({ posted: 0, dismissed: 0 });
    expect(document.querySelector('.hidden-comments-notice')).toBeNull();
  });

  it.each([false, true].flatMap(showPosted => [false, true].map(includeDismissed => ({ showPosted, includeDismissed }))))('dismissed posted visibility follows only Show dismissed: %j', async filter => {
    window.aiPanel = makePanel();
    const manager = makeManager();
    manager.getCommentFilterState = () => filter;
    await manager.loadUserComments();
    const row = document.createElement('div');
    row.dataset.commentStatus = 'inactive';
    row.dataset.commentPublication = 'posted';
    document.body.appendChild(row);
    manager.applyPostedCommentVisibility();
    expect(window.aiPanel.comments.map(c => c.id).includes(5)).toBe(filter.includeDismissed);
    expect(manager.getHiddenCommentCounts()).toEqual({
      posted: filter.showPosted ? 0 : 2, dismissed: filter.includeDismissed ? 0 : 1
    });
    expect(row.classList.contains('posted-comment-hidden')).toBe(false);
  });

  it('dismissing a comment counts it as hidden without a reload', async () => {
    window.aiPanel = makePanel();
    window.aiPanel.selectedSegment = 'comments';
    const manager = makeManager();
    await manager.loadUserComments();
    expect(manager.getHiddenCommentCounts()).toEqual({ posted: 0, dismissed: 1 });

    manager.patchUserComment(1, { status: 'inactive' });

    expect(window.aiPanel.hiddenCommentCounts).toEqual({ posted: 0, dismissed: 2 });
    expect(window.aiPanel.comments.map(c => c.id)).not.toContain(1);
  });
});

describe('AI suggestion severity sort and filter', () => {
  const SORT_KEY = 'pair-review-severity-sort';
  const HIDDEN_KEY = `pair-review-severity-hidden_${PR_KEY}`;
  const sortOption = (mode) => document.querySelector(`input[data-severity-sort="${mode}"]`);
  const severityOption = (level) => document.querySelector(`input[data-severity="${level}"]`);
  const severityNotice = () => document.querySelector('.hidden-severity-notice');

  const FINDINGS = [
    { id: 1, file: 'a.js', line_start: 1, type: 'bug', title: 'one', severity: 'minor' },
    { id: 2, file: 'a.js', line_start: 5, type: 'bug', title: 'two', severity: 'critical' },
    { id: 3, file: 'a.js', line_start: 9, type: 'praise', title: 'three' },
    { id: 4, file: 'b.js', line_start: 2, type: 'bug', title: 'four', severity: 'medium' }
  ];

  function panelWithFindings() {
    const panel = makePanel();
    panel.setFileOrder(new Map([['a.js', 0], ['b.js', 1]]));
    panel.addFindings(FINDINGS);
    return panel;
  }

  function choose(input, checked = true) {
    input.checked = checked;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const itemIds = (panel) => panel.getFilteredItems().map(i => i.id);

  it('defaults to file order with every severity shown', () => {
    const panel = panelWithFindings();
    expect(sortOption('file').checked).toBe(true);
    expect(sortOption('severity').checked).toBe(false);
    ['critical', 'medium', 'minor', 'none'].forEach(l => expect(severityOption(l).checked).toBe(true));
    expect(itemIds(panel)).toEqual([1, 2, 3, 4]);
    expect(severityNotice()).toBeNull();
  });

  it('sorts by severity, most severe first, and persists it without a comment reload', () => {
    const panel = panelWithFindings();
    choose(sortOption('severity'));
    expect(itemIds(panel)).toEqual([2, 4, 1, 3]);
    expect(localStorage.getItem(SORT_KEY)).toBe('severity');
    expect(localStorage.getItem(HIDDEN_KEY)).toBeNull();
    expect(filterEvents).toHaveLength(0);

    choose(sortOption('file'));
    expect(itemIds(panel)).toEqual([1, 2, 3, 4]);
    expect(localStorage.getItem(SORT_KEY)).toBeNull();
  });

  it('lights the funnel dot for hidden severities only, not for the browser-wide sort', () => {
    panelWithFindings();
    expect(funnel().classList.contains('has-active-filter')).toBe(false);

    choose(sortOption('severity'));
    expect(funnel().classList.contains('has-active-filter')).toBe(false);
    expect(funnel().getAttribute('aria-label')).toBe('Sort and filter');

    choose(severityOption('minor'), false);
    expect(funnel().classList.contains('has-active-filter')).toBe(true);
    expect(funnel().getAttribute('aria-label')).toMatch(/filters on/);

    choose(severityOption('minor'), true);
    expect(funnel().classList.contains('has-active-filter')).toBe(false);
  });

  it('opens the menu on the checked sort radio', () => {
    localStorage.setItem(SORT_KEY, 'severity');
    makePanel();
    funnel().click();
    expect(document.activeElement).toBe(sortOption('severity'));
  });

  it('only writes the setting that changed, so another tab\'s choice survives', () => {
    const panel = panelWithFindings();

    // Another tab picks the browser-wide sort after this tab loaded
    localStorage.setItem(SORT_KEY, 'severity');
    choose(severityOption('minor'), false);
    expect(localStorage.getItem(SORT_KEY)).toBe('severity');
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY))).toEqual(['minor']);

    // Another tab hides a different level for this review; this tab only changes the sort
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(['none']));
    choose(sortOption('severity'));
    expect(localStorage.getItem(SORT_KEY)).toBe('severity');
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY))).toEqual(['none']);
    expect(panel.severityState.sort).toBe('severity');
  });

  it('saveSeverityState writes both settings by default', () => {
    const panel = makePanel();
    panel.severityState = { sort: 'severity', hidden: ['minor'] };
    panel.saveSeverityState();
    expect(localStorage.getItem(SORT_KEY)).toBe('severity');
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY))).toEqual(['minor']);
  });

  it('setPR renders the list with the restored severity sort and filter', () => {
    const panel = panelWithFindings();
    const rendered = () => [...document.querySelectorAll('#findings-list .finding-item')].map(el => Number(el.dataset.id));
    expect(rendered()).toEqual([1, 2, 3, 4]);

    localStorage.setItem(SORT_KEY, 'severity');
    localStorage.setItem('pair-review-severity-hidden_acme/widget#8', JSON.stringify(['minor']));
    panel.setPR('acme', 'widget', 8);
    expect(rendered()).toEqual([2, 4, 3]);
    expect(severityNotice().textContent).toMatch(/1 AI suggestion hidden from this list/);

    // Back to a review with nothing hidden: the notice goes and the item returns
    panel.setPR('acme', 'widget', 7);
    expect(rendered()).toEqual([2, 4, 1, 3]);
    expect(severityNotice()).toBeNull();
  });

  it('hides unchecked severities and shows a notice that restores them', () => {
    const panel = panelWithFindings();
    choose(severityOption('minor'), false);
    choose(severityOption('none'), false);
    expect(itemIds(panel)).toEqual([2, 4]);
    expect(severityNotice().textContent).toMatch(/2 AI suggestions hidden from this list/);

    document.querySelector('.hidden-severity-show').click();
    expect(itemIds(panel)).toEqual([1, 2, 3, 4]);
    expect(severityNotice()).toBeNull();
    expect(severityOption('minor').checked).toBe(true);
  });

  it('shows an explanatory empty state when every AI suggestion is hidden', () => {
    panelWithFindings();
    ['critical', 'medium', 'minor', 'none'].forEach(l => choose(severityOption(l), false));
    expect(document.querySelector('.empty-state-title').textContent).toBe('No suggestions shown');
    expect(severityNotice().textContent).toMatch(/4 AI suggestions hidden/);
  });

  it('shows the same empty state in the All tab when nothing else is listed', () => {
    const panel = panelWithFindings();
    panel.selectedSegment = 'all';
    panel.setSeverityState({ hidden: ['critical', 'medium', 'minor', 'none'] });
    expect(document.querySelector('.empty-state-title').textContent).toBe('No suggestions shown');
    expect(severityNotice().textContent).toMatch(/4 AI suggestions hidden/);
  });

  it('files a provider severity such as "high" under Critical, not No severity', () => {
    const panel = makePanel();
    panel.setFileOrder(new Map([['a.js', 0]]));
    panel.addFindings([
      { id: 1, file: 'a.js', line_start: 1, type: 'praise', title: 'nice' },
      { id: 2, file: 'a.js', line_start: 5, type: 'bug', title: 'bad', severity: 'high' }
    ]);
    panel.setSeverityState({ sort: 'severity', hidden: ['none'] });
    expect(itemIds(panel)).toEqual([2]);
  });

  it('never hides user comments, and sorts them after AI suggestions', () => {
    const panel = panelWithFindings();
    panel.comments = [{ id: 99, file: 'a.js', line_start: 0, body: 'mine', status: 'active' }];
    panel.selectedSegment = 'all';
    panel.setSeverityState({ sort: 'severity', hidden: ['minor', 'none'] });
    expect(itemIds(panel)).toEqual([2, 4, 99]);
  });

  it('saves the hidden severities per review, not browser-wide', () => {
    const panel = panelWithFindings();
    choose(severityOption('minor'), false);
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY))).toEqual(['minor']);
    expect(localStorage.getItem(SORT_KEY)).toBeNull();

    // Another review starts with nothing hidden
    panel.setPR('acme', 'widget', 8);
    expect(panel.severityState.hidden).toEqual([]);
    expect(severityOption('minor').checked).toBe(true);

    // Back on the first review the filter returns
    panel.setPR('acme', 'widget', 7);
    expect(panel.severityState.hidden).toEqual(['minor']);

    // Showing everything again drops the entry
    panel.showAllSeverities();
    expect(localStorage.getItem(HIDDEN_KEY)).toBeNull();
  });

  it('remembers the severity sort across reviews (last choice wins)', () => {
    const panel = panelWithFindings();
    choose(sortOption('severity'));
    expect(localStorage.getItem(SORT_KEY)).toBe('severity');

    panel.setPR('acme', 'widget', 8);
    expect(panel.severityState.sort).toBe('severity');
    expect(sortOption('severity').checked).toBe(true);

    // Choosing file order on this review is what the next review gets
    choose(sortOption('file'));
    panel.setPR('acme', 'widget', 9);
    expect(panel.severityState.sort).toBe('file');
  });

  it('restores the saved sort and hidden severities and ignores corrupt storage', () => {
    localStorage.setItem(SORT_KEY, 'severity');
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(['minor']));
    const panel = panelWithFindings();
    expect(sortOption('severity').checked).toBe(true);
    expect(severityOption('minor').checked).toBe(false);
    expect(itemIds(panel)).toEqual([2, 4, 3]);

    localStorage.setItem('pair-review-severity-hidden_acme/widget#9', '{oops');
    panel.setPR('acme', 'widget', 9);
    expect(panel.severityState).toEqual({ sort: 'severity', hidden: [] });

    localStorage.setItem(SORT_KEY, 'sideways');
    localStorage.setItem('pair-review-severity-hidden_acme/widget#9', JSON.stringify(['bogus', 'none']));
    panel.setPR('acme', 'widget', 9);
    expect(panel.severityState).toEqual({ sort: 'file', hidden: ['none'] });
  });

  it('labels the severity checkboxes as panel-only', () => {
    makePanel();
    const titles = [...menu().querySelectorAll('.comment-filter-menu-title')].map(t => t.textContent);
    expect(titles).toEqual(['Sort AI suggestions', 'Show in panel', 'User comments']);
  });

  it.each([
    ['sorting', { sort: 'severity' }],
    ['filtering', { hidden: ['none'] }]
  ])('preserves the navigated selection when %s', (_label, updates) => {
    const panel = panelWithFindings();
    vi.spyOn(panel, 'scrollToCurrentItem').mockImplementation(() => {});
    panel.goToNext();
    expect(panel.getFilteredItems()[panel.currentIndex].id).toBe(2);

    panel.setSeverityState(updates);

    expect(panel.getFilteredItems()[panel.currentIndex].id).toBe(2);
    expect(panel.selectedItemKey).toBe(panel.getItemKey(panel.getFilteredItems()[panel.currentIndex]));
    expect(document.querySelector('.finding-item.active').dataset.id).toBe('2');
    expect(panel.findingsCount.textContent).toBe(
      `${panel.currentIndex + 1} of ${panel.getFilteredItems().length}`);
  });

  it('selects the first remaining item when the selected severity is hidden', () => {
    const panel = panelWithFindings();
    const lastItem = document.querySelector('.finding-item[data-id="4"]');
    vi.spyOn(panel, 'scrollToFinding').mockImplementation(() => {});
    lastItem.click();

    panel.setSeverityState({ hidden: ['medium'] });

    expect(panel.currentIndex).toBe(0);
    expect(panel.selectedItemKey).toBe(panel.getItemKey(panel.getFilteredItems()[0]));
    expect(document.querySelector('.finding-item.active').dataset.id).toBe('1');
    expect(panel.findingsCount.textContent).toBe('1 of 3');
  });

  it('clears selection when everything is hidden and reselects when shown again', () => {
    const panel = panelWithFindings();
    panel.setSeverityState({ hidden: ['critical', 'medium', 'minor', 'none'] });

    expect(panel.currentIndex).toBe(-1);
    expect(panel.selectedItemKey).toBeNull();
    expect(document.querySelector('.finding-item.active')).toBeNull();
    expect(document.getElementById('findings-nav').textContent).toBe('');

    panel.showAllSeverities();

    expect(panel.currentIndex).toBe(0);
    expect(document.querySelector('.finding-item.active').dataset.id).toBe('1');
    expect(panel.findingsCount.textContent).toBe('1 of 4');
  });

  it('setSeverityState reports whether anything changed', () => {
    const panel = panelWithFindings();
    expect(panel.setSeverityState({ sort: 'file' })).toBe(false);
    expect(panel.setSeverityState({ hidden: ['minor'] })).toBe(true);
    expect(panel.setSeverityState({ hidden: ['minor'] })).toBe(false);
  });
});

describe('filter menu height', () => {
  function openWithButtonBottom(bottom, innerHeight) {
    vi.stubGlobal('innerHeight', innerHeight);
    const panel = makePanel();
    vi.spyOn(funnel(), 'getBoundingClientRect').mockReturnValue({ bottom });
    funnel().click();
    return panel;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('limits the open menu to the space below the funnel', () => {
    openWithButtonBottom(500, 800);
    // 800 - 500 - (4px offset + 8px edge gap)
    expect(menu().style.maxHeight).toBe('288px');
  });

  it('never shrinks below the minimum, even with a very low funnel', () => {
    openWithButtonBottom(790, 800);
    expect(menu().style.maxHeight).toBe(`${AIPanel.FILTER_MENU_MIN_HEIGHT}px`);
  });

  it('recomputes on every open', () => {
    openWithButtonBottom(500, 800);
    funnel().click(); // close
    vi.stubGlobal('innerHeight', 1000);
    funnel().click();
    expect(menu().style.maxHeight).toBe('488px');
  });
});
