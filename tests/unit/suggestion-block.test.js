// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * The two definitions of "the body holds a ```suggestion block" in
 * public/js/utils/suggestion-block.js (#647):
 * - `hasSuggestionBlock`, the comment toolbar's rule. Its three browser
 *   callers (CommentManager, FileCommentManager, the input handler of
 *   PierreAnnotations.renderForm) consult the shared module rather than a
 *   copy of their own; this file proves each one does, and runs each one on
 *   every case below.
 * - `mayHoldSuggestionBlock`, the server's conservative rule (a miss posts a
 *   committable block on the wrong lines), a superset of the toolbar's.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

// Loaded first, as the pages load it, so window.SuggestionBlock is the
// module object the three callers resolve.
const SuggestionBlock = require('../../public/js/utils/suggestion-block');
const { hasSuggestionBlock, mayHoldSuggestionBlock } = SuggestionBlock;
const { CommentManager } = require('../../public/js/modules/comment-manager.js');
const { FileCommentManager } = require('../../public/js/modules/file-comment-manager.js');
const PierreAnnotations = require('../../public/js/modules/pierre-annotations.js');

// [text, toolbar rule, server rule]
const CASES = [
  ['```suggestion\nx\n```', true, true],
  ['Text\n```suggestion\nx\n```', true, true],
  ['Text\n````suggestion\nx\n````', true, true],
  ['  ```suggestion  \nx\n```', true, true],
  ['Text\n\n```suggestion', true, true],
  ['\t```suggestion\r\nx\r\n```', true, true],
  [' ```suggestion\nx', true, true],
  ['(Ref Lines 1-2) ```suggestion\nx\n```', false, false],
  ['```js\nx\n```', false, false],
  ['``suggestion\nx', false, false],
  ['inline ```suggestion``` mention', false, false],
  ['~~suggestion\nx', false, false],
  ['', false, false],
  // Spellings only the server's rule takes (round 2): GitHub may honour them
  ['```suggestions\nx\n```', false, true],
  ['~~~suggestion\nx\n~~~', false, true],
  ['```suggestion:-0+0\nx\n```', false, true],
  ['```suggestion title\nx\n```', false, true],
  ['```Suggestion\nx\n```', false, true],
  ['``` suggestion\nx\n```', false, true],
  ['> ```suggestion\n> x\n> ```', false, true],
  ['>> ```suggestion', false, true],
  ['- ```suggestion\n  x\n  ```', false, true],
  ['* ```suggestion', false, true],
  ['1. ```suggestion', false, true],
  ['12) ~~~SUGGESTION', false, true],
  ['  > - ```suggestion', false, true],
  ['Text\n    ```suggestion\nx', true, true]
];

describe('hasSuggestionBlock (the toolbar rule)', () => {
  it.each(CASES)('%j -> %s', (text, toolbar) => {
    expect(hasSuggestionBlock(text)).toBe(toolbar);
  });

  it('answers false for a missing body', () => {
    expect(hasSuggestionBlock(null)).toBe(false);
    expect(hasSuggestionBlock(undefined)).toBe(false);
  });
});

describe('mayHoldSuggestionBlock (the server rule)', () => {
  it.each(CASES)('%j -> %s / %s', (text, _toolbar, server) => {
    expect(mayHoldSuggestionBlock(text)).toBe(server);
  });

  it('takes every body the toolbar rule takes', () => {
    for (const [text] of CASES) {
      if (hasSuggestionBlock(text)) expect(mayHoldSuggestionBlock(text), JSON.stringify(text)).toBe(true);
    }
  });

  it('answers false for a missing body, and stays fast on a long hostile line', () => {
    expect(mayHoldSuggestionBlock(null)).toBe(false);
    expect(mayHoldSuggestionBlock(undefined)).toBe(false);
    const hostile = `${'> - 1. '.repeat(5000)}x`;
    const started = process.hrtime.bigint();
    expect(mayHoldSuggestionBlock(hostile)).toBe(false);
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(1000);
  });
});

describe('the three browser callers use the shared toolbar rule', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // PierreAnnotations' caller is the input handler of the form renderForm
  // builds; it is observable as the toolbar's suggestion button, which it
  // disables while the textarea holds a suggestion block.
  function pierreFormRule(text) {
    const form = PierreAnnotations.renderForm(
      { lineStart: 8, lineEnd: 8, side: 'RIGHT', showSuggestionBtn: true }, `form-${Math.random()}`, new Map(), 'src/a.js', {}
    );
    const textarea = form.querySelector('textarea');
    textarea.value = text;
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
    return form.querySelector('.suggestion-btn').disabled;
  }

  const CALLERS = [
    ['CommentManager.hasSuggestionBlock', (text) => CommentManager.prototype.hasSuggestionBlock.call({}, text)],
    ['FileCommentManager.hasSuggestionBlock', (text) => FileCommentManager.prototype.hasSuggestionBlock.call({}, text)],
    ['PierreAnnotations.renderForm (the suggestion button)', pierreFormRule]
  ];

  it('the page global is the module the callers were given', () => {
    expect(window.SuggestionBlock).toBe(SuggestionBlock);
  });

  // The shared rule answers the opposite of what the toolbar's regex would
  // answer, both ways: a caller that still spelled the rule itself would
  // answer the regex's answer, and would not ask the module.
  it.each(CALLERS)('%s answers what window.SuggestionBlock.hasSuggestionBlock answers', (_name, caller) => {
    const spy = vi.spyOn(window.SuggestionBlock, 'hasSuggestionBlock');

    spy.mockReturnValue(true);
    expect(caller('plain prose, no fence')).toBe(true);
    expect(spy).toHaveBeenCalledWith('plain prose, no fence');

    spy.mockReturnValue(false);
    expect(caller('```suggestion\nx\n```')).toBe(false);
    expect(spy).toHaveBeenCalledWith('```suggestion\nx\n```');
  });

  it('no caller spells the toolbar regex itself any more', () => {
    for (const file of ['comment-manager.js', 'file-comment-manager.js', 'pierre-annotations.js']) {
      const source = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'modules', file), 'utf8');
      expect(source, file).not.toContain('suggestion\\s*$/');
      expect(source, file).not.toMatch(/`\{3,\}\)?suggestion/);
    }
  });

  // With the real module behind them, every caller still gives the toolbar
  // rule's answer on every case.
  it.each(CASES)('CommentManager, FileCommentManager and PierreAnnotations on %j', (text, toolbar) => {
    for (const [name, caller] of CALLERS) {
      expect(caller(text), name).toBe(toolbar);
    }
  });
});
