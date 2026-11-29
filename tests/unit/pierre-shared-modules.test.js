// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The modules both diff bridges share: pierre-annotations.js (card builders,
 * display order, the element cache), pierre-gutter.js (what a gutter click
 * applies to) and pierre-styles.js (the shadow-DOM CSS).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import fs from 'fs';
import path from 'path';

const MODULES = path.join(__dirname, '..', '..', 'public', 'js', 'modules');
const load = (name) => {
  const file = path.join(MODULES, name);
  delete require.cache[require.resolve(file)];
  return require(file);
};

let dom;
beforeEach(() => {
  dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.requestAnimationFrame = () => 0;
});
afterEach(() => {
  delete global.window;
  delete global.document;
  delete global.requestAnimationFrame;
});

describe('PierreAnnotations.sortAnnotations', () => {
  const annotation = (lineNumber, side, type, id) => ({ lineNumber, side, metadata: { type, id, data: {} } });

  it('orders by line, then side, then type, and keeps the order equal annotations were added in', () => {
    const { sortAnnotations } = load('pierre-annotations.js');
    const input = [
      annotation(10, 'additions', 'comment', 'c1'),
      annotation(10, 'additions', 'external-comment', 'x1'),
      annotation(10, 'additions', 'suggestion', 's1'),
      annotation(10, 'additions', 'comment', 'c2'),
      annotation(10, 'additions', 'comment-form', 'f1'),
      annotation(10, 'additions', 'tour-stop', 't1'),
      annotation(10, 'additions', 'hunk-summary', 'h1'),
      annotation(10, 'deletions', 'comment', 'c3'),
      annotation(3, 'additions', 'comment', 'c0'),
      annotation(0, 'additions', 'notice', 'n'),
      annotation(0, 'additions', 'file-comments', 'z'),
      annotation(10, 'additions', 'unknown-type', 'u1'),
    ];
    const sorted = sortAnnotations(input);
    expect(sorted.map((a) => a.metadata.id)).toEqual(['z', 'n', 'c0', 'h1', 't1', 's1', 'f1', 'u1', 'c1', 'c2', 'x1', 'c3']);
    // A new array of the same objects; the input is untouched.
    expect(sorted).not.toBe(input);
    expect(input[0].metadata.id).toBe('c1');
    expect(sorted.find((a) => a.metadata.id === 'c1')).toBe(input[0]);
  });

  it('answers an empty array for no input', () => {
    const { sortAnnotations } = load('pierre-annotations.js');
    expect(sortAnnotations(null)).toEqual([]);
    expect(sortAnnotations([])).toEqual([]);
  });
});

