// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * The two definitions of "the body holds a ```suggestion block" in
 * public/js/utils/suggestion-block.js (#647):
 * - `hasSuggestionBlock`, the comment toolbar's rule. The three browser
 *   copies (CommentManager, FileCommentManager, the closure in
 *   PierreAnnotations.renderForm) still spell it inline; each is RUN here
 *   against it, so they cannot drift apart.
 * - `mayHoldSuggestionBlock`, the server's conservative rule (a miss posts a
 *   committable block on the wrong lines), a superset of the toolbar's.
 */
import { describe, it, expect } from 'vitest';

const {
  hasSuggestionBlock, mayHoldSuggestionBlock
} = require('../../public/js/utils/suggestion-block');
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

describe('the three browser copies of the toolbar rule agree with it (run, not read)', () => {
  // PierreAnnotations' copy is a closure inside renderForm; it is observable
  // as the toolbar's suggestion button, which it disables while the textarea
  // holds a suggestion block.
  function pierreFormRule(text) {
    const form = PierreAnnotations.renderForm(
      { lineStart: 8, lineEnd: 8, side: 'RIGHT', showSuggestionBtn: true }, `form-${Math.random()}`, new Map(), 'src/a.js', {}
    );
    const textarea = form.querySelector('textarea');
    textarea.value = text;
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
    return form.querySelector('.suggestion-btn').disabled;
  }

  it.each(CASES)('CommentManager, FileCommentManager and PierreAnnotations on %j', (text, toolbar) => {
    expect(CommentManager.prototype.hasSuggestionBlock.call({}, text)).toBe(toolbar);
    expect(FileCommentManager.prototype.hasSuggestionBlock.call({}, text)).toBe(toolbar);
    expect(pierreFormRule(text)).toBe(toolbar);
  });
});
