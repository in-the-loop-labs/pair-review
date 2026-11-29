// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Two definitions of "a comment body holds a ```suggestion block", for two
 * jobs whose mistakes cost different things. GitHub's "Commit suggestion"
 * replaces EXACTLY the lines a comment is anchored on with the block.
 *
 * - `hasSuggestionBlock`: the comment toolbar's rule. A line that is only a
 *   fence of three or more backticks followed by `suggestion` (leading
 *   whitespace allowed). It decides whether "Insert a suggestion" is offered
 *   again, so a miss or a false match costs nothing. Its three browser
 *   callers use this definition: CommentManager.hasSuggestionBlock,
 *   FileCommentManager.hasSuggestionBlock and the input handler of
 *   PierreAnnotations.renderForm (tests/unit/suggestion-block.test.js
 *   proves each one consults it).
 *
 * - `mayHoldSuggestionBlock`: the server's rule (src/utils/diff-annotator.js:
 *   a body that may hold a suggestion is never sent inline on lines other
 *   than its own range, and such an edit is refused). Conservative by
 *   design, because here a MISS posts a committable block on the wrong lines
 *   (duplicating or dropping lines in the author's branch when committed),
 *   while a false match only costs a file-level post or a refused edit. Any
 *   line that, after optional indentation, quote markers (`>`) and list
 *   markers (`-`, `+`, `*`, `1.`, `1)`), opens a fence of three or more
 *   backticks or tildes whose info string starts with `suggestion`, in any
 *   case: `~~~suggestion`, ```` ```suggestion:-0+0 ````, ```` ```Suggestion ````,
 *   ```` > ```suggestion ````, ```` - ```suggestion ````. It is a superset of
 *   the toolbar rule.
 *
 * Loaded by the server with require() (src/utils/diff-annotator.js), as
 * src/utils/git-paths.js loads public/js/utils/git-paths.js. In the browser
 * it is a hard dependency of pierre-annotations.js, comment-manager.js and
 * file-comment-manager.js: pr.html and local.html load its <script> tag
 * before them, and each of them takes `window.SuggestionBlock` when it loads
 * (falling back to require() when that is absent, as in unit tests, which
 * load them with require()). A page that loaded one of them without this file would fail when
 * that file loads ("require is not defined"), not on a later keystroke.
 */
(function () {
  const SUGGESTION_FENCE_PATTERN = /^\s*(`{3,})suggestion\s*$/m;
  // `[^\S\n]` is any whitespace but a line break (so every line the toolbar
  // rule accepts, whose `\s` includes tabs, NBSP and \r, is accepted here).
  const POSSIBLE_SUGGESTION_FENCE_PATTERN =
    /^(?:[^\S\n]|>)*(?:(?:[-+*]|\d{1,9}[.)])(?:[^\S\n]|>)*)*(?:`{3,}|~{3,})[^\S\n]*suggestion/im;

  /**
   * The toolbar's rule (see the file docblock).
   * @param {string|null|undefined} text - A comment body
   * @returns {boolean} True when the text holds a suggestion block opener
   */
  function hasSuggestionBlock(text) {
    return typeof text === 'string' && SUGGESTION_FENCE_PATTERN.test(text);
  }

  /**
   * The server's conservative rule (see the file docblock).
   * @param {string|null|undefined} text - A comment body, as it is sent
   * @returns {boolean} True when the text may hold a suggestion block GitHub
   *   would offer to commit
   */
  function mayHoldSuggestionBlock(text) {
    return typeof text === 'string' && POSSIBLE_SUGGESTION_FENCE_PATTERN.test(text);
  }

  const SuggestionBlock = {
    SUGGESTION_FENCE_PATTERN,
    POSSIBLE_SUGGESTION_FENCE_PATTERN,
    hasSuggestionBlock,
    mayHoldSuggestionBlock
  };

  if (typeof window !== 'undefined') {
    window.SuggestionBlock = SuggestionBlock;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SuggestionBlock;
  }
})();