describe('PierreAnnotations card builders take their collaborators as an argument', () => {
  it('renderComment builds the legacy card, escaping through the given escapeHtml and stamping through the given PostedComment', () => {
    const { renderComment } = load('pierre-annotations.js');
    const stampCommentStatus = vi.fn();
    const comment = { id: 7, file: 'a.js', line_start: 4, line_end: 6, side: 'LEFT', body: '<b>hi</b>' };
    const el = renderComment(comment, 'comment-7', {
      escapeHtml: (text) => String(text).replace(/</g, '&lt;'),
      PostedComment: { stampCommentStatus, getEditedSincePostedHtml: () => '<span class="edited-note">edited</span>' },
      getPostedCommentIcon: () => '<i class="posted-icon"></i>',
    });
    expect(el.className).toBe('user-comment-row');
    expect(el.dataset).toMatchObject({ commentId: '7', file: 'a.js', lineStart: '4', lineEnd: '6', side: 'LEFT' });
    expect(el.querySelector('.user-comment-line-info').textContent).toBe('Lines 4-6');
    expect(el.querySelector('.user-comment-body').innerHTML).toBe('&lt;b&gt;hi&lt;/b&gt;');
    expect(el.querySelector('.posted-icon')).not.toBeNull();
    expect(el.querySelector('.edited-note')).not.toBeNull();
    expect(el.querySelector('.user-comment').classList.contains('comment-user-origin')).toBe(true);
    expect(stampCommentStatus).toHaveBeenCalledWith(el, comment);
  });

  it('renderComment works with no collaborators at all, and with a function that returns them', () => {
    const { renderComment } = load('pierre-annotations.js');
    const bare = renderComment({ id: 1, file: 'a.js', line_start: 2, body: 'plain', parent_id: 9, type: 'praise', title: 'Nice' }, 'comment-1');
    expect(bare.querySelector('.user-comment-line-info').textContent).toBe('Line 2');
    expect(bare.querySelector('.user-comment-body').textContent).toBe('plain');
    expect(bare.querySelector('.adopted-praise-badge')).not.toBeNull();
    expect(bare.querySelector('.user-comment').classList.contains('adopted-comment')).toBe(true);
    const env = vi.fn(() => ({ renderMarkdown: (text) => `<p>${text}</p>` }));
    const viaFunction = renderComment({ id: 2, file: 'a.js', line_start: 2, body: 'md' }, 'comment-2', env);
    expect(env).toHaveBeenCalled();
    expect(viaFunction.querySelector('.user-comment-body').innerHTML).toBe('<p>md</p>');
  });

  it('renderComment marks the card of a comment on a context file, after the line label, and no other card', () => {
    const { renderComment } = load('pierre-annotations.js');
    const isContextFile = vi.fn((file) => file === 'docs/notes.js');
    const onContext = renderComment({ id: 3, file: 'docs/notes.js', line_start: 8, body: 'x' }, 'comment-3', { isContextFile });
    const indicator = onContext.querySelector('.user-comment-header-left .expanded-context-indicator');
    expect(indicator).not.toBeNull();
    expect(indicator.getAttribute('title')).toBe('This expanded context comment will be posted to GitHub as a file-level comment');
    expect(indicator.previousElementSibling.className).toBe('user-comment-line-info');
    expect(isContextFile).toHaveBeenCalledWith('docs/notes.js');
    const inDiff = renderComment({ id: 4, file: 'src/a.js', line_start: 8, body: 'x' }, 'comment-4', { isContextFile });
    expect(inDiff.querySelector('.expanded-context-indicator')).toBeNull();
    // Without the collaborator no card is marked.
    expect(renderComment({ id: 5, file: 'docs/notes.js', line_start: 8, body: 'x' }, 'comment-5').querySelector('.expanded-context-indicator')).toBeNull();
  });

  it('renderForm warns in the form of a line outside the diff, under the header, and in no other form', () => {
    const { renderForm } = load('pierre-annotations.js');
    const outside = renderForm({ lineStart: 8, lineEnd: 8, side: 'RIGHT', showSuggestionBtn: true, outsideDiff: true }, 'form-1', new Map(), 'docs/notes.js', {});
    const warning = outside.querySelector('.expanded-context-warning');
    expect(warning.textContent).toBe('Warning: Expanded context line - may not submit to GitHub');
    expect(warning.previousElementSibling.className).toBe('comment-form-header');
    expect(warning.nextElementSibling.className).toBe('comment-form-toolbar');
    const inside = renderForm({ lineStart: 8, lineEnd: 8, side: 'RIGHT', showSuggestionBtn: true }, 'form-2', new Map(), 'src/a.js', {});
    expect(inside.querySelector('.expanded-context-warning')).toBeNull();
  });

  it('renderSuggestion asks the given suggestion manager for the card, and falls back without one', () => {
    const { renderSuggestion } = load('pierre-annotations.js');
    const createSuggestionRow = vi.fn(() => {
      const row = document.createElement('tr');
      row.innerHTML = '<td><div class="ai-suggestion" data-suggestion-id="11"></div></td>';
      return row;
    });
    const suggestion = { id: 11, file: 'a.js', line_start: 5, side: 'LEFT', diff_position: 3, type: 'bug', title: 'T', body: 'B' };
    const el = renderSuggestion(suggestion, 'suggestion-11', { suggestionManager: { createSuggestionRow } });
    expect(el.dataset.suggestionId).toBe('11');
    expect(createSuggestionRow).toHaveBeenCalledWith([suggestion], { fileName: 'a.js', lineNumber: 5, side: 'LEFT', diffPosition: 3, isFileLevel: false });

    const fallback = renderSuggestion(suggestion, 'suggestion-11', {});
    expect(fallback.className).toBe('ai-suggestion ai-type-bug');
    expect(fallback.querySelector('.ai-title').textContent).toBe('T');
    // A manager whose row holds no card: the fallback too.
    const empty = renderSuggestion(suggestion, 'suggestion-11', { suggestionManager: { createSuggestionRow: () => document.createElement('tr') } });
    expect(empty.className).toBe('ai-suggestion ai-type-bug');
  });

  it('renderForm reuses the form of an id, and reads its handlers and the chat panel when they are needed', async () => {
    const { renderForm } = load('pierre-annotations.js');
    const forms = new Map();
    const handlers = {};
    const env = {};
    const data = { lineStart: 4, lineEnd: 6, side: 'LEFT', initialValue: 'draft', showSuggestionBtn: true };
    const form = renderForm(data, 'form-1', forms, 'a.js', handlers, () => env);
    expect(renderForm(data, 'form-1', forms, 'a.js', handlers, () => env)).toBe(form);
    expect(forms.get('form-1')).toBe(form);
    expect(form.querySelector('.line-range-indicator').textContent).toBe('Lines 4-6');
    const textarea = form.querySelector('textarea');
    expect(textarea.value).toBe('draft');
    expect(textarea.dataset).toMatchObject({ line: '4', lineEnd: '6', file: 'a.js', side: 'LEFT' });

    // Handlers that are set after the form was built are still the ones called.
    handlers.onCommentFormSubmit = vi.fn(async () => {});
    handlers.onCommentFormCancel = vi.fn();
    handlers.onSuggestionInsert = vi.fn();
    form.querySelector('.save-comment-btn').click();
    await Promise.resolve();
    expect(handlers.onCommentFormSubmit).toHaveBeenCalledWith('a.js', 'form-1', data, 'draft');
    form.querySelector('.suggestion-btn').click();
    expect(handlers.onSuggestionInsert).toHaveBeenCalledWith(textarea, form.querySelector('.suggestion-btn'));
    form.querySelector('.cancel-comment-btn').click();
    expect(handlers.onCommentFormCancel).toHaveBeenCalledWith('a.js', 'form-1', data);

    // No chat panel yet: the Chat button does nothing. Once there is one it opens it with the form's side.
    form.querySelector('.btn-chat-from-comment').click();
    expect(handlers.onCommentFormCancel).toHaveBeenCalledTimes(1);
    env.chatPanel = { open: vi.fn() };
    form.querySelector('.btn-chat-from-comment').click();
    expect(handlers.onCommentFormCancel).toHaveBeenCalledTimes(2);
    expect(env.chatPanel.open).toHaveBeenCalledWith({ commentContext: { type: 'line', body: 'draft', file: 'a.js', line_start: 4, line_end: 6, side: 'LEFT', source: 'user' } });
  });

  it('renderForm: "Insert a suggestion" into an empty form enables Save without a keystroke (#647)', () => {
    const { renderForm } = load('pierre-annotations.js');
    const { CommentManager } = require('../../public/js/modules/comment-manager.js');
    const manager = new CommentManager({});
    manager.getCodeFromLines = () => 'const x = 1;';
    // What PRManager hands the form (pr.js, onSuggestionInsert).
    const handlers = { onSuggestionInsert: (textarea, button) => manager.insertSuggestionBlock(textarea, button) };
    const form = renderForm({ lineStart: 4, side: 'RIGHT', showSuggestionBtn: true }, 'form-3', new Map(), 'a.js', handlers, () => ({}));
    document.body.appendChild(form);
    const save = form.querySelector('.save-comment-btn');
    const suggestion = form.querySelector('.suggestion-btn');
    expect(save.disabled).toBe(true);

    // The page's Event (Node has one of its own, which jsdom refuses).
    const NodeEvent = global.Event;
    global.Event = dom.window.Event;
    try {
      suggestion.click();
    } finally {
      global.Event = NodeEvent;
    }

    expect(form.querySelector('textarea').value).toBe('```suggestion\nconst x = 1;\n```');
    expect(save.disabled).toBe(false);
    // One block per comment: the form's own listener re-evaluated the button.
    expect(suggestion.disabled).toBe(true);
  });

  it('renderForm disables Save for an empty form and tolerates missing handlers', () => {
    const { renderForm } = load('pierre-annotations.js');
    const form = renderForm({ lineStart: 4 }, 'form-2', new Map(), 'a.js', undefined, undefined);
    expect(form.querySelector('.save-comment-btn').disabled).toBe(true);
    expect(form.querySelector('.suggestion-btn')).toBeNull();
    expect(() => form.querySelector('.cancel-comment-btn').click()).not.toThrow();
    const textarea = form.querySelector('textarea');
    textarea.value = 'text';
    textarea.dispatchEvent(new dom.window.Event('input'));
    expect(form.querySelector('.save-comment-btn').disabled).toBe(false);
  });
});

describe('PierreAnnotations.AnnotationElements: a draw syncs, a lookup never does', () => {
  function setUp() {
    const { AnnotationElements } = load('pierre-annotations.js');
    const syncCommentElement = vi.fn();
    const syncSuggestionElement = vi.fn();
    const createSuggestionRow = () => {
      const row = document.createElement('tr');
      row.innerHTML = '<td><div class="ai-suggestion"></div></td>';
      return row;
    };
    const env = { PostedComment: { syncCommentElement, stampCommentStatus: () => {}, getEditedSincePostedHtml: () => '' }, suggestionManager: { syncSuggestionElement, createSuggestionRow } };
    const elements = new AnnotationElements({ env: () => env, handlers: {} });
    return { elements, syncCommentElement, syncSuggestionElement };
  }
  const annotation = (type, data = {}, id = `${type}-1`, lineNumber = 5, side = 'additions') => ({ lineNumber, side, metadata: { type, data, id } });

  it('builds a card once, hands the same element back, and syncs it on every draw', () => {
    const { elements, syncCommentElement } = setUp();
    const comment = annotation('comment', { id: 1, file: 'a.js', line_start: 5, body: 'x' });
    const first = elements.draw(comment, 'a.js', new Map());
    expect(syncCommentElement).toHaveBeenCalledTimes(1);
    expect(elements.draw(comment, 'a.js', new Map())).toBe(first);
    expect(syncCommentElement).toHaveBeenCalledTimes(2);
    expect(syncCommentElement).toHaveBeenLastCalledWith(first, comment.metadata.data);
  });

  it('a lookup hands back a card that exists unchanged, and builds one only when asked to', () => {
    const { elements, syncCommentElement } = setUp();
    const comment = annotation('comment', { id: 1, file: 'a.js', line_start: 5, body: 'x' });
    expect(elements.lookup(comment, 'a.js', new Map())).toBeNull();
    expect(syncCommentElement).not.toHaveBeenCalled();
    const built = elements.lookup(comment, 'a.js', new Map(), { create: true });
    expect(built).not.toBeNull();
    // A new card is synced once, as the viewer's first draw would.
    expect(syncCommentElement).toHaveBeenCalledTimes(1);
    expect(elements.lookup(comment, 'a.js', new Map(), { create: true })).toBe(built);
    expect(elements.lookup(comment, 'a.js', new Map())).toBe(built);
    expect(syncCommentElement).toHaveBeenCalledTimes(1);
    // The viewer later draws that same element.
    expect(elements.draw(comment, 'a.js', new Map())).toBe(built);
  });

  it('the same data at another line or side, or under new metadata, is another card', () => {
    const { elements } = setUp();
    const data = { id: 1, file: 'a.js', line_start: 5, body: 'x' };
    const original = annotation('comment', data);
    const first = elements.draw(original, 'a.js', new Map());
    expect(elements.draw({ ...original, lineNumber: 6 }, 'a.js', new Map())).not.toBe(first);
    expect(elements.lookup({ ...original, side: 'deletions' }, 'a.js', new Map())).toBeNull();
    expect(elements.draw(annotation('comment', data), 'a.js', new Map())).not.toBe(first);
  });

  it('suggestions are synced through the suggestion manager, registered types through their own sync, others not at all', () => {
    const { elements, syncSuggestionElement } = setUp();
    const suggestion = annotation('suggestion', { id: 2, type: 'bug', title: 'T', body: 'B' });
    const card = elements.draw(suggestion, 'a.js', new Map());
    expect(syncSuggestionElement).toHaveBeenCalledWith(card, suggestion.metadata.data);

    const render = vi.fn(() => document.createElement('div'));
    const sync = vi.fn();
    elements.register('tour-stop', render, { sync });
    const stop = annotation('tour-stop', { n: 1 }, 'stop-1');
    const stopEl = elements.draw(stop, 'a.js', new Map());
    elements.draw(stop, 'a.js', new Map());
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(stop.metadata.data, 'stop-1', 'a.js');
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenLastCalledWith(stopEl, stop.metadata.data, 'stop-1', 'a.js');

    // Registered again without a sync: the old one is gone.
    elements.register('tour-stop', render);
    elements.draw(stop, 'a.js', new Map());
    expect(sync).toHaveBeenCalledTimes(2);
    expect(elements.draw(annotation('nobody-registered-this'), 'a.js', new Map())).toBeUndefined();
  });

  it('a renderer or a sync that throws is reported and does not break the draw', () => {
    const { elements } = setUp();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    elements.register('broken', () => { throw new Error('boom'); });
    expect(elements.draw(annotation('broken'), 'a.js', new Map())).toBeUndefined();
    elements.register('half', () => document.createElement('div'), { sync: () => { throw new Error('boom'); } });
    expect(elements.draw(annotation('half'), 'a.js', new Map())).toBeInstanceOf(dom.window.HTMLElement);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('forms live in the file\'s own map, by id', () => {
    const { elements } = setUp();
    const forms = new Map();
    const form = annotation('comment-form', { lineStart: 5 }, 'form-1');
    expect(elements.lookup(form, 'a.js', forms)).toBeNull();
    const el = elements.draw(form, 'a.js', forms);
    expect(forms.get('form-1')).toBe(el);
    expect(elements.lookup(form, 'a.js', forms)).toBe(el);
    expect(elements.lookup(form, 'a.js', new Map(), { create: true })).not.toBe(el);
  });
});

describe('PierreAnnotations.applySplitAnnotationLayout', () => {
  function shadowWith(html) {
    const host = document.createElement('div');
    host.innerHTML = html;
    return host;
  }

  it('does nothing in unified layout or without a shadow root', () => {
    const { applySplitAnnotationLayout } = load('pierre-annotations.js');
    const root = shadowWith('<pre data-diff-type="split"><div data-line-annotation="0,1"><slot></slot></div></pre>');
    applySplitAnnotationLayout(root, 'unified');
    applySplitAnnotationLayout(null, 'split');
    expect(root.querySelector('.pr-annotation-fullwidth')).toBeNull();
  });

  it('marks a card whose opposite cell is empty, and neither card when both sides hold one', () => {
    const { applySplitAnnotationLayout } = load('pierre-annotations.js');
    const root = shadowWith(`<pre data-diff-type="split">
      <div data-additions><div data-gutter></div></div>
      <div id="lone" data-line-annotation="0,1"><slot></slot></div><div id="empty" data-line-annotation="0,1"></div>
      <div id="left" data-line-annotation="0,2"><slot></slot></div><div id="right" data-line-annotation="0,2"><slot></slot></div>
    </pre>`);
    applySplitAnnotationLayout(root, 'split');
    const marked = (id) => root.querySelector(`#${id}`).classList.contains('pr-annotation-fullwidth');
    expect([marked('lone'), marked('empty'), marked('left'), marked('right')]).toEqual([true, false, false, false]);
    // A later pass takes the mark away again when the other side gained a card.
    root.querySelector('#empty').innerHTML = '<slot></slot>';
    applySplitAnnotationLayout(root, 'split');
    expect(marked('lone')).toBe(false);
  });
});

describe('PierreGutter.resolveClickTarget', () => {
  const { resolveClickTarget } = load('pierre-gutter.js');
  const hovered = (lineNumber, side = 'RIGHT') => ({ lineNumber, side });

  it('without a range selection the click is on the hovered line', () => {
    expect(resolveClickTarget(hovered(7), null)).toEqual({ target: { start: 7, end: 7, side: 'RIGHT', isRange: false }, clearSelection: false });
    // A one-line "selection" is not a range.
    expect(resolveClickTarget(hovered(7, 'LEFT'), { start: 7, end: 7, side: 'LEFT' })).toEqual({ target: { start: 7, end: 7, side: 'LEFT', isRange: false }, clearSelection: false });
  });

  it('inside the selected range, on its side, the click is on the range and the selection is consumed', () => {
    expect(resolveClickTarget(hovered(6), { start: 5, end: 9, side: 'RIGHT' })).toEqual({ target: { start: 5, end: 9, side: 'RIGHT', isRange: true }, clearSelection: true });
    expect(resolveClickTarget(hovered(9), { start: 5, end: 9, side: 'RIGHT' }).target.isRange).toBe(true);
  });

  it('outside the range, or on the other side, the range is cancelled and the click is on the hovered line', () => {
    expect(resolveClickTarget(hovered(12), { start: 5, end: 9, side: 'RIGHT' })).toEqual({ target: { start: 12, end: 12, side: 'RIGHT', isRange: false }, clearSelection: true });
    expect(resolveClickTarget(hovered(6, 'LEFT'), { start: 5, end: 9, side: 'RIGHT' })).toEqual({ target: { start: 6, end: 6, side: 'LEFT', isRange: false }, clearSelection: true });
  });

  // Added by the independent verification of issue #647 (sel-verify round 2).
  it('the buttons on `buttonRow` act on the selection, a one-line selection too', () => {
    // A range named on the old side whose last row unified layout draws as new 66.
    expect(resolveClickTarget(hovered(66), { start: 60, end: 63, side: 'LEFT', buttonRow: { lineNumber: 66, side: 'RIGHT' } }))
      .toEqual({ target: { start: 60, end: 63, side: 'LEFT', isRange: true }, clearSelection: true });
    // Old 58 (new 61), one line selected in split layout, then shown in
    // unified layout: the + on new 61 opens the selection's own form (LEFT
    // 58), not a second form on the same line under another id. Measured
    // before this test was written: RIGHT 61, next to the open LEFT 58 form.
    expect(resolveClickTarget(hovered(61), { start: 58, end: 58, side: 'LEFT', buttonRow: { lineNumber: 61, side: 'RIGHT' } }).target)
      .toEqual({ start: 58, end: 58, side: 'LEFT', isRange: false });
  });

  it('a selection with its ends on two sides is no range: cancelled, and the click is on the hovered line', () => {
    // New 66 up to the deleted old 60 in unified layout: the buttons sit on
    // new 66, inside the numbers 60-66 of no single side.
    expect(resolveClickTarget(hovered(66), { start: 66, end: 60, side: 'RIGHT', endSide: 'LEFT' }))
      .toEqual({ target: { start: 66, end: 66, side: 'RIGHT', isRange: false }, clearSelection: true });
    // The same numbers on its two ends: still cancelled.
    expect(resolveClickTarget(hovered(60, 'LEFT'), { start: 60, end: 60, side: 'LEFT', endSide: 'RIGHT' }))
      .toEqual({ target: { start: 60, end: 60, side: 'LEFT', isRange: false }, clearSelection: true });
    // An `endSide` equal to `side` is a one-sided range.
    expect(resolveClickTarget(hovered(6), { start: 5, end: 9, side: 'RIGHT', endSide: 'RIGHT' }).target.isRange).toBe(true);
  });

  it('nothing hovered: no target; a range is still cancelled', () => {
    expect(resolveClickTarget(null, null)).toEqual({ target: null, clearSelection: false });
    expect(resolveClickTarget(null, { start: 5, end: 9, side: 'RIGHT' })).toEqual({ target: null, clearSelection: true });
  });
});

describe('PierreGutter.createGutterButtons', () => {
  function build(overrides = {}) {
    const { createGutterButtons } = load('pierre-gutter.js');
    const deps = {
      getHoveredRow: vi.fn(() => ({ lineNumber: 7, side: 'RIGHT' })),
      getLineSelection: vi.fn(() => null),
      clearLineSelection: vi.fn(),
      selectLines: vi.fn(),
      onChatClick: vi.fn(),
      onCommentClick: vi.fn(),
      ...overrides,
    };
    const container = createGutterButtons(deps);
    document.body.appendChild(container);
    return { container, deps };
  }
  const pointer = (type, init = {}) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: 1, ...init });
    return event;
  };

  it('is the container the page styles, with a chat and a comment button', () => {
    const { container } = build();
    expect(container.className).toBe('pierre-gutter-buttons');
    expect(container.hasAttribute('data-utility-button')).toBe(true);
    expect([...container.querySelectorAll('button')].map((b) => b.className)).toEqual(['pierre-gutter-btn pierre-chat-btn', 'pierre-gutter-btn pierre-comment-btn']);
  });

  it('has no chat button without a chat handler', () => {
    const { container } = build({ onChatClick: null });
    expect(container.querySelector('.pierre-chat-btn')).toBeNull();
  });

  it('a press and release on a button acts on the hovered line', () => {
    const { container, deps } = build();
    const comment = container.querySelector('.pierre-comment-btn');
    comment.dispatchEvent(pointer('pointerdown'));
    comment.click();
    expect(deps.onCommentClick).toHaveBeenCalledWith(7, 'RIGHT', { start: 7, end: 7, side: 'RIGHT', isRange: false });
    const chat = container.querySelector('.pierre-chat-btn');
    chat.dispatchEvent(pointer('pointerdown'));
    chat.click();
    expect(deps.onChatClick).toHaveBeenCalledWith(7, 'RIGHT', expect.objectContaining({ isRange: false }));
  });

  it('a click that no press on the button preceded does nothing', () => {
    const { container, deps } = build();
    container.querySelector('.pierre-comment-btn').click();
    expect(deps.onCommentClick).not.toHaveBeenCalled();
  });

  it('a drag from the button selects the lines between, and the release is not a click', () => {
    let row = { lineNumber: 7, side: 'LEFT' };
    const { container, deps } = build({ getHoveredRow: vi.fn(() => row) });
    const comment = container.querySelector('.pierre-comment-btn');
    comment.dispatchEvent(pointer('pointerdown'));
    row = { lineNumber: 4, side: 'LEFT' };
    document.dispatchEvent(pointer('pointermove'));
    // The line the drag started on first, as the viewer's own ranges have
    // their anchor first: the bridge cuts a range at hidden lines from it.
    expect(deps.selectLines).toHaveBeenLastCalledWith(7, 4, 'LEFT', 'LEFT');
    row = { lineNumber: 10, side: 'LEFT' };
    document.dispatchEvent(pointer('pointermove'));
    expect(deps.selectLines).toHaveBeenLastCalledWith(7, 10, 'LEFT', 'LEFT');
    // A row of the other side is passed with its own side (the + drag is
    // named as a drag on the line numbers is), even one with the same number.
    row = { lineNumber: 7, side: 'RIGHT' };
    document.dispatchEvent(pointer('pointermove'));
    expect(deps.selectLines).toHaveBeenLastCalledWith(7, 7, 'LEFT', 'RIGHT');
    // Another pointer's moves are not this drag's.
    document.dispatchEvent(pointer('pointermove', { pointerId: 2 }));
    expect(deps.selectLines).toHaveBeenCalledTimes(3);
    document.dispatchEvent(pointer('pointerup'));
    comment.click();
    expect(deps.onCommentClick).not.toHaveBeenCalled();
    // After the release, moves select nothing.
    document.dispatchEvent(pointer('pointermove'));
    expect(deps.selectLines).toHaveBeenCalledTimes(3);
  });

  it('during a drag the viewer is told where the pointer is before the hovered row is read, once per move', () => {
    // From @pierre/diffs 1.7 the viewer drops its hover on a move with a
    // button held; hoverAtPointer puts it back (the bridge dispatches a move
    // without buttons, which reaches this listener too and is ignored).
    let row = { lineNumber: 7, side: 'RIGHT' };
    const order = [];
    const hoverAtPointer = vi.fn((event) => {
      order.push(`tell:${event.clientY}`);
      row = { lineNumber: 9, side: 'RIGHT' };
      // The move it dispatches comes back to the document listener.
      document.dispatchEvent(pointer('pointermove', { clientY: event.clientY }));
    });
    const { container, deps } = build({
      getHoveredRow: vi.fn(() => { order.push(`read:${row.lineNumber}`); return row; }),
      hoverAtPointer,
    });
    const comment = container.querySelector('.pierre-comment-btn');
    comment.dispatchEvent(pointer('pointerdown'));
    order.length = 0;
    document.dispatchEvent(pointer('pointermove', { clientY: 120 }));
    expect(hoverAtPointer).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['tell:120', 'read:9']);
    expect(deps.selectLines).toHaveBeenCalledTimes(1);
    expect(deps.selectLines).toHaveBeenLastCalledWith(7, 9, 'RIGHT', 'RIGHT');
    document.dispatchEvent(pointer('pointerup'));
    // Without the dependency the drag reads the hovered row as before.
    const plain = build({ getHoveredRow: vi.fn(() => ({ lineNumber: 3, side: 'RIGHT' })) });
    const button = plain.container.querySelector('.pierre-comment-btn');
    plain.deps.getHoveredRow.mockReturnValueOnce({ lineNumber: 1, side: 'RIGHT' });
    button.dispatchEvent(pointer('pointerdown'));
    document.dispatchEvent(pointer('pointermove'));
    expect(plain.deps.selectLines).toHaveBeenLastCalledWith(1, 3, 'RIGHT', 'RIGHT');
  });

  it('a click inside the selected range acts on the range and clears the selection', () => {
    const { container, deps } = build({ getLineSelection: vi.fn(() => ({ start: 5, end: 9, side: 'RIGHT' })) });
    const comment = container.querySelector('.pierre-comment-btn');
    comment.dispatchEvent(pointer('pointerdown'));
    comment.click();
    expect(deps.clearLineSelection).toHaveBeenCalledTimes(1);
    expect(deps.onCommentClick).toHaveBeenCalledWith(5, 'RIGHT', { start: 5, end: 9, side: 'RIGHT', isRange: true });
  });

  it('with nothing hovered a press starts nothing', () => {
    const { container, deps } = build({ getHoveredRow: vi.fn(() => null) });
    const comment = container.querySelector('.pierre-comment-btn');
    comment.dispatchEvent(pointer('pointerdown'));
    comment.click();
    expect(deps.onCommentClick).not.toHaveBeenCalled();
  });
});

describe('PierreStyles', () => {
  const styles = load('pierre-styles.js');

  it('carries the five blocks and joins them in cascade order', () => {
    expect(styles.ANNOTATION_CSS).toContain('.pr-annotation-fullwidth');
    expect(styles.ANNOTATION_CSS).toContain('pierre-line-highlight-flash');
    expect(styles.ROWLESS_FIX.split('\n')).toHaveLength(2);
    expect(styles.unsafeCSS()).toBe([styles.ANNOTATION_CSS, styles.ROWLESS_FIX, styles.CONTEXT_CSS, styles.FRAME_CSS, styles.ZONE_CSS].join('\n'));
  });

  describe('FRAME_CSS, the frame of a file under the virtualized viewer', () => {
    const rules = styles.FRAME_CSS.split('}').map((rule) => rule.trim()).filter(Boolean)
      .map((rule) => ({ selector: rule.split('{')[0].trim().replace(/\s+/g, ' '), body: rule.split('{')[1] }));
    const bodyOf = (selector) => rules.filter((rule) => rule.selector === selector).map((rule) => rule.body).join(' ');

    it('a changed file\'s code block has the per-file body\'s border: left, right and bottom, 6 px bottom corners, nothing on top', () => {
      const frame = bodyOf(':host(:not(.context-file)) pre[data-diff]');
      // With a fallback: without the page's colour the border is still 1 px, which the viewer counts.
      expect(frame).toContain('border: 1px solid var(--color-border-default, transparent)');
      expect(frame).toContain('border-top: 0');
      expect(frame).toContain('border-radius: 0 0 6px 6px');
      // Nothing clips the block: the file's comment zone is drawn over the
      // side borders (ZONE_CSS), which `overflow: clip` would cut off at the
      // padding box, and `clip-path` thins the bottom border of a file at a
      // fractional offset. What keeps the corners clear instead: the code
      // columns have no background of their own, and the block's own is
      // clipped to its rounded padding box.
      expect(styles.FRAME_CSS).not.toMatch(/(^|[\s;{])(overflow|clip-path)\s*:/);
      expect(frame).toContain('background-clip: padding-box');
      expect(styles.ZONE_CSS).toContain(':host(:not(.context-file)) pre[data-diff] > code { background-color: transparent; }');
    });

    it('the height it adds is what the viewer is told: 1 px of bottom border on every file with lines, context files included', () => {
      // The vendor's bottom padding is 8 px; the number is one for every item.
      expect(styles.ITEM_PADDING_BOTTOM).toBe(8 + 1);
      expect(bodyOf(':host(.context-file) pre[data-diff]')).toContain('border-bottom: 1px solid transparent');
      // No rule gives a border a width on top, or a width other than 1 px.
      const widths = styles.FRAME_CSS.match(/border[a-z-]*:\s*\d+px/g) || [];
      expect(widths.every((declaration) => /:\s*1px$/.test(declaration))).toBe(true);
      expect(styles.FRAME_CSS).not.toMatch(/border-top:\s*[1-9]/);
      // No declaration of a property that would add height by itself.
      expect(styles.FRAME_CSS).not.toMatch(/(^|[\s;{])(padding|margin|height|min-height)[a-z-]*\s*:/);
    });

    it('a file without lines has no bottom border (the viewer counts no bottom padding for it) and no code background', () => {
      const rowless = `:host(.${styles.ROWLESS_CLASS}) pre[data-diff]`;
      expect(bodyOf(rowless)).toContain('border-bottom: 0 !important');
      // No frame at all: the side borders keep their width and are not drawn.
      expect(bodyOf(rowless)).toContain('border-color: transparent !important');
      expect(bodyOf(rowless)).toContain('background-color: transparent !important');
      expect(bodyOf(`${rowless} *`)).toContain('background-color: transparent !important');
      // The same condition as ROWLESS_FIX, which removes the vendor's padding there.
      expect(styles.ROWLESS_FIX).toContain(`${rowless} { padding-bottom: 0 !important; }`);
    });

    it('the pane shows behind a header\'s rounded corners and under the frame\'s translucent border', () => {
      expect(bodyOf('[data-diffs-header]')).toContain('background-color: transparent !important');
      expect(bodyOf(':host')).toContain('background-color: transparent !important');
      expect(bodyOf(':host(:not(.context-file)) pre[data-diff]')).toContain('background-clip: padding-box');
    });
  });

  describe('ZONE_CSS, the file\'s comment zone from edge to edge under the virtualized viewer', () => {
    const withoutComments = styles.ZONE_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = withoutComments.split('}').map((rule) => rule.trim()).filter(Boolean)
      .map((rule) => ({
        // Commas between selectors, not the one inside the attribute value '-1,-1'.
        selectors: rule.split('{')[0].split(/,(?![^[]*\])/).map((selector) => selector.trim().replace(/\s+/g, ' ')),
        body: rule.split('{')[1],
      }));
    const bodyOf = (selector) => rules.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body).join(' ');
    const ROW = "[data-line-annotation='-1,-1']";
    // What is under every other line's annotation row: the cards.
    const CARDS = `:host(:not(.context-file)) [data-line-annotation]:not(${ROW}) > [data-annotation-content]`;

    it('stretches nothing but the row of line 0, where the zone is', () => {
      const setup = [
        ':host(:not(.context-file)) pre[data-diff]',
        ':host(:not(.context-file)) pre[data-diff] > code',
        ':host(:not(.context-file)) pre[data-diff] > code[data-unified]',
      ];
      for (const rule of rules) {
        for (const selector of rule.selectors) {
          if (setup.includes(selector) || selector === CARDS) continue;
          // The row itself is the subject of the selector, not something in it or after it.
          expect(selector.endsWith(ROW) || selector.endsWith(`${ROW}.pr-annotation-fullwidth`), selector).toBe(true);
        }
      }
      // Every layout the comment in pierre-styles.js names has its rule.
      expect(bodyOf(`pre[data-diff] [data-unified] > [data-content] > ${ROW}`)).toContain('100cqw');
      expect(bodyOf(`:host(.context-file) pre[data-diff] [data-additions] > [data-content] > ${ROW}`)).toContain('100cqw');
      expect(bodyOf(`[data-diff-type='split'] [data-additions] ${ROW}.pr-annotation-fullwidth`)).toContain('--pr-split-gutter-width');
      expect(bodyOf(`:host(:not(.context-file)) [data-diff-type='single'] [data-additions] ${ROW}.pr-annotation-fullwidth`)).toContain('--pr-split-gutter-width');
      expect(bodyOf(`:host(:not(.context-file)) [data-diff-type='single'] [data-deletions] ${ROW}.pr-annotation-fullwidth`)).toContain('--pr-split-gutter-width');
    });

    it('adds no height: only inline sizes, inline margins and inline padding', () => {
      const properties = [...withoutComments.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[1]);
      const allowed = new Set(['--pr-frame-inline', 'background-color', 'margin-inline', 'padding-inline', 'margin-left', 'width', 'z-index', 'clip-path']);
      expect(properties.filter((property) => !allowed.has(property))).toEqual([]);
    });

    it('the side border it reaches under is the frame\'s: 1 px on a changed file, none on a context file', () => {
      expect(bodyOf(':host(:not(.context-file)) pre[data-diff]')).toContain('--pr-frame-inline: 1px');
      expect(styles.FRAME_CSS).toContain('border: 1px solid var(--color-border-default, transparent)');
      // The widened unified column keeps its rows where they are.
      const column = bodyOf(':host(:not(.context-file)) pre[data-diff] > code[data-unified]');
      expect(column).toContain('margin-inline: -1px');
      expect(column).toContain('padding-inline: 1px');
      // No rule gives a context file the variable: its fallback is 0.
      expect(styles.ZONE_CSS).not.toMatch(/:host\(\.context-file\)[^{]*\{[^}]*--pr-frame-inline\s*:/);
      expect(withoutComments.match(/var\(--pr-frame-inline, 0px\)/g).length).toBeGreaterThan(0);
      expect(withoutComments).not.toMatch(/var\(--pr-frame-inline\)/);
    });

    it('the row is above the line-number column and shows what is under it', () => {
      const unified = bodyOf(`pre[data-diff] [data-unified] > [data-content] > ${ROW}`);
      expect(unified).toContain('z-index: 4');
      expect(unified).toContain('background-color: transparent !important');
      expect(bodyOf(`[data-diff-type='split'] [data-additions] ${ROW}.pr-annotation-fullwidth`)).toContain('background-color: transparent !important');
      // The widened column must not paint over the frame's translucent borders.
      expect(bodyOf(':host(:not(.context-file)) pre[data-diff] > code')).toContain('background-color: transparent');
    });

    it('a card under a line is clipped at its right edge only, where the per-file body clips it', () => {
      // Top, bottom and left are left open (further than anything a card draws around itself or opens over its neighbours).
      expect(bodyOf(CARDS)).toContain('clip-path: inset(-10000px 0 -10000px -10000px)');
      // The zone itself is not clipped, and nothing else is.
      expect(withoutComments.match(/clip-path/g)).toHaveLength(1);
      expect(withoutComments).not.toMatch(/(^|[\s;{])overflow[a-z-]*\s*:/);
    });

  });

  it('every rule of CONTEXT_CSS is scoped to a context file\'s host', () => {
    const withoutComments = styles.CONTEXT_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = withoutComments.split('}').map((rule) => rule.split('{')[0].trim()).filter(Boolean);
    expect(selectors).toHaveLength(10);
    for (const selector of selectors) expect(selector.startsWith(':host(.context-file) ')).toBe(true);
  });

  it('the row-less fix is scoped by the host\'s class, in both layouts (ledger correction 4, H169)', () => {
    const [unified, split] = styles.ROWLESS_FIX.split('\n');
    expect(unified.startsWith(`:host(.${styles.ROWLESS_CLASS}) [data-code] {`)).toBe(true);
    expect(split.startsWith(`:host(.${styles.ROWLESS_CLASS}) pre[data-diff] {`)).toBe(true);
  });

  it('no rule of the injected stylesheet asks :has() about what a code block or a code column holds (H169)', () => {
    // Such a rule makes every row added to or taken out of a file restyle
    // the block, and with a descendant rule every row of the file: the
    // viewer's hover moves a button from row to row. A :has() with a child
    // combinator on the block (`:has(> [data-additions])`) asks only about
    // the block's own children, which change at a draw.
    const css = styles.unsafeCSS().replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = css.split('}').map((rule) => rule.split('{')[0].trim()).filter((selector) => selector.includes(':has('));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      for (const [, anchor, argument] of selector.matchAll(/([^\s>+~,]*):has\(([^)]*)\)/g)) {
        const onCodeBlock = /^(pre|\[data-diff|\[data-code|code)/.test(anchor);
        if (onCodeBlock) expect(argument.trim().startsWith('>'), selector).toBe(true);
      }
    }
  });

  it('markRowless: a host whose code block shows a card and no line gets the class; any other host, and a host given back, loses it', () => {
    const host = (inner) => {
      const classes = new Set();
      const find = (selector) => (inner.includes(selector) ? {} : null);
      return {
        classes,
        classList: { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); } },
        shadowRoot: inner === null ? null : { querySelector: (selector) => (selector === 'pre[data-diff]' ? (inner.includes('pre') ? { querySelector: find } : null) : null) },
      };
    };
    const rowless = host(['pre', '[data-line-annotation]']);
    expect(styles.isRowless(rowless)).toBe(true);
    expect(styles.markRowless(rowless)).toBe(true);
    expect(rowless.classes.has(styles.ROWLESS_CLASS)).toBe(true);
    // Given back to the viewer's pool.
    expect(styles.markRowless(rowless, false)).toBe(false);
    expect(rowless.classes.has(styles.ROWLESS_CLASS)).toBe(false);
    // Lines and a card; lines alone; a block with nothing (a header-only mount); no block; no shadow tree.
    for (const inner of [['pre', '[data-line-annotation]', '[data-line]'], ['pre', '[data-line]'], ['pre'], [], null]) {
      const other = host(inner);
      other.classes.add(styles.ROWLESS_CLASS);
      expect(styles.markRowless(other), JSON.stringify(inner)).toBe(false);
      expect(other.classes.has(styles.ROWLESS_CLASS)).toBe(false);
    }
    expect(styles.markRowless(null)).toBe(false);
  });

});

describe('both pages load the shared modules before the bridge that needs them', () => {
  for (const pageName of ['pr.html', 'local.html']) {
    it(pageName, () => {
      const html = fs.readFileSync(path.join(MODULES, '..', '..', pageName), 'utf8');
      const at = (name) => html.indexOf(`<script src="/js/modules/${name}"></script>`);
      expect(at('pierre-styles.js')).toBeGreaterThan(-1);
      expect(at('pierre-annotations.js')).toBeGreaterThan(-1);
      expect(at('pierre-styles.js')).toBeLessThan(at('pierre-bridge.js'));
      expect(at('pierre-annotations.js')).toBeLessThan(at('pierre-bridge.js'));
      // The CodeView bridge (behind the engine switch) needs all of them and
      // its gutter module; it does not need the current bridge.
      expect(at('pierre-gutter.js')).toBeGreaterThan(-1);
      expect(at('pierre-context.js')).toBeLessThan(at('pierre-bridge.js'));
      expect(at('pierre-styles.js')).toBeLessThan(at('pierre-bridge.js'));
      expect(at('pierre-annotations.js')).toBeLessThan(at('pierre-bridge.js'));
      expect(at('pierre-gutter.js')).toBeLessThan(at('pierre-bridge.js'));
      // The ```suggestion block rules: a hard dependency each of these
      // three takes from window when it loads.
      const suggestionBlock = html.indexOf('<script src="/js/utils/suggestion-block.js"></script>');
      expect(suggestionBlock).toBeGreaterThan(-1);
      expect(html.indexOf('<script src="/js/utils/suggestion-block.js"></script>', suggestionBlock + 1)).toBe(-1);
      for (const consumer of ['pierre-annotations.js', 'comment-manager.js', 'file-comment-manager.js']) {
        expect(at(consumer), consumer).toBeGreaterThan(-1);
        expect(suggestionBlock, consumer).toBeLessThan(at(consumer));
      }
      // Both are on the page before the script that constructs one of them.
      const prScript = html.indexOf('<script src="/js/pr.js"></script>');
      expect(at('pierre-bridge.js')).toBeLessThan(prScript);
      expect(at('pierre-bridge.js')).toBeLessThan(prScript);
    });
  }
});
